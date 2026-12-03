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


def test_gelato_g10_check_is_fast(tmp_path):
    from hivemind import gelato_station as gs
    from hivemind.init import init_workspace
    from hivemind.policy import Policy

    root = tmp_path / "Work folder"
    init_workspace(root, template="software", name="Work", register_ws=False)
    for i in range(200):
        draft = {"v": 1, "id": f"cancel-order-{i:05d}", "title": "t", "summary": "", "skill": "gcw-orders", "command": "cancel-order",
                 "tier": "delete", "facility": {"code": "ABC", "name": "Acme"}, "args": {"order-id": i}, "body": None, "before": None}
        assert gs.write_decision(root, draft["id"], "confirm", draft, gs.draft_sha(draft))
    pol = Policy(root)
    write = "python tools/gelato.py delete gcw-orders cancel-order --facility ABC --session-id s1 --order-id 0"
    assert pol._gelato_write(write, str(root)) is None
    assert pol._gelato_write(write.replace("--order-id 0", "--order-id 999"), str(root))
    t = time.perf_counter()
    for _ in range(50):
        pol._gelato_write(write, str(root))
    ms = (time.perf_counter() - t) * 1000 / 50
    assert ms < budget(20), f"G10 with 200 fresh decisions took {ms:.2f} ms"
    newest = write.replace("--order-id 0", "--order-id 199")
    ms = timed(lambda: pol._gelato_write(newest, str(root)), repeat=20)
    assert pol._gelato_write(newest, str(root)) is None
    assert ms < budget(8), f"G10 matching the newest of 200 decisions took {ms:.2f} ms"


def test_gelato_g10_long_command_is_fast(tmp_path):
    from hivemind.init import init_workspace
    from hivemind.policy import Policy

    root = tmp_path / "Work folder"
    init_workspace(root, template="software", name="Work", register_ws=False)
    pol = Policy(root)
    for cmd in ("gelato.py " * 20000, "gelato.py " * 1999 + "x", "python gelato.py " * 1000 + "delete a b"):
        ms = timed(lambda c=cmd: pol._gelato_write(c, str(root)), repeat=3)
        assert ms < budget(50), f"G10 on {len(cmd)} chars took {ms:.2f} ms"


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


def _gelato_fixture(tmp_path, monkeypatch):
    import shutil

    from hivemind import gelato_skills, gelato_station
    from hivemind.init import init_workspace

    fx = tmp_path / "fx"
    shutil.copytree(Path(__file__).parent.parent / "fixtures" / "gelato", fx)
    plugins = fx / "claude_home" / "plugins" / "installed_plugins.json"
    plugins.write_text(plugins.read_text(encoding="utf-8").replace("{ROOT}", fx.as_posix()), encoding="utf-8")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(fx / "claude_home"))
    monkeypatch.setenv("GELATO_CONNECT_HOME", str(fx / "gelato_home"))
    gelato_skills._CATALOG.clear()
    gelato_station._CACHE.clear()
    root = tmp_path / "GelatoPerf"
    init_workspace(root, template="software", name="GelatoPerf")
    return fx, root


def _gelato_client(root):
    from fastapi.testclient import TestClient

    from hivemind.registry import find_entry
    from hivemind.server.app import create_app

    token = "t" * 40
    client = TestClient(create_app(token, extra_hosts=("testserver",)))
    client.headers["Authorization"] = f"Bearer {token}"
    return client, f"/api/ws/{find_entry(root).slug}/gelato"


def test_gelato_station_get_budget(tmp_path, monkeypatch):
    from hivemind import gelato_skills, gelato_station

    fx, root = _gelato_fixture(tmp_path, monkeypatch)
    base = root / ".hivemind" / "gelato"
    for sub in gelato_station.SUBDIRS:
        (base / sub).mkdir(parents=True, exist_ok=True)
    for area, sections in gelato_station.AREAS.items():
        per = min(200, 480 * 1024 // (len(sections) * 8 * 44))
        data = {"v": 1, "area": area, "request_id": "r-0123456789ab", "written_at": "2026-11-23T21:04:05Z",
                "sections": [{"id": sid, "status": "ok", "count": per, "columns": [f"C{i}" for i in range(8)],
                              "rows": [[f"cell-{r:04d}-{c}-" + "x" * 30 for c in range(8)] for r in range(per)]}
                             for sid, *_ in sections]}
        text = json.dumps(data)
        assert len(text) <= gelato_station.RESULTS_MAX
        (base / "results" / f"{area}.json").write_text(text, encoding="utf-8")
    ops = gelato_skills.catalog(fx / "claude_home")["ops"]
    for i in range(100):
        draft_id = f"cancel-order-{i:04d}"
        raw = {"v": 1, "id": draft_id, "title": f"Cancel {i}", "summary": "Cancel it.", "skill": "gcw-orders", "command": "cancel-order",
               "tier": "delete", "facility": {"code": "ABC", "name": "Acme"}, "args": {"order-id": f"o{i}"}, "body": None, "before": None}
        (base / "drafts" / f"{draft_id}.json").write_text(json.dumps(raw), encoding="utf-8")
        draft, _ = gelato_station.validate_draft(raw, draft_id, ops)
        gelato_station.write_decision(root, draft_id, "confirm", draft, gelato_station.draft_sha(draft))
        outcome = {"v": 1, "id": draft_id, "status": "done", "message": "ok"}
        (base / "outcomes" / f"{draft_id}.json").write_text(json.dumps(outcome), encoding="utf-8")
    for path in base.rglob("*.json"):
        path.read_bytes()
    gelato_skills._CATALOG.clear()
    gelato_station._CACHE.clear()
    client, url = _gelato_client(root)
    with client:
        cold = timed(lambda: client.get(url))
        body = client.get(url).json()
        assert len(body["drafts"]) == 100 and all(a["sections"][0]["status"] == "ok" for a in body["areas"])
        warm = timed(lambda: client.get(url), repeat=3)
    assert cold < budget(400), f"cold station GET took {cold:.0f} ms"
    assert warm < budget(40), f"warm station GET took {warm:.1f} ms"


def test_gelato_skills_get_budget(tmp_path, monkeypatch):
    from hivemind import gelato_skills

    fx, root = _gelato_fixture(tmp_path, monkeypatch)
    apis = fx / "claude_home" / "plugins" / "cache" / "gelato-connect" / "gelato-connect-apis" / "1.12.0"
    catalog = apis / "gelato_connect_api" / "api" / "catalog.json"
    data = json.loads(catalog.read_text(encoding="utf-8"))
    for i in range(4400):
        data["operations"][f"gcw-orders/op-{i:04d}"] = {"permission": ("query", "commit", "delete")[i % 3], "method": "POST",
                                                        "path": f"/v1/orders/{{orderId}}/op/{i}", "summary": "Does a thing. " * 20,
                                                        "parameters": [{"name": "orderId", "in": "path", "required": True}],
                                                        "body_schema": {"type": "object"} if i % 2 else None}
    text = json.dumps(data)
    assert 2 * 1024 * 1024 <= len(text) <= gelato_skills.CATALOG_MAX
    catalog.write_text(text, encoding="utf-8")
    catalog.read_bytes()
    gelato_skills._CATALOG.clear()
    client, url = _gelato_client(root)
    with client:
        cold = timed(lambda: client.get(url + "/skills"))
        assert client.get(url + "/skills").json()["catalog"]["operations"] == 4406
        warm = timed(lambda: client.get(url + "/skills"), repeat=3)
    assert cold < budget(300), f"cold skills GET took {cold:.0f} ms"
    assert warm < budget(20), f"warm skills GET took {warm:.1f} ms"


def _median_ms(fn, repeat: int = 5) -> float:
    import statistics

    runs = []
    for _ in range(repeat):
        t = time.perf_counter()
        fn()
        runs.append((time.perf_counter() - t) * 1000)
    return statistics.median(runs)


async def test_chat_normalize_and_coalesce_2000_frames_budget():
    import copy

    from claude_agent_sdk._internal.message_parser import parse_message
    from fixtures.fake_sdk import SKIP_OUT, load

    from hivemind.agent.coalesce import Coalescer
    from hivemind.agent.normalize import Normalizer

    base = []
    for row in load("basic"):
        raw = row["raw"] if row["dir"] == "out" else None
        if raw is None or raw.get("type") in SKIP_OUT or raw.get("sdk_host_only"):
            continue
        msg = parse_message(copy.deepcopy(raw))
        if msg is not None:
            base.append(msg)
    assert base
    frames = (base * (2000 // len(base) + 1))[:2000]
    assert len(frames) == 2000

    def run():
        seen = []
        co = Coalescer(lambda i, t: seen.append(t))
        norm = Normalizer("a1b2c3d4e5f6", co)
        for m in frames:
            for ev in norm.feed(m):
                seen.append(ev)
        co.flush_all()
        return seen

    assert run()
    ms = _median_ms(run)
    assert ms < budget(200), f"normalizing and coalescing 2,000 frames took {ms:.0f} ms"


def test_chat_snapshot_of_2000_items_budget(ws):
    from hivemind.agent.session import ChatManager
    from hivemind.registry import find_entry

    chat = ChatManager().get_or_create(find_entry(ws).slug, ws)
    for i in range(2000):
        item = {"id": f"turn:{i // 4}:{i}", "kind": "assistant" if i % 2 else "tool", "turn": i // 4, "ts": "2026-11-07T10:00:00Z",
                "text": "word " * 60, "streaming": False,
                "tool": {"name": "Bash", "status": "done", "input": {"command": f"pytest tests/test_{i % 13}.py -q"}, "output": "ok " * 40}}
        chat.items[item["id"]] = item
        chat.order.append(item["id"])
    assert len(chat.snapshot()["items"]) == 2000
    ms = _median_ms(chat.snapshot)
    assert ms < budget(50), f"snapshot of 2,000 items took {ms:.1f} ms"
