from __future__ import annotations

import hmac
import secrets

LOOPBACK = "127.0.0.1"
TOKEN_ENV_NAMES = ("HIVEMIND_SERVER_TOKEN", "HIVEMIND_TOKEN")
APP_ORIGINS = (
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
)
DEV_ORIGINS = (
    "http://localhost:1420",
    "http://127.0.0.1:1420",
)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_ok(expected: str, given: str | None) -> bool:
    if not expected or not given:
        return False
    return hmac.compare_digest(expected.encode("utf-8"), given.encode("utf-8"))


def bearer(header: str | None) -> str | None:
    if not header:
        return None
    scheme, _, value = header.partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        return None
    return value.strip()


def allowed_origins(dev: bool) -> list[str]:
    return [*APP_ORIGINS, *(DEV_ORIGINS if dev else ())]


def host_ok(host: str | None, port: int | None, extra: tuple[str, ...] = ()) -> bool:
    if not host:
        return False
    if host in extra:
        return True
    if port is None:
        name = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
        return name in (LOOPBACK, "localhost")
    return host in (f"{LOOPBACK}:{port}", f"localhost:{port}")


def origin_ok(origin: str | None, dev: bool) -> bool:
    if origin is None:
        return True
    return origin in allowed_origins(dev)
