from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path

from hivemind import atomicio, filelock, gitops
from hivemind.paths import WorkspacePaths
from hivemind.store.files import load_team, now_iso, read_text
from hivemind.store.models import Task

MAX_BODY = 20_000
MAX_LINE_TEXT = 2_000
MAX_PATH = 1_000
MAX_COMMENTS = 2_000
NOTE_BODY = 500
NOTE_TOTAL = 8_000
CHANGES_BODY = 300
CHANGES_TOTAL = 4_000
ID_RE = re.compile(r"^[cr][1-9][0-9]{0,8}$")
CID_RE = re.compile(r"^c[1-9][0-9]{0,8}$")
RID_RE = re.compile(r"^r[1-9][0-9]{0,8}$")
AUTHOR_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
EVENTS = ("comment", "approve", "request_changes")
TARGETS = ("code", "plan")
SIDES = ("old", "new")
STATES = ("pending", "posted", "resolved")
META_RE = re.compile(r"^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary)")
HUNK_RE = re.compile(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?")
DRIVE_RE = re.compile(r"^[A-Za-z]:")
VERDICTS = {
    ("comment", "code"): "comments only, the status is unchanged",
    ("comment", "plan"): "comments only, the status is unchanged",
    ("request_changes", "code"): "changes requested, the task is now changes_requested",
    ("request_changes", "plan"): "changes requested on the plan, the task is back in planning",
}


class ReviewError(ValueError):
    pass


def path_for(root: Path, task: Task) -> Path:
    return Path(root) / ".hivemind" / "reviews" / f"{task.stem}.json"


def lock_path(root: Path) -> Path:
    return filelock.workspace_lock_path(root, "reviews")


def _read(path: Path) -> dict:
    try:
        data = json.loads(read_text(path).lstrip("\ufeff"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _str(value) -> str:
    return value if isinstance(value, str) else ""


def _line(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 1 else None


def _comment(entry) -> dict | None:
    if not isinstance(entry, dict) or not CID_RE.match(_str(entry.get("id"))):
        return None
    state = entry.get("state")
    target = entry.get("target")
    side = entry.get("side")
    return {**entry,
            "author": _str(entry.get("author")) or "claude",
            "ts": _str(entry.get("ts")),
            "target": target if target in TARGETS else "code",
            "path": _str(entry.get("path")),
            "line": _line(entry.get("line")),
            "side": side if side in SIDES else "",
            "line_text": _str(entry.get("line_text")),
            "body": _str(entry.get("body")),
            "state": state if state in STATES else "posted",
            "in_reply_to": _str(entry.get("in_reply_to")),
            "review": _str(entry.get("review")),
            "resolved_by": _str(entry.get("resolved_by"))}


def _review(entry) -> dict | None:
    if not isinstance(entry, dict) or not RID_RE.match(_str(entry.get("id"))):
        return None
    event = entry.get("event")
    target = entry.get("target")
    ids = entry.get("comments")
    return {**entry,
            "ts": _str(entry.get("ts")),
            "event": event if event in EVENTS else "comment",
            "target": target if target in TARGETS else "code",
            "body": _str(entry.get("body")),
            "comments": [i for i in ids if isinstance(i, str)] if isinstance(ids, list) else []}


def _normalize(data: dict, task: Task) -> dict:
    comments = data.get("comments")
    revs = data.get("reviews")
    seq = data.get("seq")
    data["v"] = 1
    data["task"] = task.id
    data["comments"] = [c for c in map(_comment, comments if isinstance(comments, list) else []) if c]
    data["reviews"] = [r for r in map(_review, revs if isinstance(revs, list) else []) if r]
    ids = [int(e["id"][1:]) for e in data["comments"] + data["reviews"]]
    data["seq"] = max([seq if _line(seq) else 0, *ids])
    return data


def load(root: Path, task: Task) -> dict:
    return _normalize(_read(path_for(root, task)), task)


def _update(root: Path, task: Task, change: Callable[[dict], object]):
    path = path_for(root, task)
    out: dict = {}

    def apply(data: dict) -> bool:
        fresh = _normalize(_read(path), task)
        data.clear()
        data.update(fresh)
        out["value"] = change(data)
        return True

    atomicio.update_json(path, apply, lock_path=lock_path(root), timeout=filelock.USER_WAIT_S)
    return out.get("value")


def _next_id(data: dict, prefix: str) -> str:
    data["seq"] += 1
    return f"{prefix}{data['seq']}"


def _find(data: dict, cid: str) -> dict | None:
    return next((c for c in data["comments"] if c["id"] == cid), None)


def _clean_path(path: str) -> str | None:
    p = path.replace("\\", "/").strip()
    if not p or p.startswith("/") or DRIVE_RE.match(p) or "\0" in p or ".." in p.split("/") or len(p) > MAX_PATH:
        return None
    return p


def clean_text(text: str) -> str:
    return text.encode("utf-8", "replace").decode("utf-8")


def add(root: Path, task: Task, *, author: str, body: str, target: str = "code", path: str = "", line: int | None = None,
        side: str = "", line_text: str = "", pending: bool = False, in_reply_to: str = "") -> dict:
    if author != "user" and not AUTHOR_RE.match(author or ""):
        raise ReviewError("Unknown comment author.")
    body = clean_text(body or "").strip()
    if not body:
        raise ReviewError("The comment is empty.")
    if len(body) > MAX_BODY:
        raise ReviewError(f"The comment is longer than {MAX_BODY:,} characters.")
    if target not in TARGETS:
        raise ReviewError("target must be code or plan.")
    if pending and author != "user" and not in_reply_to:
        raise ReviewError("Only the user can leave pending review comments.")
    fields = {"target": target, "path": "", "line": None, "side": "", "line_text": ""}
    if not in_reply_to:
        if target == "plan" and (path or line is not None or side):
            raise ReviewError("Plan comments are general; they can't point at a line.")
        if path or line is not None or side:
            if not (path and _line(line) and side in SIDES):
                raise ReviewError("A line comment needs a path, a line and a side (old or new).")
            clean = _clean_path(path)
            if clean is None:
                raise ReviewError("Use a path inside the workspace.")
            fields = {"target": target, "path": clean, "line": line, "side": side, "line_text": clean_text(line_text or "")[:MAX_LINE_TEXT]}

    def change(data: dict) -> dict:
        if len(data["comments"]) >= MAX_COMMENTS:
            raise ReviewError(f"Task {task.id} has {MAX_COMMENTS:,} comments, which is the limit.")
        state = "pending" if pending else "posted"
        if in_reply_to:
            root_c = _find(data, in_reply_to)
            if root_c is None:
                raise ReviewError(f"No comment {in_reply_to} on task {task.id}.")
            if root_c["in_reply_to"]:
                raise ReviewError(f"{in_reply_to} is a reply. Reply to its thread {root_c['in_reply_to']}.")
            if root_c["state"] == "pending":
                raise ReviewError(f"{in_reply_to} is still pending. Submit the review first.")
            fields.update({k: root_c[k] for k in ("target", "path", "line", "side", "line_text")})
            state = "posted"
        c = {"id": _next_id(data, "c"), "author": author, "ts": now_iso(), **fields, "body": body, "state": state,
             "in_reply_to": in_reply_to, "review": "", "resolved_by": ""}
        data["comments"].append(c)
        return dict(c)

    return _update(root, task, change)


def set_resolved(root: Path, task: Task, cid: str, resolved: bool, by: str) -> dict:
    def change(data: dict) -> dict:
        c = _find(data, cid)
        if c is None:
            raise ReviewError(f"No comment {cid} on task {task.id}.")
        if c["in_reply_to"]:
            raise ReviewError(f"{cid} is a reply. Resolve its thread {c['in_reply_to']}.")
        if c["state"] == "pending":
            raise ReviewError(f"{cid} is still pending. Submit the review first.")
        c["state"] = "resolved" if resolved else "posted"
        c["resolved_by"] = by if resolved else ""
        return dict(c)

    return _update(root, task, change)


def delete(root: Path, task: Task, cid: str) -> None:
    def change(data: dict) -> None:
        c = _find(data, cid)
        if c is None:
            raise ReviewError(f"No comment {cid} on task {task.id}.")
        if c["state"] != "pending" or c["author"] != "user":
            raise ReviewError("Only your pending comments can be deleted.")
        data["comments"].remove(c)

    _update(root, task, change)


def check_submit(event: str, target: str, summary: str, has_pending: bool) -> None:
    if event not in EVENTS:
        raise ReviewError("event must be comment, approve or request_changes.")
    if target not in TARGETS:
        raise ReviewError("target must be code or plan.")
    if event == "comment" and not has_pending and not summary:
        raise ReviewError("Write a comment or a summary first.")
    if event == "request_changes" and not has_pending and not summary:
        raise ReviewError("Say what should change.")


def submit(root: Path, task: Task, event: str, body: str, target: str) -> tuple[dict, list[dict]]:
    summary = clean_text(body or "").strip()

    def change(data: dict) -> tuple[dict, list[dict]]:
        pend = pending(data, target)
        check_submit(event, target, summary, bool(pend))
        rid = _next_id(data, "r")
        for c in pend:
            c["state"] = "posted"
            c["review"] = rid
        review = {"id": rid, "ts": now_iso(), "event": event, "target": target, "body": summary, "comments": [c["id"] for c in pend]}
        data["reviews"].append(review)
        return dict(review), [dict(c) for c in pend]

    return _update(root, task, change)


def pending(data: dict, target: str | None = None) -> list[dict]:
    return [c for c in data["comments"] if c["state"] == "pending" and target in (None, c["target"])]


def threads(data: dict) -> list[tuple[dict, list[dict]]]:
    roots = sorted((c for c in data["comments"] if not c["in_reply_to"]), key=lambda c: c["ts"])
    return [(r, sorted((c for c in data["comments"] if c["in_reply_to"] == r["id"]), key=lambda c: c["ts"])) for r in roots]


def task_diff_text(root: Path, task: Task, path: str) -> str:
    if task.branch and gitops.branch_exists(root, task.branch):
        base = load_team(WorkspacePaths(root)).base_branch or gitops.base_branch(root)
        return gitops.diff_file(root, base, task.branch, path)
    return gitops.working_diff_file(root, path)


def diff_lines(diff: str) -> dict[tuple[str, int], str]:
    out: dict[tuple[str, int], str] = {}
    a = b = end_a = end_b = 0
    for raw in diff.split("\n"):
        if raw.startswith("@@"):
            m = HUNK_RE.search(raw)
            a, b = (int(m[1]), int(m[3])) if m else (0, 0)
            end_a, end_b = (a + int(m[2] or 1), b + int(m[4] or 1)) if m else (0, 0)
        elif a >= end_a and b >= end_b and META_RE.match(raw):
            continue
        elif raw.startswith("+"):
            out[("new", b)] = raw[1:]
            b += 1
        elif raw.startswith("-"):
            out[("old", a)] = raw[1:]
            a += 1
        elif raw.startswith(" "):
            out[("new", b)] = raw[1:]
            a += 1
            b += 1
    return out


def view(root: Path, task: Task) -> dict:
    data = load(root, task)
    cache: dict[str, dict | None] = {}
    for c in data["comments"]:
        c["outdated"] = False
        if task.status == "done" or c["in_reply_to"] or c["target"] != "code" or c["line"] is None or not _clean_path(c["path"]):
            continue
        if c["path"] not in cache:
            try:
                cache[c["path"]] = diff_lines(task_diff_text(root, task, c["path"]))
            except (gitops.GitError, OSError):
                cache[c["path"]] = None
        lines = cache[c["path"]]
        if lines is not None:
            cur = lines.get((c["side"], c["line"]))
            c["outdated"] = cur is None or cur[:MAX_LINE_TEXT] != c["line_text"]
    roots = [c for c in data["comments"] if not c["in_reply_to"]]
    return {"task": task.id, "comments": data["comments"], "reviews": data["reviews"],
            "pending": sum(c["state"] == "pending" for c in roots),
            "open": sum(c["state"] == "posted" for c in roots),
            "resolved": sum(c["state"] == "resolved" for c in roots)}


def location(c: dict, data: dict) -> str:
    if c.get("in_reply_to"):
        c = _find(data, c["in_reply_to"]) or c
    if c["target"] == "plan":
        return "plan"
    if c["path"] and c["line"] is not None:
        return f"{c['path']}:{c['line']}" + (" (removed line)" if c["side"] == "old" else "")
    return "general"


def _cut(body: str, limit: int) -> str:
    text = " ".join(body.split())
    return text if len(text) <= limit else text[:limit] + "..."


def claude_single(task: Task, c: dict, data: dict) -> str:
    tid, cid = task.id, c["id"]
    return (f"New review comment on Hivemind task #{tid} ({task.title}): [{cid}] {location(c, data)}: {_cut(c['body'], NOTE_BODY)}. "
            f"Address it, then reply with hm task reply {tid} {cid} \"<what you did>\" and resolve it with hm task resolve {tid} {cid}.")


def claude_reply(task: Task, c: dict, data: dict) -> str:
    tid, root = task.id, c["in_reply_to"]
    return (f"New reply on Hivemind task #{tid} ({task.title}) in thread [{root}] {location(c, data)}: {_cut(c['body'], NOTE_BODY)}. "
            f"Answer or address it, then reply with hm task reply {tid} {root} \"<what you did>\", "
            f"and resolve it with hm task resolve {tid} {root} when it is done.")


def claude_review(task: Task, event: str, target: str, summary: str, comments: list[dict], data: dict) -> str:
    tid = task.id
    text = f"Review on Hivemind task #{tid} ({task.title}): {VERDICTS.get((event, target), event)}."
    if summary.strip():
        text += f" Summary: {_cut(summary, NOTE_BODY)}."
    if not comments:
        return text
    tail = (f" Address each comment, then reply with hm task reply {tid} <id> \"<what you did>\" and resolve it with "
            f"hm task resolve {tid} <id>. hm task comments {tid} lists the open threads.")
    reserve = len(f" (and {len(comments)} more: hm task comments {tid})") + len(tail)
    text += " Comments:"
    shown = 0
    for i, c in enumerate(comments, 1):
        piece = f" ({i}) [{c['id']}] {location(c, data)}: {_cut(c['body'], NOTE_BODY)}"
        if len(text) + len(piece) + reserve > NOTE_TOTAL:
            break
        text += piece
        shown += 1
    if shown < len(comments):
        text += f" (and {len(comments) - shown} more: hm task comments {tid})"
    return text + tail


def changes_text(task: Task, summary: str, comments: list[dict], data: dict) -> str:
    text = " ".join(summary.split())
    if comments:
        items = "; ".join(f"[{c['id']}] {location(c, data)}: {_cut(c['body'], CHANGES_BODY)}" for c in comments)
        text = f"{text} Review comments: {items}".strip()
    if len(text) > CHANGES_TOTAL:
        more = f" ... (hm task comments {task.id} has the rest)"
        text = text[:CHANGES_TOTAL - len(more)] + more
    return text


def open_threads_text(root: Path, task: Task) -> str:
    v = view(root, task)
    tid = task.id
    open_ = [(r, reps) for r, reps in threads(v) if r["state"] == "posted"]
    if not open_:
        return f"No open review comments on task {tid}."
    n = len(open_)
    lines = [f"Open review comments on task {tid} ({n} thread{'' if n == 1 else 's'}). "
             f"Reply: hm task reply {tid} <id> \"<text>\". Resolve: hm task resolve {tid} <id>."]
    for r, reps in reversed(open_):
        note = " (outdated: the line changed)" if r["outdated"] else ""
        lines += ["", f"[{r['id']}] {location(r, v)}{note} by {r['author']}, {r['ts']}"]
        lines += [("  " + ln).rstrip() for ln in r["body"].splitlines()]
        for p in reps:
            first, *rest = p["body"].splitlines() or [""]
            lines.append(f"  [{p['id']}] reply by {p['author']}: {first}")
            lines += [("    " + ln).rstrip() for ln in rest]
    return "\n".join(lines)
