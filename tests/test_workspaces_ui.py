from __future__ import annotations

from pathlib import Path

import pytest

from hivemind.registry import find_entry, load_registry, update
from hivemind.tui.app import HivemindApp
from hivemind.tui.dashboard import DashboardScreen
from hivemind.tui.lobby import LobbyScreen, NewWorkspaceWizard, WorkspaceCard
from hivemind.tui.widgets import ConfirmDialog, ContextMenu, PickDialog


async def settle(pilot, condition=None, tries: int = 40) -> None:
    for _ in range(tries):
        await pilot.pause(0.05)
        if condition is None or condition():
            return
    await pilot.pause(0.05)


def cards(app) -> list[WorkspaceCard]:
    return [c for c in app.screen.query(WorkspaceCard) if c.entry is not None]


def names(app) -> list[str]:
    return [c.entry.name for c in cards(app)]


async def create_via_wizard(app, pilot, name: str, folder: str | None = None) -> None:
    await pilot.click("#lobby-new")
    await settle(pilot, lambda: isinstance(app.screen, NewWorkspaceWizard))
    assert isinstance(app.screen, NewWorkspaceWizard)
    await pilot.click("#wiz-name")
    await pilot.press(*list(name))
    if folder:
        box = app.screen.query_one("#wiz-folder")
        box.focus()
        box.value = folder
    await pilot.press("ctrl+s")
    await settle(pilot, lambda: isinstance(app.screen, LobbyScreen) and name in names(app), tries=120)


async def card_menu(app, pilot, name: str, choice: str) -> None:
    card = next(c for c in cards(app) if c.entry.name == name)
    app.screen.post_message(WorkspaceCard.Chosen(card, "menu", 5, 5))
    await settle(pilot, lambda: isinstance(app.screen, ContextMenu))
    assert isinstance(app.screen, ContextMenu)
    app.screen.dismiss(choice)
    await settle(pilot)


async def confirm(app, pilot) -> None:
    await settle(pilot, lambda: isinstance(app.screen, ConfirmDialog))
    assert isinstance(app.screen, ConfirmDialog)
    app.screen.dismiss(True)
    await settle(pilot)


async def test_create_archive_recreate_delete_restore(tmp_path):
    root = tmp_path / "Hivemind"
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(140, 44)) as pilot:
        await settle(pilot, lambda: isinstance(app.screen, LobbyScreen))
        assert names(app) == []

        await create_via_wizard(app, pilot, "Alpha")
        assert names(app) == ["Alpha"]
        entry = find_entry(root / "Alpha")
        assert entry and entry.name == "Alpha" and not entry.archived

        await card_menu(app, pilot, "Alpha", "archive")
        await settle(pilot, lambda: names(app) == [])
        assert names(app) == []
        assert app.screen.query_one("#lobby-archived").display

        await create_via_wizard(app, pilot, "Alpha")
        assert names(app) == ["Alpha"]
        assert not find_entry(root / "Alpha").archived
        assert len(load_registry()) == 1

        await create_via_wizard(app, pilot, "Beta")
        assert sorted(names(app)) == ["Alpha", "Beta"]

        await card_menu(app, pilot, "Beta", "delete")
        await confirm(app, pilot)
        await settle(pilot, lambda: names(app) == ["Alpha"], tries=120)
        assert names(app) == ["Alpha"]
        assert not (root / "Beta").exists()
        assert find_entry(root / "Beta") is None

        await create_via_wizard(app, pilot, "Beta")
        assert sorted(names(app)) == ["Alpha", "Beta"]

        await card_menu(app, pilot, "Beta", "delete")
        await confirm(app, pilot)
        await settle(pilot, lambda: names(app) == ["Alpha"], tries=120)
        await pilot.click("#lobby-trash")
        await settle(pilot, lambda: isinstance(app.screen, PickDialog))
        assert isinstance(app.screen, PickDialog)
        first = app.screen.items[0][1]
        app.screen.dismiss(first)
        await settle(pilot, lambda: "Beta" in names(app), tries=120)
        assert sorted(names(app)) == ["Alpha", "Beta"]
        assert (root / "Beta" / ".hivemind" / "team.yaml").exists()

        await card_menu(app, pilot, "Beta", "forget")
        await confirm(app, pilot)
        await settle(pilot, lambda: names(app) == ["Alpha"])
        assert (root / "Beta" / ".hivemind").exists()

        alpha = next(c for c in cards(app) if c.entry.name == "Alpha")
        alpha.focus()
        await pilot.press("enter")
        await settle(pilot, lambda: isinstance(app.screen, DashboardScreen), tries=80)
        assert isinstance(app.screen, DashboardScreen)


async def test_wizard_rejects_bad_names(tmp_path):
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(120, 40)) as pilot:
        await settle(pilot, lambda: isinstance(app.screen, LobbyScreen))
        for bad in ("a/b", "CON", "x:y", "trailing.", ".hidden"):
            await pilot.click("#lobby-new")
            await settle(pilot, lambda: isinstance(app.screen, NewWorkspaceWizard))
            app.screen.query_one("#wiz-name").value = bad
            await pilot.press("ctrl+s")
            await settle(pilot)
            assert isinstance(app.screen, NewWorkspaceWizard), bad
            assert str(app.screen.query_one("#wiz-error").render()).strip(), bad
            await pilot.press("escape")
            await settle(pilot, lambda: isinstance(app.screen, LobbyScreen))
        assert load_registry() == []


async def test_missing_folder_card_can_be_recreated(tmp_path):
    import shutil

    from hivemind.init import init_workspace

    folder = tmp_path / "Hivemind" / "Gone"
    init_workspace(folder, template="blank", name="Gone")
    shutil.rmtree(folder)
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(120, 40)) as pilot:
        await settle(pilot, lambda: names(app) == ["Gone"])
        card = cards(app)[0]
        card.focus()
        await pilot.press("enter")
        await settle(pilot, lambda: isinstance(app.screen, ContextMenu))
        assert isinstance(app.screen, ContextMenu)
        app.screen.dismiss("recreate")
        await settle(pilot, lambda: (folder / ".hivemind" / "team.yaml").exists(), tries=120)
        assert (folder / ".hivemind" / "team.yaml").exists()


async def test_reopen_last_skips_archived(tmp_path):
    from hivemind.init import init_workspace
    from hivemind.tui.chat import save_ui_prefs

    folder = tmp_path / "Hivemind" / "Old"
    init_workspace(folder, template="blank", name="Old")
    save_ui_prefs(last_workspace=str(folder.resolve()))
    update(find_entry(folder).slug, archived=True)
    app = HivemindApp(lobby=True, reopen_last=True)
    async with app.run_test(size=(120, 40)) as pilot:
        await settle(pilot, lambda: isinstance(app.screen, LobbyScreen))
        assert isinstance(app.screen, LobbyScreen)
        text = str(app.screen.query_one("#lobby-usage").render())
        assert "archived" in text


def test_delete_refuses_dangerous_targets(tmp_path):
    from hivemind.wsops import WorkspaceError, delete_workspace

    for target in (Path.home(), Path(Path.home().anchor), tmp_path / "not-a-workspace"):
        with pytest.raises(WorkspaceError):
            delete_workspace(target)


def test_delete_keeps_user_files_outside_default_root(tmp_path, repo):
    from hivemind.init import init_workspace
    from hivemind.wsops import delete_workspace, restore, trashed

    init_workspace(repo, template="software", name="Repo")
    (repo / "CLAUDE.local.md").write_text((repo / "CLAUDE.local.md").read_text(encoding="utf-8") + "\nmy own note\n", encoding="utf-8")
    report = delete_workspace(repo)
    assert not report.whole_folder
    assert (repo / "README.md").exists() and not (repo / ".hivemind").exists()
    assert "my own note" in (repo / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert "hivemind:manager" not in (repo / "CLAUDE.local.md").read_text(encoding="utf-8")
    assert find_entry(repo) is None
    entry, _ = trashed()[0]
    restore(entry)
    assert (repo / ".hivemind" / "team.yaml").exists() and find_entry(repo) is not None
