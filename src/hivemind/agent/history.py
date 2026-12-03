from __future__ import annotations

import json
import re
import zlib
from dataclasses import asdict
from pathlib import Path

from hivemind import hook, testrunner

API_PREFIX = b'{"type":"api-request'
MAX_LINE = 8_000_000
MAX_READ = 20 * 1024 * 1024
MAX_TEXT = 100_000
MAX_INPUT = 20_000
MAX_OUTPUT = 20_000
MAX_HUNK_LINES = 2_000
MAX_HUNK_LINE_CHARS = 2_000
MAX_TOOLS = 2_000
LOCAL_COMMAND_LIMIT = 500
BASH_OUTPUT_LIMIT = 2_000
NOTICE_LIMIT = 500
TYPED_SOURCES = ("typed", "queued", "suggestion_accepted")
EDIT_TOOLS = ("Edit", "MultiEdit", "Write")
SHELL_TOOLS = ("Bash", "PowerShell")
SYNTHETIC = "<synthetic>"
DENIED_MARKS = (
    "The user doesn't want to proceed", "rejected this in Hivemind", "No answer in Hivemind", "Open Hivemind to approve",
    "Hivemind's rules block this", "The user declined this", "Hivemind cannot approve",
)
TEST_COMMAND_RE = re.compile(r"\b(pytest|vitest|jest|mocha|npm test|pnpm test|yarn test|bun test|cargo test|go test|hm-dev check)\b")
COMMAND_NAME_RE = re.compile(r"<command-name>(.*?)</command-name>", re.S)
COMMAND_ARGS_RE = re.compile(r"<command-args>(.*?)</command-args>", re.S)
COMMAND_OUTPUT_RE = re.compile(r"<local-command-(stdout|stderr)>(.*?)</local-command-\1>", re.S)
ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
BASH_RE = re.compile(r"<bash-(input|stdout|stderr)>(.*?)</bash-\1>", re.S)
BASH_PREFIXES = ("<bash-input>", "<bash-stdout>", "<bash-stderr>")
COMMAND_PREFIXES = ("<command-", "<local-command-")
INTERRUPT_PREFIX = "[Request interrupted by user"
LARGE_NOTICE = "Skipped one very large transcript entry."
TASK_NOTICE_PREFIX = "<task-notification>"
TASK_SUMMARY_RE = re.compile(r"<summary>(.*?)</summary>", re.S)
TASK_STATUS_RE = re.compile(r"<status>(.*?)</status>", re.S)
RECAP_SUBTYPES = ("away_summary", "recap")
CHAIN_TYPES = ("user", "assistant", "system", "attachment")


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
            "old_start": _int(h.get("oldStart")), "old_lines": _int(h.get("oldLines")),
            "new_start": _int(h.get("newStart")), "new_lines": _int(h.get("newLines")), "lines": lines,
        })
    return hunks, False


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(b.get("text") or "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def tool_input(tin: dict) -> tuple[dict | str, bool]:
    raw = json.dumps(tin, ensure_ascii=False, separators=(",", ":"))
    return (tin, False) if len(raw) <= MAX_INPUT else (raw[:MAX_INPUT], True)


def new_tool(name: str, tin: dict) -> dict:
    value, cut = tool_input(tin)
    tool = {"name": name, "detail": hook.tool_detail(name, tin), "input": value, "status": "running", "output": ""}
    if name in SHELL_TOOLS:
        tool["command"] = str(tin.get("command") or "")
    return {"tool": tool, "truncated": True} if cut else {"tool": tool}


def finish_tool(item: dict, text: str, is_error: bool, result) -> None:
    tool = item["tool"]
    res = result if isinstance(result, dict) else {}
    out = "\n".join(str(res[k]) for k in ("stdout", "stderr") if res.get(k)) or text
    if res.get("interrupted"):
        tool["status"] = "interrupted"
    elif is_error and any(m in text for m in DENIED_MARKS):
        tool["status"] = "denied"
    else:
        tool["status"] = "error" if is_error else "done"
    tool["output"] = out[:MAX_OUTPUT]
    if len(out) > MAX_OUTPUT:
        item["truncated"] = True
    if tool["name"] in EDIT_TOOLS and res:
        tool["path"] = str(res.get("filePath") or "")
        tool["hunks"], cut = hunks_from(res.get("structuredPatch"))
        tool["created"] = res.get("type") == "create"
        if cut:
            item["truncated"] = True
    elif tool["name"] in SHELL_TOOLS and TEST_COMMAND_RE.search(tool.get("command", "")):
        s = testrunner.parse(out)
        if s.counted:
            tool["test"] = {
                "framework": s.framework, "passed": s.passed, "failed": s.failed, "skipped": s.skipped, "errors": s.errors,
                "line": s.line(None), "failures": [asdict(f) for f in s.failures],
            }


def _item(item_id: str, kind: str, obj: dict, text: str, level: str | None = None, limit: int = MAX_TEXT) -> dict:
    item = {"id": item_id, "kind": kind, "ts": str(obj.get("timestamp") or ""), "text": text[:limit]}
    if len(text) > limit:
        item["truncated"] = True
    if level:
        item["level"] = level
    return item


def _notice(uid: str, obj: dict, text: str, level: str = "info", limit: int = MAX_TEXT) -> dict:
    return _item(f"notice:{uid}", "notice", obj, text, level, limit)


def _tagged(uid: str, obj: dict, text: str) -> list[dict]:
    text = text.strip()
    if not text:
        return []
    return [_notice(uid, obj, text if len(text) <= NOTICE_LIMIT else text[: NOTICE_LIMIT - 1] + "…")]


def _task_notice(uid: str, obj: dict, text: str) -> list[dict]:
    found = TASK_SUMMARY_RE.search(text) or TASK_STATUS_RE.search(text)
    return _tagged(uid, obj, found.group(1) if found else "")


def _tool_item(block: dict, obj: dict, tools: dict) -> dict | None:
    tid = block.get("id")
    if not isinstance(tid, str) or not tid:
        return None
    if tid in tools:
        return tools[tid]
    tin = block.get("input") if isinstance(block.get("input"), dict) else {}
    item = {"id": tid, "kind": "tool", "ts": str(obj.get("timestamp") or ""), **new_tool(str(block.get("name") or ""), tin)}
    tools[tid] = item
    if len(tools) > MAX_TOOLS:
        del tools[next(iter(tools))]
    return item


def _local_command(uid: str, obj: dict, text: str) -> list[dict]:
    results = [ANSI_RE.sub("", m.group(2)).strip() for m in COMMAND_OUTPUT_RE.finditer(text)]
    if results:
        body = "\n".join(r for r in results if r)
        return [_notice(uid, obj, body, limit=BASH_OUTPUT_LIMIT * 2)] if body else []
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
        return [_item(f"user:{uid}", "user", obj, f"! {cmd}")]
    out = "\n".join(p for p in parts.get("stdout", []) if p)
    err = "\n".join(p for p in parts.get("stderr", []) if p)
    body = "\n".join(p for p in (out, err) if p)
    if not body:
        return []
    return [_notice(uid, obj, body, "error" if err and not out else "info", BASH_OUTPUT_LIMIT)]


def _user(obj: dict, tools: dict) -> list[dict]:
    msg = obj.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    out: list[dict] = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "tool_result":
                item = tools.get(block.get("tool_use_id"))
                if item is not None:
                    finish_tool(item, text_of(block.get("content")), bool(block.get("is_error")), obj.get("toolUseResult"))
                    out.append(item)
    text = text_of(content)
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
        out.append(_item(f"user:{uid}", "user", obj, text))
    return out


def _assistant(obj: dict, tools: dict, counts: dict) -> list[dict]:
    msg = obj.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        content = [{"type": "text", "text": content}]
    if not isinstance(content, list):
        return []
    uid = obj.get("uuid")
    mid = msg.get("id") if isinstance(msg.get("id"), str) and msg.get("id") else uid
    model = msg.get("model") if isinstance(msg.get("model"), str) and msg.get("model") != SYNTHETIC else None
    out: list[dict] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        kind = {"text": "assistant", "thinking": "reasoning"}.get(block.get("type"))
        if kind:
            text = str((block.get("text") if kind == "assistant" else block.get("thinking")) or "")
            if not text.strip() or not isinstance(mid, str) or not mid:
                continue
            if obj.get("isApiErrorMessage"):
                out.append(_notice(uid, obj, text, "error"))
                continue
            n = counts.get((mid, block["type"]), 0)
            counts[(mid, block["type"])] = n + 1
            item = _item(f"{mid}:{block['type']}:{n}", kind, obj, text)
            if model:
                item["model"] = model
            out.append(item)
        elif block.get("type") == "tool_use":
            item = _tool_item(block, obj, tools)
            if item is not None:
                out.append(item)
    return out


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
        return _tagged(uid, obj, ANSI_RE.sub("", content))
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
        self.owner: dict[str, str] = {}
        self.dead: set[str] = set()
        self.tip: str | None = None
        self.dropped: list[str] = []

    def take(self, obj: dict, items: list[dict]) -> list[dict]:
        link = _link_of(obj)
        if link is None:
            return items
        uid, parent = link
        typed = obj.get("type") == "user" and obj.get("promptSource") in TYPED_SOURCES
        if typed and parent is not None and parent != self.tip and parent in self.live:
            self._rewind(parent)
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
        gone = [i for i, o in self.owner.items() if o in cut_off]
        for i in gone:
            del self.owner[i]
        self.dead.update(gone)
        self.dropped.extend(gone)


def parse_line(raw: bytes, tools: dict, chain: Chain | None = None, counts: dict | None = None) -> list[dict]:
    raw = raw.strip()
    if not raw or raw.startswith(API_PREFIX):
        return []
    if len(raw) > MAX_LINE:
        return [{"id": f"notice:large-{zlib.crc32(raw[:4096]):08x}-{len(raw)}", "kind": "notice", "ts": "", "text": LARGE_NOTICE, "level": "warn"}]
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
        items = _assistant(obj, tools, {} if counts is None else counts)
    elif kind == "system":
        items = _system(obj)
    items = [i for i in items if not (i["kind"] == "notice" and i["text"].lstrip().startswith(COMMAND_PREFIXES))]
    return chain.take(obj, items) if chain is not None else items


def load_transcript(path: Path | str, limit: int = 2000) -> list[dict]:
    try:
        with open(path, "rb") as fh:
            size = fh.seek(0, 2)
            # shortcut: only the last 20 MB of a transcript is read, upgrade with paging if users resume longer sessions
            start = max(0, size - MAX_READ)
            fh.seek(start)
            lines = fh.read().split(b"\n")
    except OSError:
        return []
    if start:
        lines = lines[1:]
    tools: dict = {}
    counts: dict = {}
    chain = Chain()
    found: dict[str, dict] = {}
    for line in lines:
        for item in parse_line(line, tools, chain, counts):
            found[item["id"]] = item
        for gone in chain.dropped:
            found.pop(gone, None)
        chain.dropped = []
    items = list(found.values())[-limit:] if limit > 0 else []
    turn = -1
    for item in items:
        if item["kind"] == "user":
            turn += 1
        item["turn"] = max(turn, 0)
    return items
