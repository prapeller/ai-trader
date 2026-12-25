import hashlib
import hmac
import json
import time
from decimal import Decimal
from urllib.parse import urlencode

import httpx

URL = {"Demo": "https://api-demo.bybit.com", "Live": "https://api.bybit.com"}
PUBLIC = URL["Live"]
CANDLE_PAGE_SIZE = 1000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def string(number):
    return format(number, "f")


class Exchange:
    def __init__(self, http: httpx.AsyncClient, env="Demo", credentials=None):
        self.http = http
        self.env = env
        self.auth = credentials

    async def call(self, endpoint, params, *, write=False):
        public = endpoint.startswith("market/")
        base = PUBLIC if public else URL[self.env]
        payload = json.dumps(params, separators=(",", ":"), ensure_ascii=False) if write else urlencode(params)
        headers = {}
        if not public:
            require(self.auth, f"Подключите ключ Bybit {self.env} в настройках.")
            key = self.auth["key"]
            timestamp = str(time.time_ns() // 1_000_000)
            signature = hmac.new(self.auth["secret"].encode(),
                                 (timestamp + key + "5000" + payload).encode(), hashlib.sha256)
            headers = {"X-BAPI-API-KEY": key, "X-BAPI-TIMESTAMP": timestamp,
                       "X-BAPI-RECV-WINDOW": "5000", "X-BAPI-SIGN": signature.hexdigest()}
        url = f"{base}/v5/{endpoint}"
        try:
            if write:
                headers["Content-Type"] = "application/json"
                response = await self.http.post(url, headers=headers, content=payload.encode())
            else:
                response = await self.http.get(url + "?" + payload, headers=headers)
            require(response.status_code == 200, f"Bybit HTTP {response.status_code}. Проверьте сеть и доступность домена.")
            result = response.json()
        except (httpx.HTTPError, json.JSONDecodeError):
            raise ValueError("Нет подтверждения от Bybit. Проверьте связь и состояние счёта.") from None
        code = result.get("retCode")
        if code != 0:
            reason = {
                10002: "Синхронизируйте системные часы.",
                10003: "Проверьте ключ, среду и домен. Поддерживается глобальный Bybit.",
                10004: "Проверьте API Secret.",
                10005: "Не хватает прав API.",
                10006: "Достигнут лимит запросов.",
                10010: "IP-адрес не разрешён для ключа.",
                110007: "Недостаточно средств.",
            }.get(code, "Запрос отклонён. Сверьте данные в Bybit.")
            raise ValueError(f"Bybit · {endpoint} · {code}. {reason}")
        if endpoint in {"market/tickers", "position/list", "order/realtime", "account/wallet-balance"}:
            require(abs(time.time() - result["time"] / 1000) < 6, "Данные устарели. Проверьте системные часы.")
        return result["result"]

    async def catalog(self, symbol=None):
        args = {"category": "linear", "status": "Trading", "limit": 1000}
        if symbol:
            args["symbol"] = symbol
        rows = {}
        while True:
            page = await self.call("market/instruments-info", args)
            for item in page["list"]:
                if (item["contractType"] == "LinearPerpetual" and item["settleCoin"] == "USDT"
                        and item["quoteCoin"] == "USDT" and item["status"] == "Trading"
                        and not item.get("isPreListing")):
                    rows[item["symbol"]] = item
            if not page.get("nextPageCursor"):
                break
            args["cursor"] = page["nextPageCursor"]
        require(rows, "Нет активных бессрочных контрактов USDT.")
        return rows

    async def candles(self, symbol, interval, limit, *, before=None):
        params = {"category": "linear", "symbol": symbol, "interval": interval, "limit": limit}
        if before is not None:
            # Chart timestamps are seconds. Exclude the first candle already on screen.
            params["end"] = before * 1000 - 1
        rows = await self.call("market/kline", params)
        return [[int(row[0]) // 1000, *row[1:6]] for row in reversed(rows["list"])]

    async def context_candles(self, symbol, interval, minutes):
        # Include the forming candle and round a partial interval up to a full bar.
        step = 1440 if interval == "D" else int(interval)
        remaining = (minutes + step - 1) // step
        pages = []
        before = None
        while remaining:
            limit = min(remaining, CANDLE_PAGE_SIZE)
            page = await self.candles(symbol, interval, limit, before=before)
            if before is not None:
                page = [row for row in page if row[0] < before]
            if not page:
                break
            if not pages:
                start = page[-1][0] - (remaining - 1) * step * 60
            pages.append(page)
            before = page[0][0]
            if before <= start or len(page) < limit:
                break
            remaining -= len(page)
        require(pages, "Для контракта нет свечей.")
        return [row for page in reversed(pages) for row in page if row[0] >= start]

    async def open_interest(self, symbol, interval):
        periods = {"5": "5min", "15": "15min", "30": "30min", "60": "1h", "240": "4h", "D": "1d"}
        require(interval in periods, "OI ≥ 5 min")
        result = await self.call("market/open-interest", {
            "category": "linear", "symbol": symbol, "intervalTime": periods[interval], "limit": 200,
        })
        return [[int(row["timestamp"]) // 1000, row["openInterest"]] for row in result["list"]]

    async def ticker(self, symbol):
        row = (await self.call("market/tickers", {"category": "linear", "symbol": symbol}))["list"][0]
        return {key: row[key] for key in ("lastPrice", "markPrice", "bid1Price", "ask1Price", "price24hPcnt")}

    async def account(self):
        if self.env == "Live":
            info = await self.call("user/query-api", {})
            rights = info["permissions"]
            require(str(info["readOnly"]) == "0" and {"Order", "Position"} <= set(rights["ContractTrade"]),
                    "Для Live нужны разрешения ContractTrade Order и Position.")
            require(not rights.get("Wallet"), "Создайте отдельный ключ без доступа к операциям кошелька.")
        wallet = (await self.call("account/wallet-balance", {"accountType": "UNIFIED", "coin": "USDT"}))["list"][0]
        coin = next((c for c in wallet["coin"] if c["coin"] == "USDT"), {})
        return {"available": wallet.get("totalAvailableBalance") or "",
                "equity": coin.get("equity") or "", "mask": "••••" + self.auth["key"][-4:]}

    async def position(self, symbol):
        args = {"category": "linear", "symbol": symbol}
        positions = (await self.call("position/list", args))["list"]
        require(len(positions) == 1 and positions[0]["positionIdx"] == 0,
                "Нужен режим One-Way. Режим позиции автоматически не меняется.")
        return positions[0]

    async def orders(self, symbol):
        result = await self.call("order/realtime", {"category": "linear", "symbol": symbol, "limit": 50})
        require(not result.get("nextPageCursor"), "Слишком много открытых ордеров для безопасной сверки.")
        return result["list"]

    async def fee(self, symbol, estimate):
        if self.env == "Demo":
            require(estimate and estimate > 0, "Укажите ненулевую оценку комиссии Demo.")
            return estimate
        rates = await self.call("account/fee-rate", {"category": "linear", "symbol": symbol})
        fee = max(Decimal(rates["list"][0][k]) for k in ("makerFeeRate", "takerFeeRate"))
        require(fee > 0, "Не удалось подтвердить ставку комиссии.")
        return fee * 100

    async def create(self, plan, order):
        args = dict(category="linear", symbol=plan["symbol"], positionIdx=0,
                    side=plan["side"], orderType="Limit", timeInForce="PostOnly",
                    orderLinkId=order["link"], price=order["price"], qty=order["qty"],
                    stopLoss=plan["stop"], tpslMode="Full", slOrderType="Market",
                    slTriggerBy=plan["trigger"])
        if plan["target"]:
            args.update(takeProfit=plan["target"], tpOrderType="Market", tpTriggerBy=plan["trigger"])
        ack = await self.call("order/create", args, write=True)
        require(ack["orderLinkId"] == order["link"], "Не совпал идентификатор заявки.")

    async def cancel(self, symbol, link):
        await self.call("order/cancel", {"category": "linear", "symbol": symbol, "orderLinkId": link}, write=True)

    async def amend_entry(self, symbol, link, price):
        ack = await self.call("order/amend", dict(category="linear", symbol=symbol,
                              orderLinkId=link, price=price), write=True)
        require(ack["orderLinkId"] == link, "Не совпал идентификатор заявки.")

    async def tighten(self, plan, price):
        await self.call("position/trading-stop", dict(category="linear", symbol=plan["symbol"],
                        positionIdx=0, stopLoss=price, slTriggerBy=plan["trigger"],
                        slOrderType="Market", tpslMode="Full"), write=True)

    async def reduce(self, plan, qty, link):
        args = dict(category="linear", symbol=plan["symbol"], positionIdx=0,
                    side="Sell" if plan["side"] == "Buy" else "Buy",
                    orderType="Market", reduceOnly=True, qty=qty, orderLinkId=link)
        ack = await self.call("order/create", args, write=True)
        require(ack["orderLinkId"] == link, "Не совпал идентификатор заявки.")
