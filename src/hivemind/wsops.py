from __future__ import annotations

import json
import os
import re
import shutil
import stat
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from hivemind.paths import default_workspaces_root, global_home

INVALID_NAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}
HIVEMIND_ENTRIES = {".hivemind", "CLAUDE.local.md", ".claude"}


class WorkspaceError(Exception):
    pass


@dataclass
class DeleteReport:
    trash: Path
    whole_folder: bool
    moved: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def name_problem(name: str) -> str | None:
    name = (name or "").strip()
    if not name:
        return "Name is required."
    if len(name) > 60:
        return "Keep the name under 60 characters."
    if INVALID_NAME_RE.search(name):
        return 'A name cannot contain < > : " / \\ | ? or *.'
    if name.rstrip(". ") != name:
        return "A name cannot end with a dot or a space."
    if name.split(".")[0].strip().lower() in RESERVED_NAMES:
        return f"'{name}' is a reserved name on Windows."
    if name.startswith("."):
        return "A name cannot start with a dot."
    return None


def trash_dir() -> Path:
    return global_home() / "trash"


def _within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


def _check_safe(root: Path) -> Path:
    try:
        root = root.resolve()
    except OSError as e:
        raise WorkspaceError(f"Cannot read {root}: {e}")
    home = Path.home().resolve()
    if root == home or root.parent == root or len(root.parts) < 3:
        raise WorkspaceError(f"Refusing to delete {root}: it is a drive or your home folder.")
    if _within(home, root) or _within(global_home(), root):
        raise WorkspaceError(f"Refusing to delete {root}: it contains your home folder or Hivemind's settings.")
    if not (root / ".hivemind").is_dir():
        raise WorkspaceError(f"{root} is not a Hivemind workspace (no .hivemind folder).")
    return root


def _generated_agent_files(root: Path) -> list[Path]:
    try:
        data = json.loads((root / ".hivemind" / "generated.json").read_text(encoding="utf-8"))
    except Exception:
        return []
    names = data.keys() if isinstance(data, dict) else data if isinstance(data, list) else []
    out = []
    agents = (root / ".claude" / "agents").resolve()
    for n in names:
        p = (root / ".claude" / "agents" / Path(str(n)).name)
        if p.is_file() and _within(p, agents):
            out.append(p)
    return out


def only_hivemind_files(root: Path) -> bool:
    for child in root.iterdir():
        if child.name not in HIVEMIND_ENTRIES:
            return False
    claude = root / ".claude"
    if claude.exists():
        generated = {p.name for p in _generated_agent_files(root)}
        for child in claude.iterdir():
            if child.name == "settings.local.json":
                continue
            if child.name == "agents" and child.is_dir() and all(p.name in generated for p in child.iterdir()):
                continue
            return False
    return True


def default_whole_folder(root: Path) -> bool:
    return _within(root, default_workspaces_root()) and root.resolve() != default_workspaces_root().resolve() or only_hivemind_files(root)


def _move(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.replace(src, dest)
    except PermissionError:
        raise
    except OSError:
        if not src.is_dir() or src.is_symlink():
            shutil.move(str(src), str(dest))
            return
        tmp = dest.with_name(dest.name + ".partial")
        tmp.mkdir()
        try:
            shutil.copytree(src, tmp, symlinks=True, dirs_exist_ok=True)
            os.replace(tmp, dest)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        _rmtree_writable(src)


def _make_writable_and_retry(func, path, _info) -> None:
    os.chmod(path, stat.S_IWRITE)
    func(path)


def _rmtree_writable(path: Path) -> None:
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=_make_writable_and_retry)
    else:
        shutil.rmtree(path, onerror=_make_writable_and_retry)


def _write_meta(dest: Path, meta: dict) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "hivemind-restore.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")


def _drop_if_empty(dest: Path) -> None:
    try:
        dest.rmdir()
    except OSError:
        pass


def delete_workspace(root: Path, whole_folder: bool | None = None) -> DeleteReport:
    from hivemind import registry

    root = _check_safe(Path(root).expanduser())
    whole = default_whole_folder(root) if whole_folder is None else whole_folder
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = _claim_trash_dir(f"{re.sub(r'[^A-Za-z0-9_.-]+', '-', root.name).strip('-') or 'workspace'}-{stamp}")
    report = DeleteReport(trash=dest, whole_folder=whole)
    entry = registry.find_entry(root)
    meta = {"original_path": str(root), "whole_folder": whole, "deleted": stamp, "entry": entry.model_dump() if entry else None}
    try:
        if whole:
            _move(root, dest / root.name)
            report.moved.append(str(root))
            _write_meta(dest, meta)
        else:
            _remove_hivemind_files(root, dest, report, meta)
    except PermissionError as e:
        raise _failed(root, dest, meta, entry, e, f"Windows would not move {root}: a program is still using it ({e.filename or e}). "
                      "Close terminals, editors and Claude sessions open in that folder, then try again.")
    except Exception as e:
        raise _failed(root, dest, meta, entry, e, f"Could not move {root} to the trash: {e}")
    if entry:
        try:
            registry.unregister(entry.slug)
        except Exception as e:
            report.notes.append(f"Moved to the trash, but Hivemind could not remove it from the workspace list: {e}")
    return report


def _claim_trash_dir(name: str) -> Path:
    base = trash_dir() / name
    dest, n = base, 2
    try:
        base.parent.mkdir(parents=True, exist_ok=True)
        while True:
            try:
                dest.mkdir()
                return dest
            except FileExistsError:
                dest, n = base.with_name(f"{base.name}-{n}"), n + 1
    except OSError as e:
        raise WorkspaceError(f"Cannot create a trash folder in {base.parent}: {e}") from None


def _failed(root: Path, dest: Path, meta: dict, entry, error: Exception, message: str) -> WorkspaceError:
    from hivemind import registry

    whole = meta["whole_folder"]
    moved, back = (dest / root.name, root) if whole else (dest / ".hivemind", root / ".hivemind")
    if not moved.exists():
        _drop_if_empty(dest)
        return WorkspaceError(message)
    try:
        _write_meta(dest, meta)
    except OSError as e:
        return WorkspaceError(f"Moved {moved} to the trash but could not write the restore note ({e}). {root} is still "
                              f"in the workspace list. Move {moved} back to {back} by hand.")
    if entry:
        try:
            registry.unregister(entry.slug)
        except Exception:
            pass
    what = getattr(error, "filename", None) or error
    if whole:
        return WorkspaceError(f"A copy of {root} is in Hivemind's trash ({dest}), but some files were still in use and stayed "
                              f"in the folder ({what}). Close the programs using them, then delete what is left of {root} "
                              "and restore the copy from the trash if you need it.")
    return WorkspaceError(f"Hivemind's files from {root} are in the trash ({dest}), but one step failed ({what}). "
                          f"Your project files were not touched. If {back} still exists, delete only that folder before restoring.")


def _remove_hivemind_files(root: Path, dest: Path, report: DeleteReport, meta: dict) -> None:
    from hivemind import gitexclude
    from hivemind.gen.manager import END, START
    from hivemind.init import _strip_ours
    from hivemind.registry import load_defaults

    agent_files = _generated_agent_files(root)
    _move(root / ".hivemind", dest / ".hivemind")
    _write_meta(dest, meta)
    report.moved.append(str(root / ".hivemind"))
    for p in agent_files:
        _move(p, dest / "agents" / p.name)
        report.moved.append(str(p))
    agents = root / ".claude" / "agents"
    if agents.is_dir() and not any(agents.iterdir()):
        agents.rmdir()
    local_md = root / "CLAUDE.local.md"
    if local_md.is_file():
        text = local_md.read_text(encoding="utf-8")
        marker = START.split(" (")[0]
        if marker in text and END in text:
            shutil.copy2(local_md, dest / "CLAUDE.local.md")
            rest = (text.split(marker, 1)[0].rstrip() + "\n\n" + text.split(END, 1)[1].strip()).strip()
            if rest:
                local_md.write_text(rest + "\n", encoding="utf-8")
            else:
                local_md.unlink()
            report.moved.append("Hivemind manager section of CLAUDE.local.md")
    settings = root / ".claude" / "settings.local.json"
    if settings.is_file():
        try:
            data = json.loads(settings.read_text(encoding="utf-8"))
        except Exception:
            data = None
        if isinstance(data, dict):
            shutil.copy2(settings, dest / "settings.local.json")
            d = load_defaults()
            _strip_ours(data, d.compact_pct, d.effort)
            if data:
                settings.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            else:
                settings.unlink()
            report.moved.append("Hivemind hooks in .claude/settings.local.json")
    claude = root / ".claude"
    if claude.is_dir() and not any(claude.iterdir()):
        claude.rmdir()
    excl = gitexclude.exclude_file(root)
    if excl and excl.is_file():
        text = excl.read_text(encoding="utf-8")
        stripped = gitexclude.strip_block(text)
        if stripped != text:
            excl.write_text(stripped, encoding="utf-8")
            report.moved.append("Hivemind block in .git/info/exclude")


def trashed() -> list[tuple[Path, dict]]:
    out = []
    folder = trash_dir()
    if not folder.exists():
        return out
    for d in sorted(folder.iterdir(), reverse=True):
        try:
            meta = json.loads((d / "hivemind-restore.json").read_text(encoding="utf-8"))
        except Exception:
            continue
        out.append((d, meta))
    return out


def restore(trash_entry: Path) -> Path:
    from hivemind import registry
    from hivemind.store.models import WorkspaceEntry

    meta = json.loads((trash_entry / "hivemind-restore.json").read_text(encoding="utf-8"))
    original = Path(meta["original_path"])
    if meta.get("whole_folder"):
        src = trash_entry / original.name
        if original.exists():
            raise WorkspaceError(f"{original} exists again. Move or rename it first.")
        _restore_move(src, original)
    else:
        if (original / ".hivemind").exists():
            raise WorkspaceError(f"{original} already has a .hivemind folder.")
        _restore_move(trash_entry / ".hivemind", original / ".hivemind")
    entry = meta.get("entry")
    if entry and registry.find_entry(original) is None:
        entries = registry.load_registry()
        e = WorkspaceEntry.model_validate({**entry, "archived": False})
        taken = {x.slug for x in entries}
        base, n = e.slug, 2
        while e.slug in taken:
            e.slug = f"{base}-{n}"
            n += 1
        entries.append(e)
        registry.save_registry(entries)
    if not meta.get("whole_folder"):
        from hivemind.init import SettingsUnreadable, init_workspace

        try:
            init_workspace(original)
        except SettingsUnreadable:
            _drop_trash_entry(trash_entry)
            raise WorkspaceError("Restored, but .claude/settings.local.json doesn't parse, so Hivemind's hooks were not re-added. "
                                 "Fix the file, then open the workspace again.") from None
    _drop_trash_entry(trash_entry)
    return original


def _restore_move(src: Path, dest: Path) -> None:
    try:
        _move(src, dest)
    except OSError:
        if not dest.exists():
            raise


def _drop_trash_entry(trash_entry: Path) -> None:
    try:
        (trash_entry / "hivemind-restore.json").unlink(missing_ok=True)
    except OSError:
        pass
    shutil.rmtree(trash_entry, ignore_errors=True)
