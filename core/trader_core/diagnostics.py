"""A local incident log. Each column has a specific, non-payload source."""
import json
import platform
import re
import secrets
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path

from . import VERSION

RETENTION_MS = 7 * 24 * 60 * 60 * 1000
EXPORT_LIMIT = 1500
PERIODIC = frozenset({"state", "market", "candleHistory", "openInterest", "account", "chatHistory", "listChats", "openChat"})
TRACKED = frozenset({
    "catalog", "state", "market", "candleHistory", "openInterest", "drawings", "save", "analyze",
    "login", "loginNative", "models", "selectModel", "selectEffort", "refreshLimits",
    "transcribe", "openUsage", "logout", "connect", "disconnect", "account",
    "pilotControl", "preview", "confirm", "stop", "reconcile", "diagnosticReport", "chatHistory", "chatPin", "resolveDrawing",
    "openChat", "listChats", "finishChat",
})


class ServiceFault(ValueError):
    def __init__(self, message, provider, code):
        super().__init__(message)
        self.provider = provider
        self.code = code if type(code) is int else None


def now_ms():
    return time.time_ns() // 1_000_000


def utc(milliseconds):
    return datetime.fromtimestamp(milliseconds / 1000, tz=timezone.utc).isoformat(timespec="milliseconds")


def provenance(error):
    trace = error.__traceback__
    while trace and trace.tb_next:
        trace = trace.tb_next
    if not trace:
        return None
    code = trace.tb_frame.f_code
    return f"{Path(code.co_filename).name}:{trace.tb_lineno}:{code.co_name}"


class Diagnostics:
    def __init__(self, root):
        # Keep maintenance outside the trading transaction on Store.db.
        self.db = sqlite3.connect(root / "trader.sqlite3", timeout=0, autocommit=True)
        self.db.row_factory = sqlite3.Row
        self.last_prune_ms = None
        self.recent = {}
        self.record("startup", "ok")

    def prune(self, now):
        if self.last_prune_ms is None or now - self.last_prune_ms >= 60 * 60 * 1000:
            try:
                self.db.execute("DELETE FROM diagnostics WHERE time_ms < ?", (now - RETENTION_MS,))
            except sqlite3.Error:
                return
            self.last_prune_ms = now

    def record(self, operation, outcome, duration_ms=None, error=None):
        now = now_ms()
        self.prune(now)
        kind = type(error).__name__ if error else None
        location = provenance(error) if error else None
        provider = provider_code = None
        if isinstance(error, ServiceFault):
            provider, provider_code = error.provider, error.code
        elif isinstance(error, sqlite3.Error):
            provider, provider_code = "SQLite", getattr(error, "sqlite_errorcode", None)
        elif type(error) is ValueError:
            match = re.match(r"^Bybit · [a-z/-]+ · (-?\d{1,8})\. ", str(error))
            if match:
                provider, provider_code = "Bybit", int(match[1])

        key = (operation, outcome)
        fingerprint = (kind, location, provider, provider_code)
        if operation in PERIODIC:
            prior = self.recent.get(key)
            if prior and now - prior[0] < 60_000 and fingerprint == prior[2]:
                return prior[1]

        reference = secrets.token_hex(5).upper()
        try:
            self.db.execute(
                """INSERT INTO diagnostics(time_ms, reference, operation, outcome, duration_ms,
                                           exception, location, provider, provider_code)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (now, reference, operation, outcome, duration_ms, kind, location, provider, provider_code),
            )
        except sqlite3.Error:
            return None
        if operation in PERIODIC:
            self.recent[key] = (now, reference, fingerprint)
        return reference

    def report(self, start_ms, end_ms, auth_mode):
        now = now_ms()
        if not 0 <= start_ms <= end_ms <= now + RETENTION_MS:
            raise ValueError("Проверьте даты начала и окончания отчёта.")
        retained_from = now - RETENTION_MS
        self.prune(now)
        rows = list(self.db.execute(
            """SELECT time_ms, reference, operation, outcome, duration_ms, exception, location,
                      provider, provider_code
               FROM diagnostics WHERE time_ms >= ? AND time_ms < ?
               ORDER BY time_ms DESC, sequence DESC LIMIT ?""",
            (max(retained_from, start_ms), end_ms + 1, EXPORT_LIMIT + 1),
        ))
        truncated = len(rows) > EXPORT_LIMIT
        entries = []
        for row in reversed(rows[:EXPORT_LIMIT]):
            event = {key: value for key, value in dict(row).items() if value is not None}
            event["time_utc"] = utc(event.pop("time_ms"))
            entries.append(event)
        report = {
            "format": "AI Trader diagnostics 1",
            "version": VERSION,
            "platform": platform.system(),
            "architecture": platform.machine(),
            "database_version": self.db.execute("PRAGMA user_version").fetchone()[0],
            "chatgpt_mode": auth_mode,
            "created_utc": utc(now),
            "from_utc": utc(start_ms),
            "through_utc": utc(end_ms),
            "retention_days": 7,
            "retained_from_utc": utc(retained_from),
            "truncated": truncated,
            "events": entries,
        }
        return {"text": json.dumps(report, ensure_ascii=False, indent=2),
                "count": len(entries), "truncated": truncated, "outsideRetention": start_ms < retained_from}
