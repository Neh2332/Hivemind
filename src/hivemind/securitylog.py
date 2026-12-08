from __future__ import annotations

import hashlib
import json
import re
import time
from pathlib import Path

from hivemind import atomicio, filelock

RESOLVED_NAME = "security-resolved.json"
STATUSES = ("dismissed", "quarantined")
ID_RE = re.compile(r"^[0-9A-Za-z]{0,20}-[0-9a-f]{16}$")


def entry_id(raw_line: str, ts: str) -> str:
    stamp = re.sub(r"[^0-9A-Za-z]", "", str(ts or ""))[:20]
    return stamp + "-" + hashlib.sha256(str(raw_line).strip().encode("utf-8")).hexdigest()[:16]


def load_resolved(hm: Path) -> dict[str, dict]:
    try:
        data = json.loads((Path(hm) / RESOLVED_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("v") != 1 or not isinstance(data.get("resolved"), dict):
        return {}
    return {
        k: v for k, v in data["resolved"].items()
        if isinstance(k, str) and ID_RE.match(k) and isinstance(v, dict) and v.get("status") in STATUSES
    }


def _entries(hm: Path) -> list[dict]:
    try:
        text = (Path(hm) / "security.jsonl").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    out: list[dict] = []
    for line in text.split("\n"):
        if not line.strip():
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if not isinstance(e, dict):
            continue
        e["id"] = entry_id(line, e.get("ts"))
        out.append(e)
    return out


def load(hm: Path) -> list[dict]:
    entries = _entries(hm)
    resolved = load_resolved(hm)
    for e in entries:
        got = resolved.get(e["id"])
        if got:
            e["status"] = got["status"]
            if got.get("cleared") is True:
                e["cleared"] = True
    return entries


def resolve(hm: Path, ids: list[str], status: str, *, source: str = "", timeout: float = filelock.USER_WAIT_S) -> None:
    if status not in STATUSES:
        raise ValueError(f"bad status: {status}")
    ids = list(ids)
    for i in ids:
        if not isinstance(i, str) or not ID_RE.match(i):
            raise ValueError(f"bad security id: {i}")
    hm = Path(hm)
    with filelock.workspace_lock(hm.parent, "security", timeout):
        present = {e["id"] for e in _entries(hm)}
        resolved = {k: v for k, v in load_resolved(hm).items() if k in present}
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        for i in ids:
            resolved[i] = {"status": status, "ts": stamp, "source": source}
        atomicio.write_json(hm / RESOLVED_NAME, {"v": 1, "resolved": resolved})


def clear(hm: Path, *, timeout: float = filelock.USER_WAIT_S) -> int:
    hm = Path(hm)
    with filelock.workspace_lock(hm.parent, "security", timeout):
        present = {e["id"] for e in _entries(hm)}
        resolved = {k: v for k, v in load_resolved(hm).items() if k in present}
        fresh = [k for k, v in resolved.items() if v.get("cleared") is not True]
        if fresh:
            for k in fresh:
                resolved[k] = {**resolved[k], "cleared": True}
            atomicio.write_json(hm / RESOLVED_NAME, {"v": 1, "resolved": resolved})
        return len(fresh)
