from __future__ import annotations

import mimetypes
import os
import tempfile
from pathlib import Path

MAX_EDIT = 2_000_000
MAX_UPLOAD = 50_000_000
MAX_RAW = 200_000_000
BLOCKED_PARTS = {".git", ".hivemind"}

IMAGE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif", ".svg", ".apng", ".jfif", ".tif", ".tiff"}
AUDIO = {".mp3", ".wav", ".ogg", ".oga", ".m4a", ".aac", ".flac", ".opus"}
VIDEO = {".mp4", ".webm", ".mov", ".m4v", ".ogv"}
MARKDOWN = {".md", ".markdown", ".mdx"}
MEDIA_KINDS = {"image", "pdf", "audio", "video"}
TEXT_EXTS = {
    ".txt", ".log", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".xml", ".html", ".css", ".scss",
    ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".py", ".rs", ".go", ".java", ".kt", ".c", ".h", ".cpp", ".hpp",
    ".cs", ".rb", ".php", ".swift", ".sh", ".ps1", ".bat", ".sql", ".diff", ".patch", ".tex", ".rst",
} | MARKDOWN

MIME_FALLBACK = {
    ".svg": "image/svg+xml",
    ".avif": "image/avif",
    ".webp": "image/webp",
    ".apng": "image/apng",
    ".jfif": "image/jpeg",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".m4a": "audio/mp4",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
}


def kind_by_name(name: str) -> str:
    ext = Path(name).suffix.lower()
    if ext in IMAGE:
        return "image"
    if ext == ".pdf":
        return "pdf"
    if ext in AUDIO:
        return "audio"
    if ext in VIDEO:
        return "video"
    if ext in MARKDOWN:
        return "markdown"
    return "text"


def mime_for(name: str) -> str:
    ext = Path(name).suffix.lower()
    return MIME_FALLBACK.get(ext) or mimetypes.guess_type(name)[0] or "application/octet-stream"


def blocked(rel: str) -> bool:
    return any(part.lower() in BLOCKED_PARTS for part in Path(rel).parts)


def detect_eol(text: str) -> str:
    crlf = text.count("\r\n")
    lf = text.count("\n") - crlf
    return "crlf" if crlf > lf else "lf"


def inspect(path: Path, rel: str) -> dict:
    st = path.stat()
    kind = kind_by_name(path.name)
    info = {
        "path": rel,
        "name": path.name,
        "kind": kind,
        "size": st.st_size,
        "mtime_ns": st.st_mtime_ns,
        "mime": mime_for(path.name),
        "text": "",
        "note": "",
        "editable": False,
        "eol": "lf",
        "bom": False,
        "truncated": False,
    }
    wants_text = kind in {"text", "markdown"} or path.suffix.lower() == ".svg"
    if not wants_text:
        return info
    try:
        with open(path, "rb") as fh:
            data = fh.read(MAX_EDIT + 1)
    except OSError as exc:
        info["note"] = str(exc)
        return info
    if b"\0" in data[:8000]:
        info["kind"] = "binary"
        info["note"] = f"Binary file ({st.st_size:,} bytes)."
        return info
    truncated = len(data) > MAX_EDIT
    if truncated:
        data = data[:MAX_EDIT]
    bom = data.startswith(b"\xef\xbb\xbf")
    body = data[3:] if bom else data
    try:
        text = body.decode("utf-8")
        strict = True
    except UnicodeDecodeError:
        text = body.decode("utf-8", errors="replace")
        strict = False
    info["bom"] = bom
    info["truncated"] = truncated
    info["eol"] = detect_eol(text)
    info["text"] = text.replace("\r\n", "\n")
    if truncated:
        info["note"] = f"Showing the first {MAX_EDIT:,} of {st.st_size:,} bytes. Too large to edit here."
    elif not strict:
        info["note"] = "This file is not UTF-8 text, so it is read-only here."
    else:
        info["editable"] = True
    return info


def encode(text: str, eol: str, bom: bool) -> bytes:
    body = text.replace("\r\n", "\n")
    if eol == "crlf":
        body = body.replace("\n", "\r\n")
    data = body.encode("utf-8")
    return b"\xef\xbb\xbf" + data if bom else data


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".hm-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        if path.exists():
            try:
                os.chmod(tmp, path.stat().st_mode & 0o777)
            except OSError:
                pass
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
