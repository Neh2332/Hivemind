from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from hivemind import paths

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
TYPES = ("bug", "feature", "task", "epic", "chore", "story")
ACTIONS = ("claim", "block", "reopen", "close")
CMD_UNSAFE = "&|<>^%\"!\n\r"
MAX_TEXT = 5000


@dataclass
class Result:
    ok: bool
    data: object = None
    error: str = ""


def bd_exe() -> str | None:
    override = os.environ.get("HIVEMIND_BD")
    if override:
        return override
    found = paths.safe_which("bd")
    if found and not found.lower().endswith(".exe"):
        native = Path(found).parent / "node_modules" / "@beads" / "bd" / "bin" / "bd.exe"
        if native.is_file():
            return str(native)
    return found


def _argv(exe: str, args: list[str]) -> list[str]:
    if exe.lower().endswith(".py"):
        return [sys.executable, exe, *args]
    return [exe, *args]


def _unsafe_for_cmd(exe: str, args: list[str]) -> str:
    if not exe.lower().endswith((".cmd", ".bat")):
        return ""
    for a in args:
        bad = next((c for c in a if c in CMD_UNSAFE), "")
        if bad:
            shown = {"\n": "a line break", "\r": "a line break"}.get(bad, bad)
            return f"That text has a character Windows can't pass to bd safely: {shown}"
    return ""


def _env() -> dict:
    env = dict(os.environ)
    env["NO_COLOR"] = "1"
    return env


def run(root: Path, *args: str, timeout: int = 20, as_json: bool = True) -> Result:
    exe = bd_exe()
    if not exe:
        return Result(False, None, "Beads (bd) is not installed.")
    args_list = [*args, "--json"] if as_json else list(args)
    unsafe = _unsafe_for_cmd(exe, args_list)
    if unsafe:
        return Result(False, None, unsafe)
    try:
        proc = subprocess.run(_argv(exe, args_list), cwd=str(root), capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=timeout, stdin=subprocess.DEVNULL, env=_env(),
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return Result(False, None, f"bd {args[0] if args else ''} timed out after {timeout} s.")
    except OSError as exc:
        return Result(False, None, str(exc))
    out = (proc.stdout or "").strip()
    data = None
    if as_json and out:
        try:
            data = json.loads(out)
        except ValueError:
            data = None
    if proc.returncode != 0:
        err = data.get("error") if isinstance(data, dict) else ""
        return Result(False, data, str(err or (proc.stderr or "").strip() or out or f"bd {args[0] if args else ''} failed.")[-2000:])
    if as_json and out and data is None:
        return Result(False, None, "bd did not answer with JSON: " + out[:300])
    return Result(True, data, "")


def _priority(value) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    m = re.fullmatch(r"\s*[Pp]?(\d)\s*", str(value or ""))
    return int(m.group(1)) if m else None


def _blockers(deps) -> list[str]:
    out = []
    for dep in deps if isinstance(deps, list) else []:
        if isinstance(dep, str):
            out.append(dep)
        elif isinstance(dep, dict):
            kind = dep.get("dependency_type") or dep.get("type") or "blocks"
            target = dep.get("depends_on_id") or dep.get("id")
            if kind == "blocks" and target:
                out.append(str(target))
    return out


def normalize(raw) -> dict:
    d = raw if isinstance(raw, dict) else {}
    labels = d.get("labels")
    return {
        "id": str(d.get("id") or ""),
        "title": str(d.get("title") or ""),
        "status": str(d.get("status") or ""),
        "priority": _priority(d.get("priority")),
        "type": str(d.get("issue_type") or d.get("type") or ""),
        "labels": [str(x) for x in labels] if isinstance(labels, list) else [],
        "assignee": str(d.get("assignee") or ""),
        "description": str(d.get("description") or ""),
        "blocked_by": _blockers(d.get("dependencies")),
    }


def _issues(res: Result) -> Result:
    if not res.ok:
        return res
    rows = res.data if isinstance(res.data, list) else []
    return Result(True, [normalize(r) for r in rows if isinstance(r, dict)])


def _first(res: Result) -> Result:
    if not res.ok:
        return res
    data = res.data[0] if isinstance(res.data, list) and res.data else res.data
    return Result(True, normalize(data))


def check_id(issue_id: str) -> str:
    if not ID_RE.match(issue_id or ""):
        raise ValueError(f"Not a Beads issue id: {issue_id!r}")
    return issue_id


def ready(root: Path, limit: int = 50) -> Result:
    return _issues(run(root, "ready", "-n", str(max(1, int(limit)))))


def issues(root: Path, include_closed: bool = True, limit: int = 500) -> Result:
    return _issues(run(root, "list", *(["--all"] if include_closed else []), "-n", str(max(1, int(limit)))))


def create(root: Path, title: str, type: str = "task", priority: int = 2, description: str = "", blocked_by=(), parent: str | None = None) -> Result:
    title = (title or "").strip()
    if not 1 <= len(title) <= 200:
        raise ValueError("A title needs 1 to 200 characters.")
    if type not in TYPES:
        raise ValueError(f"Type must be one of {', '.join(TYPES)}.")
    if isinstance(priority, bool) or not isinstance(priority, int) or not 0 <= priority <= 4:
        raise ValueError("Priority must be 0 to 4 (0 is highest).")
    if len(description or "") > MAX_TEXT:
        raise ValueError(f"The description is longer than {MAX_TEXT} characters.")
    args = ["create", f"--title={title}", "-t", type, "-p", str(priority)]
    if description:
        args.append(f"--description={description}")
    blockers = [check_id(b) for b in blocked_by or ()]
    if blockers:
        args += ["--deps", ",".join(f"blocked-by:{b}" for b in blockers)]
    if parent:
        args += ["--parent", check_id(parent)]
    return _first(run(root, *args))


def set_status(root: Path, issue_id: str, action: str, reason: str = "") -> Result:
    check_id(issue_id)
    if len(reason or "") > MAX_TEXT:
        raise ValueError(f"The reason is longer than {MAX_TEXT} characters.")
    if action == "claim":
        args = ["update", issue_id, "--claim"]
    elif action == "block":
        args = ["update", issue_id, "-s", "blocked"]
    elif action == "reopen":
        args = ["update", issue_id, "-s", "open"]
    elif action == "close":
        args = ["close", issue_id, f"--reason={(reason or '').strip() or 'Closed in Hivemind'}"]
    else:
        raise ValueError(f"Action must be one of {', '.join(ACTIONS)}.")
    return _first(run(root, *args))


def init(root: Path) -> Result:
    if (Path(root) / ".beads").exists():
        return Result(True, None, "")
    return run(root, "init", "--quiet", "--stealth", timeout=60, as_json=False)


def counts(rows: list[dict]) -> dict:
    out = {"open": 0, "in_progress": 0, "blocked": 0, "closed": 0, "total": len(rows)}
    for r in rows:
        if r.get("status") in out and r.get("status") != "total":
            out[r["status"]] += 1
    return out
