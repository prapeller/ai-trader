"""Confirmed drawings retain their absolute timestamps across intervals."""
import json

from pydantic import TypeAdapter

from .bybit import require
from .copilot import Drawing

MAX_DRAWINGS = 800
DRAWINGS = TypeAdapter(list[Drawing])


def validated_drawings(data):
    require(isinstance(data, list) and len(data) <= MAX_DRAWINGS, "На графике уже слишком много объектов.")
    return [drawing.model_dump() for drawing in DRAWINGS.validate_python(data)]


class ChartDrawings:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def key(symbol):
        return "chart-drawings/" + symbol

    def load(self, symbol):
        saved = self.store.get(self.key(symbol))
        if saved is not None:
            return saved
        # Older versions stored up to 100 drawings for each interval.
        prefix = f"chart/{symbol}/"
        rows = self.store.db.execute(
            "SELECT value FROM settings WHERE substr(name,1,?)=? ORDER BY name",
            (len(prefix), prefix),
        )
        unique = {}
        for (value,) in rows:
            for drawing in json.loads(value):
                unique[json.dumps(drawing, sort_keys=True)] = drawing
        return list(unique.values())

    def save(self, symbol, value):
        self.store.put(self.key(symbol), validated_drawings(value))

    def resolve(self, conversations, workspace, turn_id, index, accepted):
        row = conversations.get(workspace, turn_id)
        require(row and row["status"] == "completed", "Ответ Copilot не найден.")
        answer = json.loads(row["answer"])
        require(0 <= index < len(answer["drawings"]), "Предложение разметки не найдено.")
        handled = json.loads(row["handled"])
        current = self.load(workspace.symbol)
        index_key = str(index)
        with self.store.db:
            if index_key not in handled:
                if accepted:
                    require(len(current) < MAX_DRAWINGS, "На графике уже слишком много объектов.")
                    proposed = answer["drawings"][index]
                    if proposed not in current:
                        current.append(proposed)
                    self.store.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)",
                                          (self.key(workspace.symbol), json.dumps(current)))
                handled[index_key] = "accepted" if accepted else "rejected"
                self.store.db.execute("UPDATE copilot_turns SET handled=? WHERE id=?",
                                      (json.dumps(handled), turn_id))
        return {"drawings": current, "handled": handled}
