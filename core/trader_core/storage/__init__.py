import json
import os
import sqlite3
import sys
import time
import uuid
from pathlib import Path


def directory():
    root = Path(os.environ["LOCALAPPDATA"]) / "AITrader" if os.name == "nt" else (
        Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share") / "ai-trader"
    )
    if not getattr(sys, "frozen", False):
        root = root.with_name(root.name + "-dev")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def migrate(db, root):
    files = sorted(Path(__file__).with_name("migrations").glob("*.sql"))
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if not files or version > len(files):
        raise ValueError("Установите версию приложения, совместимую с этой базой.")
    if version == len(files):
        return
    if version:
        backups = root / "backups"
        backups.mkdir(mode=0o700, exist_ok=True)
        copy = sqlite3.connect(backups / f"v{version}-{time.time_ns()}.sqlite3")
        try:
            db.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("Копия базы повреждена. Обновление остановлено.")
        finally:
            copy.close()
    with db:
        db.execute("BEGIN EXCLUSIVE")
        for number, path in enumerate(files[version:], version + 1):
            if int(path.name.split("_")[0]) != number:
                raise ValueError("Нарушена последовательность миграций.")
            sql = ""
            for line in path.read_text(encoding="utf-8").splitlines(True):
                sql += line
                if sqlite3.complete_statement(sql):
                    db.execute(sql)
                    sql = ""
            if sql.strip():
                raise ValueError("Незавершённая миграция.")
            db.execute(f"PRAGMA user_version={number}")
        if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("Ошибка целостности базы. Изменения отменены.")


class Store:
    def __init__(self):
        self.root = directory()
        self.lock = (self.root / "instance.lock").open("a+b")
        try:
            if os.name == "nt":
                import msvcrt
                self.lock.seek(0)
                msvcrt.locking(self.lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("Этот профиль уже открыт. Закройте второй экземпляр.") from None
        self.db = sqlite3.connect(self.root / "trader.sqlite3")
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA synchronous=FULL")
        migrate(self.db, self.root)
        self.host = self.get("host") or uuid.uuid4().urn
        self.put("host", self.host)
        for session in self.active_sessions():
            if "run" in session["plan"]:
                session["plan"]["run"].update(paused=True, running=False)
            self.change("review", "Перезапуск. Автовход заблокирован. Сверьте позицию и ордера.", session["plan"])

    def get(self, name):
        row = self.db.execute("SELECT value FROM settings WHERE name=?", (name,)).fetchone()
        return json.loads(row[0]) if row else None

    def put(self, name, value):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (name, json.dumps(value)))

    def active_sessions(self):
        return [dict(row) | {"plan": json.loads(row["plan"])} for row in
                self.db.execute("SELECT * FROM sessions WHERE status!='done' ORDER BY rowid")]

    def active(self, session_id):
        row = self.db.execute("SELECT * FROM sessions WHERE id=? AND status!='done'", (session_id,)).fetchone()
        if row:
            return dict(row) | {"plan": json.loads(row["plan"])}

    def start(self, plan, expires):
        with self.db:
            self.db.execute("""INSERT INTO sessions(id,environment,symbol,status,plan,expires,message,chat_id)
                               VALUES (?,?,?,'sending',?,?,'',?)""",
                            (plan["id"], plan["env"], plan["symbol"], json.dumps(plan), expires, plan["chatId"]))
            self.record(plan["id"], f'{plan["env"]} · {plan["symbol"]} · план подтверждён')

    def change(self, status, message, plan):
        current = self.active(plan["id"])
        if not current:
            raise ValueError("Сессия уже завершена.")
        if status == "done" and "pilot" in plan:
            # The chat owns free-form text. Do not retain it in a finished trading record.
            plan.pop("brief", None)
            plan["pilot"].pop("strategy", None)
            plan["run"].pop("history", None)
            plan["run"].pop("clarification", None)
        with self.db:
            self.db.execute("UPDATE sessions SET status=?,message=?,plan=? WHERE id=?",
                            (status, message, json.dumps(plan), current["id"]))
            if message != current["message"]:
                self.record(current["id"], message)

    def record(self, session, message):
        self.db.execute("INSERT INTO events(created,session_id,message) VALUES (?,?,?)",
                        (int(time.time()), session, message))

    def events(self):
        return [dict(row) for row in self.db.execute(
            """SELECT e.*,s.symbol,s.environment FROM events e LEFT JOIN sessions s ON s.id=e.session_id
               ORDER BY e.sequence DESC LIMIT 40""")]


def _dpapi(data, decrypt):
    import ctypes as c
    from ctypes.wintypes import DWORD

    class Blob(c.Structure):
        _fields_ = [("size", DWORD), ("data", c.c_void_p)]

    source = Blob(len(data), c.cast(c.c_char_p(data), c.c_void_p))
    result = Blob()
    api = c.windll.crypt32
    method = api.CryptUnprotectData if decrypt else api.CryptProtectData
    if not method(c.byref(source), None, None, None, None, 1, c.byref(result)):
        raise c.WinError()
    try:
        return c.string_at(result.data, result.size)
    finally:
        c.windll.kernel32.LocalFree(c.c_void_p(result.data))


def vault(store, name, value=...):
    """Blocking OS vault operations. Never fall back to a plaintext backend."""
    try:
        if os.name == "nt":
            path = store.root / (name + ".dpapi")
            if value is ...:
                return json.loads(_dpapi(path.read_bytes(), True)) if path.exists() else None
            if value is None:
                path.unlink(missing_ok=True)
            else:
                tmp = path.with_suffix(".tmp")
                tmp.write_bytes(_dpapi(json.dumps(value).encode(), False))
                tmp.replace(path)
        else:
            from keyring.backends.SecretService import Keyring
            ring = Keyring()
            service = "ai-trader/" + store.host
            if value is ...:
                return json.loads(ring.get_password(service, name) or "null")
            if value is None:
                if ring.get_password(service, name):
                    ring.delete_password(service, name)
            else:
                ring.set_password(service, name, json.dumps(value))
    except Exception:
        raise ValueError("Разблокируйте системное хранилище секретов и повторите операцию.") from None
