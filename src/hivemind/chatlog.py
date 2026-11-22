from __future__ import annotations

import json
import os
import re
import zlib
from dataclasses import asdict
from pathlib import Path

from hivemind import testrunner

API_PREFIX = b'{"type":"api-request'
MAX_LINE = 8_000_000
MAX_TEXT = 100_000
MAX_INPUT = 2_000
MAX_OUTPUT = 4_000
MAX_HUNK_LINES = 2_000
MAX_HUNK_LINE_CHARS = 2_000
TYPED_SOURCES = ("typed", "queued", "suggestion_accepted")
MAX_TOOLS = 2_000
LOCAL_COMMAND_LIMIT = 500
EDIT_TOOLS = ("Edit", "MultiEdit", "Write")
SHELL_TOOLS = ("Bash", "PowerShell")
TEST_COMMAND_RE = re.compile(r"\b(pytest|vitest|jest|mocha|npm test|pnpm test|yarn test|bun test|cargo test|go test|hm-dev check)\b")
COMMAND_NAME_RE = re.compile(r"<command-name>(.*?)</command-name>", re.S)
COMMAND_ARGS_RE = re.compile(r"<command-args>(.*?)</command-args>", re.S)
COMMAND_OUTPUT_RE = re.compile(r"<local-command-(stdout|stderr)>(.*?)</local-command-\1>", re.S)
ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
BASH_RE = re.compile(r"<bash-(input|stdout|stderr)>(.*?)</bash-\1>", re.S)
BASH_PREFIXES = ("<bash-input>", "<bash-stdout>", "<bash-stderr>")
BASH_OUTPUT_LIMIT = 2_000
COMMAND_PREFIXES = ("<command-", "<local-command-")
INTERRUPT_PREFIX = "[Request interrupted by user"
LARGE_NOTICE = "Skipped one very large transcript entry."
NOTICE_LIMIT = 500
MAX_TODOS = 50
TODO_TEXT_LIMIT = 200
TODO_STATUSES = ("pending", "in_progress", "completed")
TASK_NOTICE_PREFIX = "<task-notification>"
TASK_SUMMARY_RE = re.compile(r"<summary>(.*?)</summary>", re.S)
TASK_STATUS_RE = re.compile(r"<status>(.*?)</status>", re.S)
RECAP_SUBTYPES = ("away_summary", "recap")
CHAIN_TYPES = ("user", "assistant", "system", "attachment")
REWIND_CAP = 50_000_000


def short(text: str, n: int = 160) -> str:
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    return text if len(text) <= n else text[: n - 1] + "…"


def tool_detail(tool: str, tin: dict) -> str:
    if tool in ("Bash", "PowerShell"):
        return short(tin.get("command", ""), 120)
    if tool in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
        return str(tin.get("file_path") or tin.get("notebook_path") or "")
    if tool in ("Grep", "Glob"):
        return short(f"{tin.get('pattern', '')} {tin.get('path', '') or ''}", 120)
    if tool == "WebFetch":
        return str(tin.get("url", ""))
    if tool == "WebSearch":
        return short(tin.get("query", ""), 120)
    if tool in ("Agent", "Task"):
        return short(f"{tin.get('subagent_type', '')}: {tin.get('description', '') or tin.get('prompt', '')}", 160)
    return short(json.dumps(tin)[:200], 120) if tin else ""


def _int(value) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def hunks_from(patch) -> tuple[list[dict], bool]:
    hunks: list[dict] = []
    total = 0
    if not isinstance(patch, list):
        return hunks, False
    for h in patch:
        if not isinstance(h, dict):
            continue
        raw = h.get("lines")
        lines = [str(x)[:MAX_HUNK_LINE_CHARS] for x in raw] if isinstance(raw, list) else []
        if total + len(lines) > MAX_HUNK_LINES:
            return hunks, True
        total += len(lines)
        hunks.append({
            "old_start": _int(h.get("oldStart")),
            "old_lines": _int(h.get("oldLines")),
            "new_start": _int(h.get("newStart")),
            "new_lines": _int(h.get("newLines")),
            "lines": lines,
        })
    return hunks, False


def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(b.get("text") or "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def _item(uid: str, kind: str, obj: dict, text: str, level: str | None = None, limit: int = MAX_TEXT) -> dict:
    item = {"id": uid, "kind": kind, "ts": str(obj.get("timestamp") or ""), "text": text[:limit]}
    if len(text) > limit:
        item["truncated"] = True
    if level:
        item["level"] = level
    return item


def _notice(uid: str, obj: dict, text: str, level: str = "info", limit: int = MAX_TEXT) -> dict:
    return _item(uid, "notice", obj, text, level, limit)


def _tagged(uid: str, obj: dict, text: str, tag: str) -> list[dict]:
    text = text.strip()
    if not text:
        return []
    if len(text) > NOTICE_LIMIT:
        text = text[: NOTICE_LIMIT - 1] + "…"
    item = _notice(uid, obj, text)
    item["tag"] = tag
    return [item]


def _task_notice(uid: str, obj: dict, text: str) -> list[dict]:
    found = TASK_SUMMARY_RE.search(text) or TASK_STATUS_RE.search(text)
    return _tagged(uid, obj, found.group(1) if found else "", "task")


def _todos(tin: dict) -> list[dict]:
    raw = tin.get("todos")
    out: list[dict] = []
    for entry in raw if isinstance(raw, list) else []:
        if len(out) >= MAX_TODOS:
            break
        if not isinstance(entry, dict) or entry.get("status") not in TODO_STATUSES or not isinstance(entry.get("content"), str):
            continue
        todo = {"content": entry["content"][:TODO_TEXT_LIMIT], "status": entry["status"]}
        if isinstance(entry.get("activeForm"), str):
            todo["activeForm"] = entry["activeForm"][:TODO_TEXT_LIMIT]
        out.append(todo)
    return out


def _finish_tool(item: dict, block: dict, result) -> None:
    tool = item["tool"]
    res = result if isinstance(result, dict) else {}
    text = _text_of(block.get("content"))
    is_error = bool(block.get("is_error"))
    parts = [str(res[k]) for k in ("stdout", "stderr") if res.get(k)]
    out = "\n".join(parts) or text
    if res.get("interrupted"):
        tool["status"] = "interrupted"
    elif is_error and (text.startswith("The user doesn't want to proceed") or "rejected this in Hivemind" in text):
        tool["status"] = "denied"
    elif is_error:
        tool["status"] = "error"
    else:
        tool["status"] = "done"
    tool["output"] = out[:MAX_OUTPUT]
    if tool["name"] in EDIT_TOOLS and res:
        tool["path"] = str(res.get("filePath") or "")
        tool["hunks"], cut = hunks_from(res.get("structuredPatch"))
        if cut:
            item["truncated"] = True
        tool["created"] = res.get("type") == "create"
    elif tool["name"] in SHELL_TOOLS and TEST_COMMAND_RE.search(tool["command"]):
        s = testrunner.parse(out)
        if s.counted:
            tool["test"] = {
                "framework": s.framework,
                "passed": s.passed,
                "failed": s.failed,
                "skipped": s.skipped,
                "errors": s.errors,
                "line": s.line(None),
                "failures": [asdict(f) for f in s.failures],
            }


def _tool_item(block: dict, obj: dict, tools: dict) -> dict | None:
    tid = block.get("id")
    if not isinstance(tid, str) or not tid:
        return None
    if tid in tools:
        return tools[tid]
    name = str(block.get("name") or "")
    tin = block.get("input") if isinstance(block.get("input"), dict) else {}
    item = _item(tid, "tool", obj, "")
    item["tool"] = {
        "name": name,
        "detail": tool_detail(name, tin),
        "input": json.dumps(tin, separators=(",", ":"), ensure_ascii=False)[:MAX_INPUT],
        "status": "running",
        "output": "",
        "path": "",
        "created": False,
        "hunks": [],
        "test": None,
        "command": str(tin.get("command") or "") if name in SHELL_TOOLS else "",
    }
    if name == "TodoWrite":
        item["tool"]["todos"] = _todos(tin)
    tools[tid] = item
    if len(tools) > MAX_TOOLS:
        del tools[next(iter(tools))]
    return item


def _local_command(uid: str, obj: dict, text: str) -> list[dict]:
    results = [ANSI_RE.sub("", m.group(2)).strip() for m in COMMAND_OUTPUT_RE.finditer(text)]
    if results:
        body = "\n".join(r for r in results if r)
        return [_notice(uid, obj, body, "output", MAX_OUTPUT)] if body else []
    name = COMMAND_NAME_RE.search(text)
    args = COMMAND_ARGS_RE.search(text)
    cmd = (name.group(1) if name else "").strip()
    if cmd and not cmd.startswith("/"):
        cmd = "/" + cmd
    if not cmd:
        return []
    return [_notice(uid, obj, " ".join(p for p in ("Ran", cmd, (args.group(1) if args else "").strip()) if p))]


def _bash(uid: str, obj: dict, text: str) -> list[dict]:
    parts: dict[str, list[str]] = {}
    for kind, body in BASH_RE.findall(text):
        parts.setdefault(kind, []).append(ANSI_RE.sub("", body).strip())
    cmd = "\n".join(p for p in parts.get("input", []) if p)
    if cmd:
        item = _item(uid, "user", obj, f"! {cmd}")
        item["origin"] = "other"
        return [item]
    out = "\n".join(p for p in parts.get("stdout", []) if p)
    err = "\n".join(p for p in parts.get("stderr", []) if p)
    body = "\n".join(p for p in (out, err) if p)
    if not body:
        return []
    return [_notice(uid, obj, body, "error" if err and not out else "output", BASH_OUTPUT_LIMIT)]


def _user(obj: dict, tools: dict) -> list[dict]:
    msg = obj.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    out: list[dict] = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "tool_result":
                item = tools.get(block.get("tool_use_id"))
                if item is not None:
                    _finish_tool(item, block, obj.get("toolUseResult"))
                    out.append(item)
    text = _text_of(content)
    uid = obj.get("uuid")
    if not text.strip() or not isinstance(uid, str) or not uid:
        return out
    stripped = text.strip()
    if stripped.startswith(INTERRUPT_PREFIX):
        out.append(_notice(uid, obj, "Stopped."))
    elif stripped.startswith(BASH_PREFIXES):
        out.extend(_bash(uid, obj, text))
    elif stripped.startswith(COMMAND_PREFIXES):
        out.extend(_local_command(uid, obj, text))
    elif stripped.startswith(TASK_NOTICE_PREFIX):
        out.extend(_task_notice(uid, obj, text))
    elif not stripped.startswith("<") or obj.get("promptSource") == "typed":
        item = _item(uid, "user", obj, text)
        item["origin"] = "typed" if obj.get("promptSource") in TYPED_SOURCES else "other"
        out.append(item)
    return out


def _assistant(obj: dict, tools: dict) -> list[dict]:
    msg = obj.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        content = [{"type": "text", "text": content}]
    if not isinstance(content, list):
        return []
    texts: list[str] = []
    calls: list[dict] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "text":
            texts.append(str(block.get("text") or ""))
        elif block.get("type") == "tool_use":
            item = _tool_item(block, obj, tools)
            if item is not None:
                calls.append(item)
    text = "\n".join(t for t in texts if t.strip())
    uid = obj.get("uuid")
    out: list[dict] = []
    if text and isinstance(uid, str) and uid:
        if obj.get("isApiErrorMessage"):
            out.append(_notice(uid, obj, text, "error"))
        else:
            out.append(_item(uid, "assistant", obj, text))
    return out + calls


def _system(obj: dict) -> list[dict]:
    uid = obj.get("uuid")
    if not isinstance(uid, str) or not uid:
        return []
    subtype = obj.get("subtype")
    if subtype == "compact_boundary":
        return [_notice(uid, obj, "Conversation compacted.")]
    content = obj.get("content")
    if subtype == "local_command" and isinstance(content, str) and content.strip():
        if content.strip().startswith(COMMAND_PREFIXES):
            return _local_command(uid, obj, content)
        return [_notice(uid, obj, ANSI_RE.sub("", content).strip(), limit=LOCAL_COMMAND_LIMIT)]
    if subtype in RECAP_SUBTYPES and isinstance(content, str):
        return _tagged(uid, obj, ANSI_RE.sub("", content), "recap")
    return []


def _link_of(obj: dict) -> tuple[str, str | None] | None:
    uid = obj.get("uuid")
    if obj.get("type") not in CHAIN_TYPES or obj.get("isSidechain") or not isinstance(uid, str) or not uid:
        return None
    parent = obj.get("parentUuid") or obj.get("logicalParentUuid")
    return uid, parent if isinstance(parent, str) and parent else None


class Chain:
    def __init__(self) -> None:
        self.order: list[str] = []
        self.live: set[str] = set()
        self.gone: set[str] = set()
        self.owner: dict[str, str] = {}
        self.dead: set[str] = set()
        self.tip: str | None = None
        self.watch = False
        self.rewound = False
        self.lost: str | None = None
        self.target: str | None = None
        self.typed: set[str] = set()
        self.dropped: list[str] = []

    def known(self, uid: str) -> bool:
        return uid in self.live or uid in self.gone

    def take(self, obj: dict, items: list[dict]) -> list[dict]:
        link = _link_of(obj)
        if link is None:
            return items
        uid, parent = link
        typed = obj.get("type") == "user" and obj.get("promptSource") in TYPED_SOURCES
        if typed and parent is not None and parent != self.tip:
            if parent in self.live:
                self._rewind(parent)
            elif self.watch and parent not in self.gone:
                self.lost = parent
        if typed:
            self.typed.add(uid)
        self.order.append(uid)
        self.live.add(uid)
        self.tip = uid
        items = [i for i in items if i["id"] not in self.dead]
        for item in items:
            self.owner.setdefault(item["id"], uid)
        return items

    def _rewind(self, parent: str) -> None:
        cut = self.order.index(parent) + 1
        cut_off = set(self.order[cut:])
        del self.order[cut:]
        self.live -= cut_off
        self.gone |= cut_off
        gone = [i for i, o in self.owner.items() if o in cut_off]
        for i in gone:
            del self.owner[i]
        self.dead.update(gone)
        if gone:
            self.target = parent
            self.rewound = self.rewound or not cut_off.isdisjoint(self.typed)
            self.dropped.extend(gone)
        self.typed -= cut_off


def parse_line(raw: bytes, tools: dict, chain: Chain | None = None) -> list[dict]:
    raw = raw.strip()
    if not raw or raw.startswith(API_PREFIX):
        return []
    if len(raw) > MAX_LINE:
        uid = f"large-{zlib.crc32(raw[:4096]):08x}-{len(raw)}"
        return [{"id": uid, "kind": "notice", "ts": "", "text": LARGE_NOTICE, "level": "warn"}]
    try:
        obj = json.loads(raw)
    except (ValueError, RecursionError):
        return []
    if not isinstance(obj, dict):
        return []
    kind = obj.get("type")
    items: list[dict] = []
    if obj.get("isMeta") or obj.get("isSidechain") or obj.get("isCompactSummary"):
        pass
    elif kind == "user":
        items = _user(obj, tools)
    elif kind == "assistant":
        items = _assistant(obj, tools)
    elif kind == "system":
        items = _system(obj)
    items = [i for i in items if not (i["kind"] == "notice" and i["text"].lstrip().startswith(COMMAND_PREFIXES))]
    return chain.take(obj, items) if chain is not None else items


def _lines(fh, lo: int, hi: int) -> tuple[list[bytes], int]:
    if lo <= 0:
        fh.seek(0)
        return fh.read(hi).split(b"\n"), 0
    fh.seek(lo - 1)
    data = fh.read(hi - lo + 1)
    if data[:1] == b"\n":
        return data[1:].split(b"\n"), lo
    nl = data.find(b"\n")
    if nl < 0:
        return [], hi
    return data[nl + 1:].split(b"\n"), lo + nl


def _collect(lines: list[bytes], start: int, tools: dict, chain: Chain | None = None) -> tuple[dict[str, dict], dict[str, int]]:
    found: dict[str, dict] = {}
    first: dict[str, int] = {}
    pos = start
    for line in lines:
        for item in parse_line(line, tools, chain):
            first.setdefault(item["id"], pos)
            found[item["id"]] = item
        if chain is not None and chain.dropped:
            for gone in chain.dropped:
                found.pop(gone, None)
                first.pop(gone, None)
            chain.dropped = []
        pos += len(line) + 1
    return found, first


def _cap(found: dict[str, dict], first: dict[str, int], start: int, max_items: int) -> tuple[list[dict], int, bool]:
    items = list(found.values())
    dropped = len(items) > max_items
    if dropped:
        items = items[-max_items:]
        start = first[items[0]["id"]]
    return items, start, dropped or start > 0


def _blocks(obj: dict) -> list[dict]:
    msg = obj.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    return [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []


def find_patch(path: Path | str, tool_id: str) -> tuple[str, list, str] | None:
    needle = tool_id.encode("utf-8")
    named = False
    found = None
    try:
        with open(path, "rb") as fh:
            for raw in fh:
                if needle not in raw or len(raw) > MAX_LINE or raw.startswith(API_PREFIX):
                    continue
                try:
                    obj = json.loads(raw)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(obj, dict) or obj.get("isMeta") or obj.get("isSidechain"):
                    continue
                if obj.get("type") == "assistant":
                    named = named or any(b.get("type") == "tool_use" and b.get("id") == tool_id and b.get("name") in EDIT_TOOLS for b in _blocks(obj))
                elif obj.get("type") == "user" and found is None:
                    res = obj.get("toolUseResult")
                    if isinstance(res, dict) and any(b.get("type") == "tool_result" and b.get("tool_use_id") == tool_id for b in _blocks(obj)):
                        if isinstance(res.get("filePath"), str) and isinstance(res.get("structuredPatch"), list):
                            found = (res["filePath"], res["structuredPatch"], str(res.get("type") or ""))
                if found is not None and named:
                    break
    except OSError:
        return None
    return found if named else None


class Tail:
    def __init__(self, path: Path | str):
        self.path = Path(path)
        self.offset = 0
        self.partial = b""
        self.tools: dict[str, dict] = {}
        self.chain = Chain()

    @property
    def rewound(self) -> bool:
        return self.chain.rewound or self.chain.lost is not None

    def read_rewound(self, max_items: int = 500, cap: int = REWIND_CAP) -> tuple[list[dict], int, bool] | None:
        lost = self.chain.lost or self.chain.target
        size = 4_000_000
        while lost is not None:
            got = self.read_window(max_bytes=size, max_items=max_items)
            if got is None or self.chain.known(lost):
                return got
            if size >= cap or size >= self.offset:
                break
            size = min(size * 2, cap)
        return self.read_window(max_items=max_items)

    def read_window(self, max_bytes: int = 4_000_000, max_items: int = 500) -> tuple[list[dict], int, bool] | None:
        self.tools.clear()
        self.chain = Chain()
        self.partial = b""
        try:
            with open(self.path, "rb") as fh:
                size = os.fstat(fh.fileno()).st_size
                lines, start = _lines(fh, max(0, size - max_bytes), size)
        except OSError:
            self.offset = 0
            return None
        self.offset = size
        self.partial = lines.pop() if lines else b""
        found, first = _collect(lines, start, self.tools, self.chain)
        self.chain.rewound, self.chain.lost, self.chain.target, self.chain.watch = False, None, None, True
        return _cap(found, first, start, max_items)

    def read_new(self, max_bytes: int = 8_000_000) -> list[dict] | None:
        try:
            with open(self.path, "rb") as fh:
                size = os.fstat(fh.fileno()).st_size
                if size < self.offset or size - self.offset > max_bytes:
                    return None
                fh.seek(self.offset)
                data = fh.read(size - self.offset)
        except OSError:
            return None
        self.offset = size
        lines = (self.partial + data).split(b"\n")
        self.partial = lines.pop()
        if len(self.partial) > MAX_LINE:
            lines.append(self.partial)
            self.partial = b""
        found, _ = _collect(lines, 0, self.tools, self.chain)
        return list(found.values())

    def read_before(self, before: int, max_bytes: int = 4_000_000, max_items: int = 500) -> tuple[list[dict], int, bool]:
        try:
            with open(self.path, "rb") as fh:
                lines, start = _lines(fh, max(0, before - max_bytes), max(0, before))
        except OSError:
            return [], 0, False
        if lines:
            lines.pop()
        found, first = _collect(lines, start, {})
        return _cap(found, first, start, max_items)
