from __future__ import annotations

from pathlib import Path

import pytest

from hivemind import search
from hivemind.search import find_files


def make(root: Path, *rels: str) -> None:
    for rel in rels:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x", encoding="utf-8")


@pytest.fixture
def walk(monkeypatch):
    monkeypatch.setattr(search, "rg_exe", lambda: None)


def test_ranking_is_basename_then_path_then_subsequence(tmp_path, walk):
    make(tmp_path, "src/app.py", "app/readme.md", "docs/guides/App-notes.txt", "a/p/p.txt", "lib/xyz.py", "tools/aa/pp/z.txt")
    paths, truncated = find_files(tmp_path, "app")
    assert truncated is False
    assert paths == ["src/app.py", "docs/guides/App-notes.txt", "app/readme.md", "a/p/p.txt", "tools/aa/pp/z.txt"]


def test_ties_go_to_the_shorter_path_then_the_name(tmp_path, walk):
    make(tmp_path, "b/x/main.py", "a/main.py", "c/main.py", "zz/main.py")
    paths, _ = find_files(tmp_path, "MAIN")
    assert paths == ["a/main.py", "c/main.py", "zz/main.py", "b/x/main.py"]


def test_limit_and_empty_query(tmp_path, walk):
    make(tmp_path, *(f"f{i}.txt" for i in range(10)))
    assert len(find_files(tmp_path, "f", 3)[0]) == 3
    assert find_files(tmp_path, "   ") == ([], False)


def test_skip_dirs_and_blocked_paths_are_left_out(tmp_path, walk):
    make(tmp_path, "src/keep.py", "node_modules/keep.py", ".git/keep.py", ".hivemind/keep.py", "build/keep.py", "src/__pycache__/keep.pyc")
    assert find_files(tmp_path, "keep")[0] == ["src/keep.py"]


def test_blocked_names_in_other_cases_are_dropped(tmp_path, walk):
    make(tmp_path, "src/keep.py", ".GIT/keep.py", "x/.Hivemind/keep.py")
    assert find_files(tmp_path, "keep")[0] == ["src/keep.py"]


def test_the_cap_sets_truncated_and_ignores_paths_past_it(tmp_path, walk, monkeypatch):
    monkeypatch.setattr(search, "MAX_PATHS", 5)
    make(tmp_path, *(f"f{i}.txt" for i in range(5)))
    assert find_files(tmp_path, "f")[1] is False
    make(tmp_path, "f5.txt")
    paths, truncated = find_files(tmp_path, "f")
    assert truncated is True and len(paths) == 5


def _link_dir(link: Path, target: Path) -> None:
    try:
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
        return
    except (ImportError, AttributeError, OSError):
        pass
    try:
        link.symlink_to(target, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("the OS refused both a junction and a symlink")


def test_a_linked_folder_pointing_outside_the_root_is_not_walked(tmp_path, walk):
    root = tmp_path / "proj"
    root.mkdir()
    make(root, "src/keep.py")
    make(tmp_path / "outside", "secret.py", "deep/secret2.py")
    _link_dir(root / "linked", tmp_path / "outside")
    assert find_files(root, "secret") == ([], False)
    assert find_files(root, "keep")[0] == ["src/keep.py"]


def test_rg_and_the_built_in_walk_agree(tmp_path, monkeypatch):
    exe = search.rg_exe()
    if not exe:
        pytest.skip("ripgrep is not installed")
    make(tmp_path, "src/app.py", "src/util/helpers.py", "README.md", ".github/workflows/ci.yml", "node_modules/x/app.js", ".git/config", "build/app.o", "docs/a b.md")
    with_rg, t1 = find_files(tmp_path, "a")
    monkeypatch.setattr(search, "rg_exe", lambda: None)
    without, t2 = find_files(tmp_path, "a")
    assert with_rg == without and t1 is t2 is False
    assert "docs/a b.md" in with_rg
    monkeypatch.undo()
    assert find_files(tmp_path, "workflows")[0] == [".github/workflows/ci.yml"]


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    from hivemind.server.app import create_app

    with TestClient(create_app("t" * 40, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = "Bearer " + "t" * 40
        yield c


def test_find_route_shape_limits_and_refusals(client, ws, walk):
    from hivemind.registry import find_entry

    slug = find_entry(ws).slug
    make(ws, "src/app.py", "src/application.py", ".hivemind/app.txt")
    r = client.get(f"/api/ws/{slug}/files/find", params={"q": "app"})
    assert r.status_code == 200
    assert r.json() == {"paths": ["src/app.py", "src/application.py"], "truncated": False}
    assert client.get(f"/api/ws/{slug}/files/find", params={"q": "app", "limit": 1}).json()["paths"] == ["src/app.py"]
    for params in ({"q": ""}, {"q": "x" * 201}, {"q": "a", "limit": 0}, {"q": "a", "limit": 101}):
        assert client.get(f"/api/ws/{slug}/files/find", params=params).status_code == 422
    assert client.get("/api/ws/nope-nope/files/find", params={"q": "a"}).status_code == 404


def test_find_route_needs_the_token(ws):
    from fastapi.testclient import TestClient

    from hivemind.registry import find_entry
    from hivemind.server.app import create_app

    slug = find_entry(ws).slug
    with TestClient(create_app("t" * 40, extra_hosts=("testserver",))) as c:
        assert c.get(f"/api/ws/{slug}/files/find", params={"q": "a"}).status_code == 401


def test_find_respects_gitignore_with_ripgrep(tmp_path):
    if not search.rg_exe():
        pytest.skip("ripgrep is not installed")
    (tmp_path / ".git").mkdir()
    make(tmp_path, "src/keep.py", "ignored/keep.py")
    (tmp_path / ".gitignore").write_text("ignored/\n", encoding="utf-8")
    assert find_files(tmp_path, "keep")[0] == ["src/keep.py"]
