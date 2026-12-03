from __future__ import annotations

import copy
import time
import traceback

from hivemind import hook
from hivemind.agent import history
from hivemind.agent.coalesce import Coalescer
from hivemind.resume import SPEND_RE
from hivemind.transcripts import text_of

SYNTHETIC = "<synthetic>"
NOTICE_MAX = 300
ABORTED = ("aborted_streaming", "aborted_tools")
INPUT_KEYS = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
CONTEXT_KEYS = (*INPUT_KEYS, "output_tokens")
KINDS = {"text": "assistant", "thinking": "reasoning"}
USAGE_WINDOWS = ("five_hour", "seven_day")
WINDOW_LABELS = {"five_hour": "5-hour", "seven_day": "7-day"}
TASK_STATUS = {"completed": "done", "failed": "error", "stopped": "interrupted", "killed": "interrupted"}
OVERAGE_TEXT = "This turn used extra usage beyond your plan's limits, which can be billed."


def local_time(ts) -> str:
    try:
        return time.strftime("%H:%M", time.localtime(float(ts)))
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def text_blocks(content) -> str:
    return "\n".join(b.text for b in content or [] if type(b).__name__ == "TextBlock" and b.text)


class Normalizer:
    def __init__(self, chat_id: str, coalescer: Coalescer, turn: int = 0):
        self.chat_id = chat_id
        self.coalescer = coalescer
        self.turn = turn
        self.state: dict = {}
        self.items: dict[str, dict] = {}
        self._mid: dict = {}
        self._blocks: dict = {}
        self._started: dict = {}
        self._finals: dict = {}
        self._limit_rec: dict | None = None
        self._rejected = ""
        self._noted: set = set()
        self._mirrors = 0
        self.usage: dict = {}
        self.usage_dirty = False
        self._durations = [0, 0]
        self._handlers = {
            "StreamEvent": self._stream,
            "AssistantMessage": self._assistant,
            "UserMessage": self._user,
            "SystemMessage": self._system,
            "ResultMessage": self._result,
            "RateLimitEvent": self._rate_limit,
            "MirrorErrorMessage": self._mirror_error,
            "TaskStartedMessage": self._task,
            "TaskProgressMessage": self._task,
            "TaskNotificationMessage": self._task,
        }

    def feed(self, msg) -> list[dict]:
        handler = self._handlers.get(type(msg).__name__)
        if handler is None:
            return []
        try:
            return handler(msg)
        except Exception:
            hook.log_error(None, f"chat normalizer, {type(msg).__name__}:\n{traceback.format_exc()}")
            return []

    def _set(self, **values) -> list[dict]:
        changed = {k: v for k, v in values.items() if v is not None and self.state.get(k) != v}
        if not changed:
            return []
        self.state.update(changed)
        return [{"type": "state", "state": changed}]

    def _new(self, item_id: str, kind: str, parent=None, **fields) -> dict:
        item = {"id": item_id, "kind": kind, "ts": hook.now_iso(), "turn": self.turn, **fields}
        if parent:
            item["parent"] = parent
        self.items[item_id] = item
        return item

    def _upsert(self, item: dict) -> dict:
        self.coalescer.discard(item["id"])
        return {"type": "upsert", "item": copy.deepcopy(item)}

    def _notice(self, item_id: str, level: str, text: str) -> dict:
        return self._upsert(self._new(item_id, "notice", level=level, text=text))

    def _once(self, key) -> bool:
        if key in self._noted:
            return False
        self._noted.add(key)
        return True

    def _usage(self, **parts) -> None:
        for key, value in parts.items():
            if isinstance(value, dict):
                value = {**self.usage.get(key, {}), **{k: v for k, v in value.items() if v is not None}}
                if not value:
                    continue
            if value is not None and self.usage.get(key) != value:
                self.usage[key] = value
                self.usage_dirty = True

    def seed(self, saved: dict | None) -> None:
        cost = (saved or {}).get("cost")
        if not isinstance(cost, dict):
            return
        self._durations = [cost.get("total_duration_ms", 0), cost.get("total_api_duration_ms", 0)]
        self.usage["cost"] = dict(cost)

    def take_usage(self) -> dict | None:
        if not self.usage_dirty:
            return None
        self.usage_dirty = False
        return copy.deepcopy(self.usage)

    def _context_usage(self, size=None) -> None:
        ctx = self.state.get("context", {})
        used = ctx.get("used")
        size = size or self.usage.get("context_window", {}).get("context_window_size")
        if not isinstance(used, int):
            return
        pct = round(used / size * 100, 1) if isinstance(size, (int, float)) and size > 0 else None
        self._usage(context_window={"total_input_tokens": used, "total_output_tokens": ctx.get("output_tokens"),
                                    "context_window_size": size, "used_percentage": pct})

    def _context(self, parent, usage) -> list[dict]:
        if parent is not None or not isinstance(usage, dict):
            return []
        ctx = {**self.state.get("context", {}), **{k: int(usage[k] or 0) for k in CONTEXT_KEYS if k in usage}}
        ctx["used"] = sum(ctx.get(k, 0) for k in INPUT_KEYS)
        out = self._set(context=ctx)
        self._context_usage()
        return out

    def _system(self, msg) -> list[dict]:
        data = msg.data if isinstance(msg.data, dict) else {}
        if msg.subtype == "compact_boundary":
            return [self._notice(f"notice:compact:{data.get('uuid') or self.turn}", "info", "Conversation compacted")]
        if msg.subtype == "api_retry":
            why = hook.redact(str(data.get("error") or data.get("error_status") or "an API error"))[:NOTICE_MAX]
            return [self._notice(f"notice:retry:{self.turn}", "warn", f"Claude is retrying (attempt {data.get('attempt')} of {data.get('max_retries')}) after {why}.")]
        if msg.subtype != "init":
            return []
        model = data.get("model")
        self._usage(session_id=data.get("session_id"), version=data.get("claude_code_version"), model={"id": model if isinstance(model, str) else None})
        commands = data.get("slash_commands")
        return self._set(slash_commands=list(commands) if isinstance(commands, list) else None)

    def _mirror_error(self, msg) -> list[dict]:
        self._mirrors += 1
        text = hook.redact(f"Claude could not save the session transcript: {msg.error}")[:NOTICE_MAX]
        return [self._notice(f"notice:mirror:{self._mirrors}", "error", text)]

    def _rate_limit(self, msg) -> list[dict]:
        info = msg.rate_limit_info
        raw = info.raw if isinstance(getattr(info, "raw", None), dict) else {}
        kind = raw.get("rateLimitType") or getattr(info, "rate_limit_type", None) or ""
        windows = raw.get("unifiedWindows") if isinstance(raw.get("unifiedWindows"), dict) else {}
        window = windows.get(kind) if isinstance(windows.get(kind), dict) else {}
        status = raw.get("status") or getattr(info, "status", None)
        limits = {}
        for name in USAGE_WINDOWS:
            w = windows.get(name)
            if isinstance(w, dict) and isinstance(w.get("utilization"), (int, float)):
                reset = w.get("resetsAt")
                limits[name] = {"used_percentage": round(w["utilization"] * 100, 1), **({"resets_at": reset} if isinstance(reset, (int, float)) else {})}
        self._usage(rate_limits=limits)
        out: list[dict] = []
        if status == "allowed_warning" and isinstance(window.get("utilization"), (int, float)) and self._once(("warn", kind)):
            label = WINDOW_LABELS.get(kind, str(kind).replace("_", " "))
            reset = local_time(window.get("resetsAt"))
            text = f"You've used {round(window['utilization'] * 100)}% of your {label} limit." + (f" It resets at {reset}." if reset else "")
            out.append(self._notice(f"notice:ratewarn:{self.turn}:{kind}", "warn", text))
        if status == "rejected" and raw.get("isUsingOverage") is not True:
            reset = local_time(window.get("resetsAt") or raw.get("resetsAt"))
            self._rejected = f"You've hit your usage limit ({WINDOW_LABELS.get(kind, kind or 'unknown')})." + (f" Resets at {reset}." if reset else "")
        if raw.get("isUsingOverage") is True and self._once("overage"):
            out += [self._notice(f"notice:overage:{self.turn}", "warn", OVERAGE_TEXT), {"type": "billing", "billing": {"kind": "extra_usage", "text": OVERAGE_TEXT}}]
        return out

    def _limit(self, text: str) -> list[dict]:
        text = hook.redact(text or self._rejected or "The request was rate limited.")[:NOTICE_MAX]
        spend = bool(SPEND_RE.search(text))
        out = [self._notice(f"notice:limit:{self.turn}", "error", f"{'Spend' if spend else 'Usage'} limit reached. {text}")]
        if self._limit_rec is None or self._limit_rec["text"] != text:
            self._limit_rec = {"ts": self._limit_rec["ts"] if self._limit_rec else hook.now_iso(), "error": "rate_limit", "text": text}
            out.append({"type": "limit", "limit": dict(self._limit_rec)})
            if spend:
                out.append({"type": "billing", "billing": {"kind": "spend_limit", "text": text}})
        return out

    def _task(self, msg) -> list[dict]:
        item = self.items.get(getattr(msg, "tool_use_id", None))
        tool = item.get("tool") if item else None
        if not isinstance(tool, dict):
            return []
        name = type(msg).__name__
        changed = False
        if name == "TaskNotificationMessage":
            progress = msg.summary
            status = TASK_STATUS.get(msg.status)
            if status and tool["status"] == "running":
                tool["status"] = status
                changed = True
        else:
            progress = msg.description
            if name == "TaskProgressMessage" and msg.last_tool_name:
                progress = f"{progress} ({msg.last_tool_name})"
        progress = hook.redact(str(progress or ""))[:NOTICE_MAX]
        if progress and tool.get("progress") != progress:
            tool["progress"] = progress
            changed = True
        return [self._upsert(item)] if changed else []

    def _stream(self, msg) -> list[dict]:
        ev = msg.event if isinstance(msg.event, dict) else {}
        parent = msg.parent_tool_use_id
        kind = ev.get("type")
        if kind == "message_start":
            message = ev.get("message") or {}
            self._mid[parent] = message.get("id") or msg.uuid or ""
            return self._context(parent, message.get("usage"))
        if kind == "message_delta":
            return self._context(parent, ev.get("usage"))
        if kind == "content_block_start":
            return self._block_start(parent, ev)
        if kind == "content_block_delta":
            self._block_delta(parent, ev)
        elif kind == "content_block_stop":
            item_id = self._blocks.pop((parent, ev.get("index")), None)
            if item_id:
                self.coalescer.flush_item(item_id)
        return []

    def _block_start(self, parent, ev: dict) -> list[dict]:
        slug = (ev.get("content_block") or {}).get("type")
        if slug not in KINDS:
            return []
        mid = self._mid.get(parent, "")
        n = self._started.get((mid, slug), 0)
        self._started[(mid, slug)] = n + 1
        item_id = f"{mid}:{slug}:{n}"
        self._blocks[(parent, ev.get("index"))] = item_id
        return [self._upsert(self._new(item_id, KINDS[slug], parent, text="", streaming=True))]

    def _block_delta(self, parent, ev: dict) -> None:
        item_id = self._blocks.get((parent, ev.get("index")))
        delta = ev.get("delta") or {}
        text = delta.get("text") if delta.get("type") == "text_delta" else delta.get("thinking") if delta.get("type") == "thinking_delta" else None
        item = self.items.get(item_id)
        if item is None or not text:
            return
        item["text"] += text
        self.coalescer.add(item_id, text)

    def _assistant(self, msg) -> list[dict]:
        if msg.error:
            text = text_blocks(msg.content)
            if msg.error == "rate_limit":
                return self._limit(text)
            return [self._notice(f"notice:error:{self.turn}", "error", hook.redact(text)[:NOTICE_MAX])] if text else []
        out: list[dict] = []
        parent = msg.parent_tool_use_id
        model = msg.model if msg.model and msg.model != SYNTHETIC else None
        if parent is None:
            out += self._set(answered_model=model)
        mid = msg.message_id or msg.uuid or ""
        for block in msg.content or []:
            name = type(block).__name__
            if name == "TextBlock":
                out += self._final("text", mid, parent, block.text, model)
            elif name == "ThinkingBlock":
                out += self._final("thinking", mid, parent, block.thinking, model)
            elif name == "ToolUseBlock" and block.id not in self.items:
                tin = block.input if isinstance(block.input, dict) else {}
                out.append(self._upsert(self._new(block.id, "tool", parent, **history.new_tool(block.name, tin))))
        return out

    def _final(self, slug: str, mid: str, parent, text: str, model) -> list[dict]:
        n = self._finals.get((mid, slug), 0)
        self._finals[(mid, slug)] = n + 1
        item_id = f"{mid}:{slug}:{n}"
        item = self.items.get(item_id)
        if item is None:
            if not text:
                return []
            item = self._new(item_id, KINDS[slug], parent, text="")
        if text:
            item["text"] = text
        item["streaming"] = False
        if model:
            item["model"] = model
        return [self._upsert(item)]

    def _user(self, msg) -> list[dict]:
        if not isinstance(msg.content, list):
            return []
        blocks = [b for b in msg.content if type(b).__name__ == "ToolResultBlock"]
        result = msg.tool_use_result if len(blocks) == 1 else None
        out: list[dict] = []
        for block in blocks:
            item = self.items.get(block.tool_use_id)
            if item is None or item.get("kind") != "tool":
                continue
            history.finish_tool(item, text_of(block.content), bool(block.is_error), result)
            out.append(self._upsert(item))
        return out

    def _result(self, msg) -> list[dict]:
        out: list[dict] = []
        aborted = msg.terminal_reason in ABORTED
        denied = {d.get("tool_use_id") for d in msg.permission_denials or [] if isinstance(d, dict)}
        for item in self.items.values():
            tool = item.get("tool")
            changed = False
            if item.get("streaming"):
                item["streaming"] = False
                changed = True
            if isinstance(tool, dict):
                if aborted and tool.get("status") == "running":
                    tool["status"] = "interrupted"
                    changed = True
                elif item["id"] in denied and tool.get("status") == "error":
                    tool["status"] = "denied"
                    changed = True
            if changed:
                out.append(self._upsert(item))
        usage = msg.usage if isinstance(msg.usage, dict) else {}
        models = {k: v for k, v in (msg.model_usage or {}).items() if isinstance(v, dict)} if isinstance(msg.model_usage, dict) else {}
        entry = models.get(self.usage.get("model", {}).get("id")) or max(models.values(), key=lambda m: m.get("costUSD") or 0, default={})
        self._context_usage(entry.get("contextWindow"))
        self._durations[0] += msg.duration_ms or 0
        self._durations[1] += msg.duration_api_ms or 0
        self._usage(cost={"total_cost_usd": msg.total_cost_usd, "total_duration_ms": self._durations[0], "total_api_duration_ms": self._durations[1]})
        key = msg.uuid or self.turn
        meta = {"duration_ms": msg.duration_ms, "num_turns": msg.num_turns, "input_tokens": usage.get("input_tokens"),
                "output_tokens": usage.get("output_tokens"), "cost_usd": msg.total_cost_usd, "terminal_reason": msg.terminal_reason}
        out.append({"type": "upsert", "item": {"id": f"turn:{key}", "kind": "turn", "ts": hook.now_iso(), "turn": self.turn,
                                               "meta": {k: v for k, v in meta.items() if v is not None}}})
        failed = self._limit_rec is not None or bool(self._rejected) or (msg.is_error and msg.api_error_status == 429)
        if failed:
            out += self._limit(str(msg.result or (self._limit_rec or {}).get("text") or ""))
        else:
            out.append({"type": "limit", "limit": None})
            if aborted:
                out.append(self._notice(f"notice:stopped:{key}", "info", "Stopped."))
            elif msg.is_error:
                why = msg.result or "; ".join(str(e) for e in msg.errors or []) or (f"Claude reported an API error ({msg.api_error_status})." if msg.api_error_status else "")
                if why:
                    out.append(self._notice(f"notice:error:{self.turn}", "error", hook.redact(str(why))[:NOTICE_MAX]))
        for table in (self.items, self._mid, self._blocks, self._started, self._finals, self._noted):
            table.clear()
        self._limit_rec, self._rejected = None, ""
        self.turn += 1
        return out
