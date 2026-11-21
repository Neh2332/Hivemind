from __future__ import annotations

import builtins
import io
import json
import os
import pathlib
import re
import shutil
import threading
from pathlib import Path

import pytest

from hivemind import accounts, paths, uiprefs
from hivemind.accounts import Account, AccountError

NT = os.name == "nt"
IMPORT_RE = re.compile(r"(?:^|\s)@((?:[^\s\\]|\\ )+)")
LOGIN_FILE = ".credentials.json"


@pytest.fixture(autouse=True)
def under_tmp(tmp_path, isolated_home):
    root = tmp_path.resolve()
    for p in (paths.claude_home(), accounts.default_home(), paths.accounts_root()):
        assert Path(os.path.realpath(p)).is_relative_to(root), p


def patch_home(monkeypatch, tmp_path, name="userhome") -> Path:
    home = tmp_path / name
    monkeypatch.setattr(pathlib.Path, "home", classmethod(lambda cls: home))
    return home


def root() -> Path:
    return paths.accounts_root()


def folder(name: str) -> Path:
    return root() / f".claude-{name}"


def entry(name: str, d=None) -> dict:
    return {"name": name, "dir": str(d if d is not None else folder(name))}


def write_accounts(entries, **extra) -> None:
    paths.accounts_file().parent.mkdir(parents=True, exist_ok=True)
    paths.accounts_file().write_text(json.dumps({"v": 1, "accounts": entries, **extra}), encoding="utf-8")


def names() -> list[str]:
    return [a.name for a in accounts.load()]


def assert_agree() -> None:
    assert [str(a.dir) for a in accounts.load()[1:]] == paths.account_dirs()
    assert [(a.name, str(a.dir)) for a in accounts.load()[1:]] == paths.account_entries()


def same(a, b) -> bool:
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def login(acc: Account, mail: str = "me@example.com") -> None:
    (acc.dir / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": mail}}), encoding="utf-8")


def text(p: Path) -> str:
    return p.read_bytes().decode("utf-8")


def parsed_import(content: str) -> str:
    found = IMPORT_RE.search(content)
    assert found
    path = found.group(1).replace("\\ ", " ")
    if path.startswith("~/"):
        path = str(Path.home() / path[2:])
    return os.path.normcase(os.path.normpath(path))


def test_no_file_gives_only_default():
    assert accounts.load() == [Account("default")]
    assert accounts.active().default
    assert accounts.get("default").home == accounts.default_home()
    assert accounts.get("nope") is None


@pytest.mark.parametrize("raw", ["{not json", "[1, 2]", '{"accounts": "x"}', '{"accounts": {"a": 1}}', "null"])
def test_corrupt_files_give_only_default(raw):
    paths.accounts_file().parent.mkdir(parents=True, exist_ok=True)
    paths.accounts_file().write_text(raw, encoding="utf-8")
    assert names() == ["default"]
    assert_agree()


def test_file_over_64_kib_counts_as_empty():
    write_accounts([entry("a")], pad="x" * 70000)
    assert names() == ["default"]
    assert_agree()


def test_bom_is_tolerated():
    paths.accounts_file().parent.mkdir(parents=True, exist_ok=True)
    paths.accounts_file().write_bytes(b"\xef\xbb\xbf" + json.dumps({"v": 1, "accounts": [entry("a")]}).encode())
    assert names() == ["default", "a"]


def test_bad_entries_are_skipped_and_good_ones_load_in_order():
    r = root()
    drive = os.path.splitdrive(str(r))[0]
    bad = [
        entry("Work", folder("w1")),
        entry("mem", folder("w2")),
        entry("default", folder("w3")),
        entry("rel", Path("rel") / ".claude-rel"),
        entry("tail", str(folder("tail")) + "\\" if NT else str(folder("tail")) + "/"),
        entry("home", r),
        entry("homeish", paths.claude_home()),
        entry("memdir", r / ".claude-mem"),
        entry("plain", r / "work"),
        entry("dots", r / "sub" / ".." / ".claude-dots"),
        {"name": "nodir"},
        {"dir": str(folder("noname"))},
        {"name": 5, "dir": str(folder("five"))},
        {"name": "ints", "dir": 7},
        "text",
        entry("a", folder("dupdir")),
    ]
    if NT:
        bad += [
            entry("root", drive + "\\"),
            entry("unc", r"\\srv\share\.claude-unc"),
            entry("dev", r"\\.\C:\x\.claude-dev"),
            entry("uncx", r"\\?\UNC\srv\x\.claude-uncx"),
            entry("ext", r"\\?\C:\x\.claude-ext"),
            entry("nodrive", r"\x\.claude-nodrive"),
            entry("fwd", str(folder("fwd")).replace("\\", "/")),
            entry("drivecwd", drive + ".claude-drivecwd"),
        ]
    else:
        bad += [entry("root", "/"), entry("unc", "//srv/share/.claude-unc"), entry("dbl", "/x//.claude-dbl")]
    for i in range(0, len(bad), 10):
        write_accounts([entry("a"), *bad[i:i + 10], entry("b"), entry("a", folder("again")), entry("c", folder("b"))])
        assert names() == ["default", "a", "b"]
        assert_agree()


def test_dir_equal_to_or_containing_hivemind_home_is_skipped(monkeypatch):
    inside = root() / ".claude-gh"
    monkeypatch.setenv("HIVEMIND_HOME", str(inside / "hm"))
    write_accounts([entry("gh", inside), entry("ok")])
    assert names() == ["default", "ok"]
    monkeypatch.setenv("HIVEMIND_HOME", str(inside))
    write_accounts([entry("gh", inside), entry("ok")])
    assert names() == ["default", "ok"]
    assert_agree()


def test_only_the_first_20_entries_load():
    write_accounts([entry(f"a{i:02}") for i in range(25)])
    assert names() == ["default", *(f"a{i:02}" for i in range(20))]
    assert_agree()


def test_add_creates_folder_links_and_entry():
    default = paths.claude_home()
    default.mkdir(parents=True)
    (default / "settings.json").write_text(
        json.dumps({"env": {"CLAUDE_CONFIG_DIR": "x", "KEEP": "1"}, "theme": "dark", "hooks": {"a": [1]}}), encoding="utf-8")
    acc, notes = accounts.add("work")
    assert acc == Account("work", folder("work"))
    assert acc.env_dir() == str(folder("work")) and not acc.default
    for s in accounts.SHARED:
        link = acc.dir / s
        assert accounts._is_link(link)
        assert (default / s).is_dir()
        assert same(link, default / s)
        assert f"Linked {s} to {default / s}." in notes
    copied = json.loads((acc.dir / "settings.json").read_text(encoding="utf-8"))
    assert copied == {"env": {"KEEP": "1"}, "theme": "dark", "hooks": {"a": [1]}}
    data = json.loads(paths.accounts_file().read_text(encoding="utf-8"))
    assert data["v"] == 1
    assert [(e["name"], e["dir"]) for e in data["accounts"]] == [("work", str(folder("work")))]
    assert isinstance(data["accounts"][0]["added"], float)
    assert names() == ["default", "work"]


def test_settings_env_is_dropped_when_it_ends_up_empty():
    default = paths.claude_home()
    default.mkdir(parents=True)
    (default / "settings.json").write_text(json.dumps({"env": {"CLAUDE_CONFIG_DIR": "x"}, "a": 1}), encoding="utf-8")
    acc, _ = accounts.add("work")
    assert json.loads((acc.dir / "settings.json").read_text(encoding="utf-8")) == {"a": 1}


def test_settings_that_is_not_json_is_copied_byte_for_byte():
    default = paths.claude_home()
    default.mkdir(parents=True)
    raw = b"\xef\xbb\xbf{ not json // really\r\n"
    (default / "settings.json").write_bytes(raw)
    acc, notes = accounts.add("work")
    assert (acc.dir / "settings.json").read_bytes() == raw
    assert any(n.startswith("Copied settings.json once.") for n in notes)


def test_no_settings_note_when_default_has_none():
    acc, notes = accounts.add("work")
    assert not (acc.dir / "settings.json").exists()
    assert not any("settings.json" in n for n in notes)


def test_claude_md_import_line_uses_the_home_form(monkeypatch, tmp_path):
    patch_home(monkeypatch, tmp_path, "user home")
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    acc, notes = accounts.add("work")
    assert text(acc.dir / "CLAUDE.md") == "@~/.claude/CLAUDE.md\n"
    assert any(n.startswith("CLAUDE.md reads ") for n in notes)


def test_claude_md_import_line_uses_the_absolute_form_outside_home(monkeypatch, tmp_path):
    patch_home(monkeypatch, tmp_path)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "alt home" / "claude"))
    acc, _ = accounts.add("work")
    line = text(acc.dir / "CLAUDE.md")
    assert line.startswith("@") and line.endswith("/claude/CLAUDE.md\n")
    assert "alt\\ home" in line
    assert line.count("\\") == line.count("\\ ")
    assert not line.startswith("@~/")


@pytest.mark.parametrize("case", ["home", "outside"])
def test_claude_md_import_line_parses_back_to_the_default_file(monkeypatch, tmp_path, case):
    patch_home(monkeypatch, tmp_path, "user home")
    if case == "home":
        monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    else:
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "alt home" / "claude"))
    acc, _ = accounts.add("work")
    want = os.path.normcase(os.path.normpath(accounts.default_home() / "CLAUDE.md"))
    assert parsed_import(text(acc.dir / "CLAUDE.md")) == want


def test_claude_md_line_is_written_when_default_file_is_missing(monkeypatch, tmp_path):
    patch_home(monkeypatch, tmp_path)
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    assert not (accounts.default_home() / "CLAUDE.md").exists()
    acc, _ = accounts.add("work")
    assert text(acc.dir / "CLAUDE.md") == "@~/.claude/CLAUDE.md\n"


def test_claude_md_falls_back_to_a_copy_when_the_path_has_a_hash(monkeypatch, tmp_path):
    patch_home(monkeypatch, tmp_path)
    home = tmp_path / "a#b" / "claude"
    home.mkdir(parents=True)
    (home / "CLAUDE.md").write_bytes(b"I like tests\r\nand more\n")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home))
    assert accounts._claude_md_line(home) is None
    acc, notes = accounts.add("work")
    assert (acc.dir / "CLAUDE.md").read_bytes() == b"I like tests\r\nand more\n"
    assert any(n.startswith("Copied CLAUDE.md once.") for n in notes)


def test_claude_md_without_a_default_file_and_an_unreadable_path_writes_nothing(monkeypatch, tmp_path):
    patch_home(monkeypatch, tmp_path)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "a#b" / "claude"))
    acc, notes = accounts.add("work")
    assert not (acc.dir / "CLAUDE.md").exists()
    assert not any("CLAUDE.md" in n for n in notes)


def test_existing_account_claude_md_is_kept():
    d = folder("work")
    d.mkdir(parents=True)
    (d / "CLAUDE.md").write_bytes(b"mine\r\n")
    acc, notes = accounts.add("work")
    assert (acc.dir / "CLAUDE.md").read_bytes() == b"mine\r\n"
    assert "Kept this account's CLAUDE.md." in notes


@pytest.mark.parametrize("raw", [
    "a b", "a\tb", "a#b", pytest.param("a\\b", marks=pytest.mark.skipif(NT, reason="a backslash is a separator on Windows")),
])
def test_claude_md_line_refuses_unreadable_paths(raw, tmp_path):
    home = tmp_path / raw
    line = accounts._claude_md_line(home)
    if raw == "a b":
        assert line and "a\\ b" in line
    else:
        assert line is None


def test_add_twice_checks_the_folder_and_adds_one_entry():
    accounts.add("work")
    acc, notes = accounts.add("work")
    assert notes[0] == "Account work already exists. Checked its folder:"
    assert "projects is shared." in notes
    assert len(json.loads(paths.accounts_file().read_text(encoding="utf-8"))["accounts"]) == 1
    assert acc.name == "work"


def test_deleted_link_comes_back_through_add_and_setup():
    acc, _ = accounts.add("work")
    accounts._unlink(acc.dir / "plugins")
    assert not os.path.lexists(acc.dir / "plugins")
    _, notes = accounts.add("work")
    assert f"Linked plugins to {accounts.default_home() / 'plugins'}." in notes
    accounts._unlink(acc.dir / "skills")
    assert any(n.startswith("Linked skills") for n in accounts.setup(acc))
    assert accounts._is_link(acc.dir / "skills")


def test_real_projects_folder_is_kept_and_reported():
    acc, _ = accounts.add("work")
    accounts._unlink(acc.dir / "projects")
    (acc.dir / "projects").mkdir()
    notes = accounts.setup(acc)
    assert "Kept this account's own projects folder (not shared)." in notes
    assert not accounts._is_link(acc.dir / "projects")
    target = accounts.default_home() / "projects"
    assert f"projects is its own folder here, so its chats are not shared. Move what's in it to {target}, delete it, then click Repair." in accounts.check(acc)
    accounts.setup(acc, relink=True)
    assert not accounts._is_link(acc.dir / "projects")


def test_repair_recreates_a_deleted_default_target():
    acc, _ = accounts.add("work")
    login(acc)
    target = accounts.default_home() / "plans"
    shutil.rmtree(target)
    assert "plans points to a folder that no longer exists." in accounts.check(acc)
    accounts.setup(acc, relink=True)
    assert target.is_dir()
    assert accounts._is_link(acc.dir / "plans")
    assert accounts.check(acc) == []


def test_link_pointing_elsewhere_is_kept_until_repair(tmp_path):
    acc, _ = accounts.add("work")
    other = tmp_path / "other"
    other.mkdir()
    (other / "keep.txt").write_text("k", encoding="utf-8")
    accounts._unlink(acc.dir / "skills")
    accounts._link(other, acc.dir / "skills")
    target = accounts.default_home() / "skills"
    assert f"skills points somewhere other than {target}." in accounts.setup(acc)
    assert same(acc.dir / "skills", other)
    assert f"skills points somewhere other than {target}." in accounts.check(acc)
    assert f"Re-linked skills to {target}." in accounts.setup(acc, relink=True)
    assert same(acc.dir / "skills", target)
    assert (other / "keep.txt").read_text(encoding="utf-8") == "k"


def test_default_home_inside_an_account_terminal(monkeypatch, tmp_path):
    home = patch_home(monkeypatch, tmp_path)
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", "")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(folder("work")))
    assert accounts.default_env_dir() is None
    assert accounts.default_home() == home / ".claude"
    assert accounts.get("default").home == home / ".claude"
    acc, _ = accounts.add("y")
    for s in accounts.SHARED:
        assert same(acc.dir / s, home / ".claude" / s)
        assert not same(acc.dir / s, folder("work") / s)


def test_default_home_follows_the_base_variable(monkeypatch, tmp_path):
    base = tmp_path / "base"
    base.mkdir()
    (base / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "base@example.com"}}), encoding="utf-8")
    monkeypatch.setenv("HIVEMIND_CLAUDE_BASE", str(base))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(folder("work")))
    assert accounts.default_home() == base
    assert accounts.default_env_dir() == str(base)
    assert accounts.email(accounts.get("default")) == "base@example.com"


def test_default_email_reads_the_home_file_when_no_override(monkeypatch, tmp_path):
    home = patch_home(monkeypatch, tmp_path)
    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    home.mkdir()
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "home@example.com"}}), encoding="utf-8")
    assert accounts.email(Account("default")) == "home@example.com"


def test_apply_env():
    d = "C:\\x\\.claude-work"
    assert accounts.apply_env({}, d) == {"CLAUDE_CONFIG_DIR": d, "HIVEMIND_CLAUDE_BASE": ""}
    assert accounts.apply_env({"CLAUDE_CONFIG_DIR": "old"}, d) == {"CLAUDE_CONFIG_DIR": d, "HIVEMIND_CLAUDE_BASE": "old"}
    env = {"CLAUDE_CONFIG_DIR": "C:\\x\\.claude-y", "HIVEMIND_CLAUDE_BASE": "base"}
    assert accounts.apply_env(env, d) == {"CLAUDE_CONFIG_DIR": d, "HIVEMIND_CLAUDE_BASE": "base"}
    assert env["HIVEMIND_CLAUDE_BASE"] == "base"
    assert accounts.apply_env({"CLAUDE_CONFIG_DIR": d, "HIVEMIND_CLAUDE_BASE": "", "A": "1"}, "") == {"A": "1"}
    assert accounts.apply_env({"CLAUDE_CONFIG_DIR": d, "HIVEMIND_CLAUDE_BASE": "base"}, "") == {"CLAUDE_CONFIG_DIR": "base"}
    same_env = {"CLAUDE_CONFIG_DIR": "keep", "A": "1"}
    assert accounts.apply_env(same_env, "") == same_env
    assert accounts.apply_env({"A": "1"}, "") == {"A": "1"}


@pytest.mark.parametrize("name", ["Work", "1x", "x_y", "a" * 25, "../x", "", "a b"])
def test_bad_names_are_refused(name):
    with pytest.raises(AccountError) as err:
        accounts.add(name)
    assert str(err.value) == "Account names use lowercase letters, digits and dashes, start with a letter and have at most 24 characters."


@pytest.mark.parametrize("name", ["default", "mem"])
def test_reserved_names_are_refused(name):
    with pytest.raises(AccountError) as err:
        accounts.add(name)
    assert str(err.value) == '"default" and "mem" are reserved names.'


def test_a_24_character_name_is_accepted():
    acc, _ = accounts.add("a" * 24)
    assert acc.name == "a" * 24


def test_folder_that_is_not_a_claude_folder_is_refused():
    d = folder("lookalike")
    d.mkdir(parents=True)
    (d / "settings.json").write_text("{}", encoding="utf-8")
    (d / "claude-mem.db").write_bytes(b"x")
    with pytest.raises(AccountError) as err:
        accounts.add("lookalike")
    assert str(err.value) == f"{d} already exists and isn't a Claude Code folder. Pick another name."
    assert names() == ["default"]
    assert not accounts._is_link(d / "projects") and not (d / "projects").exists()


def test_folder_that_is_a_file_is_refused():
    d = folder("file")
    d.parent.mkdir(parents=True)
    d.write_text("x", encoding="utf-8")
    with pytest.raises(AccountError):
        accounts.add("file")


def test_folder_registered_under_another_name_is_refused():
    accounts.add("old")
    accounts.rename("old", "new")
    with pytest.raises(AccountError) as err:
        accounts.add("old")
    assert str(err.value) == f"{folder('old')} belongs to the account new."


def test_folder_equal_to_the_default_home_is_refused(monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(folder("work")))
    with pytest.raises(AccountError) as err:
        accounts.add("work")
    assert str(err.value) == "That folder is Claude Code's default home (CLAUDE_CONFIG_DIR). Pick another name."
    assert names() == ["default"]


def test_unc_default_home_is_refused(monkeypatch):
    unc = Path("\\\\srv\\share\\.claude") if NT else Path("//srv/share/.claude")
    monkeypatch.setattr(accounts, "default_home", lambda: unc)
    with pytest.raises(AccountError) as err:
        accounts.add("work")
    assert str(err.value) == "Claude Code's home is on a network path, so Hivemind can't link to it."
    assert not folder("work").exists()


def test_existing_claude_folder_is_adopted_untouched():
    d = folder("old")
    d.mkdir(parents=True)
    raw = b'{"oauthAccount": {"emailAddress": "o@example.com"}}\r\n'
    (d / ".claude.json").write_bytes(raw)
    acc, _ = accounts.add("old")
    assert (d / ".claude.json").read_bytes() == raw
    assert accounts.email(acc) == "o@example.com"
    assert accounts._is_link(d / "projects")


def test_a_removed_account_that_never_logged_in_can_be_added_again():
    accounts.add("w")
    d = folder("w")
    assert not (d / ".claude.json").exists()
    accounts.remove("w")
    assert names() == ["default"]
    assert not accounts._is_link(d / "projects") and d.is_dir()
    acc, _ = accounts.add("w")
    assert names() == ["default", "w"]
    for s in accounts.SHARED:
        assert accounts._is_link(acc.dir / s)


def test_an_empty_existing_folder_is_adopted():
    folder("v").mkdir(parents=True)
    acc, _ = accounts.add("v")
    assert accounts._is_link(acc.dir / "plans")


@pytest.mark.parametrize("extra", ["claude-mem.db", "notes.txt"])
def test_settings_plus_another_name_without_claude_json_is_refused(extra):
    d = folder("v")
    d.mkdir(parents=True)
    (d / "settings.json").write_text("{}", encoding="utf-8")
    (d / extra).write_text("x", encoding="utf-8")
    with pytest.raises(AccountError):
        accounts.add("v")


def test_adopting_a_folder_with_a_foreign_link_keeps_it(tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "f.txt").write_text("f", encoding="utf-8")
    d = folder("adopt")
    d.mkdir(parents=True)
    (d / ".claude.json").write_text("{}", encoding="utf-8")
    accounts._link(mine, d / "plans")
    acc, notes = accounts.add("adopt")
    assert f"plans points somewhere other than {accounts.default_home() / 'plans'}." in notes
    assert same(acc.dir / "plans", mine)
    assert (mine / "f.txt").read_text(encoding="utf-8") == "f"


def test_check_texts():
    acc, _ = accounts.add("work")
    home = accounts.default_home()
    assert accounts.check(acc) == ["Not logged in yet."]
    login(acc)
    assert accounts.check(acc) == []
    accounts._unlink(acc.dir / "agents")
    assert accounts.check(acc) == ["agents is not linked to the default Claude folder."]
    accounts.setup(acc)
    shutil.rmtree(home / "commands")
    assert accounts.check(acc) == ["commands points to a folder that no longer exists."]
    accounts.setup(acc)
    assert accounts.check(acc) == []
    assert accounts.check(Account("default")) == []
    for s in accounts.SHARED:
        accounts._unlink(acc.dir / s)
    shutil.rmtree(acc.dir)
    assert accounts.check(acc) == [f"The folder {acc.dir} is missing."]
    assert not accounts.exists(acc)
    assert accounts.exists(Account("default"))


def test_check_names_a_link_to_another_folder(tmp_path):
    acc, _ = accounts.add("work")
    login(acc)
    other = tmp_path / "elsewhere"
    other.mkdir()
    accounts._unlink(acc.dir / "plugins")
    accounts._link(other, acc.dir / "plugins")
    assert accounts.check(acc) == [f"plugins points somewhere other than {accounts.default_home() / 'plugins'}."]


def test_check_flags_a_folder_that_is_the_default_home(monkeypatch):
    acc, _ = accounts.add("work")
    login(acc)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(acc.dir))
    assert "This folder is also Claude Code's default home (CLAUDE_CONFIG_DIR)." in accounts.check(acc)


def test_email_reads_cleans_and_caps():
    acc, _ = accounts.add("work")
    login(acc, "me@example.com")
    assert accounts.email(acc) == "me@example.com"
    login(acc, "a\x00b\x1b[31m\u0085c@x.com")
    assert accounts.email(acc) == "ab[31mc@x.com"
    login(acc, "x" * 400)
    assert len(accounts.email(acc)) == 254


@pytest.mark.parametrize("raw", ["{bad", "[]", "{}", '{"oauthAccount": 5}', '{"oauthAccount": {}}', '{"oauthAccount": {"emailAddress": 7}}'])
def test_email_is_empty_for_bad_files(raw):
    acc, _ = accounts.add("work")
    (acc.dir / ".claude.json").write_text(raw, encoding="utf-8")
    assert accounts.email(acc) == ""


def test_email_skips_a_file_over_32_mib(monkeypatch):
    acc, _ = accounts.add("work")
    path = acc.dir / ".claude.json"
    with open(path, "wb") as fh:
        fh.truncate(32 * 1024 * 1024 + 1)
    seen: list[str] = []
    real = builtins.open

    def rec(file, *a, **k):
        seen.append(str(file))
        return real(file, *a, **k)

    monkeypatch.setattr(builtins, "open", rec)
    assert accounts.email(acc) == ""
    assert not [s for s in seen if s.endswith(".claude.json")]


def test_email_is_cached_until_the_file_changes(monkeypatch):
    acc, _ = accounts.add("work")
    login(acc, "first@example.com")
    seen: list[str] = []
    real = builtins.open

    def rec(file, *a, **k):
        seen.append(str(file))
        return real(file, *a, **k)

    monkeypatch.setattr(builtins, "open", rec)
    assert accounts.email(acc) == "first@example.com"
    assert accounts.email(acc) == "first@example.com"
    assert len([s for s in seen if s.endswith(".claude.json")]) == 1
    login(acc, "second-longer@example.com")
    assert accounts.email(acc) == "second-longer@example.com"


def test_the_login_file_is_never_opened(monkeypatch):
    default = paths.claude_home()
    default.mkdir(parents=True)
    (default / LOGIN_FILE).write_text("SENTINEL", encoding="utf-8")
    acc, _ = accounts.add("work")
    (acc.dir / LOGIN_FILE).write_text("SENTINEL", encoding="utf-8")
    seen: list[str] = []
    real_open, real_text, real_bytes = builtins.open, pathlib.Path.read_text, pathlib.Path.read_bytes

    def rec_open(file, *a, **k):
        seen.append(str(file))
        return real_open(file, *a, **k)

    def rec_text(self, *a, **k):
        seen.append(str(self))
        return real_text(self, *a, **k)

    def rec_bytes(self, *a, **k):
        seen.append(str(self))
        return real_bytes(self, *a, **k)

    monkeypatch.setattr(builtins, "open", rec_open)
    monkeypatch.setattr(io, "open", rec_open)
    monkeypatch.setattr(pathlib.Path, "read_text", rec_text)
    monkeypatch.setattr(pathlib.Path, "read_bytes", rec_bytes)
    accounts.add("second")
    accounts.load()
    accounts.check(acc)
    accounts.email(acc)
    accounts.email(Account("default"))
    accounts.setup(acc)
    accounts.setup(acc, relink=True)
    accounts.add("work")
    accounts.rename("work", "w2")
    accounts.remove("w2")
    assert seen
    assert not [s for s in seen if os.path.basename(s) == LOGIN_FILE]


def test_the_word_credentials_is_not_in_the_module():
    assert "credentials" not in Path(accounts.__file__).read_text(encoding="utf-8").lower()


def test_the_module_never_calls_rmtree():
    assert "rmtree" not in Path(accounts.__file__).read_text(encoding="utf-8")


def test_remove_refuses_default_active_and_running():
    with pytest.raises(AccountError) as err:
        accounts.remove("default")
    assert str(err.value) == "The default account can't be renamed or removed."
    with pytest.raises(AccountError) as err:
        accounts.remove("ghost")
    assert str(err.value) == "There is no account named ghost."
    accounts.add("work")
    accounts.use("work")
    with pytest.raises(AccountError) as err:
        accounts.remove("work")
    assert str(err.value) == "Switch to another account before removing work."
    accounts.use("default")
    with pytest.raises(AccountError) as err:
        accounts.remove("work", {"work"})
    assert str(err.value) == "Claude is running on work in Hivemind. Switch it or close it first."
    assert names() == ["default", "work"]


def test_remove_deletes_links_only():
    default = accounts.default_home()
    chat = default / "projects" / "x" / "y.jsonl"
    chat.parent.mkdir(parents=True)
    chat.write_text("chat", encoding="utf-8")
    d = folder("work")
    (d / "skills").mkdir(parents=True)
    (d / "skills" / "mine.txt").write_text("m", encoding="utf-8")
    acc, _ = accounts.add("work")
    login(acc)
    notes = accounts.remove("work")
    assert chat.read_text(encoding="utf-8") == "chat"
    for s in accounts.SHARED:
        if s != "skills":
            assert not os.path.lexists(d / s)
            assert (default / s).is_dir()
    assert (d / "skills" / "mine.txt").read_text(encoding="utf-8") == "m"
    assert (d / ".claude.json").is_file()
    assert (d / "settings.json").exists() or (d / "CLAUDE.md").exists()
    assert names() == ["default"]
    assert notes[-1] == f"Removed account work. Kept {d} with its login; delete the folder yourself if you no longer need it."


def test_remove_keeps_a_link_that_points_elsewhere(tmp_path):
    far = tmp_path / "otherdrive" / "projects"
    far.mkdir(parents=True)
    (far / "c.jsonl").write_text("c", encoding="utf-8")
    d = folder("adopt")
    d.mkdir(parents=True)
    (d / ".claude.json").write_text("{}", encoding="utf-8")
    accounts._link(far, d / "projects")
    accounts.add("adopt")
    notes = accounts.remove("adopt")
    assert accounts._is_link(d / "projects") and same(d / "projects", far)
    assert (far / "c.jsonl").read_text(encoding="utf-8") == "c"
    assert f"projects points somewhere other than {accounts.default_home() / 'projects'}." in notes
    assert not os.path.lexists(d / "plans")


def test_remove_deletes_a_dangling_link_to_the_default():
    acc, _ = accounts.add("work")
    shutil.rmtree(accounts.default_home() / "plans")
    assert not os.path.exists(acc.dir / "plans")
    accounts.remove("work")
    assert not os.path.lexists(acc.dir / "plans")


def test_remove_drops_the_entry_and_the_usage():
    accounts.add("work")
    accounts.add("other")
    assert accounts.note_usage("work", {"received_at": 5.0, "five_hour": {"used_percentage": 1}})
    assert accounts.note_usage("other", {"received_at": 5.0})
    accounts.remove("work")
    assert names() == ["default", "other"]
    assert set(accounts.usage_map()) == {"other"}
    assert [e["name"] for e in json.loads(paths.accounts_file().read_text(encoding="utf-8"))["accounts"]] == ["other"]


def test_rename_changes_the_name_only():
    acc, _ = accounts.add("work")
    accounts.add("other")
    accounts.use("work")
    accounts.note_usage("work", {"received_at": 9.0, "seven_day": {"used_percentage": 3}})
    renamed = accounts.rename("work", "main")
    assert renamed == Account("main", acc.dir)
    assert accounts.get("work") is None
    assert accounts.get("main").dir == acc.dir
    assert accounts._is_link(acc.dir / "plans")
    assert uiprefs.ui_prefs()["claude_account"] == "main"
    assert accounts.active().name == "main"
    assert set(accounts.usage_map()) == {"main"}
    assert names() == ["default", "main", "other"]
    assert_agree()


def test_rename_leaves_ui_alone_when_not_active():
    accounts.add("work")
    accounts.add("other")
    accounts.use("other")
    accounts.rename("work", "main")
    assert uiprefs.ui_prefs()["claude_account"] == "other"


@pytest.mark.parametrize("old,new,msg", [
    ("default", "x", "The default account can't be renamed or removed."),
    ("ghost", "x", "There is no account named ghost."),
    ("work", "other", "An account named other already exists."),
    ("work", "default", '"default" and "mem" are reserved names.'),
    ("work", "mem", '"default" and "mem" are reserved names.'),
    ("work", "Bad", "Account names use lowercase letters, digits and dashes, start with a letter and have at most 24 characters."),
])
def test_rename_refusals(old, new, msg):
    accounts.add("work")
    accounts.add("other")
    with pytest.raises(AccountError) as err:
        accounts.rename(old, new)
    assert str(err.value) == msg


def test_use_and_active():
    accounts.add("work")
    with pytest.raises(AccountError) as err:
        accounts.use("ghost")
    assert str(err.value) == "There is no account named ghost."
    assert accounts.use("work").name == "work"
    assert uiprefs.ui_prefs()["claude_account"] == "work"
    assert accounts.active().name == "work"
    assert accounts.use("default").default
    assert accounts.active().default
    uiprefs.save_ui_prefs(claude_account="removed")
    assert accounts.active().default
    uiprefs.save_ui_prefs(claude_account=5)
    assert accounts.active().default


def test_use_raises_when_the_value_does_not_stick(monkeypatch):
    accounts.add("work")
    monkeypatch.setattr(uiprefs, "save_ui_prefs", lambda **kw: None)
    with pytest.raises(AccountError) as err:
        accounts.use("work")
    assert str(err.value) == "Hivemind couldn't save the active account. Try again."


def test_note_usage_keeps_the_newest_and_drops_non_numbers():
    assert accounts.note_usage("work", {"received_at": 10.0, "five_hour": {"used_percentage": 41, "resets_at": 99, "extra": 1}})
    assert accounts.usage_map() == {"work": {"received_at": 10.0, "five_hour": {"used_percentage": 41, "resets_at": 99}}}
    assert not accounts.note_usage("work", {"received_at": 10.0, "five_hour": {"used_percentage": 1}})
    assert not accounts.note_usage("work", {"received_at": 3.0})
    assert accounts.usage_map()["work"]["five_hour"]["used_percentage"] == 41
    assert accounts.note_usage("work", {"received_at": 11, "five_hour": {"used_percentage": "x", "resets_at": True}, "seven_day": {"used_percentage": 7}, "other": 1})
    assert accounts.usage_map()["work"] == {"received_at": 11.0, "seven_day": {"used_percentage": 7}}
    for bad in ({}, {"received_at": "5"}, {"received_at": True}, {"received_at": float("nan")}, {"received_at": -1}, None):
        assert not accounts.note_usage("work", bad)


def test_note_usage_survives_a_corrupt_file():
    f = paths.global_home() / "account-usage.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text("{corrupt", encoding="utf-8")
    assert accounts.usage_map() == {}
    assert accounts.note_usage("work", {"received_at": 2.0})
    assert accounts.usage_map() == {"work": {"received_at": 2.0}}
    f.write_text(json.dumps({"v": 1, "usage": [1]}), encoding="utf-8")
    assert accounts.usage_map() == {}
    assert accounts.note_usage("work", {"received_at": 2.0})


def test_two_threads_adding_both_end_up_registered():
    errors: list[BaseException] = []

    def go(name):
        try:
            accounts.add(name)
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=go, args=(n,)) for n in ("a", "b")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert sorted(names()) == ["a", "b", "default"]
    assert_agree()


def test_remove_keeps_every_link_when_the_folder_is_the_default_home(monkeypatch, tmp_path):
    acc, _ = accounts.add("work")
    patch_home(monkeypatch, tmp_path, "elsewhere")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(acc.dir))
    notes = accounts.remove("work")
    for s in accounts.SHARED:
        assert accounts._is_link(acc.dir / s)
    assert "This folder is also Claude Code's default home (CLAUDE_CONFIG_DIR)." in notes
    assert accounts.get("work") is None


def test_deeply_nested_file_gives_only_default():
    paths.accounts_file().parent.mkdir(parents=True, exist_ok=True)
    paths.accounts_file().write_text('{"accounts": ' + "[" * 60000, encoding="utf-8")
    assert accounts.load() == [Account("default")]
    assert paths.account_dirs() == []


def test_add_refuses_a_21st_account_before_creating_anything():
    write_accounts([entry(f"a{i:02}") for i in range(paths.ACCOUNTS_MAX_ENTRIES)])
    with pytest.raises(AccountError) as err:
        accounts.add("extra")
    assert str(err.value) == accounts.FULL
    assert not folder("extra").exists()


def test_add_reports_a_file_that_filled_up_after_the_first_look(monkeypatch):
    write_accounts([entry(f"a{i:02}") for i in range(paths.ACCOUNTS_MAX_ENTRIES)])
    real = accounts.atomicio._read_dict
    calls = {"n": 0}

    def first_empty(p):
        calls["n"] += 1
        return {} if calls["n"] == 1 else real(p)

    monkeypatch.setattr(accounts.atomicio, "_read_dict", first_empty)
    with pytest.raises(AccountError) as err:
        accounts.add("extra")
    assert str(err.value) == accounts.FULL
    assert names() == ["default", *(f"a{i:02}" for i in range(paths.ACCOUNTS_MAX_ENTRIES))]


def test_add_refuses_a_name_with_an_unusable_entry_without_a_folder():
    write_accounts([entry("work", "relative")])
    with pytest.raises(AccountError):
        accounts.add("work")
    assert not folder("work").exists()


def test_add_refuses_an_unusable_folder_before_creating_it(monkeypatch):
    monkeypatch.setenv("HIVEMIND_HOME", str(folder("work")))
    with pytest.raises(AccountError) as err:
        accounts.add("work")
    assert str(err.value) == f"{folder('work')} can't be used as an account folder."
    assert not folder("work").exists()


def test_note_usage_returns_false_when_the_lock_is_busy(monkeypatch):
    from hivemind import filelock

    def busy(path, timeout):
        raise filelock.LockBusy(path)

    monkeypatch.setattr(filelock, "acquire", busy)
    assert accounts.note_usage("work", {"received_at": 5.0}) is False
    assert accounts.usage_map() == {}
