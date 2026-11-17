from __future__ import annotations

import os
from pathlib import Path

from hivemind import filekinds

MAX_COUNT = 10_000_000
MAX_LINES = 5_000
PREFIXES = (" ", "-", "+", "\\")


class Refusal(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_COUNT


def _norm(text: str) -> str:
    return text[:-1] if text.endswith("\r") else text


def validate(h) -> dict:
    if not isinstance(h, dict):
        raise ValueError("invalid")
    if not all(_int(h.get(k)) for k in ("oldStart", "oldLines", "newStart", "newLines")):
        raise ValueError("invalid")
    raw = h.get("lines")
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_LINES or not all(isinstance(x, str) and x[:1] in PREFIXES for x in raw):
        raise ValueError("invalid")
    ops: list[tuple[str, str]] = []
    old: list[str] = []
    new: list[str] = []
    closed = {"-": False, "+": False}
    noeol = {"-": False, "+": False}
    prev = ""
    adds = False
    for line in raw:
        c, text = line[0], line[1:]
        if c == "\\":
            if not prev:
                raise ValueError("invalid")
            for side in ("-", "+") if prev == " " else (prev,):
                closed[side] = True
                noeol[side] = True
            prev = ""
            continue
        if closed["-"] and c in " -" or closed["+"] and c in " +":
            raise ValueError("invalid")
        ops.append((c, text))
        if c != "+":
            old.append(_norm(text))
        if c != "-":
            new.append(_norm(text))
        adds = adds or (c == "+" and bool(text.strip()))
        prev = c
    if not any(c != " " for c, _ in ops):
        raise ValueError("invalid")
    if len(old) != h["oldLines"] or len(new) != h["newLines"]:
        raise ValueError("invalid")
    if (old, noeol["-"]) == (new, noeol["+"]):
        raise ValueError("invalid")
    lead = next((i for i, (c, _) in enumerate(ops) if c != " "), 0)
    return {"ops": ops, "old": old, "new": new, "old_noeol": noeol["-"], "new_noeol": noeol["+"], "adds": adds, "lead": lead, "new_start": h["newStart"]}


def _split(text: str) -> list[str]:
    parts = text.split("\n")
    last = parts.pop()
    lines = [p + "\n" for p in parts]
    if last:
        lines.append(last)
    return lines


def _cmp(line: str) -> str:
    return _norm(line[:-1] if line.endswith("\n") else line)


def _ending(line: str) -> str:
    if line.endswith("\r\n"):
        return "\r\n"
    return "\n" if line.endswith("\n") else ""


def _same(lines: list[str], at: int, side: list[str]) -> bool:
    return at >= 0 and at + len(side) <= len(lines) and all(_cmp(lines[at + k]) == side[k] for k in range(len(side)))


def _hits(lines: list[str], side: list[str], skip: int) -> list[int]:
    first = side[0]
    longest = len(first) + 2
    hits: list[int] = []
    for i in range(len(lines) - len(side) + 1):
        if i != skip and len(lines[i]) <= longest and lines[i].startswith(first) and _same(lines, i, side):
            hits.append(i)
            if len(hits) > 1:
                break
    return hits


def _locate(lines: list[str], p: dict) -> int:
    side = p["new"]
    if not side:
        if lines:
            raise ValueError("mismatch")
        return 0
    at = p["new_start"] - 1
    if _same(lines, at, side):
        if _hits(lines, side, at):
            raise ValueError("mismatch")
        return at
    if len(side) < 2 or not p["adds"]:
        raise ValueError("mismatch")
    hits = _hits(lines, side, -1)
    if len(hits) != 1:
        raise ValueError("mismatch")
    return hits[0]


def reverse(data: bytes, h) -> tuple[bytes, int]:
    p = validate(h)
    if b"\0" in data:
        raise ValueError("unsupported")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("unsupported")
    lines = _split(text)
    start = _locate(lines, p)
    end = start + len(p["new"])
    at_end = end == len(lines)
    if (p["old_noeol"] or p["new_noeol"]) and not at_end:
        raise ValueError("mismatch")
    if at_end and p["new"] and lines[-1].endswith("\n") == p["new_noeol"]:
        raise ValueError("mismatch")
    eol = next((e for e in (_ending(lines[i]) for i in (start, start - 1) if 0 <= i < len(lines)) if e), "")
    if not eol and any(c == "-" for c, _ in p["ops"]):
        raise ValueError("unsupported")
    out: list[str] = []
    j = start
    for c, body in p["ops"]:
        if c == " ":
            out.append(lines[j])
            j += 1
        elif c == "+":
            j += 1
        else:
            out.append((_norm(body) if eol == "\r\n" else body) + eol)
    if at_end and out:
        has = out[-1].endswith("\n")
        if has and p["old_noeol"]:
            out[-1] = out[-1][: -len(_ending(out[-1]))]
        elif not has and not p["old_noeol"]:
            out[-1] += eol
    result = "".join(lines[:start] + out + lines[end:])
    return result.encode("utf-8"), start + 1 + p["lead"]


def resolve_target(root: Path, file_path: str, reserved) -> tuple[Path, str]:
    bad = Refusal(422, "That isn't a file name Hivemind will open.")
    outside = Refusal(403, "This file is outside the workspace.")
    own = Refusal(403, "Hivemind does not write into its own or git's folders.")
    if not isinstance(file_path, str) or not file_path or "\x00" in file_path:
        raise bad
    try:
        top = root.resolve()
        raw = Path(file_path)
        raw_abs = raw if raw.is_absolute() else root / raw
        target = raw_abs.resolve()
    except (OSError, ValueError, RuntimeError):
        raise bad
    if not Path(os.path.normcase(target)).is_relative_to(Path(os.path.normcase(top))):
        raise outside
    rel = target.relative_to(top)
    if ":" in rel.as_posix() or any(reserved(part) for part in rel.parts):
        raise bad
    raw_rel = _raw_relative(raw_abs, root, top)
    if filekinds.blocked(raw_rel.as_posix()) or filekinds.blocked(rel.as_posix()):
        raise own
    if filekinds.kind_by_name(target.name) in filekinds.MEDIA_KINDS:
        raise Refusal(422, "This change cannot be undone here.")
    return target, rel.as_posix()


def _raw_relative(raw_abs: Path, root: Path, top: Path) -> Path:
    for base in (root, top):
        try:
            return raw_abs.relative_to(base)
        except ValueError:
            continue
    return raw_abs
