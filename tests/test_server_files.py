from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from hivemind import filekinds, reveal
from hivemind.registry import find_entry
from hivemind.server.app import create_app

TOKEN = "t" * 40


@pytest.fixture
def client():
    with TestClient(create_app(TOKEN, extra_hosts=("testserver",))) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def url(slug: str, name: str) -> str:
    return f"/api/ws/{slug}/files/{name}"


def test_read_reports_kind_size_and_editable(client, ws, slug):
    (ws / "a.py").write_bytes(b"x = 1\ny = 2\n")
    (ws / "notes.md").write_text("# Title\n", encoding="utf-8")
    (ws / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 20)
    (ws / "blob.bin").write_bytes(b"\0\1\2\3" * 10)
    (ws / "doc.pdf").write_bytes(b"%PDF-1.4\n")
    a = client.get(url(slug, "read"), params={"path": "a.py"}).json()
    assert a["kind"] == "text" and a["editable"] and a["writable"] and a["text"] == "x = 1\ny = 2\n" and a["size"] == 12
    assert client.get(url(slug, "read"), params={"path": "notes.md"}).json()["kind"] == "markdown"
    png = client.get(url(slug, "read"), params={"path": "pic.png"}).json()
    assert png["kind"] == "image" and not png["editable"] and png["text"] == "" and png["mime"] == "image/png"
    assert client.get(url(slug, "read"), params={"path": "doc.pdf"}).json()["kind"] == "pdf"
    blob = client.get(url(slug, "read"), params={"path": "blob.bin"}).json()
    assert blob["kind"] == "binary" and not blob["editable"] and "Binary file" in blob["note"]


def test_read_non_utf8_and_big_files_are_read_only(client, ws, slug):
    (ws / "latin.txt").write_bytes("caf\xe9\n".encode("latin-1"))
    (ws / "big.txt").write_text("a" * (filekinds.MAX_EDIT + 10), encoding="utf-8")
    latin = client.get(url(slug, "read"), params={"path": "latin.txt"}).json()
    assert not latin["editable"] and "UTF-8" in latin["note"] and "caf" in latin["text"]
    big = client.get(url(slug, "read"), params={"path": "big.txt"}).json()
    assert big["truncated"] and not big["editable"] and len(big["text"]) == filekinds.MAX_EDIT
    assert client.post(url(slug, "write"), json={"path": "latin.txt", "text": "x"}).status_code == 415
    assert client.post(url(slug, "write"), json={"path": "big.txt", "text": "x"}).status_code == 415


def test_svg_reads_as_image_with_editable_text(client, ws, slug):
    (ws / "logo.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    info = client.get(url(slug, "read"), params={"path": "logo.svg"}).json()
    assert info["kind"] == "image" and info["editable"] and info["text"].startswith("<svg")


def test_write_keeps_crlf_and_bom_and_checks_mtime(client, ws, slug):
    (ws / "win.txt").write_bytes(b"\xef\xbb\xbfone\r\ntwo\r\n")
    info = client.get(url(slug, "read"), params={"path": "win.txt"}).json()
    assert info["eol"] == "crlf" and info["bom"] and info["text"] == "one\ntwo\n"
    ok = client.post(url(slug, "write"), json={"path": "win.txt", "text": "one\nTWO\nthree\n", "mtime_ns": info["mtime_ns"]})
    assert ok.status_code == 200
    assert (ws / "win.txt").read_bytes() == b"\xef\xbb\xbfone\r\nTWO\r\nthree\r\n"
    stale = client.post(url(slug, "write"), json={"path": "win.txt", "text": "mine", "mtime_ns": info["mtime_ns"]})
    assert stale.status_code == 409
    assert (ws / "win.txt").read_bytes().startswith(b"\xef\xbb\xbfone")
    forced = client.post(url(slug, "write"), json={"path": "win.txt", "text": "mine\n", "mtime_ns": info["mtime_ns"], "overwrite": True})
    assert forced.status_code == 200 and (ws / "win.txt").read_bytes() == b"\xef\xbb\xbfmine\r\n"
    assert not [p for p in ws.iterdir() if p.name.startswith(".hm-")]


def test_write_refuses_missing_outside_and_protected_paths(client, ws, slug):
    assert client.post(url(slug, "write"), json={"path": "nope.txt", "text": "x"}).status_code == 404
    assert client.post(url(slug, "write"), json={"path": "../x.txt", "text": "x"}).status_code == 422
    assert client.post(url(slug, "write"), json={"path": "C:/Windows/win.ini", "text": "x"}).status_code == 422
    assert client.post(url(slug, "write"), json={"path": ".git/config", "text": "x"}).status_code == 403
    assert client.post(url(slug, "write"), json={"path": ".hivemind/team.yaml", "text": "x"}).status_code == 403


def test_raw_serves_media_and_nothing_else(client, ws, slug):
    (ws / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\nDATA")
    (ws / "a.py").write_text("x", encoding="utf-8")
    r = client.get(url(slug, "raw"), params={"path": "pic.png"})
    assert r.status_code == 200 and r.content.endswith(b"DATA") and r.headers["content-type"] == "image/png"
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["content-security-policy"] == "sandbox"
    assert client.get(url(slug, "raw"), params={"path": "a.py"}).status_code == 415
    assert client.get(url(slug, "raw"), params={"path": "../pic.png"}).status_code == 422
    assert client.get(url(slug, "raw"), params={"path": "gone.png"}).status_code == 404


def test_upload_creates_files_and_folders(client, ws, slug):
    r = client.post(url(slug, "upload"), params={"path": "assets/img/a.bin"}, content=b"\0\1\2")
    assert r.status_code == 200 and r.json() == {"ok": True, "path": "assets/img/a.bin", "size": 3}
    assert (ws / "assets" / "img" / "a.bin").read_bytes() == b"\0\1\2"
    dup = client.post(url(slug, "upload"), params={"path": "assets/img/a.bin"}, content=b"new")
    assert dup.status_code == 409 and (ws / "assets" / "img" / "a.bin").read_bytes() == b"\0\1\2"
    over = client.post(url(slug, "upload"), params={"path": "assets/img/a.bin", "overwrite": "true"}, content=b"new")
    assert over.status_code == 200 and (ws / "assets" / "img" / "a.bin").read_bytes() == b"new"
    assert client.post(url(slug, "upload"), params={"path": "assets"}, content=b"x").status_code == 409
    assert client.post(url(slug, "upload"), params={"path": "assets/img/a.bin/deeper.txt"}, content=b"x").status_code == 409


def test_upload_rejects_unsafe_targets_and_big_bodies(client, ws, slug, monkeypatch):
    for bad in ("../evil.txt", "C:/evil.txt", "\\\\server\\share\\x", "sub/../../evil.txt", "NUL.txt", "a:b.txt"):
        assert client.post(url(slug, "upload"), params={"path": bad}, content=b"x").status_code == 422, bad
    assert client.post(url(slug, "upload"), params={"path": ".git/hooks/pre-commit"}, content=b"x").status_code == 403
    assert client.post(url(slug, "upload"), params={"path": ".hivemind/team.yaml"}, content=b"x").status_code == 403
    monkeypatch.setattr(filekinds, "MAX_UPLOAD", 10)
    assert client.post(url(slug, "upload"), params={"path": "big.bin"}, content=b"x" * 11).status_code == 413
    assert not (ws / "big.bin").exists()
    assert not (ws.parent / "evil.txt").exists()


def test_reveal_opens_file_manager_for_files_and_folders(client, ws, slug, monkeypatch):
    opened = []
    monkeypatch.setattr(reveal, "launch", lambda p: opened.append(p))
    (ws / "src").mkdir()
    (ws / "src" / "a.py").write_text("x", encoding="utf-8")
    assert client.post(url(slug, "reveal"), json={"path": "src/a.py"}).status_code == 200
    assert client.post(url(slug, "reveal"), json={"path": ""}).status_code == 200
    assert opened[0] == (ws / "src" / "a.py").resolve() and opened[1] == ws.resolve()
    assert client.post(url(slug, "reveal"), json={"path": "missing.txt"}).status_code == 404
    assert client.post(url(slug, "reveal"), json={"path": "../x"}).status_code == 422
    assert len(opened) == 2


def test_reveal_commands_per_platform(tmp_path):
    f = tmp_path / "a b.txt"
    f.write_text("x", encoding="utf-8")
    def tail(cmd):
        return cmd[0].replace("\\", "/").rsplit("/", 1)[-1].lower().removesuffix(".exe"), cmd[1:]

    assert tail(reveal.command(f, "win32")) == ("explorer", ["/select,", str(f)])
    assert tail(reveal.command(tmp_path, "win32")) == ("explorer", [str(tmp_path)])
    assert tail(reveal.command(f, "darwin")) == ("open", ["-R", str(f)])
    assert tail(reveal.command(f, "linux")) == ("xdg-open", [str(tmp_path)])
    assert tail(reveal.command(tmp_path, "linux")) == ("xdg-open", [str(tmp_path)])


def test_kind_by_name():
    expected = {"a.PNG": "image", "a.webp": "image", "a.avif": "image", "a.svg": "image", "a.pdf": "pdf", "a.mp3": "audio",
                "a.mp4": "video", "README.md": "markdown", "a.mdx": "markdown", "a.py": "text", "Makefile": "text"}
    for name, kind in expected.items():
        assert filekinds.kind_by_name(name) == kind, name


def test_mtime_is_sent_as_exact_digits_for_javascript(client, ws, slug):
    (ws / "a.txt").write_text("x\n", encoding="utf-8")
    info = client.get(url(slug, "read"), params={"path": "a.txt"}).json()
    assert isinstance(info["mtime_ns"], str) and int(info["mtime_ns"]) == (ws / "a.txt").stat().st_mtime_ns
    rounded = int(float(info["mtime_ns"]))
    if rounded != int(info["mtime_ns"]):
        assert client.post(url(slug, "write"), json={"path": "a.txt", "text": "y\n", "mtime_ns": rounded}).status_code == 409
    saved = client.post(url(slug, "write"), json={"path": "a.txt", "text": "y\n", "mtime_ns": info["mtime_ns"]})
    assert saved.status_code == 200 and saved.json()["mtime_ns"] == str((ws / "a.txt").stat().st_mtime_ns)
    again = client.post(url(slug, "write"), json={"path": "a.txt", "text": "z\n", "mtime_ns": saved.json()["mtime_ns"]})
    assert again.status_code == 200 and (ws / "a.txt").read_text(encoding="utf-8") == "z\n"
