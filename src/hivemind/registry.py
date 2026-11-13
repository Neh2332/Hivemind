from __future__ import annotations

from pathlib import Path

from hivemind.paths import default_workspaces_root, global_home, slugify
from hivemind.store.files import load_yaml, now_iso, save_yaml
from hivemind.store.models import Defaults, WorkspaceEntry

ICONS = ["◆", "●", "■", "▲", "★", "♦", "✦", "✚"]
COLORS = ["blue", "green", "purple", "orange", "cyan", "pink", "yellow", "red"]


def registry_path() -> Path:
    return global_home() / "workspaces.yaml"


def defaults_path() -> Path:
    return global_home() / "defaults.yaml"


def load_registry() -> list[WorkspaceEntry]:
    data = load_yaml(registry_path(), [])
    out = []
    for item in data if isinstance(data, list) else []:
        try:
            out.append(WorkspaceEntry.model_validate(item))
        except Exception:
            continue
    return out


def save_registry(entries: list[WorkspaceEntry]) -> None:
    save_yaml(registry_path(), [e.model_dump() for e in entries])


def load_defaults() -> Defaults:
    data = load_yaml(defaults_path(), {})
    try:
        return Defaults.model_validate(data if isinstance(data, dict) else {})
    except Exception:
        return Defaults()


def ensure_global() -> None:
    home = global_home()
    home.mkdir(parents=True, exist_ok=True)
    if not defaults_path().exists():
        d = Defaults(workspaces_root=str(default_workspaces_root()))
        save_yaml(defaults_path(), d.model_dump())
    if not registry_path().exists():
        save_registry([])


def find_entry(path: Path) -> WorkspaceEntry | None:
    target = path.resolve()
    for e in load_registry():
        try:
            if Path(e.path).expanduser().resolve() == target:
                return e
        except OSError:
            continue
    return None


def register(path: Path, name: str | None = None, template: str = "blank", icon: str | None = None, color: str | None = None) -> WorkspaceEntry:
    ensure_global()
    entries = load_registry()
    resolved = path.resolve()
    for e in entries:
        if Path(e.path).expanduser().resolve() == resolved:
            if e.archived:
                e.archived = False
                save_registry(entries)
            return e
    name = name or resolved.name
    slug = slugify(name)
    taken = {e.slug for e in entries}
    base, n = slug, 2
    while slug in taken:
        slug = f"{base}-{n}"
        n += 1
    idx = len(entries)
    entry = WorkspaceEntry(
        slug=slug,
        name=name,
        path=str(resolved),
        color=color or COLORS[idx % len(COLORS)],
        icon=icon or ICONS[idx % len(ICONS)],
        created=now_iso(),
        template=template,
    )
    entries.append(entry)
    save_registry(entries)
    return entry


def update(slug: str, **changes) -> WorkspaceEntry | None:
    entries = load_registry()
    for e in entries:
        if e.slug == slug:
            for k, v in changes.items():
                setattr(e, k, v)
            save_registry(entries)
            return e
    return None


def unregister(slug: str) -> None:
    save_registry([e for e in load_registry() if e.slug != slug])
