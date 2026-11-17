from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from hivemind import actions, plans
from hivemind.paths import encode_project_dir
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture(autouse=True)
def _fresh():
    plans.clear_caches()
    yield
    plans.clear_caches()


def claude() -> Path:
    return Path(os.environ["CLAUDE_CONFIG_DIR"])


def session(root: Path, slug: str) -> Path:
    folder = claude() / "projects" / encode_project_dir(root.resolve())
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{uuid4()}.jsonl"
    lines = [{"type": "user", "message": {"content": "hi"}}, {"type": "user", "slug": slug, "cwd": str(root)}]
    path.write_text("\n".join(json.dumps(x, separators=(",", ":")) for x in lines) + "\n", encoding="utf-8")
    return path


def write(path: Path, data: str | bytes, mtime: float | None = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data.encode("utf-8") if isinstance(data, str) else data)
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def task_plan(ws: Path, title: str, text: str | bytes, mtime: float | None = None):
    task = actions.create_task(ws, title, kind="quick")
    return task, write(ws / ".hivemind" / "plans" / f"{task.stem}.md", text, mtime)


def base(ws: Path) -> str:
    return f"/api/ws/{find_entry(ws).slug}/plans"


def test_list_orders_rows_and_fills_fields(client, ws):
    a, pa = task_plan(ws, "Alpha job", "# Alpha plan\n\nstep", mtime=1_000_000)
    b, pb = task_plan(ws, "Beta job", "# Beta plan\n", mtime=2_000_000)
    session(ws, "steady-nova")
    pc = write(claude() / "plans" / "steady-nova.md", "# Claude caching plan\n", mtime=3_000_000)
    body = client.get(base(ws)).json()
    assert [r["name"] for r in body["plans"]] == ["steady-nova", b.stem, a.stem]
    claude_row, beta_row, alpha_row = body["plans"]
    assert claude_row["source"] == "claude" and claude_row["title"] == "Claude caching plan" and claude_row["heading"] is True
    assert claude_row["task"] is None and claude_row["task_missing"] is False and claude_row["agent"] is False
    assert claude_row["display_path"].endswith("/claude-home/plans/steady-nova.md") and "\\" not in claude_row["display_path"]
    assert claude_row["display_path"] == plans.display_path(ws, pc)
    assert claude_row["path"] == str(pc) and claude_row["modified"] == 3_000_000
    assert beta_row["source"] == "task" and beta_row["title"] == "Beta plan"
    assert beta_row["display_path"] == f".hivemind/plans/{b.stem}.md"
    assert beta_row["size"] == pb.stat().st_size
    assert beta_row["task"] == {"id": b.id, "title": "Beta job", "status": b.status, "plan_review": b.plan_review, "plan_approved": b.plan_approved}
    assert alpha_row["task"]["id"] == a.id and alpha_row["task_missing"] is False
    assert body["truncated"] is False
    assert body["claude"]["partial"] is False
    assert body["claude"]["folders"] == [plans.display_path(ws, claude() / "plans")]


def test_plan_of_deleted_task(client, ws):
    write(ws / ".hivemind" / "plans" / "0099-old-thing.md", "no heading here\n")
    row = client.get(base(ws)).json()["plans"][0]
    assert row["task"] is None and row["task_missing"] is True
    assert row["title"] == "0099 old thing" and row["heading"] is False
    write(ws / ".hivemind" / "plans" / "alpha_beta.md", "x\n")
    titles = {r["name"]: r["title"] for r in client.get(base(ws)).json()["plans"]}
    assert titles["alpha_beta"] == "Alpha beta"


def test_plan_without_heading_uses_task_title(client, ws):
    task, _ = task_plan(ws, "Wire up caching", "just words\n")
    row = client.get(base(ws)).json()["plans"][0]
    assert row["title"] == "Wire up caching" and row["heading"] is False
    assert row["task"]["id"] == task.id


def test_detail_returns_markdown(client, ws):
    task, _ = task_plan(ws, "Login", "# Login plan\n\nStep one\n")
    got = client.get(f"{base(ws)}/task/{task.stem}")
    assert got.status_code == 200
    body = got.json()
    assert body["markdown"] == "# Login plan\n\nStep one\n" and body["truncated"] is False
    assert body["title"] == "Login plan" and body["task"]["id"] == task.id


def test_detail_cuts_a_huge_plan(client, ws):
    task, _ = task_plan(ws, "Huge", ("# Huge\n" + "word " * 10 + "\n") * 20000)
    body = client.get(f"{base(ws)}/task/{task.stem}").json()
    assert body["truncated"] is True
    assert len(body["markdown"].encode("utf-8")) < 1_048_576
    assert body["markdown"].startswith("# Huge")


def test_detail_survives_bad_bytes(client, ws):
    task, _ = task_plan(ws, "Bad bytes", b"\xff\xfe# T\n\x80 end\n")
    got = client.get(f"{base(ws)}/task/{task.stem}")
    assert got.status_code == 200
    assert "\ufffd" in got.json()["markdown"]


@pytest.mark.parametrize("bad", ["..%2F..%2Fteam", "a.b", "x.md", "a%5Cb", "C:x"])
def test_bad_names_never_return_content(client, ws, bad):
    got = client.get(f"{base(ws)}/task/{bad}")
    assert got.status_code in (404, 422)
    assert "markdown" not in got.text


def test_unknown_source_and_long_name(client, ws):
    got = client.get(f"{base(ws)}/other/x")
    assert got.status_code == 422 and got.json()["detail"] == "Unknown plan source."
    got = client.get(f"{base(ws)}/task/{'a' * 152}")
    assert got.status_code == 422 and got.json()["detail"] == "Not a plan name."
    assert client.post(f"{base(ws)}/other/x/open").status_code == 422


def test_claude_plan_of_another_project_is_404(client, ws, tmp_path):
    other = tmp_path / "other-project"
    other.mkdir()
    session(other, "elsewhere-slug")
    write(claude() / "plans" / "elsewhere-slug.md", "# Not mine\n")
    got = client.get(f"{base(ws)}/claude/elsewhere-slug")
    assert got.status_code == 404 and got.json()["detail"] == "That plan is gone. Refresh the list."
    assert client.get(base(ws)).json()["plans"] == []


def test_deleted_file_is_404(client, ws):
    task, path = task_plan(ws, "Soon gone", "# Gone\n")
    assert client.get(f"{base(ws)}/task/{task.stem}").status_code == 200
    path.unlink()
    got = client.get(f"{base(ws)}/task/{task.stem}")
    assert got.status_code == 404 and got.json()["detail"] == "That plan is gone. Refresh the list."


def test_missing_folders_give_an_empty_list(client, ws):
    shutil.rmtree(ws / ".hivemind" / "plans", ignore_errors=True)
    assert not (ws / ".hivemind" / "plans").exists() and not claude().exists()
    got = client.get(base(ws))
    assert got.status_code == 200
    body = got.json()
    assert body["plans"] == [] and body["truncated"] is False and body["claude"]["partial"] is False


@pytest.fixture
def opened(monkeypatch):
    calls: list[tuple] = []

    def fake(target, line=None, root=None, pref=None):
        calls.append((Path(target), root))
        return "Zed"

    monkeypatch.setattr("hivemind.editor.open_path", fake)
    return calls


def test_open_task_plan_passes_the_root(client, ws, opened):
    task, path = task_plan(ws, "Open me", "# Open\n")
    got = client.post(f"{base(ws)}/task/{task.stem}/open")
    assert got.status_code == 200 and got.json() == {"ok": True, "message": "Opened in Zed."}
    assert opened == [(path, ws)]


def test_open_claude_plan_has_no_root(client, ws, opened):
    session(ws, "steady-nova")
    path = write(claude() / "plans" / "steady-nova.md", "# C\n")
    got = client.post(f"{base(ws)}/claude/steady-nova/open")
    assert got.status_code == 200
    assert opened == [(path, None)]


def test_open_failure_is_409(client, ws, monkeypatch):
    task, _ = task_plan(ws, "Open me", "# Open\n")

    def boom(*a, **k):
        raise OSError("no editor")

    monkeypatch.setattr("hivemind.editor.open_path", boom)
    got = client.post(f"{base(ws)}/task/{task.stem}/open")
    assert got.status_code == 409 and got.json()["detail"].startswith("Could not open the plan:")


def test_open_unknown_name_is_404_without_a_call(client, ws, opened):
    assert client.post(f"{base(ws)}/task/0001-nothing/open").status_code == 404
    assert opened == []


def test_auth_and_workspace(client, ws):
    url = base(ws)
    plain = TestClient(create_app(TOKEN, extra_hosts=("testserver",)))
    assert plain.get(url).status_code == 401
    assert client.get("/api/ws/nope-nope/plans").status_code == 404


def test_each_transcript_is_read_once(client, ws, monkeypatch):
    for n in range(3):
        session(ws, f"slug-{n}")
    write(claude() / "plans" / "slug-1.md", "# One\n")
    reads: list[Path] = []
    real = plans._read_slug

    def counting(path, size):
        reads.append(path)
        return real(path, size)

    monkeypatch.setattr(plans, "_read_slug", counting)
    first = client.get(base(ws)).json()
    second = client.get(base(ws)).json()
    assert [r["name"] for r in first["plans"]] == ["slug-1"] == [r["name"] for r in second["plans"]]
    assert len(reads) == 3 and len(set(reads)) == 3
