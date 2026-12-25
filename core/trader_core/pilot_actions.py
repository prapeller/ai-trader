"""Execution limits for a single confirmed ladder. Model output never supplies an API payload."""
import asyncio
import re
import uuid
from decimal import Decimal as D

from .bybit import require, string
from .trader import TERMINAL


def working(plan):
    return [o for o in plan["orders"] if o["state"] not in TERMINAL and o["state"] != "draft"]


def allowed(plan, status):
    actions = ["WAIT", "ASK_TRADER", "END_SESSION"]
    eligible = ["INVALIDATE_SCENARIO"]
    if status == "waiting":
        eligible.append("PLACE_ORDERS")
    else:
        entries = working(plan)
        if entries:
            eligible.append("CANCEL_ORDERS")
            if not D(plan["positionSize"]):
                eligible.append("ADJUST_ORDERS")
        if D(plan["positionSize"]) and (not entries or "CANCEL_ORDERS" in plan["pilot"]["permissions"]):
            eligible += ["MOVE_STOP", "CLOSE_POSITION"]
            if not plan["run"].get("reduced"):
                eligible.append("TAKE_PARTIAL_PROFIT")
    return actions + [a for a in eligible if a in plan["pilot"]["permissions"]]


def validate(decision, choices):
    action = decision.action
    valid = action in choices and (decision.entry is not None) == (action == "ADJUST_ORDERS")
    if action in ("MOVE_STOP", "ADJUST_ORDERS"):
        valid = valid and re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1,14})?", decision.price or "")
    else:
        valid = valid and decision.price is None
    require(valid, "Некорректное решение AI Autopilot.")


async def final_order(client, symbol, link):
    params = {"category": "linear", "symbol": symbol, "orderLinkId": link}
    for delay in (0.15, 0.4, 0.9):
        await asyncio.sleep(delay)
        for endpoint in ("order/realtime", "order/history"):
            rows = (await client.call(endpoint, params))["list"]
            for row in rows:
                if row["orderLinkId"] == link and row["orderStatus"] in TERMINAL:
                    return row
    raise ValueError("Статус заявки неизвестен. Проверьте историю Bybit.")


async def verify_exit(plan, client, filled):
    """Only our confirmed reductions and matching exchange SL/TP may unlock another cycle."""
    remaining = filled - D(plan["run"].get("reduced", "0"))
    if remaining == 0:
        return
    require(remaining > 0, "Выход не подтверждён. Повторный вход заблокирован.")
    params = dict(category="linear", symbol=plan["symbol"], startTime=plan["run"]["submittedAt"], limit=50)
    for delay in (0.25, 0.75, 1.5):
        await asyncio.sleep(delay)
        history = await client.call("order/history", params)
        closed = D(0)
        for row in history["list"]:
            kind = row.get("stopOrderType")
            price = {"StopLoss": plan["stop"], "TakeProfit": plan["target"]}.get(kind)
            if (price and row.get("reduceOnly") is True and row["side"] != plan["side"]
                    and row["orderStatus"] == "Filled" and D(row["triggerPrice"]) == D(price)):
                closed += D(row["cumExecQty"])
        if closed == remaining and not history.get("nextPageCursor"):
            return
    raise ValueError("Выход не подтверждён. Повторный вход заблокирован.")


async def withdraw(plan, client, guard=None):
    # Only cancel this cycle's entries. A concurrent fill invalidates further actions.
    for entry in working(plan):
        if guard:
            guard()
        await client.cancel(plan["symbol"], entry["link"])
        final = await final_order(client, plan["symbol"], entry["link"])
        require(final["orderStatus"] in {"Cancelled", "PartiallyFilledCanceled"}
                and D(final["cumExecQty"]) == D(entry["filled"]),
                "Изменился размер позиции. Проверьте исполнения и выходы.")
        entry.update(state=final["orderStatus"], withdraw=True)


async def adjust(plan, client, decision, instrument, ticker):
    index = decision.entry - 1
    orders = plan["orders"]
    require(0 <= index < len(orders) and orders[index]["state"] == "New", "Заявка была изменена.")
    entry = orders[index]
    price = D(decision.price)
    tick = D(instrument["priceFilter"]["tickSize"])
    side = 1 if plan["side"] == "Buy" else -1
    prices = [D(o["price"]) for o in orders]
    prices[index] = price
    quote = D(ticker["ask1Price" if side == 1 else "bid1Price"])
    lots = instrument["lotSizeFilter"]
    # Quantity is immutable. Notional and estimated costs must still fit the approved caps.
    volume = sum(p * D(o["qty"]) for p, o in zip(prices, orders))
    require((D(entry["price"])-price)*side > 0 and price % tick == 0
            and abs(D(plan["prices"][index])-price) <= tick * plan["pilot"]["maxTicks"]
            and (quote-price)*side > 0 and quote > 0
            and all((a-b)*side > 0 for a, b in zip(prices, prices[1:] + [D(plan["stop"])]))
            and price * D(entry["qty"]) >= D(lots["minNotionalValue"])
            and volume <= min(D(plan["maxVolume"]), D(plan["capital"])), "Превышен лимит.")
    cost = sum(D(o["qty"]) * (abs(p-D(plan["stop"])) + (p+D(plan["stop"]))*D(plan["rate"])/100
               + D(plan["stop"])*D(plan["slip"])/100 + p*D(plan["funding"])/100)
               for p, o in zip(prices, orders))
    require(cost <= D(plan["loss"]), "Превышен лимит.")
    await client.amend_entry(plan["symbol"], entry["link"], string(price))
    entry["price"] = string(price)
    plan.update(volume=string(volume), average=string(volume / sum(D(o["qty"]) for o in orders)))


async def manage(trader, plan, client, decision, guard):
    symbol = plan["symbol"]
    instrument = (await trader.public.catalog(symbol))[symbol]
    action = decision.action
    position = await client.position(symbol)
    require(D(position["size"]) == D(plan["positionSize"]) and plan["leverage"] == position["leverage"],
            "Изменился размер позиции. Проверьте исполнения и выходы.")
    ticker = await trader.public.ticker(symbol)
    guard(ticker)
    size = D(position["size"])
    async def cancel_before_change():
        if not working(plan):
            return
        require("CANCEL_ORDERS" in plan["pilot"]["permissions"], "Некорректное решение AI Autopilot.")
        await withdraw(plan, client, lambda: guard(ticker))
        trader.store.change("active", "AI · CANCEL_ORDERS", plan)
        latest = await client.position(symbol)
        require(D(latest["size"]) == size and latest["side"] == plan["side"]
                and D(latest["stopLoss"] or 0) == D(plan["stop"]),
                "Изменился размер позиции. Проверьте исполнения и выходы.")
        ticker.update(await trader.public.ticker(symbol))
        guard(ticker)

    if action == "ADJUST_ORDERS":
        require(not size, "Заявка была изменена.")
        await adjust(plan, client, decision, instrument, ticker)
    else:
        require(size > 0 and position["side"] == plan["side"] and D(position["stopLoss"] or 0) == D(plan["stop"]),
                "Не подтверждён биржевой стоп позиции. Проверьте Bybit немедленно.")
        direction = 1 if plan["side"] == "Buy" else -1
        if action == "MOVE_STOP":
            price = D(decision.price)
            market = D(ticker["markPrice" if plan["trigger"] == "MarkPrice" else "lastPrice"])
            require((price-D(plan["stop"]))*direction > 0 and (market-price)*direction > 0
                    and price % D(instrument["priceFilter"]["tickSize"]) == 0, "Превышен лимит.")
            await cancel_before_change()
            market = D(ticker["markPrice" if plan["trigger"] == "MarkPrice" else "lastPrice"])
            require((market-price)*direction > 0, "Превышен лимит.")
            await client.tighten(plan, string(price))
            plan["stop"] = string(price)
        else:
            require(action in ("TAKE_PARTIAL_PROFIT", "CLOSE_POSITION"), "Некорректное решение AI Autopilot.")
            qty = size
            lots = instrument["lotSizeFilter"]
            if action == "TAKE_PARTIAL_PROFIT":
                step = D(lots["qtyStep"])
                qty = (size * plan["pilot"]["partial"] / 100 // step) * step
                quote = D(ticker["bid1Price" if direction == 1 else "ask1Price"])
                require(D(lots["minOrderQty"]) <= qty < size and quote > 0 and
                        (quote - D(position["avgPrice"]))*direction > 0, "Превышен лимит.")
            require(qty <= D(lots["maxMktOrderQty"]), "Превышен лимит.")
            await cancel_before_change()
            if action == "TAKE_PARTIAL_PROFIT":
                quote = D(ticker["bid1Price" if direction == 1 else "ask1Price"])
                require(quote > 0 and (quote-D(position["avgPrice"]))*direction > 0, "Превышен лимит.")
            link = "ax-" + uuid.uuid4().hex
            plan["run"]["exitPending"] = link
            trader.store.change("active", "AI · reduceOnly · " + link, plan)
            await client.reduce(plan, string(qty), link)
            final = await final_order(client, symbol, link)
            require(final["orderStatus"] == "Filled" and D(final["cumExecQty"]) == qty,
                    "Статус заявки неизвестен. Проверьте историю Bybit.")
            plan["run"].pop("exitPending")
            plan["run"]["reduced"] = string(D(plan["run"].get("reduced", "0")) + qty)
            require(D((await client.position(symbol))["size"]) == size-qty,
                    "Изменился размер позиции. Проверьте исполнения и выходы.")
    await asyncio.sleep(0.35)
    await trader.reconcile(plan, client)
