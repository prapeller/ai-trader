import asyncio
import time
from decimal import Decimal as D

from .bybit import Exchange, require
from .risk import Rules, calculate
from .storage import vault

TERMINAL = {"Filled", "Cancelled", "PartiallyFilledCanceled", "Rejected", "Deactivated"}
HALTED = {"review", "cancelling"}


class Trader:
    def __init__(self, store, http):
        self.store = store
        self.http = http
        self.public = Exchange(http)
        self.lock = asyncio.Lock()
        self.pending = None
        self.clients = {}

    async def client(self, env):
        if env not in self.clients:
            auth = await asyncio.to_thread(vault, self.store, env)
            require(auth, "Ключ не найден. Проверьте системное хранилище.")
            self.clients[env] = Exchange(self.http, env, auth)
        return self.clients[env]

    async def connect(self, env, key, secret):
        require(not self.store.active(), "Нельзя менять ключ при незавершённой сессии.")
        self.pending = None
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

    async def preview(self, rules: Rules):
        require(not self.store.active(), "Уже есть активная сессия.")
        self.pending = None
        connected = bool(self.store.get(rules.env))
        public = self.public
        rate = rules.fee
        if connected:
            client = await self.client(rules.env)
            rate = await client.fee(rules.symbol, rules.fee)
        require(rate, "Для предварительного расчёта укажите оценку комиссии.")
        instrument = (await public.catalog(rules.symbol))[rules.symbol]
        plan = calculate(rules, instrument, await public.ticker(rules.symbol), rate, connected)
        plan["account"] = self.store.get(rules.env)
        if connected:
            await self.check(plan, client)
        self.pending = plan
        return plan

    async def check(self, plan, client):
        symbol = plan["symbol"]
        account, position, orders, margin = await asyncio.gather(
            client.account(), client.position(symbol), client.orders(symbol), client.call("account/info", {}))
        require(account["mask"] == plan["account"], "Подключён другой ключ.")
        require(margin["marginMode"] == "REGULAR_MARGIN", "Нужна стандартная кросс-маржа UTA.")
        require(account["equity"] and account["available"], "Нет данных для проверки маржи.")
        require(D(account["equity"]) >= D(plan["capital"]) and
                D(account["available"]) >= D(plan["volume"]) + D(plan["loss"]),
                "Не хватает доступной маржи или капитал больше equity USDT.")
        require(not orders and D(position["size"]) == 0, "Уже есть позиция или ордера на этом контракте.")
        leverage = D(position["leverage"])
        require(0 < leverage <= D(plan["maxLeverage"]), "Плечо на Bybit выше лимита сессии.")
        require(all(abs(D(p) - D(plan["stop"])) * leverage < D(p) * D("0.8") for p in plan["prices"]),
                "Стоп слишком далеко с учётом плеча.")
        if "leverage" in plan:
            require(plan["leverage"] == position["leverage"], "Плечо изменилось.")
        plan["leverage"] = position["leverage"]

    async def confirm(self, plan_id, confirmation):
        plan = self.pending
        require(plan and plan["id"] == plan_id and plan["connected"], "Пересчитайте план с подключённым счётом.")
        require(confirmation == plan["env"] + " " + plan["symbol"], "Неверная фраза подтверждения.")
        require(not self.store.active() and time.time() < plan["validUntil"], "План устарел. Нужен новый расчёт.")
        self.pending = None
        self.store.start(plan, int(time.time()) + 60 * plan["minutes"])
        self.store.change("waiting", "План активирован. Ожидание условия входа.")
        await self.tick()

    async def send(self, session, client):
        plan = session["plan"]
        symbol = plan["symbol"]
        ticker = await self.public.ticker(symbol)
        price = D(ticker["lastPrice"])
        if plan["signal"] == "lte" and price > D(plan["level"]):
            return
        if plan["signal"] == "gte" and price < D(plan["level"]):
            return
        await self.check(plan, client)
        rules = Rules.model_validate({k: plan[k] for k in Rules.model_fields})
        rate = await client.fee(symbol, rules.fee)
        instrument = (await self.public.catalog(symbol))[symbol]
        current = calculate(rules, instrument, await self.public.ticker(symbol), rate, True)
        require(rate == D(plan["rate"]) and all(D(a["qty"]) == D(b["qty"])
                for a, b in zip(plan["orders"], current["orders"])), "Условия расчёта изменились.")
        for i, order in enumerate(plan["orders"], 1):
            ticker = await self.public.ticker(symbol)
            buy = plan["side"] == "Buy"
            quote = D(ticker["ask1Price" if buy else "bid1Price"])
            require(quote > 0 and ((D(order["price"]) < quote) if buy else (D(order["price"]) > quote)),
                    "Уровень уже пройден.")
            require(time.time() < session["expires"], "Время сессии истекло.")
            order["state"] = "sending"
            self.store.change("sending", f"Отправка {i} · {order['link']}", plan)
            await client.create(plan, order)
            order["state"] = "accepted"
            self.store.change("sending", f"Bybit принял запрос {i}. Сверка.", plan)
            await self.reconcile(plan, client, placing=True)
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
                require(row and D(row.get("stopLoss") or 0) == D(plan["stop"])
                        and row.get("slTriggerBy") == plan["trigger"], "Стоп заявки не подтверждён.")
        position = await client.position(symbol)
        size = D(position["size"])
        if not live and not size and not placing:
            self.store.change("done", "Сверка завершена. Рабочих входов и позиции нет.", plan)
            return
        require(size == filled, "Изменился размер позиции. Проверьте исполнения и выходы.")
        if size:
            require(position["side"] == plan["side"] and D(position["stopLoss"] or 0) == D(plan["stop"]),
                    "Не подтверждён биржевой стоп позиции. Проверьте Bybit немедленно.")
            require(not plan["target"] or D(position["takeProfit"] or 0) == D(plan["target"]),
                    "Не подтверждён тейк-профит.")
        require(not any(row["orderLinkId"] not in {o["link"] for o in tracked}
                        and not row.get("reduceOnly") for row in open_rows), "Обнаружена сторонняя заявка.")
        require(all(o["state"] in {"Filled", "New", "PartiallyFilled"} for o in tracked),
                "Вход отменён или отклонён.")
        if not placing:
            self.store.change("active", f"Открытых входов {live} · позиция {size}", plan)


    async def halt(self, session_id, cancel, note="Остановлено пользователем."):
        session = self.store.active()
        require(session and session["id"] == session_id, "Сессия уже завершена.")
        plan = session["plan"]
        self.store.change("cancelling" if cancel else "review", note)
        tracked = [o for o in plan["orders"] if o["state"] != "draft"]
        if not tracked:
            self.store.change("done", "Сессия завершена до отправки входов.")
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
        position = await client.position(symbol)
        size = D(position["size"])
        if unresolved:
            state = "cancelling" if cancel and any(link in opened for link in unresolved) else "review"
            self.store.change(state, "Не подтверждено снятие всех входов. Сверьте позиции и заявки на Bybit.", plan)
        elif size:
            self.store.change("review", f"Входы сняты. Остаток {size} · стоп {position.get('stopLoss') or 'не подтверждён'}. Управляйте позицией в Bybit.", plan)
        else:
            self.store.change("done", "Завершено. Активных входов группы и позиции нет.", plan)

    async def tick(self):
        session = self.store.active()
        if not session or session["status"] == "review":
            return
        plan = session["plan"]
        try:
            if session["status"] == "cancelling":
                await self.halt(session["id"], True, session["message"])
            elif time.time() >= session["expires"]:
                await self.halt(session["id"], plan["end"] == "cancel", "Время сессии истекло.")
            elif session["status"] == "waiting":
                await self.send(session, await self.client(plan["env"]))
            elif session["status"] == "active":
                await self.reconcile(plan, await self.client(plan["env"]))
        except Exception as exc:
            detail = str(exc) if type(exc) is ValueError else "Не удалось сверить состояние."
            state = "cancelling" if plan["emergency"] == "cancel" or session["status"] == "cancelling" else "review"
            if self.store.active():
                self.store.change(state, detail + " Проверьте Bybit. Новые входы заблокированы.")

    async def monitor(self):
        while True:
            await asyncio.sleep(3)
            async with self.lock:
                await self.tick()
