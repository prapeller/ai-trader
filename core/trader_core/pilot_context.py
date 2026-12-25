"""Bounded snapshots for autonomous sessions. No exchange credentials or raw account payloads."""
import asyncio
import math
import statistics
import time
from decimal import Decimal as D
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .bybit import require

Frame = Literal["1", "3", "5", "15", "30", "60", "240", "D"]
Permission = Literal["PLACE_ORDERS", "CANCEL_ORDERS", "ADJUST_ORDERS", "MOVE_STOP",
                     "TAKE_PARTIAL_PROFIT", "CLOSE_POSITION", "INVALIDATE_SCENARIO"]
Period = Annotated[int, Field(ge=2, le=250)]


class Studies(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: dict[Literal["rsi", "volume", "macd", "oi", "ema1", "ema2", "sma", "bands"], bool]
    periods: dict[Literal["volume", "rsi", "fast", "slow", "signal", "ema1", "ema2", "sma", "bands"], Period]


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    strategy: str = Field(min_length=1, max_length=12000)
    language: Literal["ru", "en"]
    model: str = Field(min_length=1, max_length=200)
    frames: list[Frame] = Field(min_length=1, max_length=4)
    studies: Studies
    contextMinutes: int = Field(gt=0)
    every: int = Field(ge=1, le=60)
    calls: int = Field(ge=1, le=500)
    groups: int = Field(ge=1, le=10)
    maxTicks: int = Field(ge=1, le=10000)
    partial: int = Field(ge=1, le=99)
    driftBps: int = Field(ge=1, le=500)
    permissions: list[Permission]
    onClose: bool
    nearBps: int = Field(ge=0, le=500)
    volumeMultiple: int = Field(ge=0, le=50)

    @model_validator(mode="after")
    def valid(self):
        p = self.studies.periods
        if not (len(p) == 9 and p["fast"] < p["slow"] and len(set(self.frames)) == len(self.frames)
                and "PLACE_ORDERS" in self.permissions and self.volumeMultiple != 1):
            raise ValueError("Invalid policy")
        return self


def seconds(frame):
    return 86400 if frame == "D" else int(frame) * 60


def average(values, n, alpha=None):
    if len(values) < n:
        return []
    result = [sum(values[:n]) / n]
    for v in values[n:]:
        result.append(result[-1] + (alpha or 2 / (n + 1)) * (v - result[-1]))
    return result


def indicators(rows, settings):
    p, enabled = settings["periods"], settings["enabled"]
    close = [float(row[4]) for row in rows]
    values = {}
    for key in ("ema1", "ema2"):
        if enabled.get(key):
            values[key] = (average(close, p[key]) or [None])[-1]
    if enabled.get("volume") and len(rows) >= p["volume"]:
        values["volumeSma"] = statistics.mean(float(row[5]) for row in rows[-p["volume"]:])
    for name in ("sma", "bands"):
        if enabled.get(name) and len(rows) >= p[name]:
            window = close[-p[name]:]
            mean = statistics.mean(window)
            values[name] = mean
            if name == "bands":
                spread = 2 * statistics.pstdev(window)
                values.update(lower=mean-spread, upper=mean+spread)
    if enabled.get("rsi") and len(close) > p["rsi"]:
        changes = [b - a for a, b in zip(close, close[1:])]
        n = p["rsi"]
        up, down = [average([max(sign * d, 0) for d in changes], n, 1 / n)[-1] for sign in (1, -1)]
        values["rsi"] = 100 * up / (up + down) if up + down else 50
    if enabled.get("macd") and len(close) >= p["slow"]:
        fast, slow = (average(close, p[k]) for k in ("fast", "slow"))
        line = [a-b for a, b in zip(fast[-len(slow):], slow)]
        values["macd"] = line[-1]
        signal = average(line, p["signal"])
        if signal:
            values.update(signal=signal[-1], histogram=line[-1]-signal[-1])
    return values


async def frame_context(public, symbol, policy, frame):
    duration = seconds(frame)
    count = min(250, math.ceil(policy["contextMinutes"] * 60 / duration))
    rows = await public.candles(symbol, frame, 1000)
    window = rows[-count:]
    require(window and 0 <= time.time()-window[-1][0] < duration
            and all(b[0]-a[0] == duration for a, b in zip(window, window[1:])),
            "Свечи AI Autopilot устарели.")
    settings = policy["studies"]
    result = {"ohlcv": window, "forming": indicators(rows, settings),
              "last_closed": indicators(rows[:-1], settings)}
    if settings["enabled"].get("oi"):
        oi_frame = frame if duration >= 300 else "5"
        result.update(oi_interval=oi_frame, open_interest=(await public.open_interest(symbol, oi_frame))[-10:])
    return result


async def snapshot(public, client, session, event, actions):
    plan = session["plan"]
    policy, run = plan["pilot"], plan["run"]
    symbol = plan["symbol"]
    async with asyncio.timeout(18):
        charts = await asyncio.gather(*(frame_context(public, symbol, policy, f) for f in policy["frames"]))
        account, position, ticker = await asyncio.gather(client.account(), client.position(symbol), public.ticker(symbol))
    require(account["mask"] == plan["account"], "Подключён другой ключ.")
    require(D(position["size"]) == D(plan["positionSize"]) and position["leverage"] == plan["leverage"],
            "Изменился размер позиции. Проверьте исполнения и выходы.")
    context = {
        "strategy": policy["strategy"], "clarification": run.get("clarification"), "language": policy["language"],
        "allowed_actions": actions, "event": event, "now": int(time.time()), "expires": session["expires"],
        "settings": {k: policy[k] for k in ("partial", "maxTicks", "groups", "studies", "driftBps",
                                           "nearBps", "volumeMultiple", "calls", "every")},
        "charts": dict(zip(policy["frames"], charts)), "ticker": ticker, **plan["brief"],
        "account": {k: account[k] for k in ("equity", "available")},
        "position": {k: position.get(k) for k in ("size", "side", "avgPrice", "unrealisedPnl", "leverage",
                                                  "stopLoss", "takeProfit", "curRealisedPnl")},
        "plan": {k: plan[k] for k in ("symbol", "env", "side", "prices", "stop", "target", "trigger",
                                      "signal", "level", "budget", "loss", "sessionBudget", "volume", "risk",
                                      "capital", "maxLeverage", "maxVolume", "slip", "funding", "rate", "end", "emergency")},
        "orders": [{k: row.get(k) for k in ("price", "qty", "state", "filled")} for row in plan["orders"]],
        "session": {k: run.get(k) for k in ("group", "calls", "spent", "remaining", "pnl", "history", "lastCycle")},
    }
    return context
