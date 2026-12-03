from __future__ import annotations

import json
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from hivemind.paths import claude_home, encode_project_dir

TASK_RE = re.compile(r"\btask[ #:-]*0*(\d{1,5})\b|tasks[/\\]0*(\d{1,5})-", re.I)


@dataclass
class SessionInfo:
    session_id: str
    path: Path
    started: str = ""
    updated: float = 0.0
    first_prompt: str = ""
    title: str = ""
    tasks: list[int] = field(default_factory=list)
    context_tokens: int = 0
    total_tokens: int = 0


@dataclass
class Usage:
    by_day: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    by_model: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    by_agent: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    by_hour: dict[int, int] = field(default_factory=lambda: defaultdict(int))
    total: int = 0


def project_dir_for(root: Path, home: Path) -> Path:
    return Path(home) / "projects" / encode_project_dir(Path(root).resolve())


def project_dir(root: Path) -> Path:
    return project_dir_for(root, claude_home())


def list_session_files(root: Path) -> list[Path]:
    d = project_dir(root)
    if not d.exists():
        return []
    files = [p for p in d.glob("*.jsonl") if re.match(r"^[0-9a-f-]{36}\.jsonl$", p.name)]
    return sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)


def _iter_lines(path: Path, max_bytes: int | None = None):
    try:
        with open(path, "rb") as fh:
            if max_bytes:
                size = path.stat().st_size
                if size > max_bytes:
                    fh.seek(size - max_bytes)
                    fh.readline()
            for raw in fh:
                try:
                    yield json.loads(raw)
                except Exception:
                    continue
    except OSError:
        return


def _usage_total(u: dict) -> int:
    return int(u.get("input_tokens", 0) or 0) + int(u.get("output_tokens", 0) or 0) + int(u.get("cache_read_input_tokens", 0) or 0) + int(u.get("cache_creation_input_tokens", 0) or 0)


def _context(u: dict) -> int:
    return int(u.get("input_tokens", 0) or 0) + int(u.get("cache_read_input_tokens", 0) or 0) + int(u.get("cache_creation_input_tokens", 0) or 0)


def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                return str(part.get("text", ""))
    return ""


def session_info(path: Path, deep: bool = False) -> SessionInfo:
    info = SessionInfo(session_id=path.stem, path=path, updated=path.stat().st_mtime)
    tasks: set[int] = set()
    seen_ids: set[str] = set()
    for i, obj in enumerate(_iter_lines(path)):
        if not info.started and obj.get("timestamp"):
            info.started = obj["timestamp"]
        kind = obj.get("type")
        if kind in ("ai-title", "custom-title"):
            raw = obj.get("aiTitle" if kind == "ai-title" else "customTitle")
            if isinstance(raw, str) and raw.strip():
                info.title = re.sub(r"\s+", " ", raw).strip()[:120]
        if obj.get("type") == "user" and not info.first_prompt:
            msg = obj.get("message") or {}
            text = _text_of(msg.get("content"))
            if text and not text.startswith("<") and not obj.get("isMeta"):
                info.first_prompt = re.sub(r"\s+", " ", text)[:120]
        if obj.get("type") == "assistant":
            msg = obj.get("message") or {}
            u = msg.get("usage") or {}
            mid = msg.get("id", "")
            if u and mid not in seen_ids:
                seen_ids.add(mid)
                info.total_tokens += _usage_total(u)
                ctx = _context(u)
                if ctx:
                    info.context_tokens = ctx
        if deep or i < 4000:
            text = json.dumps(obj.get("message", ""))[:4000] if obj.get("type") in ("user", "assistant") else ""
            for m in TASK_RE.finditer(text):
                tasks.add(int(m.group(1) or m.group(2)))
    info.tasks = sorted(tasks)[:20]
    return info


def list_sessions(root: Path, limit: int = 30) -> list[SessionInfo]:
    return [session_info(p) for p in list_session_files(root)[:limit]]


def context_tokens(transcript: Path) -> int:
    last = 0
    for obj in _iter_lines(transcript, max_bytes=2_000_000):
        if obj.get("type") == "assistant":
            u = (obj.get("message") or {}).get("usage") or {}
            ctx = _context(u)
            if ctx:
                last = ctx
    return last


def usage(root: Path, days: int = 14) -> Usage:
    result = Usage()
    cutoff = datetime.now(UTC).timestamp() - days * 86400
    files: list[tuple[Path, str]] = []
    for p in list_session_files(root):
        if p.stat().st_mtime < cutoff:
            continue
        files.append((p, "manager"))
        sub = p.with_suffix("") / "subagents"
        if sub.exists():
            for sp in sub.glob("*.jsonl"):
                files.append((sp, ""))
    for path, agent in files:
        seen: set[str] = set()
        name = agent
        for obj in _iter_lines(path):
            if not name:
                name = obj.get("agentType") or obj.get("agent_type") or obj.get("agentName") or ""
            if obj.get("type") != "assistant":
                continue
            msg = obj.get("message") or {}
            u = msg.get("usage") or {}
            mid = msg.get("id", "")
            if not u or mid in seen:
                continue
            seen.add(mid)
            total = _usage_total(u)
            ts = obj.get("timestamp", "")
            try:
                dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            except ValueError:
                continue
            if dt.timestamp() < cutoff:
                continue
            result.total += total
            result.by_day[dt.strftime("%Y-%m-%d")] += total
            result.by_hour[dt.astimezone().hour] += total
            model = str(msg.get("model", "unknown"))
            fam = "opus" if "opus" in model else "sonnet" if "sonnet" in model else "haiku" if "haiku" in model else "fable" if "fable" in model else model
            result.by_model[fam] += total
            result.by_agent[name or "subagent"] += total
    return result


def model_family(model: str) -> str:
    m = str(model or "unknown")
    return "opus" if "opus" in m else "sonnet" if "sonnet" in m else "haiku" if "haiku" in m else "fable" if "fable" in m else m


def today_by_model(root: Path) -> dict[str, int]:
    today = datetime.now(UTC).strftime("%Y-%m-%d")
    out: dict[str, int] = defaultdict(int)
    files: list[Path] = []
    for p in list_session_files(root):
        if datetime.fromtimestamp(p.stat().st_mtime, UTC).strftime("%Y-%m-%d") != today:
            continue
        files.append(p)
        sub = p.with_suffix("") / "subagents"
        if sub.is_dir():
            files += [sp for sp in sub.glob("*.jsonl") if datetime.fromtimestamp(sp.stat().st_mtime, UTC).strftime("%Y-%m-%d") == today]
    for path in files:
        seen: set[str] = set()
        for obj in _iter_lines(path, max_bytes=16_000_000):
            if obj.get("type") != "assistant" or not str(obj.get("timestamp", "")).startswith(today):
                continue
            msg = obj.get("message") or {}
            u = msg.get("usage") or {}
            if u and msg.get("id") not in seen:
                seen.add(msg.get("id"))
                out[model_family(msg.get("model", ""))] += _usage_total(u)
    return dict(out)


def today_tokens(root: Path) -> int:
    today = datetime.now(UTC).strftime("%Y-%m-%d")
    total = 0
    for p in list_session_files(root)[:10]:
        if datetime.fromtimestamp(p.stat().st_mtime, UTC).strftime("%Y-%m-%d") != today:
            continue
        seen: set[str] = set()
        for obj in _iter_lines(p, max_bytes=8_000_000):
            if obj.get("type") != "assistant" or not str(obj.get("timestamp", "")).startswith(today):
                continue
            msg = obj.get("message") or {}
            u = msg.get("usage") or {}
            if u and msg.get("id") not in seen:
                seen.add(msg.get("id"))
                total += _usage_total(u)
    return total
