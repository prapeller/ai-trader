"""Copilot history, scoped to a contract and trading environment."""
import json
import time

from pydantic import BaseModel

from .bybit import require
from .risk import Environment, Symbol

PAGE = 40
PIN_LIMIT = 4
HISTORY_CHARS = 48_000


class Workspace(BaseModel):
    symbol: Symbol
    env: Environment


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

    def get(self, workspace: Workspace, turn_id: str):
        return self.db.execute(
            "SELECT * FROM copilot_turns WHERE environment=? AND symbol=? AND id=?",
            (workspace.env, workspace.symbol, turn_id),
        ).fetchone()

    def page(self, workspace: Workspace, before: int | None):
        args = (workspace.env, workspace.symbol)
        if before is None:
            rows = self.db.execute(
                """SELECT * FROM copilot_turns WHERE environment=? AND symbol=?
                   ORDER BY sequence DESC LIMIT ?""", (*args, PAGE + 1)
            ).fetchall()
        else:
            rows = self.db.execute(
                """SELECT * FROM copilot_turns WHERE environment=? AND symbol=? AND sequence<?
                   ORDER BY sequence DESC LIMIT ?""", (*args, before, PAGE + 1)
            ).fetchall()
        return {"turns": [serialize(row) for row in reversed(rows[:PAGE])], "older": len(rows) > PAGE}

    def begin(self, workspace, turn_id, interval, prompt, had_image):
        with self.db:
            self.db.execute(
                """INSERT INTO copilot_turns(id,environment,symbol,interval,prompt,had_image,status,created)
                   VALUES (?,?,?,?,?,?,'pending',?)""",
                (turn_id, workspace.env, workspace.symbol, interval, prompt, had_image, int(time.time())),
            )

    def complete(self, workspace, turn_id, answer):
        with self.db:
            self.db.execute(
                "UPDATE copilot_turns SET status='completed',answer=? WHERE id=?",
                (json.dumps(answer, ensure_ascii=False), turn_id),
            )
        return serialize(self.get(workspace, turn_id))

    def fail(self, turn_id, status):
        with self.db:
            self.db.execute("UPDATE copilot_turns SET status=? WHERE id=? AND status='pending'",
                            (status, turn_id))

    def pin(self, workspace, turn_id, pinned):
        row = self.get(workspace, turn_id)
        require(row, "Сообщение Copilot не найдено.")
        if pinned and not row["pinned"]:
            count = self.db.execute(
                "SELECT count(*) FROM copilot_turns WHERE environment=? AND symbol=? AND pinned=1",
                (workspace.env, workspace.symbol),
            ).fetchone()[0]
            require(count < PIN_LIMIT, "Закрепите не более четырёх сообщений.")
        with self.db:
            self.db.execute("UPDATE copilot_turns SET pinned=? WHERE id=?", (pinned, turn_id))
        return serialize(self.get(workspace, turn_id))

    def context(self, workspace):
        args = (workspace.env, workspace.symbol)
        pins = self.db.execute(
            "SELECT interval,prompt FROM copilot_turns WHERE environment=? AND symbol=? AND pinned=1 ORDER BY sequence",
            args,
        ).fetchall()
        first = self.db.execute(
            """SELECT sequence,interval,prompt,answer FROM copilot_turns
               WHERE environment=? AND symbol=? AND status='completed' ORDER BY sequence LIMIT 1""", args
        ).fetchone()
        recent = self.db.execute(
            """SELECT sequence,interval,prompt,answer FROM copilot_turns
               WHERE environment=? AND symbol=? AND status='completed' ORDER BY sequence DESC LIMIT 10""", args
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
            reply = {"interval": row["interval"], "user": prompt, "assistant": summary}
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
