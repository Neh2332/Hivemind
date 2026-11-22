from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.perf

SLOW = float(os.environ.get("HIVEMIND_PERF_SLACK", "1.0"))


def budget(ms: float) -> float:
    return ms * SLOW


def timed(fn, repeat: int = 1) -> float:
    best = float("inf")
    for _ in range(repeat):
        t = time.perf_counter()
        fn()
        best = min(best, (time.perf_counter() - t) * 1000)
    return best


@pytest.fixture(scope="module")
def big_ws(tmp_path_factory):
    from hivemind.init import init_workspace
    from hivemind.paths import WorkspacePaths
    from hivemind.store.files import create_task, send_message

    root = tmp_path_factory.mktemp("perf") / "Big"
    os.environ["HIVEMIND_HOME"] = str(root.parent / "home")
    init_workspace(root, template="software", name="Big", register_ws=False)
    paths = WorkspacePaths(root)
    agents = ["manager", "dev", "dev-deep", "reviewer", "researcher-chat", "intern"]
    types = ["tool_use", "file_edit", "tool_start", "message", "subagent_start", "subagent_stop", "prompt", "delegate"]
    with open(paths.events, "w", encoding="utf-8", newline="\n") as fh:
        for i in range(30000):
            ev = {"ts": f"2026-11-07T{(i // 3600) % 24:02d}:{(i // 60) % 60:02d}:{i % 60:02d}Z", "type": types[i % len(types)],
                  "agent": agents[i % len(agents)], "task": i % 40 + 1, "detail": f"src/module_{i % 97}.py", "tool": "Edit", "session": "perf"}
            fh.write(json.dumps(ev) + "\n")
    for i in range(200):
        create_task(paths, f"Task {i} for the board", kind="quick")
    for i in range(200):
        send_message(paths, "manager", "dev", "body " * 30, i % 40 + 1)
    return root


def test_workspace_load_budget(big_ws):
    from hivemind.state import WorkspaceState

    WorkspaceState(big_ws).reload()
    ms = timed(lambda: WorkspaceState(big_ws).reload(), repeat=2)
    assert ms < budget(600), f"full load took {ms:.0f} ms"


def test_agent_statuses_are_cached(big_ws):
    from hivemind.state import WorkspaceState

    st = WorkspaceState(big_ws)
    st.reload()
    first = timed(st.agent_statuses)
    again = timed(st.agent_statuses, repeat=5)
    assert first < budget(250), f"statuses took {first:.0f} ms"
    assert again < budget(2), f"cached statuses took {again:.2f} ms"


def test_one_task_change_reparses_one_file(big_ws):
    from hivemind.paths import WorkspacePaths
    from hivemind.state import WorkspaceState
    from hivemind.store.files import task_files

    st = WorkspaceState(big_ws)
    st.reload()
    p = task_files(WorkspacePaths(big_ws))[0]
    p.write_text(p.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    ms = timed(lambda: st.reload({str(p)}))
    assert ms < budget(60), f"incremental task reload took {ms:.0f} ms"


@pytest.mark.tui
def test_lobby_refresh_is_cheap_after_the_first(big_ws):
    from hivemind.registry import register
    from hivemind.tui.lobby import summarize

    entry = register(big_ws, name="Big")
    summarize(entry)
    ms = timed(lambda: summarize(entry), repeat=3)
    assert ms < budget(60), f"steady Lobby refresh took {ms:.0f} ms"


def test_policy_check_is_fast(big_ws):
    from hivemind.policy import Policy

    pol = Policy(big_ws)
    cmds = ["git status", "rm -rf build", "cat README.md", "python -m pytest -q", "hm task log 3 done",
            "hm task show 1", "hm watch list --agent dev", "uv run --frozen hm task list",
            "env -u NO_COLOR uv run pytest tests/test_watch.py -q", "cd .hivemind/wt/3 && npm test"]
    t = time.perf_counter()
    for _ in range(100):
        for c in cmds:
            pol.check({"tool_name": "Bash", "tool_input": {"command": c}, "cwd": str(big_ws), "agent_type": "dev"})
    per = (time.perf_counter() - t) * 1000 / (100 * len(cmds))
    assert per < budget(3), f"policy check took {per:.2f} ms per call"


def test_hook_round_trip(big_ws):
    payload = {"hook_event_name": "PreToolUse", "cwd": str(big_ws), "session_id": "perf", "agent_type": "dev",
               "tool_name": "Bash", "tool_input": {"command": "git status"}}
    data = json.dumps(payload).encode()

    def run():
        subprocess.run([sys.executable, "-m", "hivemind.hook"], input=data, capture_output=True, cwd=str(big_ws), timeout=30)

    run()
    ms = timed(run, repeat=3)
    assert ms < budget(400), f"hook took {ms:.0f} ms"


def _watcher_posts(root: Path, tool: str, make_input, n: int = 500) -> float:
    from hivemind import watch
    from hivemind.hook import redact

    t = time.perf_counter()
    for i in range(n):
        data = {"hook_event_name": "PostToolUse", "tool_name": tool, "tool_input": make_input(i), "cwd": str(root), "session_id": "perfsess"}
        watch.Watcher(root, data, "PostToolUse", redact).post(True)
    return (time.perf_counter() - t) * 1000 / n


def test_watcher_fast_path_budget(big_ws):
    per = _watcher_posts(big_ws, "Read", lambda i: {"file_path": str(big_ws / f"src/module_{i % 97}.py")})
    assert per < budget(2), f"watcher Read post took {per:.2f} ms"


def test_watcher_command_path_budget(big_ws):
    per = _watcher_posts(big_ws, "Bash", lambda i: {"command": f"pytest tests/test_{i % 13}.py -q"})
    assert per < budget(8), f"watcher Bash post took {per:.2f} ms"


def test_hook_round_trip_with_and_without_watcher(big_ws):
    import statistics

    from hivemind import watch

    payload = json.dumps({"hook_event_name": "PostToolUse", "cwd": str(big_ws), "session_id": "perf", "tool_name": "Read",
                          "tool_input": {"file_path": str(big_ws / "README.md")}, "tool_response": {}}).encode()

    def run(env: dict) -> float:
        t = time.perf_counter()
        subprocess.run([sys.executable, "-m", "hivemind.hook"], input=payload, capture_output=True, cwd=str(big_ws), timeout=30, env=env)
        return (time.perf_counter() - t) * 1000

    off = {**os.environ, "HIVEMIND_NO_WATCH": "1"}
    on = {k: v for k, v in os.environ.items() if k != "HIVEMIND_NO_WATCH"}
    for i in range(12):
        watch.write_note(big_ws / ".hivemind", "manager", f"perf note {i}", rule="manager", source="manager")
    run(off)
    run(on)
    times_off, times_on = [], []
    for _ in range(5):
        times_off.append(run(off))
        times_on.append(run(on))
    a, b = statistics.median(times_off), statistics.median(times_on)
    assert a < budget(400) and b < budget(400), f"hook took {a:.0f} ms off and {b:.0f} ms on"
    assert b - a < budget(10), f"the watcher added {b - a:.1f} ms to the hook"


def _statusline_payload(root: Path) -> dict:
    data = json.loads((Path(__file__).parent.parent / "fixtures" / "statusline_full.json").read_text(encoding="utf-8"))
    data["cwd"] = str(root)
    data["workspace"]["project_dir"] = str(root)
    return data


def test_statusline_round_trip(big_ws, tmp_path):
    payload = json.dumps(_statusline_payload(big_ws)).encode()
    empty = tmp_path / "claude-empty"
    empty.mkdir()
    env = {**os.environ, "HIVEMIND_TERM_ID": "abcdef012345", "CLAUDE_CONFIG_DIR": str(empty)}

    def run():
        subprocess.run([sys.executable, "-m", "hivemind.hook", "statusline"], input=payload, capture_output=True, cwd=str(big_ws), timeout=30, env=env)

    run()
    ms = timed(run, repeat=3)
    assert ms < budget(400), f"statusline took {ms:.0f} ms"
    assert (big_ws / ".hivemind" / "usage" / "abcdef012345.json").is_file()


def test_statusline_in_process(big_ws):
    from hivemind import statusline

    data = _statusline_payload(big_ws)
    t = time.perf_counter()
    for _ in range(50):
        usage = statusline.trim(data, "fedcba543210", time.time())
        statusline.save(big_ws, "fedcba543210", usage)
        statusline.line(usage)
    per = (time.perf_counter() - t) * 1000 / 50
    assert per < budget(5), f"trim, save and line took {per:.2f} ms per call"


@pytest.mark.tui
async def test_dashboard_opens_within_budget(big_ws):
    from hivemind.tui.app import HivemindApp
    from hivemind.tui.dashboard import DashboardScreen
    from hivemind.tui.state import WorkspaceState

    WorkspaceState(big_ws).reload()
    app = HivemindApp(root=Path(big_ws))
    t = time.perf_counter()
    async with app.run_test(size=(160, 45)) as pilot:
        deadline = time.monotonic() + 10
        while not isinstance(app.screen, DashboardScreen) and time.monotonic() < deadline:
            await pilot.pause(0.01)
        assert isinstance(app.screen, DashboardScreen), "dashboard never opened"
        await pilot.pause(0.05)
        ms = (time.perf_counter() - t) * 1000
        assert ms < budget(2500), f"dashboard opened in {ms:.0f} ms"
        for tab in ("team", "board", "activity", "channels", "git"):
            t = time.perf_counter()
            app.screen.action_tab(tab)
            await pilot.pause(0)
            ms = (time.perf_counter() - t) * 1000
            assert ms < budget(400), f"switching to {tab} took {ms:.0f} ms"


def test_plans_index_is_cached(tmp_path):
    from uuid import uuid4

    from hivemind import plans
    from hivemind.paths import encode_project_dir

    plans.clear_caches()
    root = tmp_path / "PlansPerf"
    folder = root / ".hivemind" / "plans"
    folder.mkdir(parents=True)
    for i in range(500):
        (folder / f"{i:04d}-task-{i}.md").write_text("# Plan\n" + "word " * 400, encoding="utf-8")
    claude = Path(os.environ["CLAUDE_CONFIG_DIR"])
    sessions = claude / "projects" / encode_project_dir(root.resolve())
    sessions.mkdir(parents=True)
    (claude / "plans").mkdir(parents=True)
    filler = (json.dumps({"type": "assistant", "text": "x" * 1000}) + "\n").encode()
    for i in range(200):
        data = filler * 64
        if i < 20:
            slug = f"perf-slug-{i}"
            data += (json.dumps({"type": "user", "slug": slug, "cwd": str(root)}, separators=(",", ":")) + "\n").encode()
            (claude / "plans" / f"{slug}.md").write_text("# Claude plan\n", encoding="utf-8")
        (sessions / f"{uuid4()}.jsonl").write_bytes(data)
    for f in sessions.iterdir():
        f.read_bytes()
    cold = timed(lambda: plans.index(root))
    assert cold < budget(1500), f"cold index took {cold:.0f} ms"
    assert len(plans.index(root).files) == 520
    warm = timed(lambda: plans.index(root), repeat=3)
    assert warm < budget(150), f"warm index took {warm:.0f} ms"


def test_plans_list_route_with_2000_rows(tmp_path):
    from fastapi.testclient import TestClient

    from hivemind import plans
    from hivemind.init import init_workspace
    from hivemind.registry import find_entry
    from hivemind.server.app import create_app

    plans.clear_caches()
    root = tmp_path / "PlansRoute"
    init_workspace(root, template="software", name="PlansRoute")
    folder = root / ".hivemind" / "plans"
    folder.mkdir(parents=True, exist_ok=True)
    for i in range(2000):
        (folder / f"{i:04d}-task-{i}.md").write_text("# Plan\nbody\n", encoding="utf-8")
    token = "t" * 40
    with TestClient(create_app(token, extra_hosts=("testserver",))) as client:
        client.headers["Authorization"] = f"Bearer {token}"
        url = f"/api/ws/{find_entry(root).slug}/plans"
        body = client.get(url).json()
        assert len(body["plans"]) == 2000
        ms = timed(lambda: client.get(url), repeat=3)
    assert ms < budget(200), f"2,000-row plans list took {ms:.0f} ms"


def test_T4_a_transcript_line_reaches_the_chat_client_within_400ms(ws, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from test_server_chat import SID_A, TERM, TOKEN, Socket, append, user_line, write_state

    from hivemind.server.app import create_app
    from hivemind.server.terms import TermSession

    home = tmp_path / "claude-home"
    path = home / "projects" / "proj" / f"{SID_A}.jsonl"
    path.parent.mkdir(parents=True)
    path.write_text(user_line("u-1", "hello"), encoding="utf-8")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home))
    app = create_app(TOKEN, extra_hosts=("testserver",))
    with TestClient(app) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        app.state.terms.sessions[TERM] = TermSession("demo", ws, "manager", "Claude", [], id=TERM)
        write_state(ws, path)
        with client.websocket_connect(f"/api/terminals/{TERM}/chat?token={TOKEN}") as raw:
            sock = Socket(raw)
            sock.until("reset")
            samples = []
            for n in range(5):
                start = time.perf_counter()
                append(path, user_line(f"u-{n + 2}", f"message {n}"))
                sock.until("items")
                samples.append((time.perf_counter() - start) * 1000)
        app.state.terms.sessions.pop(TERM, None)
    assert max(samples) < budget(400), f"a transcript line took {max(samples):.0f} ms to reach the client"


def _big_transcript(path: Path) -> str:
    text = "word " * 400
    parent = None
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        n = 0
        while fh.tell() < 50_000_000:
            kind = "user" if n % 2 == 0 else "assistant"
            message = {"role": "user", "content": text} if kind == "user" else {"role": "assistant", "content": [{"type": "text", "text": text}]}
            extra = {"promptSource": "typed"} if kind == "user" else {}
            fh.write(json.dumps({"type": kind, "uuid": f"l-{n}", "parentUuid": parent, "timestamp": "2026-01-01T10:00:00Z", "message": message, **extra}) + "\n")
            parent = f"l-{n}"
            n += 1
    assert path.stat().st_size > 50_000_000
    return parent


def test_T5_read_window_on_a_50mb_transcript_and_read_new_for_one_line(tmp_path):
    from hivemind.chatlog import Tail

    path = tmp_path / "big.jsonl"
    parent = _big_transcript(path)
    tail = Tail(path)
    ms = timed(tail.read_window)
    assert ms < budget(1000), f"read_window on 50 MB took {ms:.0f} ms"
    samples = []
    for k in range(5):
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps({"type": "user", "uuid": f"l-new-{k}", "parentUuid": parent, "promptSource": "typed", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "user", "content": "one more"}}) + "\n")
        start = time.perf_counter()
        got = tail.read_new()
        samples.append((time.perf_counter() - start) * 1000)
        assert [i["id"] for i in got] == [f"l-new-{k}"]
        parent = f"l-new-{k}"
    assert max(samples) < budget(10), f"read_new for one line took {max(samples):.1f} ms"


def test_T5_a_rewind_whose_parent_is_never_found_pages_the_whole_cap_within_budget(tmp_path):
    from hivemind.chatlog import Tail

    path = tmp_path / "big.jsonl"
    _big_transcript(path)
    tail = Tail(path)
    tail.read_window()
    with open(path, "a", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps({"type": "user", "uuid": "l-rewind", "parentUuid": "nowhere", "promptSource": "typed", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "user", "content": "restart"}}) + "\n")
    tail.read_new()
    assert tail.rewound
    ms = timed(tail.read_rewound)
    assert ms < budget(1500), f"paging 4+8+16+32+50 MB took {ms:.0f} ms"
