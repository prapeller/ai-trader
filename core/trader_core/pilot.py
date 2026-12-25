"""Event-driven AI review. Model work never holds a trading lock or sends an order."""
import asyncio
import copy
import time
import uuid
from decimal import Decimal as D
from typing import Literal

from pydantic import Field

from . import pilot_actions as actions
from .bybit import require, string
from .conversations import Workspace
from .copilot import analyze
from .pilot_context import seconds, snapshot


class Control(Workspace):
    id: str = Field(pattern=r"^[a-f0-9]{24}$")
    operation: Literal["pause", "resume", "evaluate", "clarify"]
    text: str = Field(default="", max_length=4000)


def fingerprint(plan):
    return (plan["run"]["group"], plan.get("positionSize"), plan["stop"],
            [(o["state"], o.get("filled"), o["price"]) for o in plan["orders"]])


def gate(plan, price):
    return (plan["signal"] == "now" or
            (price >= D(plan["level"]) if plan["signal"] == "gte" else price <= D(plan["level"])))


class Autopilot:
    withdraw = staticmethod(actions.withdraw)
    verify_exit = staticmethod(actions.verify_exit)

    def __init__(self, app):
        self.trader = app.trader
        self.store = app.store
        self.chat = app.chat
        self.turns = app.conversations
        self.drawings = app.drawings
        self.ai_lock = app.ai_lock
        self.diagnostics = app.diagnostics
        self.jobs = {}
        self.events = {}
        self.interrupts = set()

    def verify_model(self, plan):
        require(self.chat.signed and self.chat.selected == plan["pilot"]["model"]
                and self.chat.selected_effort() == plan["effort"], "Выберите доступную модель в настройках.")

    def prepare(self, plan, policy, instrument):
        plan["pilot"] = policy.model_dump()
        plan["effort"] = self.chat.selected_effort()
        self.verify_model(plan)
        plan["brief"] = {"history_at_start": self.turns.context(Workspace.model_validate(plan)),
                         "drawings": self.drawings.load(plan["symbol"]),
                         "tick": instrument["priceFilter"]["tickSize"]}
        plan["initial"] = {k: plan[k] for k in ("stop", "volume", "average")}

    def activate(self, plan, position):
        self.verify_model(plan)
        require(plan["brief"]["drawings"] == self.drawings.load(plan["symbol"]),
                "Разметка изменилась во время анализа. Повторите запрос.")
        pnl = position.get("cumRealisedPnl")
        require(pnl not in (None, ""), "Нет данных для проверки маржи.")
        plan["run"] = dict(group=1, calls=0, next=int(time.time()), history=[], paused=False,
                           running=False, basePnl=pnl, pnl="0", spent="0", remaining=plan["sessionBudget"])

    def check_budget(self, plan, position):
        run = plan["run"]
        pnl = D(position["cumRealisedPnl"]) - D(run["basePnl"])
        spent = max(D(run["spent"]), -pnl)
        require(spent + D(plan["loss"]) <= D(plan["sessionBudget"]), "Превышен лимит.")

    def discard(self, plan):
        task = self.jobs.pop(plan["id"], None)
        if task:
            task.cancel()
        self.events.pop(plan["id"], None)
        plan["run"]["running"] = False

    def flat(self, plan, position, filled):
        self.discard(plan)
        run = plan["run"]
        pnl = D(position["cumRealisedPnl"]) - D(run["basePnl"])
        used = max(D(run["spent"]) + D(plan["loss"]), -pnl)
        remaining = max(D(0), D(plan["sessionBudget"]) - used)
        run.update(pnl=string(pnl), spent=string(used), remaining=string(remaining),
                   lastCycle={"group": run["group"], "pnl": string(pnl-D(run.get("priorPnl", "0"))),
                              "filled": string(filled), "orders": [
                                  {k: o.get(k) for k in ("price", "qty", "state", "filled")} for o in plan["orders"]]})
        run["priorPnl"] = string(pnl)
        if (not filled and any(not o.get("withdraw") for o in plan["orders"])) or (
                run["group"] >= plan["pilot"]["groups"] or remaining < D(plan["loss"])
                or run["calls"] >= plan["pilot"]["calls"]):
            self.store.change("done", "Сверка завершена. Рабочих входов и позиции нет.", plan)
            return
        # Always start with original prices, sizes, protection and new exchange identities.
        run.update(group=run["group"] + 1, next=int(time.time()) + 30, earliest=int(time.time()) + 30,
                   floating="0")
        run.pop("reduced", None)
        run.pop("submittedAt", None)
        plan.update(plan["initial"])
        plan["orders"] = [dict(price=p, qty=o["qty"], link="at-"+uuid.uuid4().hex,
                               state="draft") for p, o in zip(plan["prices"], plan["orders"])]
        self.store.change("waiting", "AI · " + str(run["group"]) + "/" + str(plan["pilot"]["groups"]), plan)

    async def control(self, request):
        sid = request.id
        self.turns.check(request)
        def current():
            session = self.store.active(sid)
            require(session and session["chat_id"] == request.chatId and "pilot" in session["plan"]
                    and session["status"] in ("waiting", "active", "sending")
                    and time.time() < session["expires"], "Сессия уже завершена.")
            return session
        current()
        if request.operation == "clarify":
            require(request.text.strip(), "Проверьте контракт и длину описания.")
        if request.operation in ("pause", "clarify"):
            self.interrupts.add(sid)
        try:
            async with self.trader.session_lock(sid):
                session = current()
                plan = session["plan"]
                run = plan["run"]
                if request.operation in ("pause", "clarify"):
                    self.discard(plan)
                    run.update(paused=True, pauseReason="Пауза AI Autopilot.")
                    if request.operation == "clarify":
                        run["clarification"] = request.text.strip()
                        self.log(plan, "CLARIFY", request.text.strip(), "manual")
                else:
                    self.verify_model(plan)
                    require(run["calls"] < plan["pilot"]["calls"], "Исчерпан лимит анализов.")
                    require(not run["running"] and (request.operation == "resume") == run["paused"],
                            "Команда не поддерживается.")
                    run.update(paused=False, pauseReason="", next=int(time.time()))
                self.store.change(session["status"], "AI · " + request.operation, plan)
        finally:
            self.interrupts.discard(sid)

    def log(self, plan, action, reason, event, result=""):
        run = plan["run"]
        item = dict(id=uuid.uuid4().hex, action=action, reason=reason, time=int(time.time()),
                    event=event, group=run["group"], result=result)
        run["history"] = (run["history"] + [item])[-6:]
        self.turns.decision(plan, item)
        with self.store.db:
            self.store.record(plan["id"], "AI · " + action + " · " + result)

    async def trigger(self, plan, now):
        policy, run = plan["pilot"], plan["run"]
        if now >= run["next"]:
            return "schedule"
        if now < run.get("earliest", 0):
            return None
        state = self.events.setdefault(plan["id"], {})
        if policy["onClose"] and any(now // seconds(f) > run["lastStart"] // seconds(f) for f in policy["frames"]):
            return "candle"
        if policy["nearBps"]:
            price = D((await self.trader.public.ticker(plan["symbol"]))["lastPrice"])
            levels = plan["prices"] + [v for v in (plan["level"], plan["stop"], plan["target"]) if v]
            near = any(abs(price-D(v))*10000 <= D(v)*policy["nearBps"] for v in levels)
            before = state.get("near", False)
            state["near"] = near
            if near and not before:
                return "zone"
        if policy["volumeMultiple"] and now >= state.get("checkVolume", 0):
            state["checkVolume"] = now+15
            rows = await self.trader.public.candles(plan["symbol"], policy["frames"][0], 22)
            if len(rows) == 22:
                for i in (-2, -1):
                    if (rows[i][0] > state.get("spike", 0) and D(rows[i][5]) > 0
                            and D(rows[i][5])*20 >= sum(D(r[5]) for r in rows[i-20:i])*policy["volumeMultiple"]):
                        state["spike"] = rows[i][0]
                        return "volume"
        return None

    async def evaluate(self, session, client, event):
        plan = session["plan"]
        async with self.ai_lock:
            self.verify_model(plan)
            policy = plan["pilot"]
            context = await snapshot(self.trader.public, client, session, event, actions.allowed(plan, session["status"]))
            decision = await analyze(self.chat, policy["model"], context, "", policy["language"], pilot=True)
            return decision, context["ticker"]["lastPrice"]

    def pause(self, session, reason):
        plan = session["plan"]
        self.discard(plan)
        plan["run"].update(paused=True, pauseReason=reason)
        self.store.change(session["status"], reason, plan)

    async def tick(self, session, client):
        sid, status, plan = session["id"], session["status"], session["plan"]
        policy, run = plan["pilot"], plan["run"]
        previous = fingerprint(plan)
        if status == "active":
            position = await self.trader.reconcile(plan, client)
            if position is None:
                return
            require(-D(run["pnl"]) < D(plan["sessionBudget"]), "Превышен лимит.")
        else:
            require(status == "waiting", "Не удалось сверить состояние.")
        if run["paused"]:
            return
        if fingerprint(plan) != previous:
            self.discard(plan)
            run.update(next=0, filledEvent=True)
            self.store.change(status, "AI · fill", plan)
        if sid in self.jobs:
            task = self.jobs[sid]
            if not task.done():
                return
            self.jobs.pop(sid)
            run["running"] = False
            try:
                decision, price = task.result()
                actions.validate(decision, actions.allowed(plan, status))
                self.verify_model(plan)
            except Exception as exc:
                self.diagnostics.record("pilotAnalyze", "error", error=exc)
                reason = str(exc) if type(exc) is ValueError else "Нет решения AI Autopilot."
                self.log(plan, "ERROR", reason, run["event"])
                # Follow the session emergency policy on a failed or invalid response.
                raise ValueError(reason) from None
            await self.execute(session, client, decision, D(price))
            return
        if run["calls"] >= policy["calls"]:
            self.pause(session, "Исчерпан лимит анализов.")
            return
        if self.ai_lock.locked() or sid in self.interrupts:
            return
        now = int(time.time())
        event = "fill" if run.pop("filledEvent", False) else await self.trigger(plan, now)
        if not event:
            return
        if time.time() >= session["expires"]:
            return
        self.verify_model(plan)
        run.update(event=event, calls=run["calls"]+1, next=now+60*policy["every"],
                   lastStart=now, earliest=now+30, running=True)
        self.store.change(status, "AI · " + event, plan)
        task = asyncio.create_task(self.evaluate(copy.deepcopy(session), client, event))
        # Consume exceptions even if a stop/expiry discards a finished result.
        task.add_done_callback(lambda t: None if t.cancelled() else t.exception())
        self.jobs[sid] = task

    async def execute(self, session, client, decision, observed):
        plan, status = session["plan"], session["status"]
        run, policy = plan["run"], plan["pilot"]
        action = decision.action

        def fresh(ticker):
            price = D(ticker["lastPrice"])
            return (0 <= time.time()-run["lastStart"] <= 90 and time.time() < session["expires"]
                    and plan["id"] not in self.interrupts and observed > 0
                    and abs(price-observed)*10000 <= observed*policy["driftBps"]
                    and (action != "PLACE_ORDERS" or gate(plan, price)))

        def guard(ticker):
            self.verify_model(plan)
            require(fresh(ticker), "Решение AI Autopilot устарело.")

        ticker = await self.trader.public.ticker(plan["symbol"])
        if not fresh(ticker):
            self.log(plan, action, decision.reason, run["event"], "SKIPPED")
            self.store.change(status, "Решение AI Autopilot устарело.", plan)
            return
        guard(ticker)
        # Persist intent before any write. An acknowledgement is never a fill.
        self.log(plan, action, decision.reason, run["event"], "DECISION")
        self.store.change(status, "AI · " + action, plan)
        if action == "WAIT":
            return
        if action == "ASK_TRADER":
            self.pause(session, "AI Autopilot ждёт уточнения.")
        elif action in ("END_SESSION", "INVALIDATE_SCENARIO"):
            cancel = action == "INVALIDATE_SCENARIO" or plan["end"] == "cancel"
            await self.trader._halt(session["id"], cancel, "AI · " + action)
        elif action == "PLACE_ORDERS":
            await self.trader.send(session, client, guard)
        elif action == "CANCEL_ORDERS":
            await self.withdraw(plan, client, lambda: guard(ticker))
            await self.trader.reconcile(plan, client)
        else:
            await actions.manage(self.trader, plan, client, decision, guard)
