from __future__ import annotations

import json
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path

NPM_PLACEHOLDER = "no test specified"


@dataclass
class Candidate:
    label: str
    argv: list[str]

    @property
    def text(self) -> str:
        return " ".join(shlex.quote(a) if " " in a else a for a in self.argv)


@dataclass
class Failure:
    name: str
    path: str = ""
    line: int = 0


@dataclass
class Summary:
    passed: int = 0
    failed: int = 0
    skipped: int = 0
    errors: int = 0
    failures: list[Failure] = field(default_factory=list)
    framework: str = ""

    @property
    def counted(self) -> bool:
        return bool(self.passed or self.failed or self.skipped or self.errors)

    def line(self, code: int | None) -> str:
        if not self.counted:
            return "passed" if code == 0 else f"failed (exit code {code})" if code is not None else "stopped"
        parts = [f"{self.passed} passed"]
        if self.failed:
            parts.append(f"{self.failed} failed")
        if self.errors:
            parts.append(f"{self.errors} errors")
        if self.skipped:
            parts.append(f"{self.skipped} skipped")
        return ", ".join(parts)


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def detect(root: Path) -> list[Candidate]:
    out: list[Candidate] = []
    py = _read(root / "pyproject.toml") + _read(root / "setup.cfg") + _read(root / "pytest.ini") + _read(root / "tox.ini")
    has_py_tests = any(root.glob("tests/test_*.py")) or any(root.glob("test_*.py")) or any(root.glob("tests/**/test_*.py"))
    if "pytest" in py or has_py_tests or (root / "pytest.ini").exists():
        if (root / "uv.lock").exists():
            out.append(Candidate("pytest (uv)", ["uv", "run", "pytest", "-q"]))
        else:
            out.append(Candidate("pytest", ["python", "-m", "pytest", "-q"]))
    pkg = _read(root / "package.json")
    if pkg:
        try:
            scripts = (json.loads(pkg).get("scripts") or {})
        except ValueError:
            scripts = {}
        test = str(scripts.get("test", ""))
        if test and NPM_PLACEHOLDER not in test:
            tool = "pnpm" if (root / "pnpm-lock.yaml").exists() else "yarn" if (root / "yarn.lock").exists() else "bun" if (root / "bun.lockb").exists() else "npm"
            out.append(Candidate(f"{tool} test", [tool, "test"]))
    if (root / "Cargo.toml").exists():
        out.append(Candidate("cargo test", ["cargo", "test"]))
    if (root / "go.mod").exists():
        out.append(Candidate("go test", ["go", "test", "./..."]))
    mk = _read(root / "Makefile")
    if re.search(r"^test\s*:", mk, re.M):
        out.append(Candidate("make test", ["make", "test"]))
    return out


def split_command(text: str) -> list[str]:
    text = text.strip()
    if not text:
        raise ValueError("the test command is empty")
    if re.search(r"[|&;<>`]|\$\(", text):
        raise ValueError("use a single command without pipes, redirects or ;, && (it runs without a shell)")
    import os

    try:
        if os.name == "nt":
            parts = shlex.split(text, posix=False)
            return [p[1:-1] if len(p) >= 2 and p[0] == p[-1] and p[0] in "\"'" else p for p in parts]
        return shlex.split(text, posix=True)
    except ValueError as exc:
        raise ValueError(f"could not read the command: {exc}") from exc


def start(root: Path, argv: list[str]):
    import os
    import subprocess

    from hivemind.paths import safe_which

    if not argv:
        raise ValueError("no test command")
    exe = argv[0] if os.path.isabs(argv[0]) else safe_which(argv[0])
    if exe is None:
        raise ValueError(f"{argv[0]} is not installed or not on PATH")
    env = dict(os.environ)
    env.update({"PYTHONUNBUFFERED": "1", "FORCE_COLOR": "0", "NO_COLOR": "1", "CI": env.get("CI", "1"), "PYTHONUTF8": "1"})
    flags = 0
    kwargs = {}
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if exe.lower().endswith((".cmd", ".bat")):
            from hivemind.paths import comspec

            argv = [comspec(), "/d", "/s", "/c", exe, *argv[1:]]
            exe = argv[0]
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen([exe, *argv[1:]], cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            text=True, encoding="utf-8", errors="replace", bufsize=1, env=env, creationflags=flags, **kwargs)


def stop(proc) -> None:
    import os
    import signal
    import subprocess

    if proc is None or proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            taskkill = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
            subprocess.run([taskkill, "/T", "/F", "/PID", str(proc.pid)], capture_output=True, timeout=10,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            os.killpg(proc.pid, signal.SIGTERM)
    except Exception:
        proc.kill()


PYTEST_COUNT = re.compile(r"(\d+) (passed|failed|skipped|errors?|xfailed|xpassed|deselected)")
PYTEST_FAIL = re.compile(r"^(?:FAILED|ERROR) ([^\s:]+(?:\.py)?)(?:::(\S+))?")
PY_LOC = re.compile(r"^([\w./\\-]+\.py):(\d+): ")
JEST_TESTS = re.compile(r"^Tests:\s+(.*)$", re.M)
JEST_FAIL = re.compile(r"^\s*● (.+?)\s*$", re.M)
JEST_LOC = re.compile(r"\(([\w./\\-]+\.[jt]sx?):(\d+):\d+\)")
CARGO = re.compile(r"test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored")
CARGO_FAIL = re.compile(r"^---- (\S+) stdout ----", re.M)
GO_FAIL = re.compile(r"^--- FAIL: (\S+)", re.M)
GO_PASS = re.compile(r"^--- PASS: ", re.M)
GO_LOC = re.compile(r"^\s+([\w./-]+_test\.go):(\d+):", re.M)


PYTEST_SUMMARY = re.compile(r"^=+ .*\b(passed|failed|errors?|skipped|no tests ran)\b.* in [\d.]+s(?: \([\d:]+\))? =+\s*$", re.M)


def _pytest(output: str, s: Summary) -> Summary:
    s.framework = "pytest"
    lines = [m.group(0) for m in PYTEST_SUMMARY.finditer(output)]
    if lines:
        for n, kind in PYTEST_COUNT.findall(lines[-1]):
            if kind == "passed":
                s.passed = int(n)
            elif kind == "failed":
                s.failed = int(n)
            elif kind == "skipped":
                s.skipped = int(n)
            elif kind.startswith("error"):
                s.errors = int(n)
    locs: dict[str, int] = {}
    for ln in output.splitlines():
        m = PY_LOC.match(ln)
        if m:
            locs.setdefault(m.group(1).replace("\\", "/"), int(m.group(2)))
    for ln in output.splitlines():
        m = PYTEST_FAIL.match(ln)
        if m:
            path = m.group(1).replace("\\", "/")
            s.failures.append(Failure(f"{path}::{m.group(2)}" if m.group(2) else path, path, locs.get(path, 0)))
    return s


def parse(output: str) -> Summary:
    s = Summary()
    tail = output[-20000:]
    m = JEST_TESTS.search(tail)
    if m:
        s.framework = "jest"
        for n, kind in re.findall(r"(\d+) (passed|failed|skipped|todo)", m.group(1)):
            attr = "skipped" if kind == "todo" else kind
            setattr(s, attr, getattr(s, attr) + int(n))
        loc = JEST_LOC.search(output)
        for name in dict.fromkeys(JEST_FAIL.findall(output)):
            s.failures.append(Failure(name, loc.group(1) if loc else "", int(loc.group(2)) if loc else 0))
        return s
    cargo = CARGO.findall(output)
    if cargo:
        s.framework = "cargo"
        for p, f, i in cargo:
            s.passed += int(p)
            s.failed += int(f)
            s.skipped += int(i)
        s.failures = [Failure(n) for n in dict.fromkeys(CARGO_FAIL.findall(output))]
        return s
    if "test session starts" in output or PYTEST_SUMMARY.search(tail):
        return _pytest(output, s)
    if GO_FAIL.search(output) or GO_PASS.search(output) or re.search(r"^(ok|FAIL)\s+\S+", output, re.M):
        s.framework = "go"
        s.passed = len(GO_PASS.findall(output))
        names = list(dict.fromkeys(GO_FAIL.findall(output)))
        s.failed = len(names)
        locs = GO_LOC.findall(output)
        s.failures = [Failure(n, locs[i][0] if i < len(locs) else "", int(locs[i][1]) if i < len(locs) else 0) for i, n in enumerate(names)]
        return s
    return s
