from __future__ import annotations

import json
import threading
from pathlib import Path

from hivemind import atomicio, filelock
from hivemind.statusline import TERM_RE
from hivemind.store.files import load_json

MAX_LINE = 256 * 1024
MAX_READ = 20 * 1024 * 1024
LOCK_WAIT_S = 3.0
_guard = threading.Lock()
_locks: dict[tuple[str, str], threading.Lock] = {}


def check_id(chat_id: str) -> str:
    if not isinstance(chat_id, str) or not TERM_RE.match(chat_id):
        raise ValueError(f"bad chat id: {chat_id!r}")
    return chat_id


def chat_dir(root: Path) -> Path:
    return Path(root) / ".hivemind" / "chat"


def items_path(root: Path, chat_id: str) -> Path:
    return chat_dir(root) / f"{check_id(chat_id)}.jsonl"


def _lock(root: Path, chat_id: str) -> threading.Lock:
    with _guard:
        return _locks.setdefault((str(Path(root).resolve()), chat_id), threading.Lock())


def _encode(item: dict) -> bytes:
    return json.dumps(item, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def fit(item: dict) -> dict:
    line = _encode(item)
    if len(line) <= MAX_LINE:
        return item
    item = {**item, "truncated": True}
    tool = item.get("tool")
    if isinstance(tool, dict):
        item["tool"] = tool = dict(tool)
    while len(line) > MAX_LINE:
        text = item.get("text")
        output = tool.get("output") if isinstance(tool, dict) else None
        if isinstance(text, str) and text and len(text) >= len(output or ""):
            item["text"] = text[: len(text) // 2]
        elif isinstance(output, str) and output:
            tool["output"] = output[: len(output) // 2]
        elif isinstance(tool, dict) and (tool.get("input") or tool.get("hunks")):
            tool["input"] = {}
            tool["hunks"] = []
        else:
            break
        line = _encode(item)
    return item


def append(root: Path, chat_id: str, item: dict) -> None:
    path = items_path(root, chat_id)
    data = _encode(fit(item)) + b"\n"
    with _lock(root, chat_id):
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "ab") as fh:
            fh.write(data)


def _read(path: Path) -> tuple[dict[str, dict], list[str], str]:
    try:
        with open(path, "rb") as fh:
            size = fh.seek(0, 2)
            # shortcut: very long chats load only the last 20 MB, upgrade with compaction if users hit it
            start = max(0, size - MAX_READ)
            fh.seek(start)
            raw = fh.read()
    except OSError:
        return {}, [], ""
    lines = raw.split(b"\n")
    if start:
        lines = lines[1:]
    items: dict[str, dict] = {}
    order: list[str] = []
    last_ts = ""
    for line in lines:
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except ValueError:
            continue
        item_id = item.get("id") if isinstance(item, dict) else None
        if not isinstance(item_id, str):
            continue
        if item_id not in items:
            order.append(item_id)
        items[item_id] = item
        ts = item.get("ts")
        if isinstance(ts, str):
            last_ts = ts
    return items, order, last_ts


def load(root: Path, chat_id: str, limit: int | None = 2000) -> tuple[dict[str, dict], list[str], str]:
    items, order, last_ts = _read(items_path(root, chat_id))
    if limit is not None and len(order) > limit:
        order = order[-limit:]
        items = {i: items[i] for i in order}
    return items, order, last_ts


def earlier(root: Path, chat_id: str, before_id: str, limit: int) -> list[dict]:
    items, order, _ = _read(items_path(root, chat_id))
    if before_id not in items:
        return []
    ids = order[: order.index(before_id)][-limit:] if limit > 0 else []
    return [items[i] for i in ids]


def replace(root: Path, chat_id: str, items) -> None:
    path = items_path(root, chat_id)
    text = "".join(_encode(fit(item)).decode("utf-8") + "\n" for item in items)
    with _lock(root, chat_id):
        atomicio.write_text(path, text)


def index_path(root: Path) -> Path:
    return chat_dir(root) / "index.json"


def index_get(root: Path) -> list[dict]:
    data = load_json(index_path(root), {})
    chats = data.get("chats")
    entries = [c for c in chats if isinstance(c, dict) and isinstance(c.get("chat_id"), str)] if isinstance(chats, list) else []
    return sorted(entries, key=lambda c: str(c.get("updated") or ""), reverse=True)


def index_put(root: Path, chat_id: str, session_id: str, title: str, created: str, updated: str, transcript_path: str = "",
              transcript_stat: list | None = None) -> None:
    entry = {"chat_id": check_id(chat_id), "session_id": session_id, "title": title, "created": created, "updated": updated,
             "transcript_path": transcript_path}
    if transcript_stat is not None:
        entry["transcript_stat"] = transcript_stat

    def change(data: dict) -> bool:
        chats = data.get("chats")
        chats = [c for c in chats if isinstance(c, dict)] if isinstance(chats, list) else []
        for i, c in enumerate(chats):
            if c.get("chat_id") == chat_id:
                chats[i] = entry
                break
        else:
            chats.append(entry)
        data["chats"] = chats
        return True

    atomicio.update_json(index_path(root), change, lock_path=filelock.workspace_lock_path(root, "chat-index"), timeout=LOCK_WAIT_S)


def first_user_text(root: Path, chat_id: str, limit: int = 300) -> str:
    try:
        with open(items_path(root, chat_id), "rb") as fh:
            for _, line in zip(range(500), fh, strict=False):
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict) and item.get("kind") == "user" and isinstance(item.get("text"), str):
                    return " ".join(item["text"].split())[:limit]
    except OSError:
        pass
    return ""


def chat_for_session(root: Path, session_id: str) -> dict | None:
    return next((c for c in index_get(root) if c.get("session_id") == session_id), None) if session_id else None
