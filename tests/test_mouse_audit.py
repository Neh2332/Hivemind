from __future__ import annotations

import importlib
import inspect
import itertools
import pkgutil
import random
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from textual.binding import Binding
from textual.dom import DOMNode
from textual.widgets import Button, OptionList, Select
from textual.widgets._tabbed_content import ContentTab

import hivemind.tui as tui_pkg
from hivemind import mock
from hivemind.paths import WorkspacePaths
from hivemind.store.files import create_task, load_task, write_event
from hivemind.tui.app import HivemindApp
from hivemind.tui.dashboard import PRIMARY_TABS, SECONDARY_TABS, TAB_KEYS, DashboardScreen
from hivemind.tui.lobby import LobbyScreen, WorkspaceCard
from hivemind.tui.panes import TaskCard
from hivemind.tui.widgets import ContextMenu


@dataclass(frozen=True)
class Click:
    kind: str
    target: str = ""
    tab: str = ""
    effect: str = ""
    view: str = ""
    item: str = ""
    why: str = field(default="", compare=False)


NAV_ONLY = {"cursor_down", "cursor_up", "focus_next", "focus_previous", "noop", "into_list", "back"}

CLICK: dict[tuple[str, str], Click] = {
    ("HivemindApp", "quit"): Click("palette", "Quit"),
    ("HivemindApp", "command_palette"): Click("button", "hdr-menu"),
    ("AboutScreen", "close"): Click("dismiss", "about-close"),
    ("AgentForm", "cancel"): Click("dismiss", "cancel"),
    ("AgentForm", "save"): Click("method", "save", effect="action_save"),
    ("NewWorkspaceWizard", "cancel"): Click("dismiss", "cancel"),
    ("NewWorkspaceWizard", "create"): Click("method", "create", effect="action_create"),
    ("ConfirmDialog", "cancel"): Click("dismiss", "cancel"),
    ("TextPrompt", "cancel"): Click("dismiss", "cancel"),
    ("TextPrompt", "save"): Click("method", "save", effect="action_save"),
    ("InputPrompt", "cancel"): Click("dismiss", "cancel"),
    ("PickDialog", "cancel"): Click("dismiss", "pick-cancel"),
    ("PickDialog", "into_list"): Click("nav", why="the list is clickable directly"),
    ("ContextMenu", "close"): Click("outside", why="clicking outside the menu closes it"),
    ("TextViewer", "close"): Click("dismiss", "close"),
    ("WorkspaceSwitcher", "close"): Click("dismiss", "switch-cancel"),
    ("ClonePicker", "cancel"): Click("dismiss", "clone-cancel"),
    ("ReplayScreen", "close"): Click("dismiss", "replay-close"),
    ("ReplayScreen", "toggle"): Click("method", "play", effect="action_toggle"),
    ("ReplayScreen", "step"): Click("method", "step", effect="action_step"),
    ("DecisionDialog", "choose('approve')"): Click("dismiss", "opt-approve"),
    ("DecisionDialog", "choose('reject')"): Click("dismiss", "opt-reject"),
    ("FilesPane", "open_file_in_editor"): Click("button", "files-open", tab="files", effect="#pane-files.open_in_editor"),
    ("LobbyScreen", "new_workspace"): Click("button", "lobby-new", effect="screen.action_new_workspace"),
    ("LobbyScreen", "refresh"): Click("palette", "Refresh workspaces"),
    ("LobbyScreen", "toggle_archived"): Click("button", "lobby-archived", effect="screen.action_toggle_archived"),
    ("LobbyScreen", "delete_focused"): Click("menu", item="delete", why="right-click a workspace card"),
    ("LobbyScreen", "noop"): Click("nav", why="swallows Ctrl+W so it does nothing in the Lobby"),
    ("LobbyScreen", "focus_next"): Click("nav", why="arrow keys move between cards; click a card instead"),
    ("LobbyScreen", "focus_previous"): Click("nav", why="arrow keys move between cards; click a card instead"),
    ("DashboardScreen", "back"): Click("nav", why="Esc returns to the previous tab; click any tab instead"),
    ("DashboardScreen", "cursor_down"): Click("nav", why="j moves down a list; click the row instead"),
    ("DashboardScreen", "cursor_up"): Click("nav", why="k moves up a list; click the row instead"),
    ("DashboardScreen", "toggle_chat_focus"): Click("button", "hdr-launch", effect="screen.action_toggle_chat_focus"),
    ("DashboardScreen", "cycle_layout"): Click("button", "chat-layout", effect="screen.action_cycle_layout"),
    ("DashboardScreen", "switch_workspace"): Click("button", "hdr-switch", effect="screen.action_switch_workspace"),
    ("DashboardScreen", "lobby"): Click("button", "hdr-lobby", effect="screen.action_lobby"),
    ("DashboardScreen", "new_agent"): Click("button", "team-new", tab="team", effect="screen.action_new_agent"),
    ("DashboardScreen", "edit_agent"): Click("button", "team-edit", tab="team", effect="screen.action_edit_agent"),
    ("DashboardScreen", "delete_agent"): Click("button", "team-delete", tab="team", effect="screen.action_delete_agent"),
    ("DashboardScreen", "pause_agent"): Click("button", "team-pause", tab="team", effect="screen.action_pause_agent"),
    ("DashboardScreen", "stop_run"): Click("button", "team-stop", tab="team", effect="screen.action_stop_run"),
    ("DashboardScreen", "graph"): Click("button", "team-graph", tab="team", effect="#pane-channels.toggle_graph"),
    ("DashboardScreen", "filter"): Click("focus", "board-filter", tab="board"),
    ("DashboardScreen", "move_card"): Click("button", "board-move", tab="board", effect="screen.action_move_card"),
    ("DashboardScreen", "open_focused"): Click("button", "board-open", tab="board", effect="screen.action_open_focused"),
    ("DashboardScreen", "filter_agent"): Click("select", "activity-filter", tab="activity"),
    ("DashboardScreen", "pause_feed"): Click("button", "activity-pause", tab="activity", effect="#pane-activity.toggle_pause"),
    ("DashboardScreen", "approve"): Click("button", "rev-approve", tab="review", effect="screen.action_approve"),
    ("DashboardScreen", "approve_override"): Click("button", "rev-override", tab="review", effect="screen.action_approve_override"),
    ("DashboardScreen", "request_changes"): Click("button", "rev-changes", tab="review", effect="screen.action_request_changes"),
    ("DashboardScreen", "next_file"): Click("button", "rev-next", tab="review", effect="#pane-review.step_file"),
    ("DashboardScreen", "prev_file"): Click("button", "rev-prev", tab="review", effect="#pane-review.step_file"),
    **{("DashboardScreen", f"tab('{t}')"): Click("tab", t) for t in (*TAB_KEYS.values(), "help")},
    ("GitPane", "toggle_stage"): Click("button", "git-toggle", tab="git", effect="#pane-git.action_toggle_stage"),
    ("GitPane", "discard"): Click("button", "git-discard", tab="git", effect="#pane-git.action_discard"),
    ("GitPane", "focus_message"): Click("focus", "git-msg", tab="git"),
    ("GitPane", "commit"): Click("button", "git-commit", tab="git", effect="#pane-git.action_commit"),
    ("GitPane", "fetch"): Click("button", "git-fetch", tab="git", effect="#pane-git.action_fetch"),
    ("GitPane", "pull"): Click("button", "git-pull", tab="git", effect="#pane-git.action_pull"),
    ("GitPane", "push"): Click("button", "git-push", tab="git", effect="#pane-git.action_push"),
    ("GitPane", "sync"): Click("button", "git-sync", tab="git", effect="#pane-git.action_sync"),
    ("GitPane", "switch_branch"): Click("menu", "git-branch-menu", tab="git", effect="#pane-git.action_switch_branch", item="switch"),
    ("GitPane", "new_branch"): Click("button", "git-br-new", tab="git", view="git-v-branches", effect="#pane-git.action_new_branch"),
    ("GitPane", "reload"): Click("button", "git-refresh", tab="git", effect="#pane-git.action_reload"),
    ("GitPane", "show_output"): Click("button", "git-output", tab="git", effect="#pane-git.action_show_output"),
    ("GitPane", "open_in_editor"): Click("button", "git-open", tab="git", effect="#pane-git.action_open_in_editor"),
}

NAMESPACE = {"DashboardScreen": "screen", "GitPane": "#pane-git", "FilesPane": "#pane-files"}


def bound_actions() -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    for info in pkgutil.iter_modules(tui_pkg.__path__):
        mod = importlib.import_module(f"hivemind.tui.{info.name}")
        for name, cls in inspect.getmembers(mod, inspect.isclass):
            if cls.__module__ != mod.__name__ or not issubclass(cls, DOMNode) or "BINDINGS" not in vars(cls):
                continue
            for b in vars(cls)["BINDINGS"]:
                action = b.action if isinstance(b, Binding) else b[1]
                found.add((name, action))
    return found


def test_every_binding_declares_its_click_equivalent():
    missing = sorted(bound_actions() - set(CLICK))
    assert not missing, (
        "These keys have no declared mouse equivalent. Add a button, menu item or palette command, "
        f"then list it in CLICK in tests/test_mouse_audit.py: {missing}"
    )


def test_no_stale_click_entries():
    stale = sorted(set(CLICK) - bound_actions())
    assert not stale, f"CLICK lists bindings that no longer exist: {stale}"


def test_nav_exemptions_are_only_for_navigation():
    for (cls, action), spec in CLICK.items():
        if spec.kind in ("nav", "outside"):
            assert spec.why, f"{cls}.{action} needs a reason"
        if spec.kind == "nav":
            assert action in NAV_ONLY, f"{cls}.{action} is not navigation; it needs a real click target"


@pytest.fixture
def busy_ws(ws) -> Path:
    paths = WorkspacePaths(ws)
    rng = random.Random(7)
    for _ in range(30):
        mock.step(paths, rng)
    write_event(paths, {"type": "file_edit", "agent": "dev", "task": 1, "tool": "Edit", "detail": "app/push.ts"})
    (ws / "README.md").write_text("changed\n", encoding="utf-8")
    return ws


def resolve(screen, effect: str):
    where, _, method = effect.rpartition(".")
    owner = screen if where == "screen" else screen.query_one(where)
    return owner, method


class Spy:
    def __init__(self, owner, method: str) -> None:
        self.owner = owner
        self.method = method
        self.calls = 0

    def __enter__(self):
        def fake(*_a, **_k):
            self.calls += 1

        self.owner.__dict__[self.method] = fake
        return self

    def __exit__(self, *exc):
        self.owner.__dict__.pop(self.method, None)


async def close_modals(app, pilot, base) -> None:
    while app.screen is not base:
        app.pop_screen()
        await pilot.pause(0.05)


async def show(app, pilot, spec: Click) -> None:
    screen = app.screen
    if spec.tab and screen.active_tab != spec.tab:
        screen.action_tab(spec.tab)
    if spec.tab == "git":
        await pilot.pause(0.1)
        screen.query_one("#git-views").active = spec.view or "git-v-changes"
    if spec.target:
        for _ in range(40):
            await pilot.pause(0.05)
            widget = screen.query_one(f"#{spec.target}")
            if widget.region.area:
                return
    await pilot.pause(0.15)


@pytest.mark.parametrize("owner", ["DashboardScreen", "GitPane", "FilesPane"])
async def test_buttons_run_the_same_code_as_their_keys(busy_ws, owner):
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(220, 60)) as pilot:
        await pilot.pause(0.4)
        dash = app.screen
        assert isinstance(dash, DashboardScreen)
        checked = 0
        for (cls, action), spec in CLICK.items():
            if cls != owner or spec.kind not in ("button", "menu"):
                continue
            await show(app, pilot, spec)
            button = dash.query_one(f"#{spec.target}", Button)
            assert button.display and button.region.area, f"{cls}.{action}: #{spec.target} is not on screen"
            if button.disabled:
                assert button.tooltip, f"#{spec.target} is disabled without a tooltip saying why"
                continue
            ns = dash if NAMESPACE[cls] == "screen" else dash.query_one(NAMESPACE[cls])
            target, method = resolve(dash, spec.effect)
            with Spy(target, method) as spy:
                await app.run_action(action, ns)
                await pilot.pause(0.05)
                assert spy.calls == 1, f"key action {action} did not reach {spec.effect}"
                await close_modals(app, pilot, dash)
                await show(app, pilot, spec)
                await pilot.click(button)
                await pilot.pause(0.1)
                if spec.kind == "menu":
                    menu = app.screen
                    assert isinstance(menu, ContextMenu), f"#{spec.target} did not open a menu"
                    options = menu.query_one(OptionList)
                    index = next(i for i in range(options.option_count) if options.get_option_at_index(i).id == spec.item)
                    options.highlighted = index
                    options.action_select()
                    await pilot.pause(0.1)
                assert spy.calls == 2, f"clicking #{spec.target} did not reach {spec.effect} like the {action} key"
            await close_modals(app, pilot, dash)
            checked += 1
        assert checked


async def test_focus_and_select_targets_are_clickable(busy_ws):
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(220, 60)) as pilot:
        await pilot.pause(0.4)
        dash = app.screen
        for (cls, action), spec in CLICK.items():
            if spec.kind not in ("focus", "select"):
                continue
            await show(app, pilot, spec)
            widget = dash.query_one(f"#{spec.target}")
            await pilot.click(widget, offset=(2, 1))
            await pilot.pause(0.1)
            if spec.kind == "focus":
                assert app.focused is widget, f"{cls}.{action}: clicking #{spec.target} did not focus it"
            else:
                assert isinstance(widget, Select) and widget.expanded, f"{cls}.{action}: clicking #{spec.target} did not open it"
                await pilot.press("escape")
                await pilot.pause(0.05)


async def test_every_tab_is_one_or_two_clicks_away(busy_ws):
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(140, 44)) as pilot:
        await pilot.pause(0.4)
        dash = app.screen
        keyed = {spec.target for spec in CLICK.values() if spec.kind == "tab"}
        assert keyed <= {*PRIMARY_TABS, *SECONDARY_TABS}
        for tab in (*PRIMARY_TABS, *SECONDARY_TABS):
            dash.action_tab("team" if tab != "team" else "board")
            await pilot.pause(0.15)
            if tab in PRIMARY_TABS:
                header = next(t for t in dash.query(ContentTab) if t.id and t.id.endswith(f"-{tab}"))
                assert header.display and header.region.area, f"tab {tab} header is hidden"
                await pilot.click(header)
            else:
                await pilot.click("#tabs-more")
                await pilot.pause(0.1)
                menu = app.screen
                assert isinstance(menu, ContextMenu)
                options = menu.query_one(OptionList)
                index = next(i for i in range(options.option_count) if options.get_option_at_index(i).id == tab)
                options.highlighted = index
                options.action_select()
            await pilot.pause(0.15)
            assert dash.active_tab == tab, f"clicking did not open the {tab} tab"


async def test_palette_targets_exist(busy_ws):
    for root, lobby in ((busy_ws, False), (None, True)):
        app = HivemindApp(root=root, lobby=lobby)
        async with app.run_test(size=(140, 44)) as pilot:
            await pilot.pause(0.3)
            titles = {c.title for c in app.get_system_commands(app.screen)}
            for (cls, action), spec in CLICK.items():
                if spec.kind != "palette":
                    continue
                if cls == "LobbyScreen" and not isinstance(app.screen, LobbyScreen):
                    continue
                assert spec.target in titles, f"{cls}.{action}: no palette command {spec.target!r}"
            menu_button = "#lobby-menu" if lobby else "#hdr-menu"
            await pilot.click(menu_button)
            await pilot.pause(0.2)
            assert type(app.screen).__name__ == "CommandPalette"


async def test_lobby_buttons_and_card_menu(busy_ws, tmp_path):
    from hivemind.init import init_workspace
    from hivemind.registry import find_entry, update

    old = tmp_path / "Old"
    init_workspace(old, template="blank", name="Old")
    update(find_entry(old).slug, archived=True)
    app = HivemindApp(lobby=True)
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.4)
        lobby = app.screen
        assert isinstance(lobby, LobbyScreen)
        for (cls, action), spec in CLICK.items():
            if cls != "LobbyScreen" or spec.kind != "button":
                continue
            target, method = resolve(lobby, spec.effect)
            with Spy(target, method) as spy:
                await app.run_action(action, lobby)
                await pilot.click(f"#{spec.target}")
                await pilot.pause(0.1)
                assert spy.calls == 2, f"#{spec.target} and the {action} key differ"
        card = next(c for c in lobby.query(WorkspaceCard) if c.entry is not None)
        with Spy(lobby, "delete_workspace") as spy:
            card.focus()
            await pilot.pause(0.1)
            await app.run_action("delete_focused", lobby)
            await pilot.pause(0.1)
            assert spy.calls == 1
            await pilot.click(card, button=3)
            await pilot.pause(0.2)
            menu = app.screen
            assert isinstance(menu, ContextMenu)
            options = menu.query_one(OptionList)
            index = next(i for i in range(options.option_count) if options.get_option_at_index(i).id == "delete")
            options.highlighted = index
            options.action_select()
            await pilot.pause(0.1)
            assert spy.calls == 2


def modal_factories(app, root: Path):
    from hivemind.tui.about import AboutScreen
    from hivemind.tui.agent_form import AgentForm
    from hivemind.tui.approval import approval_dialog
    from hivemind.tui.dashboard import ReplayScreen, WorkspaceSwitcher
    from hivemind.tui.github import ClonePicker
    from hivemind.tui.lobby import NewWorkspaceWizard
    from hivemind.tui.widgets import ConfirmDialog, InputPrompt, PickDialog, TextPrompt, TextViewer

    state = app.screen.state
    return {
        "AboutScreen": AboutScreen,
        "AgentForm": lambda: AgentForm(state.team),
        "NewWorkspaceWizard": NewWorkspaceWizard,
        "ConfirmDialog": lambda: ConfirmDialog("Sure?", "Yes"),
        "TextPrompt": lambda: TextPrompt("Notes", "draft"),
        "InputPrompt": lambda: InputPrompt("Name"),
        "PickDialog": lambda: PickDialog("Pick", [("One", "one"), ("Two", "two")]),
        "ContextMenu": lambda: ContextMenu([("One", "one")], 5, 5),
        "TextViewer": lambda: TextViewer("Title", "body"),
        "WorkspaceSwitcher": WorkspaceSwitcher,
        "ClonePicker": ClonePicker,
        "ReplayScreen": lambda: ReplayScreen(state, 1),
        "DecisionDialog": lambda: approval_dialog({"tool": "Bash", "detail": "git push", "agent": "dev"}, root.name),
    }


async def test_modal_buttons_match_their_keys(busy_ws, monkeypatch):
    monkeypatch.setattr(HivemindApp, "chime", lambda self: None)
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(160, 50)) as pilot:
        await pilot.pause(0.3)
        base = app.screen
        factories = modal_factories(app, busy_ws)
        for (cls, action), spec in CLICK.items():
            if cls not in factories or spec.kind in ("nav",):
                continue
            results: list = []

            async def open_modal(cls=cls, results=results):
                app.push_screen(factories[cls](), results.append)
                await pilot.pause(0.2)
                return app.screen

            modal = await open_modal()
            assert type(modal).__name__ == cls
            if spec.kind == "outside":
                await app.run_action(action, modal)
                await pilot.pause(0.1)
                await open_modal()
                await pilot.click(offset=(app.size.width - 2, app.size.height - 2))
                await pilot.pause(0.1)
                assert app.screen is base and len(results) == 2, f"{cls}: clicking outside did not close it"
                continue
            if spec.kind == "method":
                with Spy(modal, spec.effect) as spy:
                    await app.run_action(action, modal)
                    await pilot.click(f"#{spec.target}")
                    await pilot.pause(0.1)
                    assert spy.calls == 2, f"{cls}: #{spec.target} and {action} differ"
                await close_modals(app, pilot, base)
                continue
            await app.run_action(action, modal)
            await pilot.pause(0.1)
            assert app.screen is base, f"{cls}: {action} did not close it"
            await open_modal()
            await pilot.click(f"#{spec.target}")
            await pilot.pause(0.1)
            assert app.screen is base, f"{cls}: #{spec.target} did not close it"
            assert results[0] == results[1], f"{cls}: key gave {results[0]!r}, click gave {results[1]!r}"


async def test_board_open_and_move_work_with_the_mouse_alone(ws):
    paths = WorkspacePaths(ws)
    create_task(paths, "Mouse task", kind="quick")
    app = HivemindApp(root=ws, start_tab="board")
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.4)
        dash = app.screen
        card = dash.query_one(TaskCard)
        tid = card.task_obj.id
        await pilot.click(card)
        await pilot.pause(0.1)
        opened: list[int] = []
        dash.__dict__["open_task"] = opened.append
        await pilot.click("#board-open")
        await pilot.pause(0.1)
        assert opened == [tid]
        del dash.__dict__["open_task"]
        await pilot.click("#board-move")
        await pilot.pause(0.2)
        menu = app.screen
        assert isinstance(menu, ContextMenu)
        await pilot.click(menu.query_one(OptionList), offset=(3, 2))
        await pilot.pause(0.3)
        assert load_task(paths, tid).status == "in_progress"


RIGHT_CLICK_LISTS = [
    ("git", "git-v-changes", "git-files"),
    ("git", "git-v-history", "git-log"),
    ("git", "git-v-branches", "git-branches"),
    ("channels", "", "chan-list"),
    ("team", "", "team-table"),
    ("board", "", "TaskCard"),
]


async def test_right_click_opens_a_menu_on_every_list(busy_ws):
    from hivemind.gitclient import status

    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(200, 56)) as pilot:
        await pilot.pause(0.4)
        dash = app.screen
        for tab, view, target in RIGHT_CLICK_LISTS:
            dash.action_tab(tab)
            await pilot.pause(0.3)
            if view:
                dash.query_one("#git-views").active = view
                await pilot.pause(0.6)
            widget = dash.query_one(target) if target[0].isupper() else dash.query_one(f"#{target}")
            for _ in range(40):
                if getattr(widget, "option_count", 1) and getattr(widget, "row_count", 1) and widget.region.area:
                    break
                await pilot.pause(0.05)
            before = [c.staged for c in status(busy_ws).changes] if target == "git-files" else None
            await pilot.click(widget, offset=(3, 1), button=3)
            await pilot.pause(0.3)
            assert isinstance(app.screen, ContextMenu), f"right-click on {target} did not open a menu"
            app.pop_screen()
            await pilot.pause(0.1)
            if before is not None:
                assert [c.staged for c in status(busy_ws).changes] == before, "right-click changed what is staged"


@pytest.mark.parametrize("plain", [False, True])
@pytest.mark.parametrize("theme", ["hivemind-dark", "hivemind-light", "high-contrast", "monochrome"])
async def test_focus_is_visible_without_color(busy_ws, plain, theme):
    def look(widget):
        s = widget.styles
        return (str(s.text_style), str(s.border), str(s.background), str(s.outline))

    app = HivemindApp(root=busy_ws, plain=plain, theme=theme, start_tab="board")
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.4)
        cards = list(app.screen.query(TaskCard))
        assert len(cards) >= 2
        cards[1].focus()
        await pilot.pause(0.1)
        focused, other = cards[1], cards[0]
        assert look(focused) != look(other), f"a focused card looks like the others ({theme}, plain={plain})"
        button = app.screen.query_one("#board-open", Button)
        before = look(button)
        button.focus()
        await pilot.pause(0.1)
        assert look(button) != before, f"a focused button looks unfocused ({theme}, plain={plain})"


def _luminance(c) -> float:
    def ch(v: int) -> float:
        v = v / 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b)


def _contrast(a, b) -> float:
    hi, lo = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def _over(value: str, base):
    from textual.color import Color

    parts = value.split()
    alpha = float(parts[1].rstrip("%")) / 100 if len(parts) > 1 else 1.0
    if parts[0] == "auto":
        return base + base.get_contrast_text(alpha)
    color = Color.parse(parts[0])
    return base + color.with_alpha(color.a * alpha)


async def test_text_contrast_meets_wcag_aa_in_every_theme():
    from textual.color import Color
    from textual.constants import DIM_FACTOR

    from hivemind.tui.app import THEMES

    app = HivemindApp(lobby=True)
    async with app.run_test() as pilot:
        for theme in THEMES:
            app.theme = theme.name
            await pilot.pause(0.05)
            v = app.theme_variables
            for back in ("background", "surface", "panel"):
                base = Color.parse(v[back])
                for name in ("foreground", "text", "text-muted", "text-primary", "text-warning", "text-error", "text-success", "footer-key-foreground"):
                    ratio = _contrast(_over(v[name], base), base)
                    assert ratio >= 4.5, f"{theme.name}: {name} on {back} is {ratio:.2f}:1"
                dim = base.blend(_over(v["foreground"], base), DIM_FACTOR)
                assert _contrast(dim, base) >= 4.5, f"{theme.name}: dim text on {back} is {_contrast(dim, base):.2f}:1"


async def test_every_dialog_takes_focus_when_it_opens(busy_ws, monkeypatch):
    monkeypatch.setattr(HivemindApp, "chime", lambda self: None)
    app = HivemindApp(root=busy_ws)
    async with app.run_test(size=(160, 50)) as pilot:
        await pilot.pause(0.3)
        base = app.screen
        for name, factory in modal_factories(app, busy_ws).items():
            app.push_screen(factory())
            await pilot.pause(0.2)
            modal = app.screen
            assert app.focused is not None and app.focused.screen is modal, f"{name} opened without focus inside it"
            app.pop_screen()
            await pilot.pause(0.05)
            assert app.screen is base


@pytest.mark.parametrize("tab", ["team", "board", "activity", "review", "git", "channels", "security", "chats"])
async def test_tab_key_never_gets_stuck(busy_ws, tab):
    app = HivemindApp(root=busy_ws, start_tab=tab)
    async with app.run_test(size=(160, 44)) as pilot:
        await pilot.pause(0.5)
        seen = []
        for _ in range(40):
            await pilot.press("tab")
            await pilot.pause(0.02)
            seen.append(app.focused)
        stuck = max(sum(1 for _ in g) for _k, g in itertools.groupby(seen))
        assert stuck == 1, f"Tab stayed on {seen[-1]} on the {tab} tab"
        assert len(set(map(id, seen))) >= 4
        assert app.screen.active_tab == tab, "Tab moved focus into another dashboard tab"
