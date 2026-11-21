from __future__ import annotations

import argparse
import os
import shutil
import sys
import time
from pathlib import Path

from hivemind import __version__


def _utf8() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass


class Parser(argparse.ArgumentParser):
    def __init__(self, *args, **kwargs):
        kwargs["allow_abbrev"] = False
        super().__init__(*args, **kwargs)


def _root_or_exit(path: str | None = None) -> Path:
    from hivemind.paths import find_workspace_root

    root = find_workspace_root(Path(path) if path else None)
    if root is None:
        print("Not inside a Hivemind workspace. Run `hm init` here, or `hm` to open the Lobby.", file=sys.stderr)
        sys.exit(2)
    return root


def cmd_lobby(args) -> int:
    from hivemind.tui.app import run_lobby

    run_lobby(plain=args.plain, theme=args.theme)
    return 0


def cmd_dash(args) -> int:
    from hivemind.tui.app import run_dashboard

    root = _root_or_exit(args.path)
    run_dashboard(root, plain=args.plain, theme=args.theme, start_tab=args.tab)
    return 0


def cmd_desktop(args) -> int:
    from hivemind.desktop import launch

    ok, message = launch(args.path, args.view)
    print(message, file=sys.stdout if ok else sys.stderr)
    return 0 if ok else 2


def cmd_up(args) -> int:
    from hivemind import launch
    from hivemind.registry import find_entry
    from hivemind.tui.app import run_dashboard

    root = _root_or_exit(args.path)
    if not args.external:
        if args.fresh:
            os.environ["HIVEMIND_FRESH_CHAT"] = "1"
        run_dashboard(root, plain=args.plain, theme=args.theme, start_chat=True)
        return 0
    entry = find_entry(root)
    name = entry.name if entry else root.name
    msg = launch.up(root, name, fresh=args.fresh, run_dashboard=lambda: run_dashboard(root, plain=args.plain, theme=args.theme))
    if msg:
        print(msg)
    return 0


def cmd_init(args) -> int:
    from hivemind.init import SettingsUnreadable, init_workspace

    root = Path(args.path or ".").resolve()
    try:
        report = init_workspace(root, template=args.template, name=args.name)
    except SettingsUnreadable as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if report.changes:
        print(f"Hivemind workspace ready at {root}")
        for c in report.changes:
            print(f"  - {c}")
    else:
        print(f"Already initialized: {root} (no changes)")
    for w in report.warnings:
        print(f"  ! {w}")
    print("Next: open the workspace in Hivemind Desktop (`hm desktop`).")
    return 0


def cmd_new(args) -> int:
    from hivemind.init import SettingsUnreadable, init_workspace
    from hivemind.paths import default_workspaces_root
    from hivemind.registry import load_defaults

    d = load_defaults()
    base = Path(d.workspaces_root).expanduser() if d.workspaces_root else default_workspaces_root()
    folder = Path(args.folder).expanduser() if args.folder else base / args.name
    try:
        report = init_workspace(folder, template=args.template, name=args.name)
    except SettingsUnreadable as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(f"Created workspace {args.name} at {folder}")
    for w in report.warnings:
        print(f"  ! {w}")
    return 0


def cmd_ws(args) -> int:
    from hivemind import registry

    entries = registry.load_registry()
    if args.ws_cmd in (None, "list"):
        if not entries:
            print("No workspaces yet. Run `hm init` in a folder or `hm new <Name>`.")
        for e in entries:
            flags = " (archived)" if e.archived else " (paused)" if e.paused else ""
            print(f"{e.icon} {e.name:<20} {e.slug:<16} {e.path}{flags}")
        return 0
    target = next((e for e in entries if e.slug == args.slug), None)
    if not target:
        print(f"No workspace with slug '{args.slug}'.", file=sys.stderr)
        return 2
    if args.ws_cmd == "archive":
        registry.update(target.slug, archived=True)
    elif args.ws_cmd == "unarchive":
        registry.update(target.slug, archived=False)
    elif args.ws_cmd == "remove":
        registry.unregister(target.slug)
    elif args.ws_cmd == "rename":
        registry.update(target.slug, name=args.new_name)
    print("Done.")
    return 0


def cmd_agents(args) -> int:
    from hivemind.gen.agents import generate
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import TeamError, load_team

    root = _root_or_exit()
    paths = WorkspacePaths(root)
    try:
        team = load_team(paths)
    except TeamError as e:
        print("team.yaml has errors:\n  " + "\n  ".join(e.messages), file=sys.stderr)
        return 2
    if args.agents_cmd == "list":
        for a in team.agents:
            print(f"{a.id:<14} {a.name:<12} {a.role:<10} {','.join(a.tiers):<15} talks to: {', '.join(a.talks_to)}")
        return 0
    res = generate(paths, team, force=args.force)
    if res.modified:
        print("These generated files were edited by hand and were not overwritten: " + ", ".join(res.modified))
        print("Re-run with --force to overwrite them.")
        return 1
    print(f"Wrote {len(res.written)}, removed {len(res.removed)}, unchanged {len(res.unchanged)}.")
    return 0


def cmd_task(args) -> int:
    from hivemind import filelock
    from hivemind.actions import BUSY

    try:
        return _cmd_task(args)
    except filelock.LockBusy:
        print(BUSY, file=sys.stderr)
        return 2


def _cmd_task(args) -> int:
    from hivemind import gitops
    from hivemind.paths import WorkspacePaths
    from hivemind.policy import check_transition
    from hivemind.store.files import append_task_log, create_task, load_task, load_tasks, load_team, save_task, write_event
    from hivemind.workflow import bless, sync_snapshot, task_lock

    root = _root_or_exit()
    paths = WorkspacePaths(root)
    sub = args.task_cmd
    if sub == "new":
        state = __import__("json").loads(paths.state.read_text(encoding="utf-8")) if paths.state.exists() else {}
        if state.get("auto_paused") or state.get("paused"):
            print("New task starts are paused in this workspace (paused by the user or shared usage above the soft cap). Ask the user.", file=sys.stderr)
            return 3
        use_branches = load_team(paths).use_branches or args.branch
        with task_lock(root):
            sync_snapshot(root, actor="agent")
            t = create_task(paths, args.title, assignee=args.assignee or "", kind=args.kind, goal=args.goal or "", criteria=args.criteria or "", branch=use_branches)
            bless(root, [Path(t.path).name])
        write_event(paths, {"type": "task_created", "agent": "manager", "task": t.id, "detail": t.title})
        print(f"Created task {t.id}: {t.path}")
        if t.branch:
            print(f"Branch: {t.branch}  (create the worktree with: hm task worktree {t.id})")
        else:
            print("No branch: work happens in the workspace on the current branch.")
        return 0
    if sub == "list":
        tasks, errors = load_tasks(paths)
        for t in tasks:
            if args.status and t.status != args.status:
                continue
            print(f"{t.id:>4}  {t.status:<17} {t.assignee:<14} {t.title}")
        for e in errors:
            print(f"  ! {e}", file=sys.stderr)
        return 0
    try:
        task = load_task(paths, args.id)
    except Exception as e:
        print(f"Task {args.id}: {e}", file=sys.stderr)
        return 2
    if task is None:
        print(f"No task {args.id}.", file=sys.stderr)
        return 2
    if sub == "show":
        print(Path(task.path).read_text(encoding="utf-8"))
        return 0
    if sub in ("comments", "reply", "resolve"):
        return _cmd_task_comments(root, task, args)
    if sub == "log":
        who = os.environ.get("HIVEMIND_AGENT", "")
        if who.strip().lower() in ("user", "hivemind", "system"):
            who = ""
        text = " ".join(args.text)
        with task_lock(root):
            task = load_task(paths, args.id) or task
            append_task_log(task, f"{who + ': ' if who else ''}{text}")
            save_task(task)
        print("Logged.")
        return 0
    if sub == "status":
        team = load_team(paths)
        with task_lock(root):
            sync_snapshot(root, actor="agent")
            task = load_task(paths, args.id) or task
            new = dict(status=args.status, kind=task.kind, plan_review=args.plan_review or task.plan_review,
                       review=args.review or task.review, plan_approved=task.plan_approved)
            old = dict(status=task.status, kind=task.kind, plan_review=task.plan_review, review=task.review, plan_approved=task.plan_approved)
            stem = Path(task.path).stem
            reason = check_transition(old, new, (paths.plans / f"{stem}.md").exists(), team.approve_plans, "agent")
            if not reason:
                task.status = args.status
                if args.plan_review:
                    task.plan_review = args.plan_review.upper()
                if args.review:
                    task.review = args.review.upper()
                append_task_log(task, f"status: {args.status}")
                save_task(task)
                bless(root, [Path(task.path).name])
        if reason:
            print(f"Refused: {reason}", file=sys.stderr)
            write_event(paths, {"type": "workflow_reverted", "agent": "manager", "task": task.id, "detail": reason})
            return 3
        write_event(paths, {"type": "status", "agent": "manager", "task": task.id, "detail": args.status})
        print(f"Task {task.id} -> {args.status}")
        return 0
    if sub == "worktree":
        team = load_team(paths)
        if not team.use_branches and not task.branch and not args.yes:
            print("Branches are off in this workspace. Only create a worktree if the user asked for one, then re-run with --yes.", file=sys.stderr)
            return 3
        base = team.base_branch or gitops.base_branch(root)
        branch = task.branch or f"hivemind/{Path(task.path).stem}"
        try:
            wt = gitops.add_worktree(root, task.id, branch, base)
        except gitops.GitError as e:
            print(f"Could not create the worktree: {e}", file=sys.stderr)
            return 2
        if not task.branch:
            with task_lock(root):
                task = load_task(paths, args.id) or task
                if not task.branch:
                    task.branch = branch
                    save_task(task)
        print(f"Worktree: {wt}\nBranch: {branch} (from {base})")
        return 0
    return 1


def _comment_author() -> str:
    from hivemind.reviews import AUTHOR_RE

    who = os.environ.get("HIVEMIND_AGENT", "").strip()
    return who if AUTHOR_RE.match(who) and who not in ("user", "hivemind", "system") else "claude"


def _cmd_task_comments(root: Path, task, args) -> int:
    from hivemind import actions, reviews
    from hivemind.scan import scan_text, strip_hidden

    try:
        if args.task_cmd == "comments":
            print(reviews.open_threads_text(root, task))
            return 0
        author = _comment_author()
        if args.task_cmd == "resolve":
            actions.resolve_comment(root, task.id, args.comment_id, True, by=author)
            print(f"Resolved {args.comment_id} on task {task.id}.")
            return 0
        text = strip_hidden(" ".join(args.text))
        c, _ = actions.add_comment(root, task.id, text, author=author, in_reply_to=args.comment_id)
    except actions.ActionError as e:
        print(str(e), file=sys.stderr)
        return 2
    print(f"Replied to {args.comment_id} on task {task.id} as {c['id']}.")
    findings = scan_text(text)
    if findings:
        print("Warning: this message was flagged by Hivemind's injection scanner: " + findings[0].label)
    return 0


def cmd_auto_approve(args) -> int:
    from hivemind import approvals

    if args.state == "on":
        until = approvals.set_auto(True, args.hours)
        print(f"Auto-approve is on until {time.strftime('%Y-%m-%d %H:%M', time.localtime(until))}. Hivemind's hard blocks still apply.")
    elif args.state == "off":
        approvals.set_auto(False)
        print("Auto-approve is off.")
    else:
        until = approvals.auto_until()
        print(f"Auto-approve is on until {time.strftime('%Y-%m-%d %H:%M', time.localtime(until))}." if until else "Auto-approve is off.")
    return 0


def cmd_trust(args) -> int:
    from hivemind import trust

    root = _root_or_exit()
    if args.state in ("on", "off"):
        trust.set_trusted(root, args.state == "on")
    if trust.is_trusted(root):
        print(f"Mod mode is on for {root}: Hivemind's hook records everything but blocks nothing here. Turn it off with `hm trust off`.")
    else:
        print(f"Mod mode is off for {root}: Hivemind's guardrails apply.")
    return 0


def cmd_msg(args) -> int:
    from hivemind.paths import WorkspacePaths
    from hivemind.scan import scan_text, strip_hidden
    from hivemind.store.files import load_team, send_message

    root = _root_or_exit()
    paths = WorkspacePaths(root)
    team = load_team(paths)
    sender, recipient = args.sender, args.recipient
    from hivemind.store.models import base_agent_id

    sender, recipient = base_agent_id(sender), base_agent_id(recipient)
    if sender != "manager":
        agent = team.get(sender)
        if agent is None:
            print(f"Unknown sender '{sender}'.", file=sys.stderr)
            return 2
        if recipient not in agent.talks_to:
            print(f"{sender} may not message {recipient} (not in its talks_to list).", file=sys.stderr)
            return 3
    elif recipient != "manager" and team.get(recipient) is None:
        print(f"Unknown recipient '{recipient}'.", file=sys.stderr)
        return 2
    body = strip_hidden(" ".join(args.text))
    from hivemind import filelock
    from hivemind.actions import BUSY

    try:
        path = send_message(paths, sender, recipient, body, args.task)
    except filelock.LockBusy:
        print(BUSY, file=sys.stderr)
        return 2
    findings = scan_text(body)
    print(f"Sent to {path.relative_to(root).as_posix()}. Put 'MESSAGE: {recipient}' in your final result so the manager relays it.")
    if findings:
        print("Warning: this message was flagged by Hivemind's injection scanner: " + findings[0].label)
    return 0


def cmd_mem(args) -> int:
    from hivemind.memory import MemoryIndex, format_full, format_index
    from hivemind.paths import WorkspacePaths

    root = _root_or_exit()
    paths = WorkspacePaths(root)
    with MemoryIndex(paths) as idx:
        if args.mem_cmd == "reindex":
            t = time.perf_counter()
            n = idx.reindex()
            print(f"Indexed {n} entries in {(time.perf_counter() - t) * 1000:.0f} ms.")
            return 0
        idx.refresh()
        if args.mem_cmd == "search":
            print(format_index(idx.search(" ".join(args.query), type_=args.type, file=args.file, limit=args.limit)))
        elif args.mem_cmd == "timeline":
            print(format_index(idx.timeline(args.id, n=args.n)))
        elif args.mem_cmd == "show":
            print(format_full(idx.get(args.ids)))
        elif args.mem_cmd == "recent":
            print(format_index(idx.recent(args.limit)))
    return 0


def cmd_refs(args) -> int:
    from hivemind.paths import WorkspacePaths

    root = _root_or_exit()
    refs = WorkspacePaths(root).refs
    if not refs.exists():
        print("No reference clones.")
        return 0
    if args.refs_cmd == "list":
        for d in sorted(p for p in refs.iterdir() if p.is_dir()):
            pinned = " (pinned)" if (d / ".pinned").exists() else ""
            age = (time.time() - d.stat().st_mtime) / 86400
            print(f"{d.name:<40} {age:5.1f} days{pinned}")
        return 0
    if args.refs_cmd in ("pin", "unpin"):
        d = refs / args.name
        if not d.is_dir():
            print(f"No clone named {args.name}.", file=sys.stderr)
            return 2
        marker = d / ".pinned"
        marker.touch() if args.refs_cmd == "pin" else marker.unlink(missing_ok=True)
        print("Done.")
        return 0
    removed = 0
    for d in sorted(p for p in refs.iterdir() if p.is_dir()):
        if (d / ".pinned").exists() and not args.all:
            continue
        if args.all or (time.time() - d.stat().st_mtime) > 30 * 86400:
            shutil.rmtree(d, onerror=_force_remove)
            removed += 1
    print(f"Removed {removed} reference clone(s).")
    return 0


def _force_remove(func, path, _exc) -> None:
    import stat

    os.chmod(path, stat.S_IWRITE)
    func(path)


def cmd_doctor(args) -> int:
    from hivemind.doctor import report

    text, ok = report(fix=args.fix)
    print(text)
    return 0 if ok else 1


def cmd_mock(args) -> int:
    from hivemind import mock

    root = _root_or_exit()
    print(f"Writing fake events, tasks and messages into {root} every {args.interval}s. Ctrl+C to stop.")
    try:
        mock.run(root, interval=args.interval, count=args.count, seed=args.seed)
    except KeyboardInterrupt:
        pass
    return 0


def cmd_status(args) -> int:
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_tasks

    root = _root_or_exit()
    tasks, _ = load_tasks(WorkspacePaths(root))
    need = [t for t in tasks if t.needs_you or t.status == "needs_approval"]
    print(f"{root}\n  tasks: {len(tasks)}  in progress: {sum(t.status in ('planning', 'plan_review', 'in_progress', 'changes_requested') for t in tasks)}  needs you: {len(need)}")
    for t in need:
        print(f"  ! task {t.id} {t.title}: {'needs approval' if t.status == 'needs_approval' else t.needs_you[-1]}")
    return 0


def cmd_mcp(args) -> int:
    from hivemind.mcpserver import run

    return run(workspace=args.workspace)


def cmd_serve(args) -> int:
    from hivemind.server.run import serve

    return serve(port=args.port, dev=args.dev, token_stdin=args.token_stdin, parent_pid=args.parent_pid)


def cmd_connect(args) -> int:
    from hivemind import connect

    unknown = [t for t in args.targets if t not in connect.TARGETS]
    if unknown:
        print(f"Unknown target(s): {', '.join(unknown)}. Choose from {', '.join(connect.TARGETS)}.", file=sys.stderr)
        return 2
    if args.outside:
        from hivemind.uiprefs import save_ui_prefs

        save_ui_prefs(mcp_outside_access=args.outside)
        print(f"Claude sessions outside a workspace folder: {args.outside} access to Hivemind "
              f"({'list only' if args.outside == 'none' else 'read only' if args.outside == 'read' else 'read and change'}).")
        if not args.targets and not args.status and not args.remove:
            return 0
    if args.status:
        results = connect.status()
    else:
        results = connect.connect(args.targets or None, remove=args.remove, dry_run=args.dry_run)
    ok = True
    for r in results:
        ok = ok and r.ok
        print(f"[{'ok  ' if r.ok else 'warn'}] {r.detail}")
    if not args.status and not args.remove and not args.dry_run:
        print("\nClaude can now read and work with Hivemind through the 'hivemind' MCP tools (try: \"what is my Hivemind team doing?\").")
        print("In Zed: the agent panel gets the same tools, and `task: spawn` lists the Hivemind tasks.")
    return 0 if ok else 1


def _login(name: str, acc) -> int:
    import subprocess

    from hivemind import accounts
    from hivemind.paths import safe_which

    claude = safe_which("claude")
    if not claude:
        print(f"Claude Code (claude) is not on PATH. Log in later with: hm account login {name}")
        return 1
    print(f"Logging in to {name}. Follow the steps below to log in.")
    return subprocess.run([claude, "auth", "login"], env=accounts.apply_env(dict(os.environ), acc.env_dir())).returncode


def _account_status(acc, problems: list[str]) -> str:
    from hivemind import accounts

    if not accounts.exists(acc):
        return "Folder missing"
    if any(p != "Not logged in yet." for p in problems):
        return "Needs repair"
    return "Not logged in" if problems else "Ready"


def cmd_account(args) -> int:
    from hivemind import accounts, connect

    try:
        if args.account_cmd == "list":
            active = accounts.active().name
            for acc in accounts.load():
                problems = accounts.check(acc)
                line = f"{'* ' if acc.name == active else '  '}{acc.name}  {accounts.email(acc) or 'not logged in'}  {acc.home}  {_account_status(acc, problems)}"
                print(line + ("  (active)" if acc.name == active else ""))
                for p in problems:
                    print(f"    {p}")
            return 0
        if args.account_cmd == "add":
            existed = accounts.get(args.name) is not None
            acc, notes = accounts.add(args.name)
            if not existed:
                print(f"Added account {args.name} ({acc.dir}).")
            for n in notes:
                print(f"  {n}")
            ok = True
            for r in connect.connect_claude(config_dir=acc.env_dir()):
                ok = ok and r.ok
                print(f"[{'ok  ' if r.ok else 'warn'}] {r.detail}")
            if args.no_login:
                return 0 if ok else 1
            return _login(args.name, acc) or (0 if ok else 1)
        if args.account_cmd == "use":
            accounts.use(args.name)
            print(f"Hivemind now starts Claude on {args.name}. Running chats in Hivemind Desktop keep their account until you switch from the title bar or restart Claude.")
            return 0
        if args.account_cmd == "rename":
            accounts.rename(args.old, args.new)
            print(f"Renamed account {args.old} to {args.new}.")
            return 0
        if args.account_cmd in ("remove", "rm"):
            for n in accounts.remove(args.name):
                print(n)
            return 0
        acc = accounts.get(args.name)
        if acc is None:
            raise accounts.AccountError(f"There is no account named {args.name}.")
        accounts.setup(acc)
        return _login(args.name, acc)
    except (accounts.AccountError, OSError) as e:
        print(e, file=sys.stderr)
        return 2


def cmd_open(args) -> int:
    from hivemind import editor
    from hivemind.paths import find_workspace_root

    target, line = editor.split_spot(args.target or ".")
    target = target.expanduser().resolve()
    if not target.exists():
        print(f"No such file or folder: {target}", file=sys.stderr)
        return 2
    root = find_workspace_root(target if target.is_dir() else target.parent)
    used = editor.open_path(target, line, root, pref=args.editor)
    print(f"Opened {target} in {used}.")
    return 0


def cmd_route(args) -> int:
    from hivemind import routing

    words = list(args.words or [])
    root = _root_or_exit() if words[:1] in (["wrong"], ["on"], ["off"], ["stats"]) else None
    if words[:1] == ["wrong"]:
        if len(words) != 2 or words[1] not in routing.LEVELS:
            print("Usage: hm route wrong simple|moderate|complex", file=sys.stderr)
            return 2
        from hivemind.paths import WorkspacePaths
        from hivemind.store.files import read_events, write_event

        paths = WorkspacePaths(root)
        events = read_events(paths.events).events
        last = next((e for e in reversed(events) if e.type == "route"), None)
        if last is None:
            print("No routed message yet.")
            return 1
        prompt = next((e.detail for e in reversed(events) if e.type == "prompt"), "")
        th = routing.record_correction(paths.hm, int(last.extra.get("score", 0)), str(last.extra.get("level", "")), words[1], prompt)
        write_event(paths, {"type": "route_fix", "agent": "user", "detail": f"{last.extra.get('level')} -> {words[1]}: {prompt[:60]}"})
        print(f"Noted. Thresholds: simple 0-{th.simple_max}, moderate up to {th.moderate_max}, complex above.")
        return 0
    if words[:1] in (["on"], ["off"]):
        routing.set_enabled(root / ".hivemind", words[0] == "on")
        print(f"Routing notes are {words[0]} for {root}.")
        return 0
    if words[:1] == ["stats"]:
        from hivemind.paths import WorkspacePaths
        from hivemind.store.files import read_events

        routes = [e for e in read_events(WorkspacePaths(root).events).events if e.type == "route"]
        th = routing.thresholds(root / ".hivemind")
        print(f"{len(routes)} messages routed ({'on' if routing.enabled(root / '.hivemind') else 'off'}); "
              f"thresholds simple 0-{th.simple_max}, moderate up to {th.moderate_max}.")
        for lvl in routing.LEVELS:
            print(f"  {lvl:<9} {routing.LEVEL_MODEL[lvl]:<7} {sum(1 for e in routes if e.extra.get('level') == lvl)}")
        return 0
    text = " ".join(words) if words else sys.stdin.read()
    from hivemind.paths import find_workspace_root

    here = find_workspace_root()
    th = routing.thresholds(here / ".hivemind") if here else routing.Thresholds()
    route, _ = routing.classify(text, th)
    print(route.summary())
    print(f"model: {route.model}")
    return 0


def cmd_worker(args) -> int:
    from hivemind import workers

    root = _root_or_exit()
    if args.wcmd == "roles":
        for r in workers.ROLES.values():
            print(f"{r.name:<20} {r.model:<7} {'read-only' if r.read_only else ('reviews' if r.no_edit else 'edits'):<9} {r.focus}")
        print("\nAny other role name works too (it gets developer tools and Sonnet unless the brief is small).")
        return 0
    if args.wcmd == "spawn":
        files = [f for chunk in (args.files or []) for f in chunk.split(",")]
        try:
            w = workers.spawn(root, args.role, args.brief, task=args.task, model=args.model, files=files)
        except ValueError as exc:
            print(f"Could not create the worker: {exc}", file=sys.stderr)
            return 2
        print(f"Created {w.id}: {w.role} on {w.model} ({w.model_reason}).")
        print(f'Run it with the Agent tool, subagent_type "{w.id}", passing the brief again as the prompt. '
              "Claude Code loads the new agent within a few seconds.")
        print("Hivemind removes it when its run ends and keeps the log in .hivemind/workers/.")
        return 0
    if args.wcmd == "list":
        shown = [w for w in workers.all_workers(root) if args.all or w.status in ("ready", "running")]
        if not shown:
            print("No live workers." if not args.all else "No workers yet.")
            return 0
        for w in shown:
            total = sum(w.tokens.values()) if w.tokens else 0
            print(f"{w.id:<40} {w.status:<8} {w.role:<20} {w.model:<7} task {w.task or '-':<4} {total:>9,} tokens  {w.brief.splitlines()[0][:50]}")
        return 0
    if args.wcmd == "show":
        log = workers.workers_dir(root) / f"{args.id}.md"
        if not workers.ID_RE.match(args.id) or not log.exists():
            print(f"No worker {args.id}.", file=sys.stderr)
            return 1
        print(log.read_text(encoding="utf-8"))
        return 0
    if args.wcmd == "retire":
        w = workers.retire(root, args.id, status="removed")
        if w is None:
            print(f"No worker {args.id}.", file=sys.stderr)
            return 1
        print(f"Removed {w.id}; its log stays in .hivemind/workers/{w.id}.md.")
        return 0
    if args.wcmd == "clean":
        removed = workers.clean_unused(root, older_than_s=0 if args.now else workers.UNUSED_AFTER_S)
        print(f"Removed {len(removed)} unused worker(s).")
        return 0
    return 2


WATCH_TARGET_RE = r"^[A-Za-z0-9_.:-]{1,80}$"


def cmd_watch(args) -> int:
    import json
    import re

    from hivemind import watch

    root = _root_or_exit()
    hm = root / ".hivemind"
    if args.watch_cmd == "list":
        data = watch.list_notes(hm, agent=args.agent, limit=args.limit)
        print(f"Watcher: {'on' if data['enabled'] else 'off'}. Pending notes: {len(data['pending'])}.")
        for n in data["pending"]:
            print(f"  pending  {n.get('target', '')}: {n.get('text', '')}")
        for e in data["notes"]:
            stamp = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(float(e.get("ts") or 0)))
            print(f"  {stamp}  {e.get('status', ''):<9} {e.get('target', '')}: {e.get('text', '')}")
        return 0
    if args.watch_cmd == "clear":
        n = watch.clear(hm, args.target)
        print(f"Dropped {n} pending note(s).")
        return 0
    if args.watch_cmd == "note":
        from hivemind.hook import redact
        from hivemind.scan import scan_text, strip_hidden

        target = args.target
        if not re.match(WATCH_TARGET_RE, target) or target.strip(".") == "":
            print("The target must be an agent name such as manager, dev or w-tester-1a2b.", file=sys.stderr)
            return 2
        text = strip_hidden(" ".join(args.text)).strip()
        if not 1 <= len(text) <= watch.MANAGER_TEXT:
            print(f"Write a note of 1 to {watch.MANAGER_TEXT} characters.", file=sys.stderr)
            return 2
        findings = scan_text(text)
        if findings:
            entry = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "kind": "injection", "agent": "manager", "source": "hm watch note",
                     "task": args.task, "detail": redact(f"{findings[0].label}: {findings[0].excerpt}"), "status": "open"}
            with open(hm / "security.jsonl", "a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
            print(f"Hivemind's scanner flagged this note ({findings[0].label}), so it was not queued.", file=sys.stderr)
            return 2
        nid = watch.write_note(hm, target, text, rule="manager", source="manager", task=args.task, about=target, redact=redact)
        if nid is None:
            print("The same note is already waiting for that agent.", file=sys.stderr)
            return 2
        print(f"Queued note {nid} for {target}.")
        return 0
    return 2


def cmd_caps(args) -> int:
    from hivemind import caps
    from hivemind.gen.agents import write_policy
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import load_team, save_team

    root = _root_or_exit()
    paths = WorkspacePaths(root)
    if args.model:
        if args.amount is None:
            print("Usage: hm caps <model> <tokens|0|off>", file=sys.stderr)
            return 2
        text = args.amount.lower().replace(",", "").replace("_", "")
        try:
            amount = 0 if text in ("0", "off", "none") else int(float(text[:-1]) * 1_000_000) if text.endswith("m") else (
                int(float(text[:-1]) * 1_000) if text.endswith("k") else int(text))
        except ValueError:
            print("Give a number of tokens, like 2000000, 2m or 500k (0 or off for no cap).", file=sys.stderr)
            return 2
        team = load_team(paths)
        if amount > 0:
            team.model_caps[args.model] = amount
        else:
            team.model_caps.pop(args.model, None)
        save_team(paths, team)
        write_policy(paths, team)
    limits = caps.limits(root)
    used = caps.used_today(root, fresh=True)
    for m in caps.MODELS:
        cap = limits.get(m)
        print(f"{m:<7} used today {used.get(m, 0):>12,}" + (f"   cap {cap:,}{'  (reached)' if used.get(m, 0) >= cap else ''}" if cap else "   no cap"))
    return 0


def cmd_manager(args) -> int:
    from hivemind.init import SettingsUnreadable, set_manager_model
    from hivemind.launch import manager_model

    root = _root_or_exit()
    if not args.model:
        print(f"The manager runs on {manager_model(root)}.")
        return 0
    try:
        set_manager_model(root, args.model)
    except SettingsUnreadable as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(f"The manager now runs on {args.model}. Restart the manager chat to switch a running one.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = Parser(prog="hivemind", description="Hivemind: a terminal UI for a team of Claude Code agents led by a manager.")
    p.add_argument("--version", action="version", version=f"hivemind {__version__}")
    p.add_argument("--plain", action="store_true", help="screen-reader friendly: no box drawing, symbols or animation")
    p.add_argument("--theme", default=None, help="hivemind-dark, hivemind-light, high-contrast, monochrome")
    sub = p.add_subparsers(dest="cmd")

    s = sub.add_parser("lobby", help="open the Lobby (default)")
    s.set_defaults(func=cmd_lobby)

    s = sub.add_parser("dash", help="open the dashboard for the workspace in this folder")
    s.add_argument("path", nargs="?")
    s.add_argument("--tab", default=None, help="team, board, activity, channels, review, memory, security, chats, analytics")
    s.set_defaults(func=cmd_dash)

    s = sub.add_parser("desktop", help="open Hivemind Desktop, on the workspace in this folder or the one given")
    s.add_argument("path", nargs="?", help="workspace folder, slug or name")
    s.add_argument("--view", default=None, help="team, board, review, activity, channels, notes, git, github, files, memory, security, settings")
    s.set_defaults(func=cmd_desktop)

    s = sub.add_parser("up", help="open the dashboard with the manager chat (claude) inside it")
    s.add_argument("path", nargs="?")
    s.add_argument("--fresh", action="store_true", help="start a new manager chat instead of resuming")
    s.add_argument("--external", action="store_true", help="run claude in a separate terminal (Windows Terminal tab, tmux or console window)")
    s.set_defaults(func=cmd_up)

    s = sub.add_parser("init", help="make this folder a Hivemind workspace (safe to re-run)")
    s.add_argument("path", nargs="?")
    s.add_argument("--template", default="blank", choices=["blank", "software", "work", "personal"])
    s.add_argument("--name", default=None)
    s.set_defaults(func=cmd_init)

    s = sub.add_parser("new", help="create a new workspace under ~/Hivemind/<Name>")
    s.add_argument("name")
    s.add_argument("--template", default="blank", choices=["blank", "software", "work", "personal"])
    s.add_argument("--folder", default=None)
    s.set_defaults(func=cmd_new)

    s = sub.add_parser("ws", help="list and manage registered workspaces")
    ws = s.add_subparsers(dest="ws_cmd")
    ws.add_parser("list")
    for name in ("archive", "unarchive", "remove"):
        w = ws.add_parser(name)
        w.add_argument("slug")
    w = ws.add_parser("rename")
    w.add_argument("slug")
    w.add_argument("new_name")
    s.set_defaults(func=cmd_ws)

    s = sub.add_parser("agents", help="list agents or regenerate .claude/agents/*.md")
    ag = s.add_subparsers(dest="agents_cmd", required=True)
    ag.add_parser("list")
    r = ag.add_parser("regen")
    r.add_argument("--force", action="store_true")
    s.set_defaults(func=cmd_agents)

    s = sub.add_parser("task", help="task helpers for the manager and agents")
    t = s.add_subparsers(dest="task_cmd", required=True)
    n = t.add_parser("new")
    n.add_argument("title")
    n.add_argument("--assignee")
    n.add_argument("--kind", default="dev", choices=["dev", "quick"])
    n.add_argument("--goal")
    n.add_argument("--criteria")
    n.add_argument("--branch", action="store_true", help="give the task its own branch (only when the user asked for branches)")
    ls = t.add_parser("list")
    ls.add_argument("--status")
    x = t.add_parser("show")
    x.add_argument("id", type=int)
    x = t.add_parser("worktree")
    x.add_argument("id", type=int)
    x.add_argument("--yes", action="store_true", help="the user asked for a branch for this task")
    lg = t.add_parser("log")
    lg.add_argument("id", type=int)
    lg.add_argument("text", nargs="+")
    stt = t.add_parser("status")
    stt.add_argument("id", type=int)
    stt.add_argument("status", choices=["backlog", "planning", "plan_review", "in_progress", "in_review", "needs_approval", "changes_requested", "done"])
    stt.add_argument("--plan-review", choices=["PASS", "FAIL", "pass", "fail"])
    stt.add_argument("--review", choices=["PASS", "FAIL", "pass", "fail"])
    x = t.add_parser("comments", help="list the open review comments on a task")
    x.add_argument("id", type=int)
    x = t.add_parser("reply", help="reply to a review comment thread")
    x.add_argument("id", type=int)
    x.add_argument("comment_id")
    x.add_argument("text", nargs="+")
    x = t.add_parser("resolve", help="resolve a review comment thread")
    x.add_argument("id", type=int)
    x.add_argument("comment_id")
    s.set_defaults(func=cmd_task)

    s = sub.add_parser("auto-approve", help="approve every Hivemind approval prompt automatically for a while")
    s.add_argument("state", choices=["on", "off", "status"])
    s.add_argument("--hours", type=float, default=12.0, help="how long it stays on (max 72)")
    s.set_defaults(func=cmd_auto_approve)

    s = sub.add_parser("trust", help="mod mode: Hivemind's hook blocks nothing in this workspace (user only)")
    s.add_argument("state", choices=["on", "off", "status"], nargs="?", default="status")
    s.set_defaults(func=cmd_trust)

    s = sub.add_parser("msg", help="send an agent-to-agent message")
    m = s.add_subparsers(dest="msg_cmd", required=True)
    snd = m.add_parser("send")
    snd.add_argument("sender")
    snd.add_argument("recipient")
    snd.add_argument("--task", type=int, default=None)
    snd.add_argument("text", nargs="+")
    s.set_defaults(func=cmd_msg)

    s = sub.add_parser("mem", help="native memory: search, timeline, show, reindex")
    mm = s.add_subparsers(dest="mem_cmd", required=True)
    se = mm.add_parser("search")
    se.add_argument("query", nargs="+")
    se.add_argument("--type", choices=["feature", "bugfix", "decision", "failed", "plan", "research", "task", "message", "note"])
    se.add_argument("--file")
    se.add_argument("--limit", type=int, default=20)
    tl = mm.add_parser("timeline")
    tl.add_argument("id")
    tl.add_argument("-n", type=int, default=5)
    sh = mm.add_parser("show")
    sh.add_argument("ids", nargs="+")
    rc = mm.add_parser("recent")
    rc.add_argument("--limit", type=int, default=20)
    mm.add_parser("reindex")
    s.set_defaults(func=cmd_mem)

    s = sub.add_parser("refs", help="manage reference clones in .hivemind/refs/")
    rf = s.add_subparsers(dest="refs_cmd", required=True)
    cl = rf.add_parser("clean")
    cl.add_argument("--all", action="store_true")
    rf.add_parser("list")
    for name in ("pin", "unpin"):
        x = rf.add_parser(name)
        x.add_argument("name")
    s.set_defaults(func=cmd_refs)

    s = sub.add_parser("doctor", help="check the install and environment")
    s.add_argument("--fix", action="store_true")
    s.set_defaults(func=cmd_doctor)

    s = sub.add_parser("mock", help="write fake activity into this workspace (no AI usage)")
    s.add_argument("--interval", type=float, default=1.0)
    s.add_argument("--count", type=int, default=None)
    s.add_argument("--seed", type=int, default=None)
    s.set_defaults(func=cmd_mock)

    s = sub.add_parser("status", help="one-screen text summary of this workspace")
    s.set_defaults(func=cmd_status)

    s = sub.add_parser("mcp", help="run Hivemind's MCP server on stdio (started by Claude Code, Claude Desktop or Zed)")
    s.add_argument("--workspace", default=None, help="pin the server to one workspace (slug, name or folder)")
    s.set_defaults(func=cmd_mcp)

    s = sub.add_parser("serve", help="run the local API that Hivemind Desktop uses (127.0.0.1 only)")
    s.add_argument("--port", type=int, default=None, help="port to listen on (default: a free port, or 8787 with --dev)")
    s.add_argument("--dev", action="store_true", help="development mode: make a token, print it, and allow the Vite dev server")
    s.add_argument("--token-stdin", action="store_true", help="read the access token from the first line of stdin")
    s.add_argument("--parent-pid", type=int, default=0, help="stop when this process exits (Hivemind Desktop passes its own id)")
    s.set_defaults(func=cmd_serve)

    s = sub.add_parser("connect", help="register Hivemind with Claude Code, Claude Desktop and Zed")
    s.add_argument("targets", nargs="*", metavar="{claude,desktop,zed}", help="default: all three")
    s.add_argument("--remove", action="store_true", help="undo the registration")
    s.add_argument("--dry-run", action="store_true", help="show what would change")
    s.add_argument("--status", action="store_true", help="show what is connected")
    s.add_argument("--outside", choices=["none", "read", "full"], default=None,
                   help="what Claude sessions outside a workspace folder may do (default none: list workspaces only)")
    s.set_defaults(func=cmd_connect)

    s = sub.add_parser("account", help="Claude accounts: add, list, use, rename, remove, login (switch running chats in Hivemind Desktop)")
    ac = s.add_subparsers(dest="account_cmd", required=True)
    ac.add_parser("list")
    x = ac.add_parser("add")
    x.add_argument("name")
    x.add_argument("--no-login", action="store_true", help="create the account without logging in")
    ac.add_parser("use").add_argument("name")
    x = ac.add_parser("rename")
    x.add_argument("old")
    x.add_argument("new")
    ac.add_parser("remove", aliases=["rm"]).add_argument("name")
    ac.add_parser("login").add_argument("name")
    s.set_defaults(func=cmd_account)

    s = sub.add_parser("open", help="open a file (path[:line]) or folder in your editor (Zed when installed)")
    s.add_argument("target", nargs="?")
    s.add_argument("--editor", default=None, help="auto, zed, code, cursor or system (default: ui.yaml 'editor', else auto)")
    s.set_defaults(func=cmd_open)

    s = sub.add_parser("route", help="show how a message would be routed; 'wrong <level>', 'on', 'off', 'stats'")
    s.add_argument("words", nargs="*", help="a message to classify, or wrong simple|moderate|complex, on, off, stats")
    s.set_defaults(func=cmd_route)

    s = sub.add_parser("worker", help="temporary role workers: spawn, list, show, retire, clean, roles")
    wk = s.add_subparsers(dest="wcmd", required=True)
    sp = wk.add_parser("spawn", help="create a one-job worker agent (the manager runs this)")
    sp.add_argument("--role", required=True, help='for example "Front-end Developer" (see hm worker roles)')
    sp.add_argument("--brief", required=True, help="the exact job: what to change, where, and what done looks like")
    sp.add_argument("--task", type=int, default=None)
    sp.add_argument("--model", choices=["haiku", "sonnet", "opus"], default=None, help="default: chosen from the role and the brief")
    sp.add_argument("--files", action="append", default=None, help="files or folders it may change (comma-separated, repeatable)")
    ls = wk.add_parser("list")
    ls.add_argument("--all", action="store_true", help="include finished workers")
    sh = wk.add_parser("show")
    sh.add_argument("id")
    rt = wk.add_parser("retire")
    rt.add_argument("id")
    cl = wk.add_parser("clean", help="remove workers that were created but never ran")
    cl.add_argument("--now", action="store_true", help="remove every unused worker, not only ones older than 12 hours")
    wk.add_parser("roles")
    s.set_defaults(func=cmd_worker)

    s = sub.add_parser("watch", help="the rule-based watcher: note, list, clear (turn it on or off in Hivemind Desktop)")
    wa = s.add_subparsers(dest="watch_cmd", required=True)
    wn = wa.add_parser("note", help="queue a short note for an agent (the manager runs this)")
    wn.add_argument("target", help="manager, an agent name or a worker id")
    wn.add_argument("text", nargs="+", help="one plain sentence in single quotes")
    wn.add_argument("--task", type=int, default=None)
    wl = wa.add_parser("list", help="pending notes and the recent note log")
    wl.add_argument("--agent", default=None, help="only notes for this agent")
    wl.add_argument("--limit", type=int, default=30, help="log lines to show (max 500)")
    wc = wa.add_parser("clear", help="drop pending notes")
    wc.add_argument("target", nargs="?", default=None)
    s.set_defaults(func=cmd_watch)

    s = sub.add_parser("caps", help="show today's tokens per model, or set a daily cap: hm caps opus 2m (0 or off removes it)")
    s.add_argument("model", nargs="?", choices=["haiku", "sonnet", "opus"])
    s.add_argument("amount", nargs="?")
    s.set_defaults(func=cmd_caps)

    s = sub.add_parser("manager", help="show or set the manager's model (sonnet front desk or opus)")
    s.add_argument("model", nargs="?", choices=["sonnet", "opus"])
    s.set_defaults(func=cmd_manager)
    return p


def _global_flags(argv: list[str]) -> tuple[bool, str | None, list[str]]:
    plain, theme, rest = False, None, list(argv)
    while rest:
        if rest[0] == "--plain":
            plain = True
            rest.pop(0)
        elif rest[0] == "--theme" and len(rest) > 1:
            theme = rest[1]
            del rest[:2]
        else:
            break
    return plain, theme, rest


def main(argv: list[str] | None = None) -> None:
    from hivemind.paths import harden_exe_search

    harden_exe_search()
    _utf8()
    plain, theme, argv = _global_flags(list(sys.argv[1:] if argv is None else argv))
    parser = build_parser()
    args = parser.parse_args(argv)
    args.plain = plain or os.environ.get("HIVEMIND_PLAIN") == "1"
    args.theme = theme or os.environ.get("HIVEMIND_THEME")
    if not getattr(args, "cmd", None):
        args.func = cmd_lobby
    sys.exit(args.func(args) or 0)


if __name__ == "__main__":
    main()
