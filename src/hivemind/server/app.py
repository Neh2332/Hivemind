from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from hivemind import __version__, gitclient
from hivemind.agent.session import ChatManager
from hivemind.server import autopilot_api, resume_api, security
from hivemind.server.accounts_api import router as accounts_router
from hivemind.server.api import router
from hivemind.server.app_api import router as app_router
from hivemind.server.chat_api import router as chat_router
from hivemind.server.claude_api import router as claude_router
from hivemind.server.dev_api import router as dev_router
from hivemind.server.gelato_api import router as gelato_router
from hivemind.server.hub import Hub
from hivemind.server.notes_api import router as notes_router
from hivemind.server.plans_api import router as plans_router
from hivemind.server.reviews_api import router as reviews_router
from hivemind.server.scm_api import router as scm_router
from hivemind.server.shells_api import router as shells_router
from hivemind.server.terms import TermManager
from hivemind.server.terms_api import router as terms_router
from hivemind.server.toolkit_api import router as toolkit_router
from hivemind.server.watch_api import router as watch_router
from hivemind.server.workspaces import StateCache

OPEN_DEV_PATHS = ("/docs", "/openapi.json")
WS_UNAUTHORIZED = 4401


def create_app(token: str, dev: bool = False, extra_hosts: tuple[str, ...] = ()) -> FastAPI:
    hub = Hub()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        loop = asyncio.get_running_loop()
        app.state.loop = loop
        app.state.chats.loop = loop
        yield
        autopilot_api.shutdown(app)
        resume_api.shutdown(app)
        await hub.close()
        await app.state.chats.close_all()
        terms = getattr(app.state, "terms", None)
        if terms is not None:
            terms.close_all()

    app = FastAPI(
        title="Hivemind",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if dev else None,
        redoc_url=None,
        openapi_url="/openapi.json" if dev else None,
    )
    app.state.token = token
    app.state.dev = dev
    app.state.port = None
    app.state.extra_hosts = extra_hosts
    app.state.states = StateCache()
    app.state.hub = hub
    app.state.terms = TermManager()
    app.state.loop = None
    app.state.chats = ChatManager(term_manager=app.state.terms)
    resume_api.install(app)

    @app.exception_handler(gitclient.Busy)
    async def busy(request: Request, exc: gitclient.Busy) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if not security.host_ok(request.headers.get("host"), app.state.port, app.state.extra_hosts):
            return JSONResponse({"detail": "Bad host."}, status_code=421)
        if request.method == "OPTIONS":
            return await call_next(request)
        if dev and request.url.path in OPEN_DEV_PATHS:
            return await call_next(request)
        if not security.token_ok(app.state.token, security.bearer(request.headers.get("authorization"))):
            return JSONResponse({"detail": "Missing or wrong token."}, status_code=401)
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=security.allowed_origins(dev),
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
        allow_headers=["authorization", "content-type"],
        max_age=600,
    )
    app.include_router(router)
    app.include_router(terms_router)
    app.include_router(chat_router)
    app.include_router(claude_router)
    app.include_router(accounts_router)
    app.include_router(dev_router)
    app.include_router(scm_router)
    app.include_router(notes_router)
    app.include_router(reviews_router)
    app.include_router(plans_router)
    app.include_router(shells_router)
    app.include_router(watch_router)
    app.include_router(app_router)
    app.include_router(autopilot_api.router)
    app.include_router(resume_api.router)
    app.include_router(toolkit_router)
    app.include_router(gelato_router)

    def ws_allowed(ws: WebSocket) -> bool:
        return (
            security.host_ok(ws.headers.get("host"), app.state.port, app.state.extra_hosts)
            and security.origin_ok(ws.headers.get("origin"), dev)
            and security.token_ok(app.state.token, ws.query_params.get("token"))
        )

    app.state.ws_allowed = ws_allowed

    @app.websocket("/api/stream")
    async def stream(ws: WebSocket) -> None:
        if not ws_allowed(ws):
            await ws.close(code=WS_UNAUTHORIZED)
            return
        await ws.accept()
        await hub.serve(ws)

    return app
