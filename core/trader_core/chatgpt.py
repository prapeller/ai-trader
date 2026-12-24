import asyncio
import base64
import hashlib
import os
import secrets
import subprocess
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import jwt

from .bybit import require
from .storage import vault
from .usage import PlanUsage

ISSUER = "https://auth.openai.com"
RESOURCE = "https://api.openai.com/v1"
SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
NAME = "AI Trader"


def open_browser(url):
    if os.name == "nt":
        os.startfile(url)
    else:
        env = os.environ.copy()
        env["LD_LIBRARY_PATH"] = env.get("LD_LIBRARY_PATH_ORIG", "")
        subprocess.Popen(["/usr/bin/xdg-open", url], env=env, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def authorize(host, previous):
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    done = asyncio.get_running_loop().create_future()

    async def callback(reader, writer):
        try:
            async with asyncio.timeout(5):
                header = (await reader.readuntil(b"\r\n\r\n")).decode("ascii")
                method, path, _ = header.splitlines()[0].split()
                url = urlsplit(path)
                query = parse_qs(url.query, max_num_fields=20)
                if (method == "GET" and url.path == "/auth/callback" and
                        query.get("state") == [state] and not done.done()):
                    done.set_result({k: v[0] for k, v in query.items() if len(v) == 1})
                    writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\n"
                                 b"Connection: close\r\n\r\nReturn to AI Trader to check your sign-in.")
                else:
                    writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                await writer.drain()
        except (ValueError, OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            writer.close()

    async with await asyncio.start_server(callback, "127.0.0.1", 0) as listener:
        redirect = f"http://127.0.0.1:{listener.sockets[0].getsockname()[1]}/auth/callback"
        request = dict(client_id=previous or "dynamic_agent_client", ext_agent_host_id=host,
                       response_type="code", scope=SCOPE, redirect_uri=redirect, resource=RESOURCE,
                       state=state, nonce=nonce, code_challenge_method="S256", code_challenge=challenge)
        if not previous:
            request["agent_name_hint"] = NAME
        open_browser(ISSUER + "/api/accounts/authorize?" + urlencode(request))
        query = await asyncio.wait_for(done, 120)
    require("error" not in query and query.get("code"), "Вход в ChatGPT отменён.")
    client_id = query.get("client_id", previous)
    require(client_id and client_id != "dynamic_agent_client" and (not previous or previous == client_id),
            "ChatGPT не подтвердил регистрацию этого клиента.")
    return dict(client_id=client_id, redirect_uri=redirect, grant_type="authorization_code",
                code=query["code"], code_verifier=verifier), nonce


class ChatGPT:
    def __init__(self, store, http):
        self.store = store
        self.http = http
        self.lock = asyncio.Lock()
        self.account_lock = asyncio.Lock()
        self.native_lock = asyncio.Lock()
        self.models = []
        self.selected = ""
        self.usage = PlanUsage()
        self.native = store.get("chatgpt_mode") == "native"
        self.native_home = store.root / "codex-session"

    @property
    def signed(self):
        return self.native or bool(self.store.get("chatgpt"))

    def activate_native(self, usage):
        self.store.put("chatgpt_mode", "native")
        self.native = True
        self.models = []
        self.selected = ""
        self.usage = usage

    def clear_native(self):
        self.store.put("chatgpt_mode", None)
        self.native = False
        self.models = []
        self.selected = ""
        self.usage = PlanUsage()

    def selected_effort(self):
        preferences = self.store.get("chatgpt_efforts") or {}
        saved = preferences.get(self.selected)
        return saved if saved in self.supported_efforts(self.selected) else None

    def supported_efforts(self, model):
        return next((item.get("efforts", []) for item in self.models if item["id"] == model), [])

    def select_effort(self, model, effort):
        require(model == self.selected and (effort is None or effort in self.supported_efforts(model)),
                "Этот уровень reasoning недоступен для выбранной модели.")
        preferences = self.store.get("chatgpt_efforts") or {}
        preferences[model] = effort
        self.store.put("chatgpt_efforts", preferences)

    def restore_model(self):
        saved = self.store.get("chatgpt_model")
        self.selected = ""
        require(self.models, "Нет доступных моделей ChatGPT.")
        if not saved:
            self.select_model(self.models[0]["id"])
        elif any(item["id"] == saved for item in self.models):
            self.selected = saved

    def select_model(self, model):
        require(isinstance(model, str) and any(m["id"] == model for m in self.models),
                "Выберите доступную модель в настройках.")
        self.store.put("chatgpt_model", model)
        self.selected = model

    async def exchange(self, params, nonce=None, old=None):
        response = await self.http.post(ISSUER + "/api/accounts/oauth/token",
                                        data=params | {"resource": RESOURCE})
        require(response.is_success, "ChatGPT не выдал токен. Выполните вход заново.")
        token = response.json()
        client_id = params["client_id"]
        if nonce:
            try:
                jwks = await self.http.get(ISSUER + "/.well-known/jwks.json")
                header = jwt.get_unverified_header(token["id_token"])
                key = next(k for k in jwks.json()["keys"] if k["kid"] == header["kid"] and k["kty"] == "RSA")
                claims = jwt.decode(token["id_token"], jwt.PyJWK.from_dict(key).key, algorithms=["RS256"],
                                    issuer=ISSUER, audience=client_id, options={"require": ["exp", "sub", "nonce"]})
                require(claims["nonce"] == nonce and (not old or old["sub"] == claims["sub"]), "Аккаунт изменился.")
            except (jwt.PyJWTError, KeyError, StopIteration, ValueError):
                raise ValueError("Не удалось подтвердить личность ChatGPT.") from None
            record = {"client_id": client_id, "sub": claims["sub"], "id_token": token["id_token"]}
        else:
            record = old.copy()
        record.update(access_token=token.get("access_token"), expires=time.time() + int(token.get("expires_in", 0)),
                      scope=token.get("scope", "" if nonce else old["scope"]),
                      refresh_token=token.get("refresh_token") or record.get("refresh_token"))
        await asyncio.to_thread(vault, self.store, "chatgpt", record)
        if nonce:
            self.models = []
            self.selected = ""
            self.usage = PlanUsage()
        self.store.put("chatgpt", True)
        return record

    async def token(self, login=False):
        async with self.lock:
            old = await asyncio.to_thread(vault, self.store, "chatgpt")
            if login:
                params, nonce = await authorize(self.store.host, old and old["client_id"])
                old = await self.exchange(params, nonce, old)
            require(old, "Подключите ChatGPT в настройках.")
            require("chatgpt.tokens.use.direct" in old["scope"].split(),
                    "Вход выполнен, но использование подписки не разрешено.")
            if old["expires"] < time.time() + 120:
                require(old.get("refresh_token"), "Требуется повторный вход в ChatGPT.")
                old = await self.exchange(dict(grant_type="refresh_token", client_id=old["client_id"],
                                               refresh_token=old["refresh_token"]), old=old)
            require("chatgpt.tokens.use.direct" in old["scope"].split() and old.get("access_token"),
                    "Доступ к подписке ChatGPT не подтверждён.")
            return old["access_token"]

    async def catalog(self, login=False):
        token = await self.token(login)
        usage = self.usage
        result = await self.http.get(RESOURCE + "/models", headers={"Authorization": "Bearer " + token})
        require(result.is_success, f"ChatGPT не вернул каталог моделей (HTTP {result.status_code}).")
        if usage is not self.usage:
            return
        usage.observe_headers(result.headers)
        self.models = [{"id": item["slug"], "name": item.get("display_name") or item["slug"]}
                       for item in result.json()["models"] if item.get("visibility") == "list" and item.get("slug")]
        self.restore_model()

    async def logout(self):
        async with self.lock:
            await asyncio.to_thread(vault, self.store, "chatgpt", None)
            self.store.put("chatgpt", False)
            self.store.put("chatgpt_model", None)
            self.models = []
            self.selected = ""
            self.usage = PlanUsage()
