from __future__ import annotations

import threading
from pathlib import Path

from hivemind.registry import load_registry
from hivemind.state import WorkspaceState
from hivemind.store.models import WorkspaceEntry


class UnknownWorkspace(LookupError):
    pass


def entry_for(slug: str) -> WorkspaceEntry:
    for e in load_registry():
        if e.slug == slug:
            return e
    raise UnknownWorkspace(slug)


def root_for(slug: str) -> Path:
    root = Path(entry_for(slug).path).expanduser()
    if not (root / ".hivemind" / "team.yaml").is_file():
        raise UnknownWorkspace(slug)
    return root


class StateCache:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._states: dict[str, tuple[WorkspaceState, threading.RLock]] = {}

    def _slot(self, root: Path) -> tuple[WorkspaceState, threading.RLock]:
        key = str(root.resolve())
        with self._lock:
            slot = self._states.get(key)
            if slot is None:
                slot = (WorkspaceState(root), threading.RLock())
                self._states[key] = slot
            return slot

    def get(self, root: Path) -> tuple[WorkspaceState, threading.RLock]:
        state, lock = self._slot(root)
        with lock:
            state.refresh_changed()
        return state, lock

    def forget(self, root: Path) -> None:
        with self._lock:
            self._states.pop(str(root.resolve()), None)
