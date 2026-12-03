from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from claude_agent_sdk._internal.message_parser import parse_message
from fixtures.fake_sdk import load

from hivemind import accounts, paths
from hivemind.agent import session
from hivemind.agent.session import ChatEnvError, api_key_refusal, api_key_source, billing_risks, refusal_message, sdk_env
from hivemind.server import run

CHAT = "a1b2c3d4e5f6"
BASE_ENV = accounts.BASE_ENV
CASES = ("base_empty_other", "base_set", "config_empty", "neither")


@pytest.fixture
def env_restore():
    saved = dict(os.environ)
    yield
    os.environ.clear()
    os.environ.update(saved)


def start(case: str, tmp_path: Path) -> tuple[str, str]:
    base, other = str(tmp_path / "default-home"), str(tmp_path / "account-folder")
    for name in (BASE_ENV, "CLAUDE_CONFIG_DIR"):
        os.environ.pop(name, None)
    if case == "base_empty_other":
        os.environ.update({BASE_ENV: "", "CLAUDE_CONFIG_DIR": other})
    elif case == "base_set":
        os.environ.update({BASE_ENV: base, "CLAUDE_CONFIG_DIR": other})
    elif case == "config_empty":
        os.environ["CLAUDE_CONFIG_DIR"] = ""
    return base, other


def merged(opts: dict) -> dict:
    return {**os.environ, "CLAUDE_CODE_ENTRYPOINT": "sdk-py", **opts}


def test_normalize_base_empty_leaves_neither_variable(env_restore, tmp_path):
    start("base_empty_other", tmp_path)
    accounts.normalize_process_env()
    assert BASE_ENV not in os.environ and "CLAUDE_CONFIG_DIR" not in os.environ


def test_normalize_base_set_moves_it_to_the_config_dir(env_restore, tmp_path):
    base, _ = start("base_set", tmp_path)
    accounts.normalize_process_env()
    assert os.environ["CLAUDE_CONFIG_DIR"] == base and BASE_ENV not in os.environ


def test_normalize_drops_an_empty_config_dir(env_restore, tmp_path):
    start("config_empty", tmp_path)
    accounts.normalize_process_env()
    assert "CLAUDE_CONFIG_DIR" not in os.environ and BASE_ENV not in os.environ


def test_normalize_changes_nothing_with_neither(env_restore, tmp_path):
    start("neither", tmp_path)
    before = dict(os.environ)
    accounts.normalize_process_env()
    assert dict(os.environ) == before


def snapshot(named: str) -> dict:
    env = dict(os.environ)
    default = accounts.apply_env(env, "")
    if default.get("CLAUDE_CONFIG_DIR") == "":
        del default["CLAUDE_CONFIG_DIR"]
    return {"env_dir": accounts.default_env_dir(), "home": accounts.default_home(), "default": default,
            "named": accounts.apply_env(env, named), "claude_home": paths.claude_home()}


@pytest.mark.parametrize("case", CASES)
def test_normalization_keeps_every_account_answer(env_restore, tmp_path, case):
    start(case, tmp_path)
    named = str(tmp_path / "named-account")
    before = snapshot(named)
    accounts.normalize_process_env()
    after = snapshot(named)
    for key in ("env_dir", "home", "default", "named"):
        assert before[key] == after[key], key
    assert after["claude_home"] == accounts.default_home()
    assert (before["claude_home"] == before["home"]) == (case in ("config_empty", "neither"))


def test_sdk_env_for_the_default_account_has_no_config_dir(env_restore, tmp_path):
    start("base_empty_other", tmp_path)
    accounts.normalize_process_env()
    opts = sdk_env("", CHAT)
    assert "CLAUDE_CONFIG_DIR" not in opts and "CLAUDE_CONFIG_DIR" not in merged(opts)


def test_sdk_env_for_a_named_account_has_the_account_folder(env_restore, tmp_path):
    start("neither", tmp_path)
    accounts.normalize_process_env()
    folder = str(tmp_path / "work-account")
    opts = sdk_env(folder, CHAT)
    assert opts["CLAUDE_CONFIG_DIR"] == folder
    assert merged(opts)["CLAUDE_CONFIG_DIR"] == folder
    assert BASE_ENV in merged(opts)


def test_a_user_set_absolute_config_dir_is_kept(env_restore, tmp_path):
    os.environ.pop(BASE_ENV, None)
    mine = str(tmp_path / "mine")
    os.environ["CLAUDE_CONFIG_DIR"] = mine
    accounts.normalize_process_env()
    opts = sdk_env("", CHAT)
    assert "CLAUDE_CONFIG_DIR" not in opts
    assert merged(opts)["CLAUDE_CONFIG_DIR"] == mine


def test_the_merged_environment_matches_the_terminal(env_restore, tmp_path):
    os.environ.update({"HIVEMIND_SERVER_TOKEN": "t" * 30, "HIVEMIND_TOKEN": "u" * 30, "CLAUDECODE": "1", "HIVEMIND_TERM_ID": "abc",
                       "ANTHROPIC_BASE_URL": "https://proxy.example"})
    run.clean_environment()
    opts = sdk_env("", CHAT)
    env = merged(opts)
    assert env["HIVEMIND_CHAT_ID"] == CHAT
    assert (env["TERM"], env["COLORTERM"], env["PYTHONUTF8"], env["HIVEMIND_DESKTOP"]) == ("xterm-256color", "truecolor", "1", "1")
    for name in ("HIVEMIND_SERVER_TOKEN", "HIVEMIND_TOKEN", "CLAUDECODE", "HIVEMIND_TERM_ID"):
        assert name not in env
    assert env["ANTHROPIC_BASE_URL"] == "https://proxy.example" and "ANTHROPIC_BASE_URL" not in opts
    assert "CLAUDE_CODE_ENTRYPOINT" not in opts


def test_the_exe_search_variable_causes_no_env_error(env_restore, tmp_path):
    start("neither", tmp_path)
    accounts.normalize_process_env()
    paths.harden_exe_search()
    assert isinstance(sdk_env("", CHAT), dict)


def test_sdk_env_refuses_a_variable_it_would_have_to_remove(env_restore, monkeypatch):
    monkeypatch.setenv("HIVEMIND_TERM_ID", "abc123abc123")
    with pytest.raises(ChatEnvError) as exc:
        sdk_env("", CHAT)
    assert "HIVEMIND_TERM_ID" in str(exc.value) and "abc123abc123" not in str(exc.value)
    texts = [str(exc.value), refusal_message(["x"]), api_key_refusal("apiKeyHelper")]
    assert str(exc.value).endswith("from the Start menu.")
    assert not any("Terminal" in t for t in texts)


def test_billing_risks_finds_credentials_and_cloud_flags_in_the_environment(tmp_path, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_USE_BEDROCK", raising=False)
    monkeypatch.delenv("CLAUDE_CODE_USE_VERTEX", raising=False)
    for name, value in {"ANTHROPIC_API_KEY": "sk-ant-1", "ANTHROPIC_AUTH_TOKEN": "tok-2", "ANTHROPIC_FOO_KEY": "foo-3",
                        "CLAUDE_CODE_USE_BEDROCK": "1", "CLAUDE_CODE_USE_VERTEX": "true"}.items():
        monkeypatch.setenv(name, value)
    found = billing_risks(tmp_path / "root", tmp_path / "home")
    assert found == sorted(f"{n} in Hivemind's environment" for n in
                           ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_FOO_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"))
    text = " ".join(found)
    assert not any(v in text for v in ("sk-ant-1", "tok-2", "foo-3"))


def test_billing_risks_ignores_empty_values_off_flags_and_other_variables(tmp_path, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "  ")
    monkeypatch.setenv("CLAUDE_CODE_USE_BEDROCK", "0")
    monkeypatch.setenv("CLAUDE_CODE_USE_VERTEX", "False")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://proxy.example")
    monkeypatch.setenv("ANTHROPIC_MODEL", "opus")
    assert billing_risks(tmp_path / "root", tmp_path / "home") == []


def write_json(path: Path, data) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_billing_risks_reads_the_three_settings_files_and_names_them(tmp_path):
    root, home = tmp_path / "root", tmp_path / "home"
    local = write_json(root / ".claude" / "settings.local.json", {"env": {"ANTHROPIC_API_KEY": "sk-secret-1", "OTHER": "x"}})
    project = write_json(root / ".claude" / "settings.json", {"env": {"CLAUDE_CODE_USE_BEDROCK": "1"}})
    user = write_json(home / "settings.json", {"apiKeyHelper": "echo sk-secret-3"})
    found = billing_risks(root, home)
    assert found == sorted([f"ANTHROPIC_API_KEY in {local}", f"CLAUDE_CODE_USE_BEDROCK in {project}", f"apiKeyHelper in {user}"])
    assert "sk-secret" not in " ".join(found)


def test_billing_risks_skips_missing_broken_and_harmless_settings(tmp_path):
    root, home = tmp_path / "root", tmp_path / "home"
    (root / ".claude").mkdir(parents=True)
    (root / ".claude" / "settings.local.json").write_text("{broken", encoding="utf-8")
    write_json(root / ".claude" / "settings.json", ["not", "a", "dict"])
    write_json(home / "settings.json", {"env": {"CLAUDE_CODE_USE_VERTEX": False, "ANTHROPIC_API_KEY": "", "ANTHROPIC_BASE_URL": "u"}, "apiKeyHelper": ""})
    assert billing_risks(root, home) == []


def test_billing_risks_reads_a_bom_file(tmp_path):
    root = tmp_path / "root"
    path = root / ".claude" / "settings.json"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"apiKeyHelper": "x"}).encode("utf-8"))
    assert billing_risks(root, tmp_path / "home") == [f"apiKeyHelper in {path}"]


def test_refusal_message_names_the_findings_and_no_value():
    text = refusal_message(["ANTHROPIC_FOO_KEY in Hivemind's environment", "apiKeyHelper in x.json"])
    assert text.startswith("The chat will not start because ANTHROPIC_FOO_KEY in Hivemind's environment, apiKeyHelper in x.json could make Claude")
    assert text.endswith("press Retry.")


def init_with(source):
    raw = next(r["raw"] for r in load("basic") if r["dir"] == "out" and r["raw"].get("subtype") == "init")
    return parse_message({**raw, "apiKeySource": source})


@pytest.mark.parametrize("source", ["apiKeyHelper", "ANTHROPIC_API_KEY"])
def test_an_init_with_an_api_key_source_is_reported(source):
    assert api_key_source(init_with(source)) == source
    text = api_key_refusal(source)
    assert source in text and text.endswith("press Retry.")


@pytest.mark.parametrize("source", ["none", "", None])
def test_an_init_without_an_api_key_source_is_fine(source):
    assert api_key_source(init_with(source)) == ""


def test_other_messages_report_no_api_key_source():
    other = next(parse_message(r["raw"]) for r in load("basic") if r["dir"] == "out" and r["raw"].get("type") == "result")
    assert api_key_source(other) == "" and api_key_source(None) == ""


def test_serve_cleans_the_environment_before_create_app(env_restore, monkeypatch, tmp_path):
    base = str(tmp_path / "default-home")
    os.environ.update({"CLAUDE_CODE_SSE_PORT": "1", "CLAUDE_PROJECT_DIR": "x", "HIVEMIND_TERM_ID": "abc", "HIVEMIND_SERVER_TOKEN": "t" * 30,
                       "HIVEMIND_TOKEN": "u" * 30, BASE_ENV: base, "CLAUDE_CONFIG_DIR": str(tmp_path / "account")})
    seen: dict = {}

    def fake_create_app(token, dev=False):
        seen.update(os.environ)
        return object()

    monkeypatch.setattr(run, "create_app", fake_create_app)
    monkeypatch.setattr(run, "_serve", lambda *a, **k: None)
    monkeypatch.setattr(run, "asyncio", SimpleNamespace(run=lambda coro: None))
    assert run.serve(dev=True) == 0
    for name in ("CLAUDE_CODE_SSE_PORT", "CLAUDE_PROJECT_DIR", "HIVEMIND_TERM_ID", "HIVEMIND_SERVER_TOKEN", "HIVEMIND_TOKEN", BASE_ENV):
        assert name not in seen, name
    assert seen["CLAUDE_CONFIG_DIR"] == base


def test_the_api_key_name_is_not_spelled_in_the_session_module():
    text = Path(session.__file__).read_text(encoding="utf-8")
    assert "ANTHROPIC_API_KEY" not in text
