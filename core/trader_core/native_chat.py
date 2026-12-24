"""Codex-managed ChatGPT sessions for the local desktop app."""
import asyncio
import base64
import binascii
from urllib.parse import urlsplit

from .bybit import require
from .chatgpt import open_browser
from .copilot import app_server, connected_server
from .usage import PlanUsage


async def read_models(server):
    rows = []
    cursor = None
    for _ in range(10):
        params = {"limit": 100}
        if cursor:
            params["cursor"] = cursor
        page = await server.rpc("model/list", params, 2)
        rows.extend(item for item in page["data"] if not item.get("hidden"))
        cursor = page.get("nextCursor")
        if not cursor:
            break
    return rows


def model_entitlements(rows):
    by_id = {}
    for item in rows:
        efforts = list(dict.fromkeys(
            entry["reasoningEffort"] for entry in item.get("supportedReasoningEfforts", [])
            if isinstance(entry.get("reasoningEffort"), str) and entry["reasoningEffort"]
        ))
        meta = {"efforts": efforts, "defaultEffort": item.get("defaultReasoningEffort")}
        for key in ("id", "model"):
            if item.get(key):
                by_id[item[key]] = meta
    return by_id


async def catalog(chat, login=False):
    async with chat.account_lock:
        if login:
            require(not chat.native, "Сначала выйдите из сессии Codex.")
        if not chat.native:
            await chat.catalog(login=login)
        try:
            async with asyncio.timeout(14):
                async with connected_server(chat) as (server, _):
                    rows = await read_models(server)
                    if chat.native:
                        chat.models = [{"id": item["model"], "name": item["displayName"]} for item in rows]
                    meta = model_entitlements(rows)
                    for item in chat.models:
                        item.update(meta.get(item["id"], {}))
        except (ValueError, KeyError, OSError, TimeoutError, RuntimeError):
            if chat.native:
                raise
        chat.restore_model()


async def sign_in(chat):
    async with chat.account_lock:
        pending_usage = PlanUsage()
        chat.native_home.mkdir(mode=0o700, exist_ok=True)
        async with asyncio.timeout(118), chat.native_lock:
            async with app_server(None, pending_usage, native_home=chat.native_home) as (server, _):
                login = await server.rpc("account/login/start", {"type": "chatgpt"}, 2)
                url = urlsplit(login["authUrl"])
                require(url.scheme == "https" and url.netloc in {"auth.openai.com", "chatgpt.com"},
                        "Не удалось открыть вход в ChatGPT.")
                open_browser(login["authUrl"])
                while True:
                    event = await server.receive()
                    params = event.get("params", {})
                    if event.get("method") != "account/login/completed" or params.get("loginId") != login["loginId"]:
                        continue
                    require(params.get("success"), "Вход в ChatGPT отменён или завершился ошибкой.")
                    break
                chat.activate_native(pending_usage)
    await catalog(chat)


async def sign_out(chat):
    async with chat.account_lock:
        if not chat.native:
            await chat.logout()
            return
        async with asyncio.timeout(12):
            async with connected_server(chat) as (server, _):
                await server.rpc("account/logout", {}, 2)
        chat.clear_native()


async def transcribe(chat, data):
    require(chat.native, "Для диктовки войдите в ChatGPT через Codex.")
    encoded = data.get("audio")
    require(isinstance(encoded, str) and 0 < len(encoded) < 5_200_000, "Запись диктовки слишком большая.")
    try:
        audio = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("Получена некорректная запись диктовки.") from None
    require(len(audio) > 44 and audio[:4] == b"RIFF" and audio[8:12] == b"WAVE",
            "Получена некорректная запись диктовки.")
    async with chat.account_lock:
        require(chat.native, "Для диктовки войдите в ChatGPT через Codex.")
        async with asyncio.timeout(12):
            async with connected_server(chat) as (server, _):
                await server.rpc("account/read", {"refreshToken": True}, 2)
                auth = await server.rpc("getAuthStatus", {"includeToken": True, "refreshToken": False}, 3)
        token = auth.get("authToken")
        require(auth.get("authMethod") in ("chatgpt", "chatgptAuthTokens") and isinstance(token, str) and token and not any(c.isspace() for c in token),
                "Для диктовки войдите в ChatGPT через Codex.")
        result = await chat.http.post("https://chatgpt.com/backend-api/transcribe",
                                      headers={"Authorization": "Bearer " + token},
                                      files={"file": ("dictation.wav", audio, "audio/wav")}, timeout=45)
    if result.status_code in (401, 403, 404):
        raise ValueError("Диктовка недоступна для этой сессии ChatGPT.")
    if result.status_code == 429:
        raise ValueError("ChatGPT временно ограничил диктовку.")
    require(result.is_success, "Не удалось расшифровать диктовку.")
    transcript = result.json().get("text")
    require(isinstance(transcript, str) and transcript.strip(), "В записи не распознана речь.")
    return transcript.strip()[:8000]
