from __future__ import annotations

import json
import os
import re
import sys
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCREENS = HERE.parents[1] / "desktop" / "src" / "test" / "fixtures" / "screens"
TRANSCRIPTS = HERE / "transcripts"
NAME = re.compile(r"^[a-z0-9-]+$")
BACK = re.compile(r"^@-(\d+)$")
PASTE_START = b"\x1b[200~"
PASTE_END = b"\x1b[201~"
MAX_SLEEP = 0.2


def setup_console() -> None:
    if os.name == "nt":
        import ctypes

        k32 = ctypes.windll.kernel32
        k32.SetConsoleOutputCP(65001)
        k32.SetConsoleCP(65001)
        handle = k32.GetStdHandle(-10)
        mode = ctypes.c_uint32()
        k32.GetConsoleMode(handle, ctypes.byref(mode))
        k32.SetConsoleMode(handle, (mode.value | 0x0200) & ~(0x0001 | 0x0002 | 0x0004))
    else:
        import tty

        tty.setraw(0)
    sys.stdout.reconfigure(encoding="utf-8")


def now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def csi_end(buf: bytes, i: int) -> int:
    j = i + 2
    while j < len(buf) and 0x20 <= buf[j] <= 0x3F:
        j += 1
    return j + 1 if j < len(buf) else len(buf)


class Tokens:
    def __init__(self) -> None:
        self.text = b""
        self.paste: bytes | None = None
        self.swallow = False

    def feed(self, data: bytes) -> list[tuple[str, bytes]]:
        out: list[tuple[str, bytes]] = []
        buf = data
        while buf:
            if self.paste is not None:
                self.paste += buf
                buf = b""
                end = self.paste.find(PASTE_END)
                if end < 0:
                    break
                raw, buf = self.paste[: end + len(PASTE_END)], self.paste[end + len(PASTE_END):]
                self.paste = None
                if buf[:1] == b"\r":
                    raw += b"\r"
                    buf = buf[1:]
                else:
                    self.swallow = not buf
                out.append(("paste", raw))
                continue
            if self.swallow:
                self.swallow = False
                if buf[:1] == b"\r":
                    buf = buf[1:]
                    continue
            byte = buf[0]
            if byte == 0x1B:
                if buf.startswith(PASTE_START):
                    self.paste = PASTE_START
                    buf = buf[len(PASTE_START):]
                    continue
                if len(buf) == 1:
                    n = 1
                elif buf[1] == 0x5B:
                    n = csi_end(buf, 0)
                elif buf[1] == 0x4F:
                    n = min(3, len(buf))
                else:
                    n = 2
                out.append(("key", buf[:n]))
                buf = buf[n:]
            elif byte == 0x0D:
                out.append(("text", self.text + b"\r") if self.text else ("key", b"\r"))
                self.text = b""
                buf = buf[1:]
            elif byte < 0x20 or byte == 0x7F:
                out.append(("key", buf[:1]))
                buf = buf[1:]
            else:
                self.text += buf[:1]
                buf = buf[1:]
        return out


class Fake:
    def __init__(self) -> None:
        env = os.environ
        self.log = Path(env["FAKE_CLAUDE_LOG"]) if env.get("FAKE_CLAUDE_LOG") else None
        self.state_dir = Path(env["FAKE_CLAUDE_STATE"]) if env.get("FAKE_CLAUDE_STATE") else None
        self.projects = Path(env["FAKE_CLAUDE_PROJECTS"]) if env.get("FAKE_CLAUDE_PROJECTS") else None
        script = env.get("FAKE_CLAUDE_SCRIPT")
        self.rules = json.loads(Path(script).read_text(encoding="utf-8")) if script else []
        self.term = env.get("HIVEMIND_TERM_ID", "")
        self.state: dict = {}
        self.history: list[str] = []
        self.session = ""
        self.transcript: Path | None = None
        self.alt = False
        self.last_text = ""

    def out(self, text: str) -> None:
        sys.stdout.write(text)
        sys.stdout.flush()

    def write_state(self, **fields) -> None:
        if self.state_dir is None or not self.term or not self.state:
            return
        self.state.update(fields)
        self.state["ts"] = now()
        self.state_dir.mkdir(parents=True, exist_ok=True)
        target = self.state_dir / f"{self.term}.json"
        tmp = self.state_dir / f"{self.term}.json.tmp"
        tmp.write_text(json.dumps(self.state), encoding="utf-8")
        for _ in range(100):
            try:
                os.replace(tmp, target)
                return
            except PermissionError:
                time.sleep(0.02)
        os.replace(tmp, target)

    def new_session(self, copy: bool = False) -> None:
        if self.projects is None:
            return
        old = self.transcript
        self.session = str(uuid.uuid4())
        self.projects.mkdir(parents=True, exist_ok=True)
        self.transcript = self.projects / f"{self.session}.jsonl"
        data = old.read_bytes() if copy and old is not None and old.exists() else b""
        self.transcript.write_bytes(data)
        if not copy:
            self.history = []
        self.state = {
            "term": self.term,
            "session_id": self.session,
            "transcript_path": str(self.transcript),
            "source": "clear" if old is not None else "startup",
            "busy": False,
            "attention": None,
            "ts": now(),
        }
        self.write_state()

    def screen(self, name: str) -> None:
        if not NAME.match(name):
            return
        path = SCREENS / f"{name}.txt"
        if not path.is_file():
            return
        body = path.read_text(encoding="utf-8").rstrip("\n").replace("\n", "\r\n")
        leave = "\x1b[?1049l" if self.alt else ""
        self.alt = name.startswith("alt-")
        enter = "\x1b[?1049h" if self.alt else ""
        self.out(f"{leave}{enter}\x1b[H\x1b[2J{body}")

    def resolve(self, value):
        match = BACK.match(value) if isinstance(value, str) else None
        if match is None:
            return value
        n = int(match.group(1))
        return self.history[-1 - n] if n < len(self.history) else None

    def lines(self, name: str) -> None:
        if not NAME.match(name) or self.transcript is None:
            return
        path = TRANSCRIPTS / f"{name}.jsonl"
        if not path.is_file():
            return
        escaped = json.dumps(self.last_text)[1:-1]
        chunks = []
        for raw in path.read_text(encoding="utf-8").splitlines():
            if not raw.strip():
                continue
            obj = json.loads(raw.replace("{text}", escaped))
            obj["parentUuid"] = self.resolve(obj["parentUuid"]) if "parentUuid" in obj else (self.history[-1] if self.history else None)
            if "logicalParentUuid" in obj:
                obj["logicalParentUuid"] = self.resolve(obj["logicalParentUuid"])
            obj["uuid"] = str(uuid.uuid4())
            obj["timestamp"] = now()
            obj["sessionId"] = self.session
            self.history.append(obj["uuid"])
            chunks.append(json.dumps(obj, ensure_ascii=False) + "\n")
        with open(self.transcript, "ab") as fh:
            fh.write("".join(chunks).encode("utf-8"))

    def run(self, actions: list) -> None:
        for action in actions:
            if "screen" in action:
                self.screen(action["screen"])
            elif "lines" in action:
                self.lines(action["lines"])
            elif "state" in action:
                self.write_state(**action["state"])
            elif "session" in action:
                spec = action["session"]
                self.new_session(copy=isinstance(spec, dict) and spec.get("copy") is True)
            elif "sleep" in action:
                time.sleep(max(0.0, min(float(action["sleep"]), MAX_SLEEP)))
            elif "exit" in action:
                if self.alt:
                    self.out("\x1b[?1049l")
                sys.exit(0)

    def default(self, text: str) -> None:
        self.last_text = text
        self.run([{"state": {"busy": True}}, {"lines": "turn"}, {"sleep": 0.05}, {"state": {"busy": False}}, {"screen": "prompt"}])

    def matches(self, rule_match: str, kind: str, raw: bytes) -> bool:
        if rule_match.startswith("key:"):
            return kind == "key" and raw.hex() == rule_match[4:]
        if rule_match.startswith("text:"):
            return kind == "text" and raw[:-1].decode("utf-8", "replace") == rule_match[5:]
        if rule_match.startswith("paste:"):
            return kind == "paste" and paste_text(raw) == rule_match[6:]
        return rule_match == "paste" and kind == "paste"

    def handle(self, kind: str, raw: bytes) -> None:
        if self.log is not None:
            with open(self.log, "a", encoding="ascii") as fh:
                fh.write(raw.hex() + "\n")
        if kind == "paste":
            self.last_text = paste_text(raw)
        elif kind == "text":
            self.last_text = raw[:-1].decode("utf-8", "replace")
        for rule in self.rules:
            if self.matches(rule["match"], kind, raw):
                self.run(rule["do"])
                return
        if kind == "paste":
            self.default(paste_text(raw))


def paste_text(raw: bytes) -> str:
    body = raw[len(PASTE_START):]
    end = body.rfind(PASTE_END)
    return (body[:end] if end >= 0 else body).decode("utf-8", "replace")


def main() -> None:
    setup_console()
    fake = Fake()
    fake.out("\x1b[?2004h")
    fake.new_session()
    fake.screen("prompt")
    tokens = Tokens()
    while True:
        try:
            data = os.read(0, 65536)
        except OSError:
            break
        if not data:
            break
        for kind, raw in tokens.feed(data):
            fake.handle(kind, raw)


if __name__ == "__main__":
    main()
