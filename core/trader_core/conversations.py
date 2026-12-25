"""Copilot history, scoped to an individual chat, contract and environment."""
import json
import time
import uuid
from typing import Annotated

from pydantic import BaseModel, Field

from .bybit import require
from .risk import Environment, Symbol

PAGE = 40
PIN_LIMIT = 4
HISTORY_CHARS = 48_000
ChatId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]


class Workspace(BaseModel):
    symbol: Symbol
    env: Environment
    chatId: ChatId


def serialize(row):
    return {
        "id": row["id"], "sequence": row["sequence"], "interval": row["interval"],
        "text": row["prompt"], "hasImage": bool(row["had_image"]), "status": row["status"],
        "created": row["created"], "answer": json.loads(row["answer"]) if row["answer"] else None,
        "handled": json.loads(row["handled"]), "pinned": bool(row["pinned"]),
    }


class Conversations:
    def __init__(self, store):
        self.db = store.db
        with self.db:
            self.db.execute("UPDATE copilot_turns SET status='interrupted' WHERE status='pending'")

    def check(self, workspace, *, allow_closed=False):
        row = self.db.execute(
            "SELECT closed FROM copilot_chats WHERE id=? AND environment=? AND symbol=?",
            (workspace.chatId, workspace.env, workspace.symbol),
        ).fetchone()
        require(row and (allow_closed or not row["closed"]), "Чат закрыт или удалён.")

    def open(self, request):
        now = time.time_ns() // 1_000_000
        args = (request.env, request.symbol)
        with self.db:
            chat_id = request.chatId
            if chat_id:
                self.check(request, allow_closed=True)
            elif not request.fresh:
                last = self.db.execute(
                    """SELECT id FROM copilot_chats WHERE environment=? AND symbol=? AND closed=0
                       ORDER BY opened DESC, rowid DESC LIMIT 1""", args,
                ).fetchone()
                if last:
                    chat_id = last["id"]
            if chat_id:
                self.db.execute("UPDATE copilot_chats SET opened=?,closed=0 WHERE id=?", (now, chat_id))
            else:
                chat_id = uuid.uuid4().hex
                self.db.execute(
                    """INSERT INTO copilot_chats(id,environment,symbol,interval,created,opened)
                       VALUES (?,?,?,?,?,?)""", (chat_id, *args, request.interval, now // 1000, now),
                )
        return chat_id

    def history(self, env):
        # Only return excerpts. Message bodies are loaded one page at a time.
        rows = self.db.execute(
            """SELECT c.id AS chatId,c.environment AS env,c.symbol,c.interval,c.created,c.closed,
                      coalesce(t.created,c.created) AS updated,t.status,
                      (SELECT substr(first.prompt,1,160) FROM copilot_turns first
                       WHERE first.chat_id=c.id ORDER BY first.sequence LIMIT 1) AS title,
                      substr(coalesce(json_extract(t.answer,'$.summary'),t.prompt),1,600) AS summary
               FROM copilot_chats c LEFT JOIN copilot_turns t ON t.sequence=(
                   SELECT max(sequence) FROM copilot_turns WHERE chat_id=c.id)
               WHERE c.environment=? ORDER BY c.closed,updated DESC,c.opened DESC""", (env,),
        )
        return [dict(row) | {"closed": bool(row["closed"])} for row in rows]

    def check_idle(self, workspace):
        self.check(workspace, allow_closed=True)
        pending = self.db.execute("SELECT 1 FROM copilot_turns WHERE chat_id=? AND status='pending'",
                                  (workspace.chatId,)).fetchone()
        require(not pending, "Дождитесь окончания анализа в этом чате.")

    def finish(self, workspace, delete):
        with self.db:
            self.check_idle(workspace)
            active = self.db.execute("SELECT 1 FROM sessions WHERE chat_id=? AND status!='done'",
                                     (workspace.chatId,)).fetchone()
            require(not active, "Сессия ещё активна. Чат сохранён.")
            if delete:
                self.db.execute("DELETE FROM copilot_chats WHERE id=?", (workspace.chatId,))
            else:
                self.db.execute("UPDATE copilot_chats SET closed=1 WHERE id=?", (workspace.chatId,))

    def get(self, workspace: Workspace, turn_id: str):
        self.check(workspace)
        return self.db.execute(
            "SELECT * FROM copilot_turns WHERE chat_id=? AND id=?",
            (workspace.chatId, turn_id),
        ).fetchone()

    def page(self, workspace: Workspace, before: int | None):
        self.check(workspace)
        args = (workspace.chatId,)
        if before is None:
            rows = self.db.execute(
                """SELECT * FROM copilot_turns WHERE chat_id=?
                   ORDER BY sequence DESC LIMIT ?""", (*args, PAGE + 1)
            ).fetchall()
        else:
            rows = self.db.execute(
                """SELECT * FROM copilot_turns WHERE chat_id=? AND sequence<?
                   ORDER BY sequence DESC LIMIT ?""", (*args, before, PAGE + 1)
            ).fetchall()
        return {"turns": [serialize(row) for row in reversed(rows[:PAGE])], "older": len(rows) > PAGE}

    def begin(self, workspace, turn_id, interval, prompt, had_image):
        with self.db:
            self.check(workspace)
            self.db.execute("UPDATE copilot_chats SET interval=? WHERE id=?", (interval, workspace.chatId))
            self.db.execute(
                """INSERT INTO copilot_turns(id,chat_id,environment,symbol,interval,prompt,had_image,status,created)
                   VALUES (:id,:chat_id,:environment,:symbol,:interval,:prompt,:had_image,'pending',:created)""",
                {"id": turn_id, "chat_id": workspace.chatId, "environment": workspace.env,
                 "symbol": workspace.symbol, "interval": interval, "prompt": prompt,
                 "had_image": int(had_image), "created": int(time.time())},
            )

    def complete(self, workspace, turn_id, answer):
        with self.db:
            self.db.execute(
                "UPDATE copilot_turns SET status='completed',answer=? WHERE id=?",
                (json.dumps(answer, ensure_ascii=False), turn_id),
            )
        return serialize(self.get(workspace, turn_id))

    def decision(self, plan, item):
        # System entries are visible in the chat but cannot become user instructions.
        answer = {"summary": item["reason"], "decision": item, "drawings": [], "prices": [],
                  "side": None, "factor": None, "risk": None, "stop": None, "target": None, "minutes": None}
        with self.db:
            self.db.execute(
                """INSERT INTO copilot_turns(id,chat_id,environment,symbol,interval,prompt,had_image,status,created,answer)
                   VALUES (?,?,?,?,?,'AI Autopilot',0,'completed',?,?)""",
                (item["id"], plan["chatId"], plan["env"], plan["symbol"], plan["pilot"]["frames"][0],
                 item["time"], json.dumps(answer, ensure_ascii=False)),
            )

    def fail(self, turn_id, status):
        with self.db:
            self.db.execute("UPDATE copilot_turns SET status=? WHERE id=? AND status='pending'",
                            (status, turn_id))

    def pin(self, workspace, turn_id, pinned):
        row = self.get(workspace, turn_id)
        require(row, "Сообщение Copilot не найдено.")
        require(not json.loads(row["answer"] or "{}").get("decision"), "Команда не поддерживается.")
        if pinned and not row["pinned"]:
            count = self.db.execute(
                "SELECT count(*) FROM copilot_turns WHERE chat_id=? AND pinned=1", (workspace.chatId,),
            ).fetchone()[0]
            require(count < PIN_LIMIT, "Закрепите не более четырёх сообщений.")
        with self.db:
            self.db.execute("UPDATE copilot_turns SET pinned=? WHERE id=?", (pinned, turn_id))
        return serialize(self.get(workspace, turn_id))

    def context(self, workspace):
        self.check(workspace)
        args = (workspace.chatId,)
        pins = self.db.execute(
            "SELECT interval,prompt FROM copilot_turns WHERE chat_id=? AND pinned=1 ORDER BY sequence",
            args,
        ).fetchall()
        first = self.db.execute(
            """SELECT sequence,interval,prompt,answer FROM copilot_turns
               WHERE chat_id=? AND status='completed' ORDER BY sequence LIMIT 1""", args
        ).fetchone()
        recent = self.db.execute(
            """SELECT sequence,interval,prompt,answer FROM copilot_turns
               WHERE chat_id=? AND status='completed' ORDER BY sequence DESC LIMIT 10""", args
        ).fetchall()
        remaining = HISTORY_CHARS

        def excerpt(row):
            nonlocal remaining
            # Keep prior instructions, a short reply and the original structured proposal when it fits.
            prompt = row["prompt"][:remaining]
            remaining -= len(prompt)
            answer = json.loads(row["answer"])
            summary = answer.pop("summary")[:min(2500, remaining)]
            remaining -= len(summary)
            reply = {"interval": row["interval"], "user": prompt if "decision" not in answer else None, "assistant": summary}
            size = len(json.dumps(answer, ensure_ascii=False))
            if size <= remaining:
                reply["suggested_plan_and_drawings"] = answer
                remaining -= size
            return reply

        initial = excerpt(first) if first else None
        tail = []
        for row in recent:
            if remaining <= 0:
                break
            if row["sequence"] != first["sequence"]:
                tail.append(excerpt(row))
        return {"pinned_instructions": [dict(row) for row in pins],
                "prior_turns": ([initial] if initial else []) + list(reversed(tail))}
