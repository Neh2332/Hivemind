import json
import os
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
args = sys.argv[1:]
log = os.environ.get("FAKE_BD_LOG")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(args) + "\n")
state_path = Path(os.environ.get("FAKE_BD_STATE") or Path.cwd() / ".beads" / "fake-state.json")
STAMP = "2026-11-12T20:23:53Z"


def fail(message: str) -> None:
    print(json.dumps({"error": message, "schema_version": 1}, indent=2))
    sys.exit(1)


def load() -> list:
    try:
        return json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def save(issues: list) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(issues), encoding="utf-8")


def out(data) -> None:
    print(json.dumps(data, indent=2))


def flag(name: str, short: str = "") -> str | None:
    for i, a in enumerate(args):
        if a == name or (short and a == short):
            return args[i + 1] if i + 1 < len(args) else ""
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return None


def limit(rows: list) -> list:
    n = flag("--limit", "-n")
    return rows[: int(n)] if n and int(n) > 0 else rows


def find(issues: list, issue_id: str) -> dict:
    for issue in issues:
        if issue["id"] == issue_id:
            return issue
    fail(f'resolving ID {issue_id}: no issue found matching "{issue_id}"')


def blockers(issue: dict) -> list:
    return [d["depends_on_id"] for d in issue.get("dependencies", []) if d.get("type") == "blocks"]


def public(issue: dict) -> dict:
    data = {k: v for k, v in issue.items() if v not in (None, "", [])}
    data.setdefault("dependency_count", len(issue.get("dependencies", [])))
    return data


cmd = args[0] if args else ""
if cmd == "--version":
    print("bd version 1.3.4 (fake)")
    sys.exit(0)
if cmd == "init":
    (Path.cwd() / ".beads").mkdir(exist_ok=True)
    sys.exit(0)
if not (Path.cwd() / ".beads").is_dir():
    fail("no beads database found")
issues = load()
if cmd == "ready":
    closed = {i["id"] for i in issues if i["status"] == "closed"}
    rows = [i for i in issues if i["status"] == "open" and all(b in closed for b in blockers(i))]
    rows.sort(key=lambda i: (i["priority"], i["id"]))
    out([public(i) for i in limit(rows)])
elif cmd == "list":
    rows = issues if "--all" in args else [i for i in issues if i["status"] != "closed"]
    out([public(i) for i in limit(rows)])
elif cmd == "create":
    title = flag("--title")
    if title is None:
        title = args[1] if len(args) > 1 and not args[1].startswith("-") else ""
    if not title:
        fail("title required")
    new_id = f"bd-{len(issues) + 1}"
    deps = []
    for part in (flag("--deps") or "").split(","):
        if part:
            target = part.split(":", 1)[1] if ":" in part else part
            find(issues, target)
            deps.append({"issue_id": new_id, "depends_on_id": target, "type": "blocks", "created_at": STAMP})
    parent = flag("--parent")
    if parent:
        find(issues, parent)
        deps.append({"issue_id": new_id, "depends_on_id": parent, "type": "parent-child", "created_at": STAMP})
    issue = {"id": new_id, "title": title, "description": flag("--description", "-d") or "", "status": "open",
             "priority": int(flag("--priority", "-p") or 2), "issue_type": flag("--type", "-t") or "task", "assignee": "",
             "created_at": STAMP, "updated_at": STAMP, "dependencies": deps}
    issues.append(issue)
    save(issues)
    out({k: v for k, v in issue.items() if k != "dependencies" and v != ""})
elif cmd == "update":
    issue = find(issues, args[1] if len(args) > 1 else "")
    if "--claim" in args:
        issue["status"] = "in_progress"
        issue["assignee"] = "tester"
    status = flag("--status", "-s")
    if status:
        issue["status"] = status
    save(issues)
    out([public(issue)])
elif cmd == "close":
    issue = find(issues, args[1] if len(args) > 1 else "")
    issue["status"] = "closed"
    issue["close_reason"] = flag("--reason", "-r") or ""
    save(issues)
    out([public(issue)])
else:
    print(f"unknown command: {' '.join(args)}", file=sys.stderr)
    sys.exit(1)
