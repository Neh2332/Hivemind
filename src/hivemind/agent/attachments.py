from __future__ import annotations

import base64
import os
import re
import time
from pathlib import Path

from hivemind import filekinds

MAX_BYTES = 20 * 1024 * 1024
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_NAME = 80
MAX_STORED = 128
KEEP_DAYS = 30
FOLDER = ".hivemind/attachments"
IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
EXTENSIONS = set(IMAGES) | {".pdf"} | filekinds.TEXT_EXTS
RESERVED = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10))}
STORED_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[A-Za-z0-9._-]+$")
IMAGE_TOO_BIG = "Images can be at most 5 MB."
KINDS = "Hivemind can attach images, PDFs and text or source files."


class AttachmentError(ValueError):
    pass


def clean_name(raw) -> str:
    if not isinstance(raw, str) or not raw.strip():
        raise AttachmentError("Give the file a name.")
    if any(c in raw for c in "/\\:") or any(ord(c) < 32 for c in raw):
        raise AttachmentError("A file name cannot hold a path, a colon or control characters.")
    name = re.sub(r"[^A-Za-z0-9._-]", "-", raw).lstrip(".")
    stem, dot, ext = name.rpartition(".")
    if not dot or not stem or "." + ext.lower() not in EXTENSIONS:
        raise AttachmentError(KINDS)
    if len(name) > MAX_NAME:
        raise AttachmentError(f"A file name can be at most {MAX_NAME} characters.")
    if name.split(".")[0].upper() in RESERVED:
        raise AttachmentError("That file name is reserved by Windows.")
    return name[: -len(ext)] + ext.lower()


def check_stored(name) -> str:
    if not isinstance(name, str) or len(name) > MAX_STORED or not STORED_RE.match(name) or Path(name).suffix.lower() not in EXTENSIONS:
        raise AttachmentError("That is not an attachment name.")
    return name


def _same(a, b) -> bool:
    return os.path.normcase(str(a)) == os.path.normcase(str(b))


def folder(root) -> Path:
    root = Path(root)
    base = root / ".hivemind"
    target = base / "attachments"
    if base.is_symlink() or target.is_symlink() or not _same(os.path.realpath(target), os.path.join(os.path.realpath(root), ".hivemind", "attachments")):
        raise AttachmentError("Hivemind will not use attachments through a link.")
    return target


def locate(root, name) -> Path:
    check_stored(name)
    base = folder(root)
    path = base / name
    if path.is_symlink() or not _same(os.path.realpath(path), os.path.join(os.path.realpath(base), name)) or not path.is_file():
        raise AttachmentError("That attachment is gone.")
    size = path.stat().st_size
    if path.suffix.lower() in IMAGES and size > MAX_IMAGE_BYTES:
        raise AttachmentError(IMAGE_TOO_BIG)
    if size > MAX_BYTES:
        raise AttachmentError("That file is larger than 20 MB.")
    return path


def prune(base: Path) -> None:
    cutoff = time.time() - KEEP_DAYS * 86400
    try:
        entries = list(os.scandir(base))
    except OSError:
        return
    for entry in entries:
        try:
            if entry.is_file(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                os.unlink(entry.path)
        except OSError:
            pass


def store(root, raw_name, data: bytes) -> dict:
    name = clean_name(raw_name)
    if not data:
        raise AttachmentError("That file is empty.")
    if len(data) > MAX_BYTES:
        raise AttachmentError("That file is larger than 20 MB.")
    if Path(name).suffix in IMAGES and len(data) > MAX_IMAGE_BYTES:
        raise AttachmentError(IMAGE_TOO_BIG)
    root = Path(root)
    base = root / ".hivemind" / "attachments"
    if (root / ".hivemind").is_symlink() or base.is_symlink():
        raise AttachmentError("Hivemind will not use attachments through a link.")
    base.mkdir(parents=True, exist_ok=True)
    base = folder(root)
    prune(base)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for n in range(1, 1000):
        final = f"{stamp}-{name}" if n == 1 else f"{stamp}-{n}-{name}"
        try:
            with open(base / final, "xb") as fh:
                fh.write(data)
        except FileExistsError:
            continue
        except OSError:
            (base / final).unlink(missing_ok=True)
            raise
        return {"name": final, "path": f"{FOLDER}/{final}", "size": len(data), "image": Path(final).suffix.lower() in IMAGES}
    raise AttachmentError("Too many files with that name. Try again in a second.")


def read_image(root, name) -> tuple[bytes, str]:
    media = IMAGES.get(Path(check_stored(name)).suffix.lower())
    if media is None:
        raise AttachmentError("That attachment is not an image.")
    return locate(root, name).read_bytes(), media


def content_for(root, text: str, names) -> list[dict]:
    lines, blocks = [], []
    for name in names:
        path = locate(root, name)
        media = IMAGES.get(path.suffix.lower())
        if media is None:
            lines.append(f"@{FOLDER}/{name}")
        else:
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": media, "data": base64.b64encode(path.read_bytes()).decode("ascii")}})
    return [{"type": "text", "text": "\n".join([text, *lines])}, *blocks]
