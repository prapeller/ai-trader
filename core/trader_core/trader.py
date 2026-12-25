import asyncio
import time
from decimal import Decimal as D
from weakref import WeakValueDictionary

from .bybit import Exchange, require, string
from .risk import Rules, calculate
from .storage import vault

TERMINAL = {"Filled", "Cancelled", "PartiallyFilledCanceled", "Rejected", "Deactivated"}


class Trader:
    def __init__(self, store, http):
        self.store = store
        self.http = http
        self.public = Exchange(http)
        self.lock = asyncio.Lock()
        self._session_locks = WeakValueDictionary()
        self.pending = {}
        self.clients = {}
        self.pilot = None

    def session_lock(self, session_id):
        # A slow exchange call on one contract must not delay another contract's stop.
        return self._session_locks.setdefault(session_id, asyncio.Lock())

    async def client(self, env):
        if env not in self.clients:
            auth = await asyncio.to_thread(vault, self.store, env)
            require(auth, "Ключ не найден. Проверьте системное хранилище.")
            self.clients[env] = Exchange(self.http, env, auth)
        return self.clients[env]

    async def connect(self, env, key, secret):
        require(not self.store.active_sessions(), "Нельзя менять ключ при незавершённой сессии.")
        self.pending.clear()
        if key and secret:
            auth = {"key": key, "secret": secret}
            api = Exchange(self.http, env, auth)
            account = await api.account()
            await asyncio.to_thread(vault, self.store, env, auth)
            self.store.put(env, account["mask"])
            self.clients[env] = api
            return account
        await asyncio.to_thread(vault, self.store, env, None)
        self.store.put(env, None)
        self.clients.pop(env, None)

    def available_contract(self, env, symbol):
        sessions = self.store.active_sessions()
        require(all(s["environment"] == env for s in sessions), "Дождитесь завершения сессий в другой среде.")
        require(all(s["symbol"] != symbol for s in sessions), "На этом инструменте уже есть активная сессия.")

    async def preview(self, rules: Rules, chat_id, policy=None):
        self.available_contract(rules.env, rules.symbol)
        self.pending = {key: p for key, p in self.pending.items()
                        if key != chat_id and p["validUntil"] > time.time()}
        connected = bool(self.store.get(rules.env))
        public = self.public
        rate = rules.fee
        if connected:
            client = await self.client(rules.env)
            rate = await client.fee(rules.symbol, rules.fee)
        require(rate, "Для предварительного расчёта укажите оценку комиссии.")
        instrument = (await public.catalog(rules.symbol))[rules.symbol]
        plan = calculate(rules, instrument, await public.ticker(rules.symbol), rate, connected,
                         groups=policy.groups if policy else 1)
        plan["chatId"] = chat_id
        plan["account"] = self.store.get(rules.env)
        if connected:
            await self.check(plan, client)
        if policy:
            self.pilot.prepare(plan, policy, instrument)
        self.pending[chat_id] = plan
        return plan

    async def check(self, plan, client):
        symbol = plan["symbol"]
        # Snapshot reservations before fetching the balance. A different contract
        # may go from waiting to submitted while those requests are in flight.
        reserved = sum(D(s["plan"]["volume"]) + D(s["plan"]["loss"])
                       for s in self.store.active_sessions()
                       if s["environment"] == plan["env"] and s["id"] != plan["id"]
                       and s["status"] in {"waiting", "sending"})
        account, position, orders, margin = await asyncio.gather(
            client.account(), client.position(symbol), client.orders(symbol), client.call("account/info", {}))
        require(account["mask"] == plan["account"], "Подключён другой ключ.")
        require(margin["marginMode"] == "REGULAR_MARGIN", "Нужна стандартная кросс-маржа UTA.")
        require(account["equity"] and account["available"], "Нет данных для проверки маржи.")
        require(D(account["equity"]) >= D(plan["capital"]) and
                D(account["available"]) >= reserved + D(plan["volume"]) + D(plan["loss"]),
                "Не хватает доступной маржи или капитал больше equity USDT.")
        require(not orders and D(position["size"]) == 0, "Уже есть позиция или ордера на этом контракте.")
        plan.update(positionSize=position["size"], observedAt=int(time.time()))
        leverage = D(position["leverage"])
        require(0 < leverage <= D(plan["maxLeverage"]), "Плечо на Bybit выше лимита сессии.")
        require(all(abs(D(p) - D(plan["stop"])) * leverage < D(p) * D("0.8") for p in plan["prices"]),
                "Стоп слишком далеко с учётом плеча.")
        if "leverage" in plan:
            require(plan["leverage"] == position["leverage"], "Плечо изменилось.")
        plan["leverage"] = position["leverage"]
        # No PnL baseline exists until confirmation has captured the flat account.
        if "run" in plan:
            self.pilot.check_budget(plan, position)
        return position

    async def confirm(self, chat_id, plan_id, confirmation):
        plan = self.pending.get(chat_id)
        require(plan and plan["id"] == plan_id and plan["connected"], "Пересчитайте план с подключённым счётом.")
        phrase = plan["env"] + " " + plan["symbol"] + (" AI" if "pilot" in plan else "")
        require(confirmation == phrase, "Неверная фраза подтверждения.")
        self.available_contract(plan["env"], plan["symbol"])
        require(time.time() < plan["validUntil"], "План устарел. Нужен новый расчёт.")
        position = await self.check(plan, await self.client(plan["env"]))
        if "pilot" in plan:
            self.pilot.activate(plan, position)
        require(time.time() < plan["validUntil"], "План устарел. Нужен новый расчёт.")
        del self.pending[chat_id]
        self.store.start(plan, int(time.time()) + 60 * plan["minutes"])
        self.store.change("waiting", "План активирован. Ожидание условия входа.", plan)
        if "pilot" not in plan:
            await self.tick(plan_id)

    async def send(self, session, client, guard=None):
        plan = session["plan"]
        symbol = plan["symbol"]
        ticker = await self.public.ticker(symbol)
        price = D(ticker["lastPrice"])
        if ((plan["signal"] == "lte" and price > D(plan["level"]))
                or (plan["signal"] == "gte" and price < D(plan["level"]))):
            if guard:
                self.store.change("waiting", "Решение AI Autopilot устарело.", plan)
            return
        await self.check(plan, client)
        rules = Rules.model_validate({k: plan[k] for k in Rules.model_fields})
        rate = await client.fee(symbol, rules.fee)
        instrument = (await self.public.catalog(symbol))[symbol]
        current = calculate(rules, instrument, await self.public.ticker(symbol), rate, True,
                            groups=plan.get("pilot", {}).get("groups", 1))
        require(rate == D(plan["rate"]) and all(D(a["qty"]) == D(b["qty"])
                for a, b in zip(plan["orders"], current["orders"])), "Условия расчёта изменились.")
        for i, order in enumerate(plan["orders"], 1):
            ticker = await self.public.ticker(symbol)
            buy = plan["side"] == "Buy"
            quote = D(ticker["ask1Price" if buy else "bid1Price"])
            require(quote > 0 and ((D(order["price"]) < quote) if buy else (D(order["price"]) > quote)),
                    "Уровень уже пройден.")
            require(time.time() < session["expires"], "Время сессии истекло.")
            if "pilot" in plan:
                require(guard is not None, "Некорректное решение AI Autopilot.")
                guard(ticker)
                if i == 1:
                    plan["run"]["submittedAt"] = int(time.time()*1000)
                    plan["run"]["remaining"] = string(max(D(0), D(plan["sessionBudget"])
                                                        - D(plan["run"]["spent"]) - D(plan["loss"])))
            order["state"] = "sending"
            self.store.change("sending", f"Отправка {i} · {order['link']}", plan)
            await client.create(plan, order)
            order["state"] = "accepted"
            self.store.change("sending", f"Bybit принял запрос {i}. Сверка.", plan)
            await self.reconcile(plan, client, placing=True)
        if "run" in plan and D(plan["positionSize"]):
            plan["run"].update(filledEvent=True, next=0)
        self.store.change("active", "Входы выставлены. Идёт контроль позиции.", plan)

    async def reconcile(self, plan, client, placing=False):
        symbol = plan["symbol"]
        open_rows = await client.orders(symbol)
        by_link = {o["orderLinkId"]: o for o in open_rows}
        tracked = [o for o in plan["orders"] if o["state"] != "draft"]
        filled = D(0)
        live = 0
        for order in tracked:
            row = by_link.get(order["link"])
            if not row and order["state"] not in TERMINAL:
                args = {"category": "linear", "symbol": symbol, "orderLinkId": order["link"]}
                for endpoint in ("order/realtime", "order/history"):
                    matches = (await client.call(endpoint, args))["list"]
                    row = next((r for r in matches if r["orderLinkId"] == order["link"]), None)
                    if row:
                        break
                require(row, "Статус заявки неизвестен. Проверьте историю Bybit.")
            if row:
                require(row["side"] == plan["side"] and D(row["price"]) == D(order["price"])
                        and D(row["qty"]) == D(order["qty"]), "Заявка была изменена.")
                order["state"] = row["orderStatus"]
                order["filled"] = row["cumExecQty"]
            filled += D(order["filled"])
            if order["state"] not in TERMINAL:
                live += 1
                if "pilot" in plan:
                    require(row and D(row.get("takeProfit") or 0) == D(plan["target"] or 0)
                            and (not plan["target"] or row.get("tpTriggerBy") == plan["trigger"]),
                            "Не подтверждён тейк-профит.")
                require(row and D(row.get("stopLoss") or 0) == D(plan["stop"])
                        and row.get("slTriggerBy") == plan["trigger"], "Стоп заявки не подтверждён.")
        position = await client.position(symbol)
        size = D(position["size"])
        plan.update(positionSize=position["size"], observedAt=int(time.time()))
        by_group = {o["link"] for o in tracked}
        require(not any(row["orderLinkId"] not in by_group and not row.get("reduceOnly") for row in open_rows),
                "Обнаружена сторонняя заявка.")
        if "pilot" in plan:
            require(position["leverage"] == plan["leverage"], "Плечо изменилось.")
            run = plan["run"]
            run.update(pnl=string(D(position["cumRealisedPnl"]) - D(run["basePnl"])),
                       floating=position.get("unrealisedPnl"))
            if not size and not placing and (filled or not live):
                if live:
                    await self.pilot.withdraw(plan, client)
                if filled and run["group"] < plan["pilot"]["groups"]:
                    await self.pilot.verify_exit(plan, client, filled)
                    position = await client.position(symbol)
                    require(not D(position["size"]) and not await client.orders(symbol),
                            "Выход не подтверждён. Повторный вход заблокирован.")
                self.pilot.flat(plan, position, filled)
                return
            filled -= D(plan["run"].get("reduced", "0"))
        if not live and not size and not placing:
            self.store.change("done", "Сверка завершена. Рабочих входов и позиции нет.", plan)
            return
        require(size == filled, "Изменился размер позиции. Проверьте исполнения и выходы.")
        if size:
            require(position["side"] == plan["side"] and D(position["stopLoss"] or 0) == D(plan["stop"]),
                    "Не подтверждён биржевой стоп позиции. Проверьте Bybit немедленно.")
            require(not plan["target"] or D(position["takeProfit"] or 0) == D(plan["target"]),
                    "Не подтверждён тейк-профит.")
        require(all(o["state"] in {"Filled", "New", "PartiallyFilled"}
                    or (o.get("withdraw") and o["state"] in TERMINAL) for o in tracked),
                "Вход отменён или отклонён.")
        if not placing:
            self.store.change("active", f"Открытых входов {live} · позиция {size}", plan)
        return position

    async def halt(self, session_id, cancel):
        if self.pilot:
            self.pilot.interrupts.add(session_id)
        try:
            async with self.session_lock(session_id):
                await self._halt(session_id, cancel, "Остановлено пользователем.")
        finally:
            if self.pilot:
                self.pilot.interrupts.discard(session_id)

    async def _halt(self, session_id, cancel, note):
        session = self.store.active(session_id)
        require(session, "Сессия уже завершена.")
        plan = session["plan"]
        if "pilot" in plan:
            self.pilot.discard(plan)
        self.store.change("cancelling" if cancel else "review", note, plan)
        tracked = [o for o in plan["orders"] if o["state"] != "draft"]
        if not tracked:
            self.store.change("done", "Сессия завершена до отправки входов.", plan)
            return
        client = await self.client(plan["env"])
        symbol = plan["symbol"]
        opened = {r["orderLinkId"] for r in await client.orders(symbol)}
        unresolved = []
        for order in tracked:
            link = order["link"]
            if link in opened:
                if cancel:
                    try:
                        await client.cancel(symbol, link)
                    except ValueError:
                        unresolved.append(link)
                else:
                    unresolved.append(link)
        if cancel:
            opened = {r["orderLinkId"] for r in await client.orders(symbol)}
        for order in tracked:
            link = order["link"]
            if link in opened:
                unresolved.append(link)
            elif order["state"] not in TERMINAL:
                args = {"category": "linear", "symbol": symbol, "orderLinkId": link}
                rows = (await client.call("order/history", args))["list"]
                final = next((r for r in rows if r["orderLinkId"] == link and r["orderStatus"] in TERMINAL), None)
                if final:
                    order.update(state=final["orderStatus"], filled=final["cumExecQty"])
                else:
                    unresolved.append(link)
        pending_exit = plan.get("run", {}).get("exitPending")
        if pending_exit:
            rows = (await client.call("order/history", dict(category="linear", symbol=symbol,
                                                            orderLinkId=pending_exit)))["list"]
            if any(r["orderLinkId"] == pending_exit and r["orderStatus"] in TERMINAL for r in rows):
                plan["run"].pop("exitPending")
            else:
                unresolved.append(pending_exit)
        position = await client.position(symbol)
        size = D(position["size"])
        plan.update(positionSize=position["size"], observedAt=int(time.time()))
        if unresolved:
            state = "cancelling" if cancel and any(link in opened for link in unresolved) else "review"
            self.store.change(state, "Не подтверждено снятие всех входов. Сверьте позиции и заявки на Bybit.", plan)
        elif size:
            self.store.change("review", f"Входы сняты. Остаток {size} · стоп {position.get('stopLoss') or 'не подтверждён'}. Управляйте позицией в Bybit.", plan)
        else:
            self.store.change("done", "Завершено. Активных входов группы и позиции нет.", plan)

    async def tick(self, session_id):
        async with self.session_lock(session_id):
            await self._tick(session_id)

    async def _tick(self, session_id):
        session = self.store.active(session_id)
        if not session or session["status"] == "review":
            return
        plan = session["plan"]
        try:
            if session["status"] == "cancelling":
                await self._halt(session["id"], True, session["message"])
            elif time.time() >= session["expires"]:
                await self._halt(session["id"], plan["end"] == "cancel", "Время сессии истекло.")
            elif "pilot" in plan:
                await self.pilot.tick(session, await self.client(plan["env"]))
            elif session["status"] == "waiting":
                await self.send(session, await self.client(plan["env"]))
            elif session["status"] == "active":
                await self.reconcile(plan, await self.client(plan["env"]))
        except Exception as exc:
            if "pilot" in plan:
                self.pilot.discard(plan)
                self.pilot.diagnostics.record("pilotTick", "error", error=exc)
            detail = str(exc) if type(exc) is ValueError else "Не удалось сверить состояние."
            state = "cancelling" if plan["emergency"] == "cancel" or session["status"] == "cancelling" else "review"
            if self.store.active(session_id):
                self.store.change(state, detail + " Проверьте Bybit. Новые входы заблокированы.", plan)

    async def monitor(self):
        async with asyncio.TaskGroup() as tasks:
            while True:
                await asyncio.sleep(3)
                for session in self.store.active_sessions():
                    if session["status"] != "review" and not self.session_lock(session["id"]).locked():
                        tasks.create_task(self.tick(session["id"]))
