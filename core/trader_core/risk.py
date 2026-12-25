import time
import uuid
from decimal import Decimal as D
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from .bybit import require, string

Symbol = Annotated[str, Field(pattern=r"^[\w.-]{2,40}USDT$|^[\w]USDT$")]
Money = Annotated[D, Field(gt=0, max_digits=24, decimal_places=14)]
Percent = Annotated[Money, Field(le=100)]
Environment = Literal["Demo", "Live"]


class Rules(BaseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: Symbol
    env: Environment
    side: Literal["Buy", "Sell"]
    prices: list[Money] = Field(min_length=1, max_length=8)
    factor: Money = Field(le=5)
    stop: Money
    target: Money | None
    trigger: Literal["MarkPrice", "LastPrice"]
    capital: Money
    risk: Percent
    lossLimit: Money
    maxVolume: Money
    maxLeverage: Money = Field(le=100)
    fee: Percent | None
    slip: Percent
    funding: D = Field(ge=0, le=100, decimal_places=8)
    minutes: int = Field(ge=1, le=1440)
    emergency: Literal["cancel", "manual"]
    end: Literal["cancel", "manual"]
    signal: Literal["now", "gte", "lte"]
    level: Money | None


def calculate(rules: Rules, instrument, ticker, rate, connected, *, groups=1):
    buy = rules.side == "Buy"
    direction = 1 if buy else -1
    tick = D(instrument["priceFilter"]["tickSize"])
    lots = instrument["lotSizeFilter"]
    step = D(lots["qtyStep"])
    minimum = D(lots["minOrderQty"])
    maximum = D(lots["maxOrderQty"])
    min_cost = D(lots["minNotionalValue"])
    prices = rules.prices
    require(rules.signal == "now" or rules.level, "Укажите уровень сигнала.")
    require(len(prices) == 1 or rules.factor > 1, "Для лестницы нужен множитель больше 1.")
    bounds = instrument["priceFilter"]
    for price in [*prices, rules.stop, rules.target, rules.level]:
        if price is not None:
            require(D(bounds["minPrice"]) <= price <= D(bounds["maxPrice"]) and price % tick == 0,
                    f"Цена {price} вне диапазона или не кратна шагу {tick}.")
    require(all((a - b) * direction > 0 for a, b in zip(prices, prices[1:] + [rules.stop])),
            "Long требует убывания цен до стопа, Short — возрастания.")
    trigger = D(ticker["markPrice" if rules.trigger == "MarkPrice" else "lastPrice"])
    require((trigger - rules.stop) * direction > 0, "Рынок уже пересёк стоп.")
    if rules.target:
        require(all((rules.target - p) * direction > 0 for p in (trigger, prices[0])),
                "Тейк должен быть за рынком и всей лестницей со стороны прибыли.")
    if rules.signal == "now":
        quote = D(ticker["ask1Price" if buy else "bid1Price"])
        require(quote > 0 and (quote - prices[0]) * direction > 0, "Первая цена пересекает стакан. Нужен PostOnly.")
    session_budget = min(rules.capital * rules.risk / 100, rules.lossLimit)
    budget = session_budget / groups
    weights = [rules.factor ** index for index in range(len(prices))]
    notionals = [w * p for p, w in zip(prices, weights)]
    costs = [abs(p - rules.stop) + (p + rules.stop) * rate / 100
             + rules.stop * rules.slip / 100 + p * rules.funding / 100 for p in prices]
    unit = min(budget / sum(w * c for w, c in zip(weights, costs)),
               min(rules.maxVolume, rules.capital) / sum(notionals),
               maximum / weights[-1])
    quantities = [(unit * w // step) * step for w in weights]
    require(all(minimum <= q <= maximum and p * q >= min_cost for p, q in zip(prices, quantities)),
            f"Ступень меньше минимума Bybit. Минимум {minimum} монет и {min_cost} USDT.")
    require(all(a < b for a, b in zip(quantities, quantities[1:])),
            f"После округления количества не возрастают. Шаг {step}.")
    loss = sum(q * c for c, q in zip(costs, quantities))
    volume = sum(p * q for p, q in zip(prices, quantities))
    require(loss <= budget and volume <= min(rules.capital, rules.maxVolume), "Превышен лимит.")
    group = uuid.uuid4().hex[:24]
    return {
        **rules.model_dump(mode="json"), "id": group, "validUntil": int(time.time()) + 90,
        "connected": connected, "rate": string(rate), "budget": string(budget),
        "sessionBudget": string(session_budget),
        "loss": string(loss), "average": string(volume / sum(quantities)), "volume": string(volume),
        "orders": [{"link": f"at-{group}-{i}", "price": string(p), "qty": string(q), "state": "draft"}
                   for i, (p, q) in enumerate(zip(prices, quantities))],
        "stop": string(rules.stop), "target": string(rules.target) if rules.target else None,
    }
