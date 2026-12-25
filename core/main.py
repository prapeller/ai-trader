import asyncio
import json
import os
import secrets
import socket
import sqlite3
import sys
import threading
import time
from typing import Literal

import httpx
import uvicorn
from fastapi import FastAPI, Request, Response
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from trader_core import native_chat
from trader_core.bybit import CANDLE_PAGE_SIZE, require
from trader_core.chart_drawings import ChartDrawings
from trader_core.chatgpt import ChatGPT, open_browser
from trader_core.conversations import ChatId, Conversations, Workspace, serialize
from trader_core.copilot import analyze, refresh_limits
from trader_core.diagnostics import Diagnostics, ServiceFault, TRACKED, now_ms
from trader_core.pilot import Autopilot, Control
from trader_core.pilot_context import Policy
from trader_core.risk import Environment, Rules, Symbol
from trader_core.storage import Store
from trader_core.trader import Trader


Interval = Literal["1", "3", "5", "15", "30", "60", "240", "D"]


class Chart(BaseModel):
    symbol: Symbol
    interval: Interval


class CandlePage(Chart):
    before: int = Field(strict=True, gt=0, le=253402300799)


class OpenChat(Chart):
    env: Environment
    chatId: ChatId | None = None
    fresh: bool = False


class FinishChat(Workspace):
    mode: Literal["archive", "delete"]
    cancelSessionId: str | None = Field(default=None, pattern=r"^[a-f0-9]{24}$")


class ChatPage(Workspace):
    before: int | None = Field(default=None, gt=0)


class ChatRequest(Workspace):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")
    interval: Interval
    contextMinutes: int = Field(default=60, gt=0, strict=True)
    text: str = Field(min_length=1, max_length=8000)
    model: str = Field(min_length=1, max_length=200)
    language: Literal["ru", "en"] = "ru"
    image: str = Field(default="", max_length=8_000_000)
    imageInterval: Interval | None = None


class ChatChoice(Workspace):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")


class ChatPin(ChatChoice):
    pinned: bool


class DrawingChoice(ChatChoice):
    index: int = Field(ge=0, lt=16)
    accepted: bool


class DiagnosticRange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    start: int = Field(ge=0)
    end: int = Field(ge=0)


class Connection(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    env: Environment
    key: str = Field(pattern=r"^[!-~]{8,256}$")
    secret: str = Field(pattern=r"^[!-~]{8,512}$")


class Application:
    def __init__(self, store, http):
        self.store = store
        self.trader = Trader(store, http)
        self.chat = ChatGPT(store, http)
        self.instruments = {}
        self.ai_lock = asyncio.Lock()
        self.conversations = Conversations(store)
        self.drawings = ChartDrawings(store)
        self.diagnostics = Diagnostics(store.root)
        self.trader.pilot = Autopilot(self)

    async def command(self, action, data):
        store, trader, chat = self.store, self.trader, self.chat
        if action == "diagnosticReport":
            period = DiagnosticRange.model_validate(data)
            mode = "native" if chat.native else "oauth" if chat.signed else "signed-out"
            return self.diagnostics.report(period.start, period.end, mode)
        if action == "pilotControl":
            return await trader.pilot.control(Control.model_validate(data))
        if action == "state":
            sessions = store.active_sessions()
            for session in sessions:
                session["plan"].pop("brief", None)
            return {"sessions": sessions, "events": store.events(),
                    "accounts": {env: store.get(env) for env in ("Demo", "Live")},
                    "signed": chat.signed, "nativeChat": chat.native, "models": chat.models,
                    "model": chat.selected, "effort": chat.selected_effort(), "limits": chat.usage.windows()}
        if action == "catalog":
            self.instruments = await trader.public.catalog()
            return {k: v["priceFilter"]["tickSize"] for k, v in self.instruments.items()}
        if action == "openInterest":
            chart = Chart.model_validate(data)
            return await trader.public.open_interest(chart.symbol, chart.interval)
        if action == "candleHistory":
            page = CandlePage.model_validate(data)
            return await trader.public.candles(page.symbol, page.interval, CANDLE_PAGE_SIZE, before=page.before)
        if action in ("drawings", "save"):
            symbol = TypeAdapter(Symbol).validate_python(data.get("symbol"))
            if action == "save":
                self.drawings.save(symbol, data["drawings"])
                return
            return self.drawings.load(symbol)
        if action == "market":
            chart = Chart.model_validate(data)
            candles, ticker = await asyncio.gather(
                trader.public.candles(chart.symbol, chart.interval, CANDLE_PAGE_SIZE if data.get("history") else 4),
                trader.public.ticker(chart.symbol))
            require(candles, "Для контракта нет свечей.")
            return {"candles": candles, "ticker": ticker}
        if action == "openChat":
            return self.conversations.open(OpenChat.model_validate(data))
        if action == "listChats":
            return self.conversations.history(TypeAdapter(Environment).validate_python(data.get("env")))
        if action == "chatHistory":
            page = ChatPage.model_validate(data)
            return self.conversations.page(page, page.before)
        if action == "chatPin":
            pin = ChatPin.model_validate(data)
            return self.conversations.pin(pin, pin.id, pin.pinned)
        if action == "resolveDrawing":
            choice = DrawingChoice.model_validate(data)
            return self.drawings.resolve(self.conversations, choice, choice.id, choice.index, choice.accepted)
        if action == "analyze":
            return await self.analyze_chat(ChatRequest.model_validate(data))
        if action in {"login", "logout", "loginNative", "selectModel", "selectEffort"}:
            require(not any("pilot" in s["plan"] for s in store.active_sessions()), "Остановите AI Autopilot.")
        if action in {"login", "models"}:
            return await native_chat.catalog(chat, login=action == "login")
        if action == "loginNative":
            return await native_chat.sign_in(chat)
        if action == "transcribe":
            return await native_chat.transcribe(chat, data)
        if action == "selectEffort":
            return chat.select_effort(data.get("model"), data.get("effort"))
        if action == "selectModel":
            return chat.select_model(data.get("model"))
        if action == "refreshLimits":
            if chat.signed:
                return await refresh_limits(chat, force=data.get("force") is True)
            return
        if action == "openUsage":
            return open_browser("https://chatgpt.com/settings/usage")
        if action == "logout":
            await native_chat.sign_out(chat)
            if chat.signed:
                await native_chat.catalog(chat)
            return
        if action == "account":
            return await (await trader.client(TypeAdapter(Environment).validate_python(data["env"]))).account()
        if action in {"stop", "reconcile", "finishChat"}:
            if action == "finishChat":
                request = FinishChat.model_validate(data)
                self.conversations.check_idle(request)
                session_id = request.cancelSessionId
            else:
                request = Workspace.model_validate(data)
                self.conversations.check(request)
                session_id = data["id"]
            if session_id is not None:
                session = store.active(session_id)
                require(session and session["chat_id"] == request.chatId
                        and session["environment"] == request.env and session["symbol"] == request.symbol,
                        "Сессия уже завершена.")
                await trader.halt(session_id, action != "reconcile")
            if action != "finishChat":
                return
            # Serialize closing the chat with new confirmations. Recheck after
            # the exchange call, since an accepted cancel is not a final state.
            async with trader.lock:
                self.conversations.finish(request, request.mode == "delete")
                trader.pending.pop(request.chatId, None)
            return
        async with trader.lock:
            if action == "connect":
                return await trader.connect(**Connection.model_validate(data).model_dump())
            if action == "disconnect":
                return await trader.connect(TypeAdapter(Environment).validate_python(data["env"]), None, None)
            if action == "preview":
                workspace = Workspace.model_validate(data)
                self.conversations.check(workspace)
                policy = Policy.model_validate(data["pilot"]) if "pilot" in data else None
                rules = Rules.model_validate({k: v for k, v in data.items() if k not in ("chatId", "pilot")})
                plan = await trader.preview(rules, workspace.chatId, policy)
                return {k: v for k, v in plan.items() if k != "brief"}
            if action == "confirm":
                workspace = Workspace.model_validate(data)
                self.conversations.check(workspace)
                return await trader.confirm(workspace.chatId, data["id"], data["confirmation"])
        raise ValueError("Команда не поддерживается.")


    async def analyze_chat(self, request: ChatRequest):
        turns = self.conversations
        existing = turns.get(request, request.id)
        if existing:
            require(existing["prompt"] == request.text and existing["interval"] == request.interval,
                    "Сообщение Copilot не найдено.")
            return serialize(existing)
        require(not self.ai_lock.locked(), "Уже выполняется запрос к Copilot.")
        require(request.symbol in self.instruments and request.text.strip(),
                "Проверьте контракт и длину описания.")
        async with self.ai_lock:
            history = turns.context(request)
            turns.begin(request, request.id, request.interval, request.text, bool(request.image))
            try:
                # Leave room for the 135 s model call within the desktop IPC timeout.
                async with asyncio.timeout(20):
                    candles = await self.trader.public.context_candles(
                        request.symbol, request.interval, request.contextMinutes)
                context = {
                    "symbol": request.symbol,
                    "interval": request.interval,
                    "text": request.text,
                    "drawings": self.drawings.load(request.symbol),
                    "tick": self.instruments[request.symbol]["priceFilter"]["tickSize"],
                    "context_minutes": request.contextMinutes,
                    "candles": candles,
                    "columns": "unixTime,open,high,low,close,volume",
                    "image_interval": request.imageInterval if request.image else None,
                    "conversation": history,
                }
                answer = await analyze(self.chat, request.model, context, request.image, request.language)
                return turns.complete(request, request.id, answer)
            except asyncio.CancelledError:
                turns.fail(request.id, "interrupted")
                raise
            except Exception:
                turns.fail(request.id, "failed")
                raise


async def serve(auth, store):
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    async with httpx.AsyncClient(timeout=8, trust_env=False, follow_redirects=False) as http:
        app = Application(store, http)

        @api.post("/command")
        async def command(request: Request):
            if (not secrets.compare_digest(request.headers.get("authorization", "").encode(), auth)
                    or request.headers.get("origin") or int(request.headers.get("content-length", "0")) > 10000000):
                return Response(status_code=403)
            started = time.monotonic_ns()
            action = "invalid"
            diagnostics = app.diagnostics

            def failed(outcome, error, message):
                reference = diagnostics.record(
                    action, outcome, (time.monotonic_ns() - started) // 1_000_000, error
                )
                return {"ok": False, "error": message, "reference": reference}

            try:
                payload = await request.json()
                name = payload["action"]
                require(isinstance(name, str) and name in TRACKED, "Команда не поддерживается.")
                action = name
                result = await app.command(action, payload["data"])
                if action == "state":
                    diagnostics.prune(now_ms())
                elif action not in {"market", "candleHistory", "openInterest", "drawings", "diagnosticReport",
                                    "chatHistory", "listChats", "openChat"}:
                    outcome = "unavailable" if result is False else "ok"
                    diagnostics.record(action, outcome, (time.monotonic_ns() - started) // 1_000_000)
                return {"ok": True, "value": result}
            except ValidationError as error:
                name = error.errors(include_input=False)[0]["loc"]
                message = "Проверьте обязательные поля и диапазоны (" + ".".join(map(str, name)) + ")."
                return failed("invalid_input", error, message)
            except sqlite3.Error as error:
                message = ("Не удалось прочитать или сохранить историю чата на этом устройстве."
                           if action in {"analyze", "openChat", "listChats", "chatHistory", "chatPin"}
                           else "Ошибка локальной базы данных. Проверьте состояние операции перед повтором.")
                return failed("database_error", error, message)
            except (TimeoutError, httpx.HTTPError) as error:
                return failed("connection_error", error, "Превышено время ожидания или нет связи с сервисом.")
            except Exception as error:
                if type(error) is ValueError or isinstance(error, ServiceFault):
                    return failed("rejected", error, str(error))
                return failed("error", error, "Ошибка операции. Сверьте состояние подключения.")

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            server = uvicorn.Server(uvicorn.Config(api, access_log=False, log_config=None, log_level="critical",
                                                    ws="none", server_header=False, timeout_graceful_shutdown=6))
            task = asyncio.create_task(server.serve(sockets=[sock]))
            while not server.started:
                if task.done():
                    await task
                    return
                await asyncio.sleep(0.01)
            print(json.dumps({"port": sock.getsockname()[1]}), flush=True)

            def parent():
                sys.stdin.buffer.read()
                server.should_exit = True

            threading.Thread(target=parent, daemon=True).start()
            watch = asyncio.create_task(app.trader.monitor())
            done, _ = await asyncio.wait([watch, task], return_when=asyncio.FIRST_COMPLETED)
            if watch in done:
                app.diagnostics.record("positionMonitor", "error", error=watch.exception())
                server.should_exit = True
                await task
            watch.cancel()
            await asyncio.gather(watch, return_exceptions=True)
            jobs = list(app.trader.pilot.jobs.values())
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)


if __name__ == "__main__":
    os.umask(0o077)
    secret = sys.stdin.buffer.readline().strip()
    if len(secret) == 64:
        try:
            database = Store()
        except Exception as exc:
            detail = str(exc) if type(exc) is ValueError else "Не удалось открыть хранилище. Проверьте права и свободное место."
            print(json.dumps({"error": detail}), flush=True)
        else:
            asyncio.run(serve(b"Bearer " + secret, database))
