from __future__ import annotations

import base64
import os
import re
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from fixtures.fake_sdk import load, prompts

from hivemind.agent import attachments, session
from hivemind.registry import find_entry
from hivemind.server import terms, terms_api
from hivemind.server.app import create_app

TOKEN = "t" * 40
PNG = b"\x89PNG\r\n\x1a\nfake image bytes"
STORED = re.compile(r"^\d{8}-\d{6}-[A-Za-z0-9._-]+$")


async def allow(tool, tin, ctx):
    from claude_agent_sdk import PermissionResultAllow

    return PermissionResultAllow()


@pytest.fixture
def app(ws, fake_sdk, monkeypatch):
    monkeypatch.setattr(terms, "free_background_chat", lambda argv, root, config_dir="": None)
    monkeypatch.setattr(terms_api, "_provision", lambda root: None)
    monkeypatch.setattr(session, "EVENT_WAIT_S", 0)
    monkeypatch.setattr(session, "_job_assign", lambda pid: None)
    monkeypatch.setattr(session, "pid_alive", lambda pid: False)
    monkeypatch.setattr(session.shells, "kill", lambda procs: [])
    app = create_app(TOKEN, extra_hosts=("testserver",))
    app.state.chats.client_factory = fake_sdk
    app.state.chats.can_use_tool = allow
    app.state.fake = fake_sdk
    return app


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


@pytest.fixture
def slug(ws) -> str:
    return find_entry(ws).slug


def upload(client, slug, name, data=b"hello", **kw):
    return client.post(f"/api/ws/{slug}/chat/attachments", params={"name": name}, content=data, **kw)


def link(path: Path, to: Path) -> None:
    try:
        path.symlink_to(to, target_is_directory=to.is_dir())
    except OSError:
        pytest.skip("symlinks are not allowed here")


def folder_of(ws) -> Path:
    return ws / ".hivemind" / "attachments"


def test_an_upload_lands_in_the_folder_with_a_timestamp_and_a_clean_name(client, ws, slug):
    res = upload(client, slug, "my shot (1).PNG", PNG)
    assert res.status_code == 200, res.text
    body = res.json()
    assert STORED.match(body["name"]) and body["name"].endswith("-my-shot--1-.png")
    assert body["path"] == f".hivemind/attachments/{body['name']}" and body["size"] == len(PNG) and body["image"] is True
    assert (folder_of(ws) / body["name"]).read_bytes() == PNG
    assert upload(client, slug, "notes.md").json()["image"] is False


@pytest.mark.parametrize("name", [
    "../x.png", "..\\x.png", "sub/x.png", "/etc/passwd.txt", "C:\\x\\y.png", "a:b.txt", "a\x00b.txt", "a\nb.txt", "CON.txt", "con", "NUL.log",
    "com1.txt", "LPT9.md", "a" * 77 + ".txt", "tool.exe", "a.zip", "noext", ".png", ".env", "x.", "a.svg", " ",
])
def test_every_bad_name_gives_422_and_writes_nothing(client, ws, slug, name):
    res = upload(client, slug, name)
    assert res.status_code == 422, name
    assert not folder_of(ws).exists() or list(folder_of(ws).iterdir()) == []


def test_a_name_at_the_limit_is_accepted_and_one_more_character_is_not(client, slug):
    assert upload(client, slug, "a" * 76 + ".txt").status_code == 200
    assert upload(client, slug, "a" * 77 + ".txt").status_code == 422


def test_dots_in_front_are_removed_and_odd_characters_become_dashes(client, slug):
    assert upload(client, slug, "..hidden file.txt").json()["name"].endswith("-hidden-file.txt")


def test_over_the_size_cap_is_413_and_an_empty_body_is_422(client, ws, slug, monkeypatch):
    monkeypatch.setattr(attachments, "MAX_BYTES", 100)
    res = upload(client, slug, "big.txt", b"x" * 101)
    assert res.status_code == 413 and "20 MB" in res.json()["detail"]
    assert upload(client, slug, "ok.txt", b"x" * 100).status_code == 200
    assert upload(client, slug, "none.txt", b"").status_code == 422
    assert [p.name for p in folder_of(ws).iterdir()][0].endswith("-ok.txt")


def test_a_stream_over_the_cap_without_a_length_is_413(client, ws, slug, monkeypatch):
    monkeypatch.setattr(attachments, "MAX_BYTES", 100)

    def body():
        yield b"x" * 60
        yield b"x" * 60

    assert upload(client, slug, "big.txt", body()).status_code == 413
    assert not folder_of(ws).exists() or list(folder_of(ws).iterdir()) == []


def test_the_real_cap_is_20_megabytes():
    assert attachments.MAX_BYTES == 20 * 1024 * 1024


def test_the_image_cap_is_5_megabytes_and_pdfs_keep_20():
    assert attachments.MAX_IMAGE_BYTES == 5 * 1024 * 1024


def test_an_image_over_5_megabytes_is_refused_and_a_pdf_of_that_size_is_not(client, ws, slug):
    big = b"x" * (6 * 1024 * 1024)
    res = upload(client, slug, "big.png", big)
    assert res.status_code == 422 and res.json()["detail"] == "Images can be at most 5 MB."
    assert upload(client, slug, "big.pdf", big).status_code == 200
    assert [p.name for p in folder_of(ws).iterdir()][0].endswith("-big.pdf")
    assert upload(client, slug, "ok.png", b"x" * attachments.MAX_IMAGE_BYTES).status_code == 200


def test_a_planted_oversized_file_is_neither_read_nor_attached(ws):
    folder_of(ws).mkdir(parents=True)
    image, doc = "20261203-101010-big.png", "20261203-101010-big.txt"
    for name, size in ((image, attachments.MAX_IMAGE_BYTES + 1), (doc, attachments.MAX_BYTES + 1)):
        with open(folder_of(ws) / name, "wb") as f:
            f.truncate(size)
    for call in (lambda: attachments.read_image(ws, image), lambda: attachments.content_for(ws, "hi", [image]),
                 lambda: attachments.locate(ws, image), lambda: attachments.locate(ws, doc), lambda: attachments.content_for(ws, "hi", [doc])):
        with pytest.raises(attachments.AttachmentError):
            call()


def test_the_same_name_twice_in_one_second_does_not_overwrite(client, ws, slug):
    a = upload(client, slug, "n.txt", b"one").json()["name"]
    b = upload(client, slug, "n.txt", b"two").json()["name"]
    assert a != b and STORED.match(b)
    assert (folder_of(ws) / a).read_bytes() == b"one" and (folder_of(ws) / b).read_bytes() == b"two"


def test_an_upload_prunes_files_older_than_30_days(client, ws, slug):
    folder_of(ws).mkdir(parents=True)
    old, fresh = folder_of(ws) / "old.txt", folder_of(ws) / "fresh.txt"
    old.write_text("o")
    fresh.write_text("f")
    stale = time.time() - 31 * 86400
    os.utime(old, (stale, stale))
    assert upload(client, slug, "new.txt").status_code == 200
    assert not old.exists() and fresh.exists()


def test_a_symlinked_attachments_folder_is_refused_and_nothing_leaves_the_workspace(client, ws, slug, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    link(folder_of(ws), outside)
    assert upload(client, slug, "x.txt").status_code == 422
    assert list(outside.iterdir()) == []


def test_a_symlinked_hivemind_folder_is_refused(tmp_path):
    other = tmp_path / "elsewhere"
    (other / "attachments").mkdir(parents=True)
    root = tmp_path / "proj"
    root.mkdir()
    link(root / ".hivemind", other)
    with pytest.raises(attachments.AttachmentError):
        attachments.store(root, "x.txt", b"x")
    assert list((other / "attachments").iterdir()) == []


def test_a_symlinked_file_inside_the_folder_is_not_served_or_attached(ws, tmp_path):
    secret = tmp_path / "secret.png"
    secret.write_bytes(PNG)
    folder_of(ws).mkdir(parents=True)
    name = "20261203-101010-leak.png"
    link(folder_of(ws) / name, secret)
    with pytest.raises(attachments.AttachmentError):
        attachments.read_image(ws, name)
    with pytest.raises(attachments.AttachmentError):
        attachments.content_for(ws, "hi", [name])


@pytest.mark.parametrize("name", ["../x.png", "x.png", "20261203-101010-x.exe", "20261203-101010-", "20261203-101010-a/b.png", "20261203-101010-a\\b.png",
                                  "2026-101010-x.png", "20261203-101010-" + "a" * 120 + ".png", "", "20261203-101010-x.png\x00"])
def test_stored_names_are_checked_again_before_use(ws, name):
    with pytest.raises(attachments.AttachmentError):
        attachments.check_stored(name)
    with pytest.raises(attachments.AttachmentError):
        attachments.content_for(ws, "hi", [name])


def test_a_missing_attachment_is_refused(ws):
    with pytest.raises(attachments.AttachmentError):
        attachments.content_for(ws, "hi", ["20261203-101010-gone.png"])


def test_content_for_builds_an_image_block_and_an_at_path_for_other_files(ws):
    img = attachments.store(ws, "shot.png", PNG)["name"]
    doc = attachments.store(ws, "notes.txt", b"hi")["name"]
    pdf = attachments.store(ws, "paper.pdf", b"%PDF-1.4")["name"]
    content = attachments.content_for(ws, "Look at these", [img, doc, pdf])
    assert content[0] == {"type": "text", "text": f"Look at these\n@.hivemind/attachments/{doc}\n@.hivemind/attachments/{pdf}"}
    assert content[1:] == [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(PNG).decode()}}]


def test_prune_removes_only_old_regular_files(tmp_path):
    folder = tmp_path / "a"
    folder.mkdir()
    old, new = folder / "old.txt", folder / "new.txt"
    old.write_text("x")
    new.write_text("y")
    stale = time.time() - 31 * 86400
    os.utime(old, (stale, stale))
    attachments.prune(folder)
    assert not old.exists() and new.exists()
    attachments.prune(tmp_path / "missing")


def sent_messages(app):
    sent = []
    inner = app.state.chats.client_factory

    def factory(options):
        client = inner(options)
        real = client.query

        async def query(prompt, session_id="default"):
            if not isinstance(prompt, str):
                prompt = [m async for m in prompt]
            sent.append(prompt)

            async def again():
                for m in prompt if not isinstance(prompt, str) else []:
                    yield m

            await real(prompt if isinstance(prompt, str) else again())

        client.query = query
        return client

    app.state.chats.client_factory = factory
    return sent


def test_send_with_attachments_streams_one_user_message_with_blocks_and_no_priority(client, app, slug, ws):
    sent = sent_messages(app)
    app.state.fake.use("basic", strict=False)
    img = upload(client, slug, "shot.png", PNG).json()["name"]
    doc = upload(client, slug, "notes.txt", b"hi").json()["name"]
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "What is this?", "attachments": [img, doc]})
    assert res.status_code == 200, res.text
    (message,) = sent[0]
    assert message["type"] == "user" and message["message"]["role"] == "user" and "priority" not in message
    text, image = message["message"]["content"]
    assert text == {"type": "text", "text": f"What is this?\n@.hivemind/attachments/{doc}"}
    assert image["source"]["media_type"] == "image/png" and base64.b64decode(image["source"]["data"]) == PNG
    chat = app.state.chats.get(slug)
    user = next(i for i in chat.items.values() if i["kind"] == "user")
    assert user["text"] == "What is this?" and user["attachments"] == [img, doc]


def test_a_queued_message_keeps_its_attachment_names_in_the_state(client, app, slug):
    app.state.fake.use("interrupt")
    first = prompts(load("interrupt"))[0]
    assert client.post(f"/api/ws/{slug}/chat/send", json={"text": first}).status_code == 200
    doc = upload(client, slug, "notes.txt", b"hi").json()["name"]
    res = client.post(f"/api/ws/{slug}/chat/send", json={"text": "later", "mode": "queue", "attachments": [doc]})
    assert res.status_code == 200
    assert res.json()["queued"][0]["attachments"] == [doc] and res.json()["queued"][0]["text"] == "later"
    assert client.post(f"/api/ws/{slug}/chat/interrupt").status_code == 200


def test_send_refuses_a_missing_or_malformed_attachment_with_422(client, slug):
    url = f"/api/ws/{slug}/chat/send"
    assert client.post(url, json={"text": "x", "attachments": ["20261203-101010-gone.png"]}).status_code == 422
    assert client.post(url, json={"text": "x", "attachments": ["../../etc/passwd"]}).status_code == 422
    assert client.post(url, json={"text": "x", "attachments": ["C:\\Windows\\win.ini"]}).status_code == 422


def test_an_image_is_served_with_its_type_and_nosniff(client, ws, slug):
    name = upload(client, slug, "shot.png", PNG).json()["name"]
    res = client.get(f"/api/ws/{slug}/chat/attachments/{name}")
    assert res.status_code == 200 and res.content == PNG
    assert res.headers["content-type"] == "image/png" and res.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("ext,media", [("jpg", "image/jpeg"), ("jpeg", "image/jpeg"), ("gif", "image/gif"), ("webp", "image/webp")])
def test_each_image_type_is_served_with_its_own_content_type(client, slug, ext, media):
    name = upload(client, slug, f"p.{ext}", b"data").json()["name"]
    assert client.get(f"/api/ws/{slug}/chat/attachments/{name}").headers["content-type"] == media


def test_non_images_missing_files_and_bad_names_are_404(client, ws, slug):
    doc = upload(client, slug, "notes.txt").json()["name"]
    pdf = upload(client, slug, "p.pdf").json()["name"]
    base = f"/api/ws/{slug}/chat/attachments"
    for name in (doc, pdf, "20261203-101010-gone.png", "x.png", "..%2Fsecret.png", "%2e%2e%2f%2e%2e%2fsecret.png", "..\\x.png", "20261203-101010-a%5Cb.png"):
        assert client.get(f"{base}/{name}").status_code == 404, name
    assert client.get(f"{base}/../../files").status_code in (404, 405)


def test_a_folder_is_not_served_as_a_file(client, ws, slug):
    folder = folder_of(ws) / "20261203-101010-dir.png"
    folder.mkdir(parents=True)
    assert client.get(f"/api/ws/{slug}/chat/attachments/{folder.name}").status_code == 404


def test_the_image_route_needs_the_token(client, slug):
    name = upload(client, slug, "shot.png", PNG).json()["name"]
    bare = TestClient(client.app)
    url = f"/api/ws/{slug}/chat/attachments/{name}"
    assert bare.get(url).status_code == 401
    assert bare.get(url, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert bare.post(f"/api/ws/{slug}/chat/attachments", params={"name": "x.txt"}, content=b"x").status_code == 401


def test_attachment_routes_for_an_unknown_workspace_are_404(client):
    assert upload(client, "nope", "x.txt").status_code == 404
    assert client.get("/api/ws/nope/chat/attachments/20261203-101010-x.png").status_code == 404
