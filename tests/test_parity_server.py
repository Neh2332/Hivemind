from __future__ import annotations

import json
from pathlib import Path

from conftest import run_hook
from test_permission_request import Answerer, permission
from test_permission_request import run_hook as run_permission

from hivemind import chatlog

TRANSCRIPTS = Path(__file__).parent / "fixtures" / "transcripts"
TERM = "a1b2c3d4e5f6"
SID = "3c6d66d1-531d-4b1e-8117-a9001c12c568"
TRANSCRIPT = "C:\\Users\\me\\.claude\\projects\\C--work-app\\3c6d66d1-531d-4b1e-8117-a9001c12c568.jsonl"


def fixture_items(name: str) -> list[dict]:
    tools: dict = {}
    items: list[dict] = []
    for n, raw in enumerate((TRANSCRIPTS / f"{name}.jsonl").read_text(encoding="utf-8").splitlines()):
        obj = json.loads(raw.replace("{text}", "hello"))
        obj.update(uuid=f"{name}-{n}", timestamp="2026-01-01T10:00:00Z")
        items += chatlog.parse_line(json.dumps(obj).encode("utf-8"), tools)
    return items


def local_command(stdout: str) -> list[dict]:
    obj = {"type": "system", "subtype": "local_command", "uuid": "lc-1", "timestamp": "2026-01-01T10:00:00Z", "content": f"<local-command-stdout>{stdout}</local-command-stdout>"}
    return chatlog.parse_line(json.dumps(obj).encode("utf-8"), {})


def fire(ws: Path, event: str, **extra) -> None:
    payload = {"hook_event_name": event, "cwd": str(ws), "session_id": SID, "transcript_path": TRANSCRIPT, **extra}
    rc, _out, _t = run_hook(payload, ws, env={"HIVEMIND_TERM_ID": TERM})
    assert rc == 0


def test_P13_local_command_output_becomes_a_notice():
    items = fixture_items("local-command")
    assert [(i["kind"], i["level"], i["text"]) for i in items] == [("notice", "output", "Set model to opus")]


def test_P16_context_output_keeps_its_lines_and_loses_its_colour():
    items = local_command("\x1b[1mContext Usage\x1b[0m\n⛁ ⛀ 25% used\nMessages: 1.2k tokens")
    assert len(items) == 1 and items[0]["kind"] == "notice" and items[0]["level"] == "output"
    assert items[0]["text"] == "Context Usage\n⛁ ⛀ 25% used\nMessages: 1.2k tokens"


def test_P62_a_tool_permission_prompt_goes_through_hivemind(ws):
    with Answerer(ws, "approve") as answer:
        rc, out = run_permission(permission(ws, "Bash", {"command": "pytest -q"}), ws)
    assert rc == 0 and json.loads(out)["hookSpecificOutput"]["decision"] == {"behavior": "allow"}
    assert answer.seen[0]["tool"] == "Bash" and answer.seen[0]["detail"] == "pytest -q"


def test_P74_compaction_leaves_one_notice_and_no_summary_line():
    items = fixture_items("compact")
    assert [(i["kind"], i["text"]) for i in items] == [("notice", "Conversation compacted.")]


def test_P79_an_api_error_is_an_error_notice_and_a_failed_turn_clears_busy(ws):
    items = fixture_items("stop-failure")
    assert [(i["kind"], i["level"]) for i in items] == [("notice", "error")] and "overloaded_error" in items[0]["text"]
    fire(ws, "SessionStart", source="startup")
    fire(ws, "UserPromptSubmit", prompt="hello")
    fire(ws, "StopFailure", error="rate_limit")
    rec = json.loads((ws / ".hivemind" / "chat" / f"{TERM}.json").read_text(encoding="utf-8"))
    assert rec["busy"] is False and rec["attention"] is None


def test_P80_an_interrupted_turn_is_a_stopped_notice():
    items = fixture_items("interrupt")
    assert [(i["kind"], i["text"]) for i in items] == [("notice", "Stopped.")]


DOCS_COMMANDS = (
    "add-dir advisor agents artifact-capabilities artifact-diagramming artifacts auto-mode-setup autocompact autofix-pr background batch branch btw bug cd chrome "
    "claude-api claude-in-chrome clear code-review color compact config context copy dataviz debug deep-research design design-login design-sync desktop diff doctor "
    "effort exit export fast feedback fewer-permission-prompts focus fork goal heapdump help hooks ide import init insights install-github-app install-slack-app "
    "keybindings list-agents login logout loop mcp memory mobile model output-style passes permissions plan plugin plugin-authoring powerup privacy-settings radio "
    "rate-limit-options recap release-notes reload-plugins reload-skills remote-control remote-env rename restart resume rewind run run-skill-generator sandbox "
    "schedule scroll-speed security-review setup-bedrock setup-vertex simplify skill-doctor skills slides status statusline stickers stop subtask tasks team-onboarding "
    "teleport terminal-setup theme tui ultrareview update-config upgrade usage usage-credits verify voice web-setup workflow-authoring workflows"
).split()
DOCS_ALIASES = "app bashes bg checkpoint checkup continue cost ios android new peers proactive quit rc reset review routines settings share stats tp undo update allowed-tools".split()
DIALOG_COMMANDS = (
    "model effort fast resume continue rewind checkpoint undo config settings permissions allowed-tools mcp memory usage cost stats status login logout help diff export copy btw "
    "theme color statusline terminal-setup keybindings hooks plugin skills tasks bashes sandbox ide add-dir remote-control rc output-style privacy-settings scroll-speed "
    "workflows schedule routines tui voice rate-limit-options install-github-app install-slack-app mobile chrome passes"
).split()


def catalog(tmp_path, install: Path | None = None) -> dict[str, dict]:
    from hivemind import slash

    root, home = tmp_path / "proj", tmp_path / "home"
    root.mkdir()
    home.mkdir()
    if install:
        plugins = home / "plugins"
        plugins.mkdir()
        (plugins / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": {"demo@market": [{"installPath": str(install)}]}}), encoding="utf-8")
    return {r["name"]: r for r in slash.list_commands(root, home)[0]}


def test_P01_the_catalog_holds_every_documented_name_and_alias(tmp_path):
    got = catalog(tmp_path)
    listed = set(got) | {a for r in got.values() for a in r["aliases"]}
    assert set(DOCS_COMMANDS) | set(DOCS_ALIASES) <= listed
    assert got["clear"]["aliases"] == ["reset", "new"] and got["resume"]["aliases"] == ["continue"]


def test_P02_plugin_commands_and_skills_are_listed_as_plugin_name(tmp_path):
    install = tmp_path / "cache" / "demo"
    (install / "commands").mkdir(parents=True)
    (install / "commands" / "hello.md").write_text("---\ndescription: Say hello\n---\n", encoding="utf-8")
    (install / "skills" / "skill").mkdir(parents=True)
    (install / "skills" / "skill" / "SKILL.md").write_text("---\ndescription: A skill\n---\n", encoding="utf-8")
    got = catalog(tmp_path, install)
    assert [(got[n]["source"], got[n]["opens"], got[n]["description"]) for n in ("demo:hello", "demo:skill")] == [("plugin", "turn", "Say hello"), ("plugin", "turn", "A skill")]


def test_P29_every_dialog_command_opens_a_dialog(tmp_path):
    got = catalog(tmp_path)
    by_alias = {a: r for r in got.values() for a in r["aliases"]}
    rows = {n: got.get(n) or by_alias.get(n) for n in DIALOG_COMMANDS}
    assert [n for n, r in rows.items() if r is None or r["opens"] != "dialog"] == []


def play(path: Path, name: str, history: list[str], text: str = "hello") -> None:
    import re

    def back(value):
        found = re.fullmatch(r"@-(\d+)", value) if isinstance(value, str) else None
        if found is None:
            return value
        n = int(found.group(1))
        return history[-1 - n] if n < len(history) else None

    lines = []
    for raw in (TRANSCRIPTS / f"{name}.jsonl").read_text(encoding="utf-8").splitlines():
        obj = json.loads(raw.replace("{text}", text))
        obj["parentUuid"] = back(obj["parentUuid"]) if "parentUuid" in obj else (history[-1] if history else None)
        if "logicalParentUuid" in obj:
            obj["logicalParentUuid"] = back(obj["logicalParentUuid"])
        obj.update(uuid=f"{name}-{len(history)}", timestamp="2026-01-01T10:00:00Z")
        history.append(obj["uuid"])
        lines.append(json.dumps(obj))
    with open(path, "ab") as fh:
        fh.write(("\n".join(lines) + "\n").encode("utf-8"))


def typed(path: Path, uid: str, parent: str, text: str) -> None:
    obj = {"type": "user", "uuid": uid, "parentUuid": parent, "promptSource": "typed", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "user", "content": text}}
    with open(path, "ab") as fh:
        fh.write((json.dumps(obj) + "\n").encode("utf-8"))


def window(path: Path) -> list[tuple[str, str]]:
    from hivemind.chatlog import Tail

    items, _before, _more = Tail(path).read_window()
    return [(i["kind"], i["text"]) for i in items]


def test_P09_a_rewound_transcript_yields_only_the_active_chain(tmp_path):
    path, history = tmp_path / "t.jsonl", []
    play(path, "turn", history, "first")
    play(path, "turn", history, "second")
    play(path, "rewind", history, "again")
    assert window(path) == [("user", "first"), ("assistant", "got first"), ("user", "again"), ("assistant", "Starting over from there.")]


def test_P09_a_rewind_across_a_compact_boundary_drops_what_followed_the_target(tmp_path):
    path, history = tmp_path / "t.jsonl", []
    play(path, "turn", history, "first")
    play(path, "turn", history, "second")
    before_boundary = history[-1]
    play(path, "compact", history)
    play(path, "turn", history, "third")
    typed(path, "late", before_boundary, "back before the compaction")
    assert window(path) == [("user", "first"), ("assistant", "got first"), ("user", "second"), ("assistant", "got second"), ("user", "back before the compaction")]
    typed(path, "later", "turn-1", "back to the first reply")
    assert window(path) == [("user", "first"), ("assistant", "got first"), ("user", "back to the first reply")]


def test_P23_a_background_task_notification_becomes_a_task_notice():
    items = fixture_items("task-notification")
    assert [(i["kind"], i["level"], i["tag"], i["text"]) for i in items] == [("notice", "info", "task", 'Background command "npm run build" completed (exit code 0)')]


def test_P63_an_approved_plan_allows_and_a_chosen_mode_becomes_a_session_setmode(ws):
    from test_interactive_approvals import PLAN, Replier, hook

    with Replier(ws, "approve", mode="acceptEdits"):
        decision = hook(ws, "ExitPlanMode", PLAN)
    assert decision["behavior"] == "allow" and decision["updatedPermissions"] == [{"type": "setMode", "mode": "acceptEdits", "destination": "session"}]


def test_P64_the_answers_are_echoed_with_the_questions(ws):
    from test_interactive_approvals import ASK, QUESTIONS, Replier, hook

    answers = {"Which library?": "A", "Which extras?": "X, Y"}
    with Replier(ws, "approve", answers=answers):
        decision = hook(ws, "AskUserQuestion", ASK)
    assert decision["updatedInput"] == {"questions": QUESTIONS, "answers": answers}


def test_P65_a_url_dialog_sets_attention_and_complete_or_response_clears_it(ws):
    from hivemind.server.chat_api import read_state

    fire(ws, "SessionStart", source="startup")
    for done in ("elicitation_complete", "elicitation_response"):
        fire(ws, "Notification", message="open the link", notification_type="elicitation_url_dialog")
        assert read_state(ws, TERM)[0]["attention"]["type"] == "elicitation_url_dialog"
        fire(ws, "Notification", message="", notification_type=done)
        assert read_state(ws, TERM)[0]["attention"] is None


def test_P69_a_thinking_block_yields_nothing():
    assert fixture_items("thinking") == []


def todo_line(todos: list) -> list[dict]:
    block = {"type": "tool_use", "id": "toolu_t", "name": "TodoWrite", "input": {"todos": todos}}
    obj = {"type": "assistant", "uuid": "a-todo", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "assistant", "content": [block]}}
    return chatlog.parse_line(json.dumps(obj).encode("utf-8"), {})


def test_P71_todos_are_parsed_and_capped():
    todos = fixture_items("todo")[0]["tool"]["todos"]
    assert [(t["content"], t["status"], t["activeForm"]) for t in todos] == [
        ("Read the fetch helper", "completed", "Reading the fetch helper"),
        ("Add a retry loop", "in_progress", "Adding a retry loop"),
        ("Update the tests", "pending", "Updating the tests"),
    ]
    many = [{"content": "x" * 300, "status": "pending"} for _ in range(60)]
    capped = todo_line([{"content": "bad", "status": "stuck"}, *many])[0]["tool"]["todos"]
    assert len(capped) == 50 and all(len(t["content"]) == 200 and "activeForm" not in t for t in capped)
    assert todo_line([])[0]["tool"]["todos"] == []


def test_P72_a_task_notice_falls_back_to_the_status_and_is_cut_to_500_characters():
    def notice(inner: str) -> list[dict]:
        obj = {"type": "user", "uuid": "n-1", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "user", "content": f"<task-notification>\n{inner}\n</task-notification>"}}
        return chatlog.parse_line(json.dumps(obj).encode("utf-8"), {})

    assert notice("<task-id>b1</task-id>\n<status>killed</status>")[0]["text"] == "killed"
    long = notice(f"<summary>{'a' * 900}</summary>")[0]
    assert len(long["text"]) == 500 and long["text"].endswith("…") and long["tag"] == "task" and long["level"] == "info"
    assert notice("<task-id>b1</task-id>") == []


def test_P75_a_recap_or_away_summary_becomes_a_recap_notice_cut_to_500_characters():
    items = fixture_items("away-summary")
    assert [(i["kind"], i["level"], i["tag"]) for i in items] == [("notice", "info", "recap")]
    assert items[0]["text"] == "While you were away, Claude finished the retry helper and ran the tests."
    obj = {"type": "system", "subtype": "recap", "uuid": "r-1", "timestamp": "2026-01-01T10:00:00Z", "content": "b" * 900}
    long = chatlog.parse_line(json.dumps(obj).encode("utf-8"), {})[0]
    assert len(long["text"]) == 500 and long["tag"] == "recap"
