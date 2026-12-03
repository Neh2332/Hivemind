from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path

EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
SCANNED_DIRS = ("channels", "research", "plans", "tasks", "memory/log")
TASK_RE = re.compile(r"(?:tasks|plans|wt)[/\\]0*(\d{1,5})\b|\btask[ #:-]*0*(\d{1,5})\b", re.I)
HEADER_RE = re.compile(r"^### \S+ ([\w-]+) -> ([\w-]+)", re.M)
POLICY_FAILED_REASON = "Hivemind: the policy check failed, so this call was blocked. Details are in .hivemind/hook-errors.log."
GELATO_USED_FAILED = ("Hivemind: it could not record that this confirmed Gelato change is running, so it was blocked. "
                      "Confirm the draft again in the Gelato station.")
GITHUB_REASON = "It reaches GitHub."
GITHUB_QUIET_TOOLS = ("Read", "Grep", "Glob", "LS", "WebSearch")
FULL_CONTROL_MODES = ("auto", "bypassPermissions")
FRESH_NS = 2_000_000_000
TAIL_BYTES = 262_144


def _subagent_transcript(data: dict) -> Path | None:
    raw = str(data.get("agent_transcript_path") or "")
    if raw:
        return Path(raw)
    main = str(data.get("transcript_path") or "")
    aid = str(data.get("agent_id") or "")
    if not main or not re.fullmatch(r"[\w-]{4,64}", aid):
        return None
    p = Path(main)
    return p.parent / p.stem / "subagents" / f"agent-{aid}.jsonl"


def _block_text(block: dict) -> str:
    if block.get("type") == "tool_use" and block.get("name") == "SubagentHandback":
        inp = block.get("input")
        return str(inp.get("message") or "") if isinstance(inp, dict) else ""
    if block.get("type") == "text":
        return str(block.get("text") or "")
    return ""


def handback_text(data: dict) -> str:
    try:
        path = _subagent_transcript(data)
        if path is None or path.suffix != ".jsonl" or not path.is_file():
            return ""
        with open(path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - TAIL_BYTES))
            tail = fh.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
    for line in reversed(tail.splitlines()):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        msg = rec.get("message") if isinstance(rec, dict) else None
        if not isinstance(msg, dict) or msg.get("role") != "assistant" or rec.get("type") != "assistant":
            continue
        content = msg.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            for block in reversed(content):
                text = _block_text(block) if isinstance(block, dict) else ""
                if text.strip():
                    return text
        return ""
    return ""


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def find_root(data: dict) -> Path | None:
    candidates = []
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env:
        candidates.append(env)
    if data.get("cwd"):
        candidates.append(data["cwd"])
    for c in candidates:
        p = Path(c)
        s = str(p).replace("\\", "/")
        if "/.hivemind/" in s + "/":
            p = Path(s.split("/.hivemind/")[0] if "/.hivemind/" in s else s.rsplit("/.hivemind", 1)[0])
        for cand in [p, *p.parents]:
            if (cand / ".hivemind" / "team.yaml").is_file():
                return cand
    return None


def append(path: Path, line: str) -> None:
    for attempt in range(8):
        try:
            with open(path, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(line)
            return
        except PermissionError:
            time.sleep(0.005 * (attempt + 1))


def load_json(path: Path, default):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default
    if isinstance(default, dict) and not isinstance(data, dict):
        return default
    return data


def save_json(path: Path, data) -> None:
    from hivemind import atomicio

    try:
        atomicio.write_json(path, data, retry_s=1.0)
    except OSError:
        log_error(next((p.parent for p in path.parents if p.name == ".hivemind"), None), _tb())


def find_task(*texts: str) -> int | None:
    for t in texts:
        if not t:
            continue
        m = TASK_RE.search(t)
        if m:
            return int(m.group(1) or m.group(2))
    return None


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


SYSTEM_PROMPT_RE = re.compile(r"^\s*(<task-notification>|<agent-message\b|\[Subagent hand-back\]|<system-reminder>)", re.I)
TASK_NOTE_RE = re.compile(r"<task-notification>(.*?)</task-notification>", re.S | re.I)
TASK_ID_RE = re.compile(r"<task-id>\s*([\w-]{4,64})\s*</task-id>", re.I)
TASK_STATUS_RE = re.compile(r"<status>\s*(\w+)\s*</status>", re.I)
TASK_ENDED = {"completed", "killed", "failed", "stopped", "error", "cancelled", "canceled", "timeout"}

SECRET_VALUE_RE = re.compile(
    r"(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|"
    r"AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})"
    r"|(?i:(bearer|basic)\s+)[A-Za-z0-9._~+/=-]{12,}"
    r"|(?i:\b[\w-]*(api[_-]?key|token|secret|passw(or)?d|credential)[\w-]*\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|[^\s'\"&|;]+)",
)
APPROVAL_CONTENT_LIMIT = 20000
INTERACTIVE_TOOLS = ("AskUserQuestion", "ExitPlanMode")
CHAT_ID_RE = re.compile(r"[0-9a-f]{12}")
ASK_REASON = "Claude Code is asking for permission, and no rule allows this automatically."


def redact(text: str) -> str:
    def sub(m: re.Match) -> str:
        whole = m.group(0)
        if m.group(1):
            return whole[:4] + "[redacted]"
        if m.group(2):
            return whole[: len(whole) - len(whole.split()[-1])] + "[redacted]"
        key_end = len(whole) - len(m.group(5) or "")
        return whole[:key_end] + "[redacted]"

    return SECRET_VALUE_RE.sub(sub, str(text or ""))


def approval_detail(tool: str, tin: dict) -> str:
    import hashlib

    if tool in ("Bash", "PowerShell"):
        return str(tin.get("command", ""))
    fp = str(tin.get("file_path") or tin.get("notebook_path") or "")
    if tool == "Write":
        body = str(tin.get("content", ""))
    elif tool == "Edit":
        body = f"replace{' (all)' if tin.get('replace_all') else ''}:\n{tin.get('old_string', '')}\n--- with ---\n{tin.get('new_string', '')}"
    elif tool == "MultiEdit":
        parts = [f"replace:\n{e.get('old_string', '')}\n--- with ---\n{e.get('new_string', '')}" for e in (tin.get("edits") or []) if isinstance(e, dict)]
        body = "\n=====\n".join(parts)
    elif tool == "NotebookEdit":
        body = str(tin.get("new_source", ""))
    else:
        return tool_detail(tool, tin)
    digest = hashlib.sha256(body.encode("utf-8", "replace")).hexdigest()[:16]
    shown = re.sub(r"[ \t]{40,}|\n{6,}", lambda m: f" [{len(m.group(0))} blank characters] ", body)
    return f"{fp}\n--- {tool} content (sha256 {digest}, {len(body)} characters) ---\n{shown}"


def approval_body_size(tool: str, tin: dict) -> int:
    if tool == "Write":
        return len(str(tin.get("content", "")))
    if tool == "Edit":
        return len(str(tin.get("new_string", ""))) + len(str(tin.get("old_string", "")))
    if tool == "MultiEdit":
        return sum(len(str(e.get("new_string", ""))) + len(str(e.get("old_string", ""))) for e in (tin.get("edits") or []) if isinstance(e, dict))
    if tool == "NotebookEdit":
        return len(str(tin.get("new_source", "")))
    return 0


def grant_key(tool_use_id: str, tool: str, tin: dict) -> str:
    import hashlib

    raw = f"{tool_use_id}\n{tool}\n{json.dumps(tin, sort_keys=True, ensure_ascii=False)}"
    return hashlib.sha256(raw.encode("utf-8", "replace")).hexdigest()[:32]


def _approval_shortcut(hm: Path, tool: str, tin: dict, gelato: bool) -> tuple[str, str, dict]:
    from hivemind import approvals

    if approval_body_size(tool, tin) > APPROVAL_CONTENT_LIMIT:
        return "too_large", "This change is too large to review in an approval popup. Make it in smaller steps.", {}
    if approvals.auto_on():
        return ("gelato_hold" if gelato else "auto"), "Auto-approve is on in Hivemind.", {"auto": True}
    if approvals.remembered(hm, tool, approval_detail(tool, tin)):
        return ("gelato_hold" if gelato else "remembered"), "Always allowed by the user in Hivemind.", {"remembered": True}
    if not approvals.ui_alive(hm):
        return "no_ui", "Open Hivemind to approve this.", {}
    return "", "", {}


def instant_decision(root: Path, hm: Path, agent: str, tool: str, tin: dict, permission_mode: str | None = None) -> tuple[str, str, dict]:
    if isinstance(permission_mode, str) and permission_mode in FULL_CONTROL_MODES:
        return "full_control", permission_mode, {}
    try:
        from hivemind.policy import Approve, GelatoWrite, Policy

        data = {"hook_event_name": "PermissionRequest", "tool_name": tool, "tool_input": tin, "cwd": str(root)}
        if agent and agent != "manager":
            data["agent_type"] = agent
        reason = Policy(root).check(data)
    except Exception:
        log_error(root, _tb())
        return "deny", POLICY_FAILED_REASON, {}
    if reason and not isinstance(reason, Approve):
        return "deny", str(reason), {}
    kind, why, extra = _approval_shortcut(hm, tool, tin, isinstance(reason, GelatoWrite))
    return (kind, why, extra) if kind else ("ask_user", ASK_REASON, {})


def client_of(entrypoint: str) -> str:
    entrypoint = (entrypoint or "").strip().lower()
    if entrypoint in ("", "cli"):
        return ""
    if entrypoint.startswith("sdk"):
        return "zed/sdk"
    if "vscode" in entrypoint:
        return "vscode"
    if "desktop" in entrypoint:
        return "desktop"
    return entrypoint[:24]


def rel(root: Path, p: str) -> str:
    try:
        return str(Path(p).resolve().relative_to(root.resolve())).replace("\\", "/")
    except Exception:
        return str(p).replace("\\", "/")


class Hook:
    def __init__(self, root: Path, data: dict):
        self.root = root
        self.hm = root / ".hivemind"
        self.data = data
        self.event = data.get("hook_event_name", "")
        self.agent = data.get("agent_type") or "manager"
        self.session = str(data.get("session_id", ""))[:8]
        self.chat = self._chat_id()
        self.client = "" if self.chat else client_of(os.environ.get("CLAUDE_CODE_ENTRYPOINT", ""))
        self.output: dict | None = None

    def _chat_id(self) -> str:
        chat = os.environ.get("HIVEMIND_CHAT_ID", "")
        sid = self.data.get("session_id")
        if not CHAT_ID_RE.fullmatch(chat) or not isinstance(sid, str) or not sid:
            return ""
        record = load_json(self.hm / "chat" / f"{chat}.json", {})
        return chat if record.get("session_id") == sid else ""

    def emit(self, etype: str, detail: str = "", task: int | None = None, tool: str = "", agent: str | None = None, **extra) -> None:
        ev = {"ts": now_iso(), "type": etype, "agent": agent or self.agent, "task": task, "detail": redact(detail), "tool": tool, "session": self.session}
        if self.client:
            ev["client"] = self.client
        if self.data.get("agent_id") and "agent_id" not in extra:
            ev["agent_id"] = str(self.data.get("agent_id"))[:64]
        ev.update({k: (redact(v) if isinstance(v, str) else v) for k, v in extra.items() if v is not None})
        append(self.hm / "events.jsonl", json.dumps(ev, ensure_ascii=False) + "\n")

    def runtime(self) -> dict:
        return load_json(self.hm / "runtime.json", {})

    def agent_task(self, agent: str) -> int | None:
        base = re.sub(r"-(chat|deep)$", "", agent)
        table = self.runtime().get("agent_task")
        if not isinstance(table, dict):
            return None
        val = table.get(base)
        if isinstance(val, int) and not isinstance(val, bool):
            return val
        if isinstance(val, str) and val.isascii() and val.isdigit():
            return int(val)
        return None

    def _update(self, name: str, change) -> None:
        from hivemind import atomicio, filelock

        try:
            ok = atomicio.update_json(self.hm / f"{name}.json", change, lock_path=filelock.workspace_lock_path(self.root, name),
                                      timeout=filelock.HOOK_WAIT_S, on_busy="unlocked")
        except OSError:
            log_error(self.root, _tb())
            return
        if not ok:
            log_error(self.root, f"{name}.json was busy for {filelock.HOOK_WAIT_S} s; saved without the lock")

    def set_agent_task(self, agent: str, task: int | None) -> None:
        if task is None:
            return
        base = re.sub(r"-(chat|deep)$", "", agent)

        def change(rt: dict) -> bool:
            table = rt.get("agent_task")
            if not isinstance(table, dict):
                table = rt["agent_task"] = {}
            table[base] = task
            return True

        self._update("runtime", change)

    def security(self, kind: str, detail: str, source: str = "", task: int | None = None, status: str = "open") -> None:
        entry = {"ts": now_iso(), "kind": kind, "agent": self.agent, "source": source, "task": task, "detail": redact(detail), "status": status}
        append(self.hm / "security.jsonl", json.dumps(entry, ensure_ascii=False) + "\n")

    def full_control(self) -> str:
        mode = self.data.get("permission_mode")
        return mode if isinstance(mode, str) and mode in FULL_CONTROL_MODES else ""

    def run(self) -> None:
        handler = getattr(self, "on_" + self.event, None)
        if handler:
            handler()

    def _chat_term(self) -> str:
        from hivemind.statusline import TERM_RE

        term = os.environ.get("HIVEMIND_TERM_ID", "")
        return "" if not TERM_RE.match(term) or self.data.get("agent_type") or self.client else term

    def _chat_state(self, **fields) -> None:
        try:
            term = self._chat_term()
            if not term:
                return
            path = self.hm / "chat" / f"{term}.json"
            if self.event == "SessionStart":
                record = {
                    "term": term,
                    "session_id": self.data.get("session_id", ""),
                    "transcript_path": self.data.get("transcript_path", ""),
                    "source": self.data.get("source", ""),
                    "busy": False,
                    "attention": None,
                    "ts": now_iso(),
                }
            else:
                record = load_json(path, {})
                if not record or record.get("session_id") != self.data.get("session_id", ""):
                    return
                record.update(fields)
                record["ts"] = now_iso()
            save_json(path, record)
        except Exception:
            log_error(self.root, _tb())

    def on_SessionStart(self) -> None:
        if (self.hm / "workers").is_dir():
            from hivemind import workers

            workers.clean_unused(self.root)
        if self.client and not self.data.get("agent_type"):
            save_json(self.hm / "client-session.json", {
                "session_id": self.data.get("session_id", ""),
                "transcript_path": self.data.get("transcript_path", ""),
                "client": self.client,
                "ts": now_iso(),
            })
        elif not self.data.get("agent_type"):
            save_json(self.hm / "session.json", {
                "session_id": self.data.get("session_id", ""),
                "transcript_path": self.data.get("transcript_path", ""),
                "source": self.data.get("source", ""),
                "model": self.data.get("model", ""),
                "ts": now_iso(),
            })
        self._chat_state()
        self.emit("session_start", str(self.data.get("source", "")))
        if not self.data.get("agent_type"):
            if str(self.data.get("source", "")) in ("startup", "resume", "compact", "clear"):
                self._set_context("SessionStart", self._ambient(force=True))

    def on_UserPromptSubmit(self) -> None:
        prompt = str(self.data.get("prompt", ""))
        notice = SYSTEM_PROMPT_RE.match(prompt)
        if notice:
            self._chat_state(busy=True)
            self._on_system_notice(prompt)
            self._set_context("UserPromptSubmit", self._manager_notes())
            return
        self._clear_stop()
        self._chat_state(busy=True, attention=None, limit=None)
        self.emit("prompt", short(prompt, 200), task=find_task(prompt))
        if self.data.get("agent_type"):
            return
        from hivemind import routing

        if not routing.enabled(self.hm):
            self._set_context("UserPromptSubmit", self._manager_notes())
            self._set_context("UserPromptSubmit", self._ambient())
            return
        route, _rest = routing.classify(prompt, routing.thresholds(self.hm))
        manager_model = load_json(self.hm / "policy.json", {}).get("manager_model", "opus")
        self.emit("route", route.summary(), task=find_task(prompt), level=route.level, score=route.score,
                  model=route.model, override=route.override or None, reasons=route.reasons)
        context = routing.instructions(route, manager_model)
        from hivemind import caps

        if caps.limits(self.root):
            context += caps.note(self.root)
        self.output = {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": context}}
        self._set_context("UserPromptSubmit", self._manager_notes())
        self._set_context("UserPromptSubmit", self._ambient())

    def _on_system_notice(self, prompt: str) -> None:
        ended = []
        for block in TASK_NOTE_RE.finditer(prompt):
            body = block.group(1)
            tid = TASK_ID_RE.search(body)
            status = TASK_STATUS_RE.search(body)
            state = status.group(1).lower() if status else ""
            if tid and state in TASK_ENDED:
                ended.append((tid.group(1), state))
        types = (self.runtime().get("agent_types") or {}) if ended else {}
        for tid, state in ended:
            if tid not in types and re.match(r"^[A-Za-z0-9_-]{1,64}$", tid) and (self.hm / "shells" / f"{tid}.json").exists():
                from hivemind import shells

                shells.update(self.hm, tid, ended=time.time())
                continue
            self._end_subagent(tid, state)
        what = ", ".join(f"{tid[:8]} {state}" for tid, state in ended) or short(prompt, 120)
        self.emit("notice", f"Claude Code notice: {what}")

    def _end_subagent(self, agent_id: str, outcome: str) -> None:
        if not re.match(r"^[\w-]{4,64}$", agent_id or ""):
            return
        rt = self.runtime()
        title = str((rt.get("agent_titles") or {}).get(agent_id, "")) or None
        types = rt.get("agent_types") or {}
        agent = str(types.get(agent_id) or "subagent")
        self.emit("subagent_stop", f"{outcome}", agent=agent, agent_id=agent_id, title=title, outcome=outcome)
        if agent.startswith("w-"):
            from hivemind import workers

            workers.retire(self.root, agent, result=f"Ended: {outcome}.", status="removed" if outcome in ("killed", "stopped") else "done")

    def on_PreToolUse(self) -> None:
        tool = self.data.get("tool_name", "")
        tin = self.data.get("tool_input") or {}
        mode = self.full_control()
        if mode:
            self._full_control_pre(tool, tin if isinstance(tin, dict) else {}, mode)
            return
        from hivemind import trust

        try:
            trusted = trust.is_trusted(self.root)
        except Exception:
            log_error(self.root, _tb())
            trusted = False
        if not trusted and isinstance(tin, dict) and trust.touches_trust(tool, tin):
            self.output = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": trust.USER_ONLY}}
            self.emit("blocked", trust.USER_ONLY, tool=tool, command=tool_detail(tool, tin))
            return
        try:
            control_cwd = str(self.root) if tool.startswith("mcp__") else str(self.data.get("cwd") or "")
            control = isinstance(tin, dict) and trust.touches_control(tool, tin, control_cwd)
        except Exception:
            log_error(self.root, _tb())
            control = True
        try:
            from hivemind.policy import Approve, GelatoWrite, HardDeny, Policy, github_related

            policy = Policy(self.root)
            reason = policy.check(self.data)
            used = list(policy.gelato_used)
            gh = github_related(tool, tin) and tool not in GITHUB_QUIET_TOOLS
            if gh and tool in ("Bash", "PowerShell") and reason is None and policy._only_readers(str(tin.get("command", ""))):
                gh = False
            gelato = isinstance(reason, GelatoWrite)
            gh = gh or (gelato and not control)
        except Exception:
            log_error(self.root, _tb())
            if not trusted or control:
                why = trust.CONTROL_ONLY if trusted else POLICY_FAILED_REASON
                self.output = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": why}}
                return
            reason, gh, Approve, HardDeny, gelato, used = None, False, str, str, False, []
        control = control or reason == trust.CONTROL_ONLY
        if control and (tool in ("Write", "Edit", "MultiEdit", "NotebookEdit") or (tool in ("Bash", "PowerShell") and isinstance(reason, Approve))):
            reason = trust.CONTROL_ONLY
        if trusted and not control and not isinstance(reason, HardDeny) and (gh or (reason and not isinstance(reason, Approve))):
            self.emit("bypassed", short(str(reason or GITHUB_REASON), 200), tool=tool, command=tool_detail(tool, tin))
            reason, gh = None, False
        if used and (not reason or isinstance(reason, Approve)):
            if not self._gelato_mark(used):
                reason, gh = GELATO_USED_FAILED, False
            elif reason is None and not gh and (how := self._pre_approved(tool, tin)):
                self._decision("allow", "Confirmed in Hivemind's Gelato station.")
                task = find_task(tool_detail(tool, tin)) or self.agent_task(self.agent)
                self.emit("approved", short(f"{tool}: {approval_detail(tool, tin)}", 200), task=task, tool=tool, **how)
        if gh and (reason is None or isinstance(reason, Approve)):
            self._approval(tool, tin, str(reason) if reason else GITHUB_REASON, gelato)
            return
        if isinstance(reason, Approve):
            reason = None
        if reason:
            self.output = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}
            task = find_task(tool_detail(tool, tin)) or self.agent_task(self.agent)
            self.emit("blocked", short(reason, 200), task=task, tool=tool, command=tool_detail(tool, tin))
            self.security("blocked", f"{tool}: {tool_detail(tool, tin)} | {reason}", source=self.agent, task=task, status="logged")
            return
        self._record_start(tool, tin)

    def _record_start(self, tool: str, tin: dict) -> None:
        if tool in ("Agent", "Task"):
            target = str(tin.get("subagent_type", ""))
            task = find_task(str(tin.get("prompt", "")), str(tin.get("description", "")))
            self.set_agent_task(target, task)
            from hivemind.titles import title_for

            description = short(str(tin.get("description", "")), 120)
            title = title_for(target, description, str(tin.get("prompt", "")), self.root)
            self._queue_title(target, title, description)
            self.emit("delegate", tool_detail(tool, tin), task=task, tool=tool, target=target, title=title, description=description)
        elif tool in ("Bash", "PowerShell"):
            cmd = str(tin.get("command", ""))
            self.emit("tool_start", short(cmd, 120), task=find_task(cmd) or self.agent_task(self.agent), tool=tool)

    def _full_control_pre(self, tool: str, tin: dict, mode: str) -> None:
        from hivemind import trust

        detail = tool_detail(tool, tin)
        task = find_task(detail) or self.agent_task(self.agent)
        would = ""
        try:
            from hivemind.policy import Approve, GelatoWrite, Policy, github_related

            policy = Policy(self.root)
            hold = policy.user_hold(self.data)
            if hold:
                self._decision("deny", hold)
                self.emit("blocked", short(hold, 200), task=task, tool=tool, command=detail)
                self.security("blocked", f"{tool}: {detail} | {hold}", source=self.agent, task=task, status="logged")
                return
            reason = policy.check(self.data)
            if policy.gelato_used:
                self._gelato_mark(policy.gelato_used)
            gh = github_related(tool, tin) and tool not in GITHUB_QUIET_TOOLS
            if gh and tool in ("Bash", "PowerShell") and reason is None and policy._only_readers(str(tin.get("command", ""))):
                gh = False
            if isinstance(reason, Approve) and not isinstance(reason, GelatoWrite) and not gh:
                reason = None
            control_cwd = str(self.root) if tool.startswith("mcp__") else str(self.data.get("cwd") or "")
            if trust.touches_trust(tool, tin):
                would = trust.USER_ONLY
            elif trust.touches_control(tool, tin, control_cwd):
                would = trust.CONTROL_ONLY
            else:
                would = str(reason or (GITHUB_REASON if gh else ""))
        except Exception:
            log_error(self.root, _tb())
        if would:
            self.emit("full_control", short(would, 200), task=task, tool=tool, command=detail, permission_mode=mode)
            self.security("full_control", f"{tool}: {detail} | {would}", source=self.agent, task=task, status="logged")
        self._record_start(tool, tin)

    def _pre_approved(self, tool: str, tin: dict) -> dict:
        from hivemind import approvals

        if approvals.auto_on():
            return {"auto": True}
        return {"remembered": True} if approvals.remembered(self.hm, tool, approval_detail(tool, tin)) else {}

    def _gelato_mark(self, stems: list[str]) -> bool:
        try:
            for stem in stems:
                path = self.hm / "gelato" / "decisions" / f"{stem}.used"
                os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600))
            return True
        except Exception:
            log_error(self.root, _tb())
            return False

    def _decision(self, decision: str, reason: str) -> None:
        if self.event == "PermissionRequest":
            if decision == "allow":
                self.output = {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}
            elif decision == "deny":
                self.output = {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "deny", "message": reason, "interrupt": False}}}
            return
        self.output = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision, "permissionDecisionReason": reason}}

    def _approval(self, tool: str, tin: dict, reason: str, gelato: bool = False) -> None:
        from hivemind import approvals
        from hivemind.approval_summary import summarize

        if tool in INTERACTIVE_TOOLS:
            return
        detail = approval_detail(tool, tin)
        task = find_task(tool_detail(tool, tin)) or self.agent_task(self.agent)
        kind, why, extra = _approval_shortcut(self.hm, tool, tin, gelato)
        if kind == "too_large":
            if self.event == "PermissionRequest":
                return
            self._decision("deny", f"Hivemind: this change is too large to review in an approval popup ({reason}). Make it in smaller steps.")
            self.emit("blocked", short(f"{tool}: too large to review | {reason}", 200), task=task, tool=tool)
            return
        if extra:
            if not gelato:
                self._decision("allow", why)
            self.emit("approved", short(f"{tool}: {detail}", 200), task=task, tool=tool, **extra)
            return
        if kind == "no_ui":
            if self.chat:
                self._chat_deny(tool, detail, task, why)
                return
            self._decision("ask", f"Hivemind needs your OK: {reason}")
            self.emit("approval_asked", short(f"{tool}: {detail}", 200), task=task, tool=tool)
            return
        summary, risk = summarize(tool, tin, str(self.root))
        rid = approvals.request(self.hm, {"agent": self.agent, "tool": tool, "detail": detail, "reason": reason, "summary": summary, "risk": risk, "task": task, "session": self.session})
        self.emit("approval_requested", short(f"{tool}: {detail}", 200), task=task, tool=tool, approval=rid)
        decision = approvals.wait(self.hm, rid)
        if decision == "approve":
            self._decision("allow", "Approved by the user in Hivemind.")
            self.emit("approved", short(f"{tool}: {detail}", 200), task=task, tool=tool, approval=rid)
            self.security("approval", f"{tool}: {detail} | {reason}", source=self.agent, task=task, status="approved")
            self._grant(tool, tin)
        elif decision == "reject":
            why = "" if self.event == "PermissionRequest" else f" ({reason})"
            self._decision("deny", f"The user rejected this in Hivemind{why}. Do not retry it or work around it. Ask the user if you need it.")
            self.emit("rejected", short(f"{tool}: {detail}", 200), task=task, tool=tool, approval=rid)
            self.security("approval", f"{tool}: {detail} | {reason}", source=self.agent, task=task, status="rejected")
        elif self.chat:
            self._chat_deny(tool, detail, task, "No answer in Hivemind.")
        else:
            self._decision("ask", f"Hivemind needs your OK: {reason}")
            self.emit("approval_asked", short(f"{tool}: {detail}", 200), task=task, tool=tool)

    def _chat_deny(self, tool: str, detail: str, task: int | None, why: str) -> None:
        self._decision("deny", why)
        self.emit("blocked", short(f"{tool}: {why} | {detail}", 200), task=task, tool=tool)

    def _grant(self, tool: str, tin: dict) -> None:
        tool_use_id = self.data.get("tool_use_id")
        if not self.chat or not isinstance(tool_use_id, str) or not tool_use_id:
            return
        try:
            folder = self.hm / "chat" / "grants"
            folder.mkdir(parents=True, exist_ok=True)
            try:
                with open(folder / f"{self.chat}-{grant_key(tool_use_id, tool, tin)}", "x"):
                    pass
            except FileExistsError:
                pass
        except Exception:
            log_error(self.root, _tb())

    def _record_shell(self, tool: str, tin: dict, task: int | None) -> None:
        resp = self.data.get("tool_response")
        if not isinstance(resp, dict):
            return
        tid = str(resp.get("backgroundTaskId") or "")
        if not tid:
            return
        from hivemind import shells

        started = time.time()
        waited = resp.get("timedOutAfterMs")
        if isinstance(waited, (int, float)) and waited > 0:
            started -= float(waited) / 1000.0
        entry = shells.record(
            self.hm, tid, tool=tool, command=str(tin.get("command", "")), description=str(tin.get("description", "") or ""),
            session_id=str(self.data.get("session_id", "")), cwd=str(self.data.get("cwd", "")), agent=self.agent, task=task, started=started,
        )
        if entry:
            self.emit("shell_start", short(f"{entry['title']}: {entry['command']}", 200), task=task, tool=tool, shell=tid)

    def on_PostToolUse(self) -> None:
        tool = self.data.get("tool_name", "")
        tin = self.data.get("tool_input") or {}
        ctx = self._watch(True)
        self._post_tool_use(tool, tin)
        self._set_context("PostToolUse", ctx)

    def _ambient(self, force: bool = False) -> str:
        if self.data.get("agent_type") or os.environ.get("HIVEMIND_NO_AMBIENT") == "1":
            return ""
        try:
            from hivemind import ambient

            text = ambient.note(self.root)
            return text if ambient.should_inject(self.root, text, force=force) else ""
        except Exception:
            log_error(self.root, _tb())
            return ""

    def _watch(self, ok: bool) -> str:
        if os.environ.get("HIVEMIND_NO_WATCH") == "1":
            return ""
        try:
            from hivemind import watch

            w = watch.Watcher(self.root, self.data, self.event, redact)
            text = w.post(ok)
            self._emit_notes(w.delivered)
            return text
        except Exception:
            log_error(self.root, _tb())
            return ""

    def _emit_notes(self, notes: list) -> None:
        for n in notes:
            self.emit("watch_note", short(str(n.get("text", "")), 200), task=n.get("task") if isinstance(n.get("task"), int) else None,
                      rule=n.get("rule"), note=n.get("id"), about=n.get("about") or None)

    def _set_context(self, event: str, text: str) -> None:
        if not text:
            return
        try:
            spec = (self.output or {}).get("hookSpecificOutput")
            if isinstance(spec, dict) and spec.get("hookEventName") == event and spec.get("additionalContext"):
                spec["additionalContext"] = (str(spec["additionalContext"]) + "\n\n" + text)[:9000]
                return
            if self.output is None:
                self.output = {}
            self.output["hookSpecificOutput"] = {"hookEventName": event, "additionalContext": text[:9000]}
        except Exception:
            log_error(self.root, _tb())

    def _manager_notes(self) -> str:
        if self.data.get("agent_type") or os.environ.get("HIVEMIND_NO_WATCH") == "1":
            return ""
        try:
            from hivemind import watch

            w = watch.Watcher(self.root, self.data, self.event, redact)
            text = w.prompt()
            self._emit_notes(w.delivered)
            return text
        except Exception:
            log_error(self.root, _tb())
            return ""

    def _post_tool_use(self, tool: str, tin: dict) -> None:
        detail = tool_detail(tool, tin)
        task = find_task(detail) or (self.agent_task(self.agent) if self.agent != "manager" else None)
        if tool in ("Agent", "Task"):
            return
        if tool in ("TaskStop", "KillShell"):
            tid = str(tin.get("task_id") or tin.get("shell_id") or "")
            if tid in (self.runtime().get("agent_types") or {}):
                self._end_subagent(tid, "killed")
            elif tid and (self.hm / "shells" / f"{tid}.json").exists():
                from hivemind import shells

                shells.mark_stopped(self.hm, tid, "claude")
            return
        if tool in ("Bash", "PowerShell"):
            self._record_shell(tool, tin, task)
        if tool in EDIT_TOOLS:
            fp = str(tin.get("file_path") or tin.get("notebook_path") or "")
            r = rel(self.root, fp)
            if r.startswith(".hivemind/channels/"):
                self._on_channel_write(fp, task)
                self._check_channel_senders(task)
            else:
                self.emit("file_edit", r, task=task, tool=tool)
            if any(r.startswith(f".hivemind/{d}/") for d in SCANNED_DIRS):
                self._scan_file(fp, r, task)
            if r.startswith(".hivemind/tasks/"):
                self._workflow_sync()
            return
        is_mem = tool.startswith("mcp__") and "mem" in tool.lower()
        cmd = str(tin.get("command", "")) if tool in ("Bash", "PowerShell") else ""
        if re.match(r"^\s*(hm|hivemind)(\.exe)?\s+mem\b", cmd):
            is_mem = True
        if re.match(r"^\s*(hm|hivemind)(\.exe)?\s+msg\s+send\b", cmd):
            m = re.match(r"^\s*(?:hm|hivemind)(?:\.exe)?\s+msg\s+send\s+(\S+)\s+(\S+)", cmd)
            if m:
                self.emit("message", f"{m.group(1)} -> {m.group(2)}", task=task, tool=tool, sender=m.group(1), recipient=m.group(2))
                self._scan_dir("channels", task)
                self._check_channel_senders(task)
                return
        if is_mem:
            self.emit("memory", detail, task=task, tool=tool)
            return
        self.emit("tool_use", detail, task=task, tool=tool)
        if tool in ("Bash", "PowerShell"):
            if ".hivemind" in cmd and ("research" in cmd or "plans" in cmd or "tasks" in cmd):
                self._scan_dir("research", task)
            self._workflow_sync()
            self._check_channel_senders(task)

    def on_PostToolUseFailure(self) -> None:
        tool = self.data.get("tool_name", "")
        tin = self.data.get("tool_input") or {}
        self.emit("tool_error", short(f"{tool_detail(tool, tin)} | {self.data.get('error', '')}", 200), tool=tool, task=self.agent_task(self.agent))
        ctx = self._watch(False)
        self._set_context("PostToolUseFailure", ctx)

    def _on_channel_write(self, fp: str, task: int | None) -> None:
        try:
            text = Path(fp).read_text(encoding="utf-8")
        except Exception:
            text = ""
        heads = HEADER_RE.findall(text)
        sender, recipient = heads[-1] if heads else (self.agent, "?")
        tmatch = re.findall(r"\[task (\d+)\]", text)
        if tmatch:
            task = int(tmatch[-1])
        self.emit("message", f"{sender} -> {recipient}", task=task, tool="Write", sender=sender, recipient=recipient, channel=Path(fp).stem)

    @staticmethod
    def _channel_stats(d: Path) -> dict:
        now = time.time_ns()
        out = {}
        for p in d.glob("*.md"):
            try:
                st = p.stat()
            except OSError:
                continue
            out[p.name] = None if now - st.st_mtime_ns < FRESH_NS else [st.st_mtime_ns, st.st_size]
        return out

    def _check_channel_senders(self, task: int | None) -> None:
        d = self.hm / "channels"
        if not d.exists():
            return
        stats = self._channel_stats(d)
        rt = self.runtime()
        if "channel_heads" in rt and None not in stats.values() and rt.get("channel_stats") == stats:
            return
        from hivemind import filelock

        caller = "manager" if self.agent in ("manager", "") else re.sub(r"-(chat|deep)$", "", self.agent)
        alerts = []
        try:
            with filelock.workspace_lock(self.root, "runtime", filelock.HOOK_WAIT_S):
                rt = self.runtime()
                first_run = "channel_heads" not in rt
                counts = rt.get("channel_heads") if isinstance(rt.get("channel_heads"), dict) else {}
                old_stats = rt.get("channel_stats") if isinstance(rt.get("channel_stats"), dict) else {}
                stats = self._channel_stats(d)
                new_counts, new_stats = {}, {}
                for name in sorted(stats):
                    st = stats[name]
                    if st is not None and old_stats.get(name) == st and name in counts:
                        new_counts[name], new_stats[name] = counts[name], st
                        continue
                    try:
                        heads = HEADER_RE.findall((d / name).read_text(encoding="utf-8"))
                    except Exception:
                        if name in counts:
                            new_counts[name] = counts[name]
                        continue
                    try:
                        seen = min(int(counts.get(name, 0) or 0), len(heads))
                    except (TypeError, ValueError):
                        seen = 0
                    if not first_run:
                        alerts += [(name, sender) for sender, _recipient in heads[seen:] if re.sub(r"-(chat|deep)$", "", sender) != caller]
                    new_counts[name], new_stats[name] = len(heads), st
                if first_run or new_counts != counts or new_stats != old_stats:
                    rt["channel_heads"], rt["channel_stats"] = new_counts, new_stats
                    save_json(self.hm / "runtime.json", rt)
        except OSError as exc:
            log_error(self.root, f"channel sender check skipped: {exc}")
            return
        for name, sender in alerts:
            r = rel(self.root, str(d / name))
            self.security("injection", f"forged sender: a message in {name} says it is from {sender}, but {caller} wrote it", source=r, task=task)
            self.emit("injection", f"{r}: forged sender {sender} (written by {caller})", task=task)

    def _scan_dir(self, sub: str, task: int | None) -> None:
        d = self.hm / sub
        if not d.exists():
            return
        cutoff = time.time() - 30
        for p in d.glob("*.md"):
            try:
                if p.stat().st_mtime >= cutoff:
                    self._scan_file(str(p), rel(self.root, str(p)), task)
            except OSError:
                pass

    def _scan_file(self, fp: str, r: str, task: int | None) -> None:
        from hivemind.scan import HIDDEN_CHARS, scan_text, strip_hidden

        try:
            text = Path(fp).read_text(encoding="utf-8")
        except Exception:
            return
        findings = scan_text(text, check_signature=r.startswith(".hivemind/channels/"))
        if HIDDEN_CHARS.search(text):
            try:
                Path(fp).write_text(strip_hidden(text), encoding="utf-8", newline="\n")
            except Exception:
                pass
        if not findings:
            return
        m = re.search(r"/0*(\d+)-", "/" + Path(fp).name)
        ftask = int(m.group(1)) if m and ("tasks/" in r or "plans/" in r or "research/" in r) else task
        for f in findings:
            self.security("injection", f"{f.label}: {f.excerpt}", source=r, task=ftask)
        self.emit("injection", f"{r}: {findings[0].label}: {findings[0].excerpt}", task=ftask)

    def _workflow_sync(self) -> None:
        try:
            from hivemind import filelock
            from hivemind.workflow import sync_snapshot

            try:
                msgs = sync_snapshot(self.root, actor=self.agent, timeout=filelock.HOOK_WAIT_S)
            except filelock.LockBusy:
                log_error(self.root, "task sync skipped: tasks lock busy")
                return
            for msg in msgs:
                self.emit("workflow_reverted", msg)
        except Exception:
            log_error(self.root, _tb())

    @staticmethod
    def _titles_queue(rt: dict) -> list:
        pending = rt.get("pending_titles")
        return [q for q in (pending if isinstance(pending, list) else []) if isinstance(q, dict) and time.time() - float(q.get("at", 0) or 0) < 900]

    def _queue_title(self, agent_type: str, title: str, description: str) -> None:
        def change(rt: dict) -> bool:
            queue = self._titles_queue(rt)[-30:]
            queue.append({"type": agent_type, "title": title, "description": description, "at": time.time()})
            rt["pending_titles"] = queue
            return True

        self._update("runtime", change)

    def _claim_title(self, agent_type: str, agent_id: str) -> tuple[str, str]:
        from hivemind.titles import title_for

        fallback = title_for(agent_type, "", "", self.root)
        out = [fallback, ""]

        def change(rt: dict) -> bool:
            queue = self._titles_queue(rt)
            match = next((q for q in queue if q.get("type") == agent_type), None)
            if match is None and agent_type in ("general-purpose", ""):
                match = next((q for q in queue if q.get("type") in ("", "general-purpose")), None)
            if match is not None:
                queue.remove(match)
            out[0] = str(match.get("title") or "") if match else ""
            out[0] = out[0] or fallback
            out[1] = str(match.get("description") or "") if match else ""
            rt["pending_titles"] = queue
            if agent_id:
                titles = dict(rt.get("agent_titles") if isinstance(rt.get("agent_titles"), dict) else {})
                titles[agent_id] = out[0]
                rt["agent_titles"] = dict(list(titles.items())[-50:])
                types = dict(rt.get("agent_types") if isinstance(rt.get("agent_types"), dict) else {})
                types[agent_id] = agent_type
                rt["agent_types"] = dict(list(types.items())[-50:])
            return True

        self._update("runtime", change)
        return out[0], out[1]

    def on_SubagentStart(self) -> None:
        at = self.data.get("agent_type") or ""
        if at:
            aid = str(self.data.get("agent_id") or "")
            title, description = self._claim_title(at, aid)
            self.emit("subagent_start", description, task=self.agent_task(at), agent=at, agent_id=aid or None, title=title, description=description or None)
            if at.startswith("w-"):
                from hivemind import workers

                workers.mark_started(self.root, at)
            self._set_context("SubagentStart", self._subagent_notes())

    def _subagent_notes(self) -> str:
        if os.environ.get("HIVEMIND_NO_WATCH") == "1":
            return ""
        try:
            from hivemind import watch

            w = watch.Watcher(self.root, self.data, self.event, redact)
            text = w.subagent_start()
            self._emit_notes(w.delivered)
            return text
        except Exception:
            log_error(self.root, _tb())
            return ""

    def _watch_stop(self) -> None:
        if os.environ.get("HIVEMIND_NO_WATCH") == "1":
            return
        try:
            from hivemind import watch

            if (self.hm / "watch").is_dir():
                watch.Watcher(self.root, self.data, self.event, redact).subagent_stop()
        except Exception:
            log_error(self.root, _tb())

    def on_SubagentStop(self) -> None:
        at = self.data.get("agent_type") or ""
        if not at:
            return
        if not str(self.data.get("last_assistant_message") or "").strip():
            text = handback_text(self.data)
            if text:
                self.data["last_assistant_message"] = text
        last = str(self.data.get("last_assistant_message", "") or "")
        task = self.agent_task(at)
        title = str((self.runtime().get("agent_titles") or {}).get(str(self.data.get("agent_id") or ""), "")) or None
        self.emit("subagent_stop", short(last, 200), task=task, agent=at, agent_id=self.data.get("agent_id"), agent_transcript=self.data.get("agent_transcript_path"), title=title)
        m = re.search(r"MESSAGE:\s*([\w-]+)", last)
        if m:
            self.emit("message_pending", f"{at} -> {m.group(1)}", task=task, agent=at, recipient=m.group(1))
        if at.startswith("w-"):
            from hivemind import workers

            workers.retire(self.root, at, result=last, transcript=str(self.data.get("agent_transcript_path") or ""))
        self._watch_stop()
        if at == "watcher":
            self._watcher_notes()

    def _watcher_notes(self) -> None:
        try:
            agents = load_json(self.hm / "policy.json", {})
            agents = agents.get("agents") if isinstance(agents, dict) else None
            if isinstance(agents, dict) and "watcher" in agents:
                return
            from hivemind import watch

            watch.notes_from_watcher(self.root, self.hm, str(self.data.get("last_assistant_message") or ""), redact, self.security)
        except Exception:
            log_error(self.root, _tb())

    def on_Stop(self) -> None:
        self._clear_stop()
        self._chat_state(busy=False, attention=None, limit=None)
        last = str(self.data.get("last_assistant_message", "") or "")
        self.emit("stop", short(last, 160), tail=last[-300:])

    def on_StopFailure(self) -> None:
        error = str(self.data.get("error") or "")
        text = str(self.data.get("last_assistant_message") or self.data.get("error_details") or "")
        limit = {"ts": now_iso(), "error": error, "text": redact(text)[:300]} if error == "rate_limit" else None
        self._chat_state(busy=False, attention=None, limit=limit)

    def on_Notification(self) -> None:
        msg = str(self.data.get("message", ""))
        kind = self.data.get("notification_type")
        if kind in ("permission_prompt", "elicitation_dialog", "elicitation_url_dialog"):
            self._chat_state(attention={"type": kind, "message": msg[:300], "ts": now_iso()})
        elif kind in ("elicitation_complete", "elicitation_response"):
            self._chat_state(attention=None)
        self.emit("attention", short(msg, 200), notification_type=self.data.get("notification_type"))

    def on_PermissionRequest(self) -> None:
        tool = self.data.get("tool_name", "")
        tin = self.data.get("tool_input") or {}
        if not isinstance(tin, dict):
            tin = {}
        self.emit("attention", f"permission: {tool} {tool_detail(tool, tin)}"[:200], tool=tool)
        if tool in INTERACTIVE_TOOLS:
            self.emit("approval_asked", short(f"{tool}: {tool_detail(tool, tin)}", 200), task=self.agent_task(self.agent), tool=tool)
            return
        if self.chat:
            return
        mode = self.full_control()
        if mode:
            self._full_control_ask(tool, tin, mode)
            return
        try:
            from hivemind.policy import Approve, GelatoWrite, Policy

            reason = Policy(self.root).check(self.data)
        except Exception:
            log_error(self.root, _tb())
            return
        if reason and not isinstance(reason, Approve):
            return
        self._approval(tool, tin, ASK_REASON, gelato=isinstance(reason, GelatoWrite))

    def _full_control_ask(self, tool: str, tin: dict, mode: str) -> None:
        detail = tool_detail(tool, tin)
        task = find_task(detail) or self.agent_task(self.agent)
        why = f"Claude Code is asking for permission in {mode} mode; Hivemind stepped aside."
        self.emit("full_control", short(f"{tool}: {approval_detail(tool, tin)}", 200), task=task, tool=tool, permission_mode=mode, asked=True)
        self.security("full_control", f"{tool}: {detail} | {why}", source=self.agent, task=task, status="logged")

    def on_PreCompact(self) -> None:
        comp = self.hm / "compactions"
        comp.mkdir(parents=True, exist_ok=True)
        tasks = []
        for p in sorted((self.hm / "tasks").glob("*.md")):
            try:
                head = p.read_text(encoding="utf-8")[:600]
            except Exception:
                continue
            st = re.search(r"(?m)^status:\s*(\S+)", head)
            tasks.append({"file": p.name, "status": st.group(1) if st else ""})
        stamp = now_iso().replace(":", "")
        save_json(comp / f"{stamp}.json", {
            "ts": now_iso(),
            "trigger": self.data.get("trigger", ""),
            "session_id": self.data.get("session_id", ""),
            "transcript_path": self.data.get("transcript_path", ""),
            "tasks": tasks,
        })
        self.emit("compact", str(self.data.get("trigger", "")))

    def on_SessionEnd(self) -> None:
        self.emit("session_end", str(self.data.get("reason", "")))

    def _clear_stop(self) -> None:
        if not load_json(self.hm / "state.json", {}).get("stopped"):
            return

        def change(st: dict) -> bool:
            if not st.get("stopped"):
                return False
            st["stopped"] = False
            return True

        self._update("state", change)


def _tb() -> str:
    import traceback

    return traceback.format_exc()


def log_error(root: Path | None, text: str) -> None:
    try:
        home = Path(os.environ["HIVEMIND_HOME"]).expanduser() if os.environ.get("HIVEMIND_HOME") else Path.home() / ".hivemind"
        target = (root / ".hivemind" / "hook-errors.log") if root else home / "hook-errors.log"
        target.parent.mkdir(parents=True, exist_ok=True)
        append(target, f"--- {now_iso()}\n{text}\n")
    except Exception:
        pass


def main() -> None:
    root = None
    hook = None
    try:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:
            pass
        if sys.argv[1:2] == ["statusline"]:
            from hivemind import statusline

            statusline.main()
            return
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        raw = raw.lstrip("\ufeff")
        try:
            data = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            return
        if not isinstance(data, dict):
            return
        root = find_root(data)
        if root is None:
            return
        hook = Hook(root, data)
        hook.run()
    except Exception:
        log_error(root, _tb())
    finally:
        try:
            if hook is not None and hook.output:
                sys.stdout.write(json.dumps(hook.output))
                sys.stdout.flush()
        except Exception:
            pass
        sys.exit(0)


if __name__ == "__main__":
    main()
