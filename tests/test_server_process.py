from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request

from hivemind.registry import find_entry
from hivemind.server.run import parent_alive

TOKEN = "p" * 40


def test_parent_alive():
    assert parent_alive(os.getpid())
    assert parent_alive(0)
    assert not parent_alive(2_000_000_000)


def test_git_endpoints_do_not_hang_while_the_token_pipe_stays_open(ws):
    slug = find_entry(ws).slug
    env = dict(os.environ, PYTHONUTF8="1")
    proc = subprocess.Popen(
        [sys.executable, "-m", "hivemind", "serve", "--token-stdin", "--parent-pid", str(os.getpid())],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env,
    )
    try:
        proc.stdin.write(TOKEN + "\n")
        proc.stdin.flush()
        ready = json.loads(proc.stdout.readline())
        for path in ("git/status", "git/refs", "git/history", "overview"):
            req = urllib.request.Request(f"http://127.0.0.1:{ready['port']}/api/ws/{slug}/{path}", headers={"Authorization": f"Bearer {TOKEN}"})
            start = time.monotonic()
            with urllib.request.urlopen(req, timeout=10) as res:
                assert res.status == 200
            assert time.monotonic() - start < 5, path
    finally:
        proc.kill()
        proc.wait(timeout=10)
