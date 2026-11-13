from __future__ import annotations

import json
import time
from pathlib import Path

CACHE_S = 300
MODELS = ("haiku", "sonnet", "opus")
CHEAPER = {"opus": "sonnet", "sonnet": "haiku"}


def _policy(root: Path) -> dict:
    try:
        data = json.loads((root / ".hivemind" / "policy.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def limits(root: Path) -> dict[str, int]:
    raw = _policy(root).get("model_caps") or {}
    out = {}
    for k, v in raw.items() if isinstance(raw, dict) else []:
        try:
            if k in MODELS and int(v) > 0:
                out[k] = int(v)
        except (TypeError, ValueError):
            continue
    return out


def used_today(root: Path, fresh: bool = False) -> dict[str, int]:
    cache = root / ".hivemind" / "usage-today.json"
    today = time.strftime("%Y-%m-%d", time.gmtime())
    if not fresh:
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("date") == today and time.time() - float(data.get("at", 0)) < CACHE_S:
                return {k: int(v) for k, v in data.get("by_model", {}).items()}
        except Exception:
            pass
    from hivemind.transcripts import today_by_model

    by_model = today_by_model(root)
    from hivemind import atomicio

    try:
        atomicio.write_json(cache, {"date": today, "at": time.time(), "by_model": by_model}, indent=None)
    except OSError:
        pass
    return by_model


def over(root: Path) -> dict[str, tuple[int, int]]:
    caps = limits(root)
    if not caps:
        return {}
    used = used_today(root)
    return {m: (used.get(m, 0), cap) for m, cap in caps.items() if used.get(m, 0) >= cap}


def note(root: Path) -> str:
    hit = over(root)
    if not hit:
        return ""
    parts = [f"{m.capitalize()} ({u:,} of {c:,} tokens)" for m, (u, c) in sorted(hit.items())]
    return (" Today's cap is reached for " + ", ".join(parts) + ". Do not use those models until the user raises the cap; "
            "use a cheaper one, or ask the user first.")
