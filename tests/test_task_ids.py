from __future__ import annotations

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

from hivemind.paths import WorkspacePaths
from hivemind.store import files
from hivemind.store.files import create_task, task_files


def ids(ws) -> list[int]:
    return [int(p.name.split("-", 1)[0]) for p in task_files(WorkspacePaths(ws))]


def test_concurrent_creators_get_different_ids(ws):
    paths = WorkspacePaths(ws)
    with ThreadPoolExecutor(8) as pool:
        made = list(pool.map(lambda i: create_task(paths, f"t{i}"), range(8)))
    assert len({t.id for t in made}) == 8
    assert sorted(ids(ws)) == sorted(t.id for t in made)


def test_processes_get_different_ids(ws):
    code = ("import sys\nfrom pathlib import Path\nfrom hivemind.paths import WorkspacePaths\nfrom hivemind.store.files import create_task\n"
            "for i in range(5):\n    create_task(WorkspacePaths(Path(sys.argv[1])), f'p{sys.argv[2]}-{i}')\n")
    procs = [subprocess.Popen([sys.executable, "-c", code, str(ws), str(n)]) for n in range(4)]
    assert all(p.wait(60) == 0 for p in procs)
    got = ids(ws)
    assert len(got) == 20 and len(set(got)) == 20


def test_existing_file_with_the_next_id_is_skipped(ws, monkeypatch):
    paths = WorkspacePaths(ws)
    create_task(paths, "one")
    create_task(paths, "two")
    (paths.tasks / "0003-manual.md").write_text("---\nid: 3\n---\n", encoding="utf-8")
    assert create_task(paths, "four").id == 4
    monkeypatch.setattr(files, "next_task_id", lambda p: 1)
    assert create_task(paths, "five").id == 5
