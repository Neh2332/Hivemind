from __future__ import annotations

from pathlib import Path

import pytest


def test_failed_hivemind_move_leaves_hooks_and_agents_in_place(ws, monkeypatch):
    from hivemind import wsops
    from hivemind.paths import WorkspacePaths

    files = [ws / ".claude" / "settings.local.json", ws / "CLAUDE.local.md", *WorkspacePaths(ws).agents_dir.glob("*.md")]
    before = {p: p.read_bytes() for p in files}
    assert len(before) > 3
    real = wsops._move

    def move(src: Path, dest: Path) -> None:
        if src.name == ".hivemind":
            raise PermissionError(13, "in use", str(src))
        real(src, dest)

    monkeypatch.setattr(wsops, "_move", move)
    with pytest.raises(wsops.WorkspaceError, match="still using it"):
        wsops.delete_workspace(ws, whole_folder=False)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert {p: p.read_bytes() for p in files} == before


def _trash_listing() -> list[str]:
    from hivemind import wsops

    folder = wsops.trash_dir()
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


def test_locked_hivemind_folder_is_not_copied_to_trash(ws, monkeypatch):
    from hivemind import wsops

    before = _trash_listing()
    real = wsops.os.replace

    def replace(src, dest):
        if Path(src).name == ".hivemind":
            raise PermissionError(13, "in use", str(src))
        real(src, dest)

    monkeypatch.setattr(wsops.os, "replace", replace)
    with pytest.raises(wsops.WorkspaceError, match="still using it"):
        wsops.delete_workspace(ws, whole_folder=False)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert _trash_listing() == before


def test_trash_entry_is_listed_when_a_later_move_fails(ws, monkeypatch):
    from hivemind import wsops
    from hivemind.paths import WorkspacePaths

    agent_files = list(WorkspacePaths(ws).agents_dir.glob("*.md"))
    assert agent_files
    monkeypatch.setattr(wsops, "_generated_agent_files", lambda root: agent_files)
    real = wsops._move

    def move(src: Path, dest: Path) -> None:
        if src.suffix == ".md":
            raise PermissionError(13, "in use", str(src))
        real(src, dest)

    monkeypatch.setattr(wsops, "_move", move)
    with pytest.raises(wsops.WorkspaceError):
        wsops.delete_workspace(ws, whole_folder=False)
    entries = wsops.trashed()
    assert len(entries) == 1
    trash, meta = entries[0]
    assert (trash / ".hivemind" / "team.yaml").exists()
    assert Path(meta["original_path"]) == ws.resolve()


def test_non_os_error_after_the_move_still_unregisters(ws, monkeypatch):
    from hivemind import registry, wsops
    from hivemind.paths import WorkspacePaths

    agent_files = list(WorkspacePaths(ws).agents_dir.glob("*.md"))
    monkeypatch.setattr(wsops, "_generated_agent_files", lambda root: agent_files)
    real = wsops._move

    def move(src: Path, dest: Path) -> None:
        if src.suffix == ".md":
            raise UnicodeDecodeError("utf-8", b"\x92", 0, 1, "invalid start byte")
        real(src, dest)

    monkeypatch.setattr(wsops, "_move", move)
    with pytest.raises(wsops.WorkspaceError, match="trash"):
        wsops.delete_workspace(ws, whole_folder=False)
    assert len(wsops.trashed()) == 1
    assert registry.find_entry(ws) is None


def test_meta_write_failure_after_whole_move_keeps_registration(ws, monkeypatch):
    from hivemind import registry, wsops

    def write_meta(dest, meta):
        raise OSError(28, "disk full")

    monkeypatch.setattr(wsops, "_write_meta", write_meta)
    with pytest.raises(wsops.WorkspaceError, match="trash"):
        wsops.delete_workspace(ws, whole_folder=True)
    assert registry.find_entry(ws) is not None


def _cross_drive(monkeypatch, ws: Path, name: str) -> None:
    import shutil

    from hivemind import wsops

    real_replace, real_rename = wsops.os.replace, wsops.os.rename
    target = ws.resolve() if name == "*" else ws.resolve() / name

    def replace(src, dest):
        if Path(src).resolve() == target:
            raise OSError(18, "cross-device")
        real_replace(src, dest)

    def rename(src, dest):
        if Path(src).resolve() == target:
            raise OSError(18, "cross-device")
        real_rename(src, dest)

    def rmtree(path, *args, **kwargs):
        victim = next(p for p in sorted(Path(path).rglob("*")) if p.is_file())
        victim.unlink()
        raise PermissionError(13, "in use", str(path))

    monkeypatch.setattr(wsops.os, "replace", replace)
    monkeypatch.setattr(wsops.os, "rename", rename)
    monkeypatch.setattr(shutil, "rmtree", rmtree)


@pytest.mark.parametrize("whole", [True, False])
def test_cross_drive_delete_with_locked_files_keeps_restore_entry(ws, monkeypatch, whole):
    from hivemind import registry, wsops

    assert registry.find_entry(ws) is not None
    _cross_drive(monkeypatch, ws, "*" if whole else ".hivemind")
    with pytest.raises(wsops.WorkspaceError, match="trash"):
        wsops.delete_workspace(ws, whole_folder=whole)
    entries = wsops.trashed()
    assert len(entries) == 1
    trash, meta = entries[0]
    copy = trash / ws.name if whole else trash
    assert (copy / ".hivemind" / "team.yaml").exists()
    assert Path(meta["original_path"]) == ws.resolve() and meta["whole_folder"] is whole
    assert registry.find_entry(ws) is None


def test_cross_drive_copy_failure_leaves_workspace_registered(ws, monkeypatch):
    import shutil

    from hivemind import registry, wsops

    before = _trash_listing()
    real_replace, real_rename = wsops.os.replace, wsops.os.rename
    hm = (ws / ".hivemind").resolve()

    def replace(src, dest):
        if Path(src).resolve() == hm:
            raise OSError(18, "cross-device")
        real_replace(src, dest)

    def rename(src, dest):
        if Path(src).resolve() == hm:
            raise OSError(18, "cross-device")
        real_rename(src, dest)

    def copytree(src, dest, *args, **kwargs):
        Path(dest).mkdir(parents=True, exist_ok=True)
        (Path(dest) / "team.yaml").write_text("partial", encoding="utf-8")
        raise shutil.Error([(str(src), str(dest), "in use")])

    monkeypatch.setattr(wsops.os, "replace", replace)
    monkeypatch.setattr(wsops.os, "rename", rename)
    monkeypatch.setattr(shutil, "copytree", copytree)
    with pytest.raises(wsops.WorkspaceError):
        wsops.delete_workspace(ws, whole_folder=False)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert registry.find_entry(ws) is not None
    assert wsops.trashed() == []
    assert _trash_listing() == before


def test_partial_copy_left_behind_does_not_unregister(ws, monkeypatch):
    import shutil

    from hivemind import registry, wsops

    real_replace, real_rename = wsops.os.replace, wsops.os.rename
    hm = (ws / ".hivemind").resolve()

    def replace(src, dest):
        if Path(src).resolve() == hm:
            raise OSError(18, "cross-device")
        real_replace(src, dest)

    def rename(src, dest):
        if Path(src).resolve() == hm:
            raise OSError(18, "cross-device")
        real_rename(src, dest)

    def copytree(src, dest, *args, **kwargs):
        Path(dest).mkdir(parents=True, exist_ok=True)
        (Path(dest) / "team.yaml").write_text("partial", encoding="utf-8")
        raise shutil.Error([(str(src), str(dest), "in use")])

    monkeypatch.setattr(wsops.os, "replace", replace)
    monkeypatch.setattr(wsops.os, "rename", rename)
    monkeypatch.setattr(shutil, "copytree", copytree)
    monkeypatch.setattr(shutil, "rmtree", lambda *a, **k: None)
    with pytest.raises(wsops.WorkspaceError):
        wsops.delete_workspace(ws, whole_folder=False)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert registry.find_entry(ws) is not None
    assert wsops.trashed() == []


def _plain_workspace(parent: Path, name: str) -> Path:
    root = parent / name
    (root / ".hivemind").mkdir(parents=True)
    (root / ".hivemind" / "team.yaml").write_text(f"name: {parent.name}\n", encoding="utf-8")
    return root.resolve()


@pytest.mark.parametrize("names", [("app", "app"), ("my app", "my-app")])
def test_same_second_deletes_get_their_own_trash_folders(tmp_path, monkeypatch, names):
    from hivemind import wsops

    monkeypatch.setattr(wsops.time, "strftime", lambda fmt: "20260101-000000")
    a = _plain_workspace(tmp_path / "one", names[0])
    b = _plain_workspace(tmp_path / "two", names[1])
    wsops.delete_workspace(a, whole_folder=True)
    wsops.delete_workspace(b, whole_folder=True)
    entries = wsops.trashed()
    assert sorted(Path(m["original_path"]) for _, m in entries) == sorted([a, b])
    trash_a = next(d for d, m in entries if Path(m["original_path"]) == a)
    wsops.restore(trash_a)
    assert (a / ".hivemind" / "team.yaml").read_text(encoding="utf-8") == "name: one\n"
    [(trash_b, meta_b)] = wsops.trashed()
    assert (trash_b / b.name / ".hivemind" / "team.yaml").read_text(encoding="utf-8") == "name: two\n"


def _cross_drive_for(monkeypatch, target: Path) -> None:
    from hivemind import wsops

    real_replace, real_rename = wsops.os.replace, wsops.os.rename

    def replace(src, dest):
        if Path(src).resolve() == target:
            raise OSError(18, "cross-device")
        real_replace(src, dest)

    def rename(src, dest):
        if Path(src).resolve() == target:
            raise OSError(18, "cross-device")
        real_rename(src, dest)

    monkeypatch.setattr(wsops.os, "replace", replace)
    monkeypatch.setattr(wsops.os, "rename", rename)


def test_cross_drive_restore_never_deletes_a_user_partial_folder(tmp_path, monkeypatch):
    from hivemind import wsops

    root = _plain_workspace(tmp_path, "app")
    wsops.delete_workspace(root, whole_folder=True)
    [(trash, _)] = wsops.trashed()
    mine = tmp_path / "app.partial"
    mine.mkdir()
    (mine / "keep.txt").write_text("mine", encoding="utf-8")
    _cross_drive_for(monkeypatch, (trash / "app").resolve())
    with pytest.raises(OSError):
        wsops.restore(trash)
    assert (mine / "keep.txt").read_text(encoding="utf-8") == "mine"
    assert len(wsops.trashed()) == 1


def test_failed_final_rename_leaves_no_partial_copy(ws, monkeypatch):
    from hivemind import registry, wsops

    before = _trash_listing()
    hm = (ws / ".hivemind").resolve()
    real_replace, real_rename = wsops.os.replace, wsops.os.rename

    def replace(src, dest):
        if Path(src).resolve() == hm or Path(src).name.endswith(".partial"):
            raise OSError(18, "cross-device")
        real_replace(src, dest)

    def rename(src, dest):
        if Path(src).resolve() == hm:
            raise OSError(18, "cross-device")
        real_rename(src, dest)

    monkeypatch.setattr(wsops.os, "replace", replace)
    monkeypatch.setattr(wsops.os, "rename", rename)
    with pytest.raises(wsops.WorkspaceError):
        wsops.delete_workspace(ws, whole_folder=False)
    assert (ws / ".hivemind" / "team.yaml").exists()
    assert registry.find_entry(ws) is not None
    assert _trash_listing() == before


def test_hivemind_only_failure_says_project_files_were_not_touched(ws, monkeypatch):
    from hivemind import wsops
    from hivemind.paths import WorkspacePaths

    agent_files = list(WorkspacePaths(ws).agents_dir.glob("*.md"))
    monkeypatch.setattr(wsops, "_generated_agent_files", lambda root: agent_files)
    real = wsops._move

    def move(src: Path, dest: Path) -> None:
        if src.suffix == ".md":
            raise PermissionError(13, "in use", str(src))
        real(src, dest)

    monkeypatch.setattr(wsops, "_move", move)
    with pytest.raises(wsops.WorkspaceError, match="project files were not touched"):
        wsops.delete_workspace(ws, whole_folder=False)


def test_cross_drive_delete_removes_read_only_files(tmp_path, monkeypatch):
    import os
    import stat

    from hivemind import wsops

    root = _plain_workspace(tmp_path, "repo")
    obj = root / ".git" / "objects" / "ab" / "cdef"
    obj.parent.mkdir(parents=True)
    obj.write_bytes(b"x")
    os.chmod(obj, stat.S_IREAD)
    _cross_drive_for(monkeypatch, root)
    wsops.delete_workspace(root, whole_folder=True)
    assert not root.exists()
    [(trash, _)] = wsops.trashed()
    assert (trash / "repo" / ".git" / "objects" / "ab" / "cdef").read_bytes() == b"x"
