from __future__ import annotations

import time

from rich.syntax import Syntax
from rich.text import Text
from textual import work
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.widgets import Button, OptionList, Static, TabbedContent, TabPane, TextArea
from textual.widgets.option_list import Option

from hivemind import gitclient as g
from hivemind.tui.panes import Pane
from hivemind.tui.widgets import ConfirmDialog, ContextMenu, InputPrompt, MenuList, MenuRequested, PickDialog, TextViewer

CODE_STYLE = {"M": "yellow", "A": "green", "D": "red", "R": "cyan", "C": "cyan", "?": "green", "T": "yellow", "U": "red"}
CODE_WORD = {"M": "modified", "A": "added", "D": "deleted", "R": "renamed", "C": "copied", "?": "untracked", "T": "type changed", "U": "conflict"}
IGNORE_PARTS = ("/.git/objects", "/.git/logs", "/node_modules/", "/.venv/", "/venv/", "/__pycache__/", "/.hivemind/", "/.next/", "/target/", "/.pytest_cache/", "/.ruff_cache/")
VIEWS = {"git-v-changes": "changes", "git-v-history": "history", "git-v-branches": "branches", "git-v-stashes": "stashes", "git-v-remotes": "remotes"}
VIEW_TABS = {v: k for k, v in VIEWS.items()}


def diff_renderable(text: str, plain: bool):
    if plain:
        return Text(text or "(empty)")
    return Syntax(text or "(empty)", "diff", theme="ansi_dark", word_wrap=False, line_numbers=False)


def change_label(change: g.Change, staged: bool, plain: bool) -> Text:
    code = "U" if change.conflicted else (change.index if staged else change.work)
    if code == "?":
        code_shown = "U" if not plain else "?"
    else:
        code_shown = code
    style = CODE_STYLE.get(code, "")
    word = CODE_WORD.get(code, "changed")
    t = Text(no_wrap=True, overflow="ellipsis")
    t.append(f"{code_shown} ", style=f"bold {style}")
    t.append(change.path)
    if change.orig:
        t.append(f"  from {change.orig}", style="dim")
    t.append(f"  {word}", style="dim")
    return t


class CommitBox(TextArea):
    def on_mount(self) -> None:
        self.can_focus = False
        self.tooltip = "Commit message: click here or press c to type, Ctrl+S commits"

    def on_mouse_down(self, event) -> None:
        self.can_focus = True
        self.focus()

    def on_blur(self, event) -> None:
        self.can_focus = False

    def start_typing(self) -> None:
        self.can_focus = True
        self.focus()


class GitPane(Pane):
    DEFAULT_CSS = """
    GitPane #git-headrow { height: 1; }
    GitPane #git-bar { height: 1; margin-bottom: 1; }
    GitPane Button.mini { height: 1; border: none; min-width: 4; margin: 0 1 0 0; padding: 0; }
    GitPane Button.go { color: $success; text-style: bold; }
    GitPane Button.danger { color: $error; }
    GitPane #git-head { width: 1fr; height: 1; }
    GitPane #git-busy { width: auto; height: 1; color: $warning; padding: 0 1; }
    GitPane #git-opbar { height: 1; background: $warning 25%; display: none; }
    GitPane #git-op-text { width: 1fr; height: 1; }
    GitPane #git-empty { height: auto; padding: 1 2; display: none; }
    GitPane #git-empty Static { height: auto; margin-bottom: 1; }
    GitPane #git-body { height: 1fr; }
    GitPane #git-left { width: 50%; min-width: 44; height: 1fr; }
    GitPane #git-views { height: 1fr; }
    GitPane #git-views TabPane { padding: 0; }
    GitPane #git-msg { height: 5; }
    GitPane .git-row { height: 1; }
    GitPane #git-left OptionList { height: 1fr; border: none; padding: 0; }
    GitPane #git-right { width: 1fr; height: 1fr; border-left: solid $panel; padding: 0 1; }
    """
    BINDINGS = [
        Binding("s", "toggle_stage", "Stage/Unstage"),
        Binding("delete", "discard", "Discard"),
        Binding("c", "focus_message", "Message"),
        Binding("ctrl+s", "commit", "Commit"),
        Binding("f", "fetch", "Fetch"),
        Binding("l", "pull", "Pull"),
        Binding("p", "push", "Push"),
        Binding("S", "sync", "Sync", key_display="Shift+S"),
        Binding("b", "switch_branch", "Switch branch"),
        Binding("B", "new_branch", "New branch", key_display="Shift+B"),
        Binding("r", "reload", "Refresh"),
        Binding("o", "show_output", "Git output"),
        Binding("e", "open_in_editor", "Open in editor"),
    ]

    def __init__(self, state, plain: bool = False, **kw) -> None:
        super().__init__(state, plain=plain, **kw)
        from hivemind.tui.chat import workspace_prefs

        saved = workspace_prefs(state.root).get("git_view")
        self.view = saved if saved in VIEW_TABS else "changes"
        self.status: g.RepoStatus | None = None
        self.files: dict[str, tuple[g.Change, bool]] = {}
        self.commits: dict[str, g.Commit] = {}
        self.branch_items: dict[str, g.Branch] = {}
        self.stash_items: dict[str, g.Stash] = {}
        self.log_all = True
        self.output_log: list[str] = []
        self.busy = ""
        self._seq = 0
        self._detail_seq = 0
        self._watching = False
        self._stale = True
        self._excludes_checked = False

    @property
    def root(self):
        return self.state.root

    def compose(self) -> ComposeResult:
        with Horizontal(id="git-headrow"):
            yield Static("", id="git-head")
            yield Static("", id="git-busy")
        with Horizontal(id="git-bar"):
            for label, bid, tip in [
                ("Fetch", "git-fetch", "Download new commits from the remote (f)"),
                ("Pull", "git-pull", "Fetch and merge the upstream branch (l)"),
                ("Push", "git-push", "Upload your commits; publishes the branch if it has no upstream (p)"),
                ("Sync", "git-sync", "Pull, then push (Shift+S)"),
                ("Branch ▾", "git-branch-menu", "Switch, create, rename, delete, merge or rebase branches"),
                ("Stash ▾", "git-stash-menu", "Stash and restore changes"),
                ("More ▾", "git-more", "Undo last commit, force push, pull with rebase, remotes and tags"),
                ("Output", "git-output", "Every git command Hivemind ran and its output (o)"),
                ("Refresh", "git-refresh", "Reload (r)"),
            ]:
                yield Button(label, id=bid, tooltip=tip, classes="mini")
        with Horizontal(id="git-opbar"):
            yield Static("", id="git-op-text")
            yield Button("Continue", id="git-op-continue", classes="mini go")
            yield Button("Abort", id="git-op-abort", classes="mini danger")
        with Vertical(id="git-empty"):
            yield Static("", id="git-empty-text")
            yield Button("Initialize a git repository here", id="git-init", variant="primary")
        with Horizontal(id="git-body"):
            with Vertical(id="git-left"):
                with TabbedContent(id="git-views", initial=VIEW_TABS[self.view]):
                    with TabPane("Changes", id="git-v-changes"):
                        yield CommitBox("", id="git-msg", placeholder="Commit message: click or press c (Ctrl+S commits)", soft_wrap=True, show_line_numbers=False)
                        with Horizontal(classes="git-row"):
                            yield Button("Commit", id="git-commit", classes="mini go", tooltip="Commit staged changes (Ctrl+S)")
                            yield Button("Commit & Push", id="git-commit-push", classes="mini")
                            yield Button("Amend", id="git-amend", classes="mini", tooltip="Replace the last commit")
                        yield MenuList(id="git-files")
                        with Horizontal(classes="git-row"):
                            yield Button("Stage/Unstage", id="git-toggle", classes="mini", tooltip="Stage or unstage the selected file (s or Enter)")
                            yield Button("Stage all", id="git-stage-all", classes="mini")
                            yield Button("Discard", id="git-discard", classes="mini danger", tooltip="Discard changes to the selected file (Delete)")
                            yield Button("Open", id="git-open", classes="mini", tooltip="Open the selected file in your editor (e)")
                    with TabPane("History", id="git-v-history"):
                        yield MenuList(id="git-log")
                        with Horizontal(classes="git-row"):
                            yield Button("Actions ▾", id="git-commit-menu", classes="mini", tooltip="Checkout, branch, tag, cherry-pick, revert, reset (Enter)")
                            yield Button("Current branch only", id="git-log-all", classes="mini")
                            yield Button("Copy hash", id="git-copy-hash", classes="mini")
                    with TabPane("Branches", id="git-v-branches"):
                        yield MenuList(id="git-branches")
                        with Horizontal(classes="git-row"):
                            yield Button("Switch", id="git-br-switch", classes="mini", tooltip="Switch to the selected branch (Enter)")
                            yield Button("New", id="git-br-new", classes="mini")
                            yield Button("Merge", id="git-br-merge", classes="mini", tooltip="Merge the selected branch into the current one")
                            yield Button("More ▾", id="git-br-menu", classes="mini")
                    with TabPane("Stashes", id="git-v-stashes"):
                        yield MenuList(id="git-stashes")
                        with Horizontal(classes="git-row"):
                            yield Button("Stash", id="git-st-push", classes="mini", tooltip="Stash all changes")
                            yield Button("Apply", id="git-st-apply", classes="mini")
                            yield Button("Pop", id="git-st-pop", classes="mini")
                            yield Button("Drop", id="git-st-drop", classes="mini danger")
                    with TabPane("Remotes", id="git-v-remotes"):
                        yield MenuList(id="git-remotes")
                        with Horizontal(classes="git-row"):
                            yield Button("Add remote", id="git-rm-add", classes="mini")
                            yield Button("New tag", id="git-tag-new", classes="mini")
                            yield Button("Push tags", id="git-tag-push", classes="mini")
                            yield Button("Delete", id="git-rm-delete", classes="mini danger")
            with VerticalScroll(id="git-right"):
                yield Static(Text("Select a file, commit, branch or stash to see it here.", style="dim"), id="git-detail")

    def activate(self) -> None:
        if not self._watching and g.available():
            self._watching = True
            self.watch_repo()
        if self._stale or self.status is None:
            self.reload()

    def focus_list(self, force: bool = False) -> None:
        focused = self.screen.focused
        if self.status is not None and not self.status.is_repo:
            try:
                self.query_one("#git-init", Button).focus()
            except Exception:
                pass
            return
        lst = self._list_for(self.view)
        if lst is not None and (force or focused is None or not self._contains(focused) or isinstance(focused, TextArea)):
            lst.focus()

    def _contains(self, widget) -> bool:
        node = widget
        while node is not None:
            if node is self:
                return True
            node = node.parent
        return False

    def _list_for(self, view: str) -> OptionList | None:
        ids = {"changes": "#git-files", "history": "#git-log", "branches": "#git-branches", "stashes": "#git-stashes", "remotes": "#git-remotes"}
        try:
            return self.query_one(ids[view], OptionList)
        except Exception:
            return None

    def _visible(self) -> bool:
        try:
            return self.screen.active_tab == "git"
        except Exception:
            return False

    def refresh_data(self) -> None:
        if self._visible():
            self.reload()
        else:
            self._stale = True

    @work(exclusive=True, group="git-watch")
    async def watch_repo(self) -> None:
        from watchfiles import awatch

        def keep(_change, path: str) -> bool:
            norm = path.replace("\\", "/")
            return not any(part in norm for part in IGNORE_PARTS) and not norm.endswith(".lock")

        try:
            async for _changes in awatch(self.root, debounce=400, step=50, watch_filter=keep, recursive=True):
                if not self.is_attached:
                    return
                if self._visible() and not self.busy:
                    self.reload()
                else:
                    self._stale = True
        except Exception as exc:
            self.log.error(f"git watcher stopped: {exc}")

    def reload(self) -> None:
        self._seq += 1
        self._stale = False
        self._load(self._seq, self.view, self.log_all)

    def action_reload(self) -> None:
        self.reload()

    @work(thread=True, exclusive=True, group="git-load")
    def _load(self, seq: int, view: str, log_all: bool) -> None:
        root = self.root
        st = g.status(root)
        if st.is_repo and not self._excludes_checked:
            self._excludes_checked = True
            from hivemind import gitexclude

            if gitexclude.ensure(root):
                st = g.status(root)
        data: dict = {"status": st, "view": view}
        if st.is_repo:
            if view == "history":
                data["log"] = g.log(root, all_branches=log_all)
            elif view == "branches":
                data["branches"] = g.branches(root)
            elif view == "stashes":
                data["stashes"] = g.stashes(root)
            elif view == "remotes":
                data["remotes"] = g.remotes(root)
                data["tags"] = g.tags(root)
        try:
            self.app.call_from_thread(self._fill, seq, data)
        except Exception:
            pass

    def _fill(self, seq: int, data: dict) -> None:
        if seq != self._seq or not self.is_attached:
            return
        st: g.RepoStatus = data["status"]
        self.status = st
        self._fill_head(st)
        empty = self.query_one("#git-empty")
        body = self.query_one("#git-body")
        if not st.is_repo:
            empty.display = True
            body.display = False
            self.query_one("#git-init").display = g.available() and "not a git repository" in st.error.lower()
            self.query_one("#git-empty-text", Static).update(Text(st.error or "No repository.", style="bold"))
            self.query_one("#git-opbar").display = False
            if self._visible() and (self.screen.focused is None or isinstance(self.screen.focused, TextArea)):
                self.focus_list(force=True)
            return
        empty.display = False
        body.display = True
        self._fill_files(st)
        if "log" in data:
            self._fill_log(data["log"])
        if "branches" in data:
            self._fill_branches(data["branches"])
        if "stashes" in data:
            self._fill_stashes(data["stashes"])
        if "remotes" in data:
            self._fill_remotes(data["remotes"], data["tags"])

    def _fill_head(self, st: g.RepoStatus) -> None:
        t = Text()
        if st.is_repo:
            t.append("Branch: " if self.plain else "⎇ ", style="bold")
            t.append(st.branch or "?", style="bold")
            if st.no_commits:
                t.append("  (no commits yet)", style="dim")
            if st.upstream:
                t.append(f"  tracking {st.upstream}", style="dim")
                if st.ahead or st.behind:
                    t.append(f"  {'ahead' if self.plain else '↑'}{' ' if self.plain else ''}{st.ahead} {'behind' if self.plain else '↓'}{' ' if self.plain else ''}{st.behind}", style="bold")
                else:
                    t.append("  up to date", style="dim")
            elif not st.detached and not st.no_commits:
                t.append("  not published", style="dim")
            t.append(f"  {len(st.staged)} staged, {len(st.unstaged)} changed", style="dim")
            if st.conflicts:
                t.append(f", {len(st.conflicts)} conflicts", style="bold red")
        self.query_one("#git-head", Static).update(t)
        opbar = self.query_one("#git-opbar")
        opbar.display = bool(st.operation)
        if st.operation:
            self.query_one("#git-op-text", Static).update(Text(
                f" A {st.operation} is in progress. Fix conflicts, stage the files, then Continue, or Abort to go back.", style="bold"))

    def _keep_highlight(self, lst: OptionList, options: list[Option]) -> None:
        old = None
        if lst.highlighted is not None and lst.option_count:
            try:
                old = lst.get_option_at_index(lst.highlighted).id
            except Exception:
                old = None
        lst.clear_options()
        lst.add_options(options)
        target = None
        for i, opt in enumerate(options):
            if old is not None and opt.id == old:
                target = i
                break
        if target is None:
            target = next((i for i, o in enumerate(options) if not o.disabled), None)
        if target is not None:
            lst.highlighted = target

    def _fill_files(self, st: g.RepoStatus) -> None:
        opts: list[Option] = []
        self.files = {}
        if st.conflicts:
            opts.append(Option(Text(f"Merge conflicts ({len(st.conflicts)})", style="bold red"), disabled=True))
            for c in st.conflicts:
                key = f"C:{c.path}"
                self.files[key] = (c, False)
                opts.append(Option(change_label(c, False, self.plain), id=key))
        if st.staged:
            opts.append(Option(Text(f"Staged changes ({len(st.staged)})", style="bold"), disabled=True))
            for c in st.staged:
                key = f"S:{c.path}"
                self.files[key] = (c, True)
                opts.append(Option(change_label(c, True, self.plain), id=key))
        opts.append(Option(Text(f"Changes ({len(st.unstaged)})", style="bold"), disabled=True))
        for c in st.unstaged:
            key = f"U:{c.path}"
            self.files[key] = (c, False)
            opts.append(Option(change_label(c, False, self.plain), id=key))
        if not st.changes:
            opts.append(Option(Text("No changes. The working tree is clean.", style="dim"), disabled=True))
        self._keep_highlight(self.query_one("#git-files", OptionList), opts)

    def _fill_log(self, commits: list[g.Commit]) -> None:
        self.commits = {}
        opts = []
        for i, c in enumerate(commits):
            t = Text(no_wrap=True, overflow="ellipsis")
            t.append(c.graph, style="dim cyan")
            if not c.sha:
                opts.append(Option(t, id=f"graph:{i}", disabled=True))
                continue
            t.append(c.sha + " ", style="yellow")
            if c.refs:
                t.append(f"({c.refs}) ", style="bold cyan")
            t.append(c.subject)
            key = f"L:{c.sha}"
            self.commits[key] = c
            opts.append(Option(t, id=key))
        if not self.commits:
            opts.append(Option(Text("No commits yet.", style="dim"), disabled=True))
        self._keep_highlight(self.query_one("#git-log", OptionList), opts)
        self.query_one("#git-log-all", Button).label = "Current branch only" if self.log_all else "All branches"

    def _fill_branches(self, branches: list[g.Branch]) -> None:
        self.branch_items = {}
        opts = []
        local = [b for b in branches if not b.remote]
        remote = [b for b in branches if b.remote]
        for title, group in (("Local branches", local), ("Remote branches", remote)):
            opts.append(Option(Text(f"{title} ({len(group)})", style="bold"), disabled=True))
            for b in group:
                t = Text(no_wrap=True, overflow="ellipsis")
                t.append("* " if b.current else "  ", style="bold green")
                t.append(b.name, style="bold" if b.current else "")
                if b.current:
                    t.append(" (current)", style="dim")
                if b.track:
                    t.append(f" {b.track}", style="yellow")
                t.append(f"  {b.date}", style="dim")
                key = f"B:{b.name}"
                self.branch_items[key] = b
                opts.append(Option(t, id=key))
        self._keep_highlight(self.query_one("#git-branches", OptionList), opts)

    def _fill_stashes(self, stashes: list[g.Stash]) -> None:
        self.stash_items = {}
        opts = []
        for s in stashes:
            key = f"T:{s.ref}"
            self.stash_items[key] = s
            opts.append(Option(Text.assemble((s.ref + " ", "yellow"), s.subject), id=key))
        if not stashes:
            opts.append(Option(Text("No stashes.", style="dim"), disabled=True))
        self._keep_highlight(self.query_one("#git-stashes", OptionList), opts)

    def _fill_remotes(self, remotes: list[tuple[str, str]], tags: list[str]) -> None:
        opts = [Option(Text(f"Remotes ({len(remotes)})", style="bold"), disabled=True)]
        for name, url in remotes:
            opts.append(Option(Text.assemble((name, "bold"), ("  " + url, "dim")), id=f"R:{name}"))
        if not remotes:
            opts.append(Option(Text("No remotes. Add one to push and pull.", style="dim"), disabled=True))
        opts.append(Option(Text(f"Tags ({len(tags)})", style="bold"), disabled=True))
        for tag in tags:
            opts.append(Option(Text(tag), id=f"G:{tag}"))
        self._keep_highlight(self.query_one("#git-remotes", OptionList), opts)

    def selected(self, list_id: str) -> str | None:
        lst = self.query_one(list_id, OptionList)
        if lst.highlighted is None or not lst.option_count:
            return None
        try:
            opt = lst.get_option_at_index(lst.highlighted)
        except Exception:
            return None
        return None if opt.disabled else opt.id

    def on_tabbed_content_tab_activated(self, event: TabbedContent.TabActivated) -> None:
        if event.tabbed_content.id != "git-views":
            return
        event.stop()
        pane_id = event.pane.id or ""
        view = VIEWS.get(pane_id, "changes")
        from textual.widgets import Tabs

        focused = self.screen.focused
        lst = self._list_for(view)
        if lst is not None and focused is not None and self._contains(focused) and not isinstance(focused, Tabs):
            lst.focus()
        if view != self.view:
            self.view = view
            from hivemind.tui.chat import save_workspace_prefs

            save_workspace_prefs(self.root, git_view=view)
            self.reload()

    def on_option_list_option_highlighted(self, event: OptionList.OptionHighlighted) -> None:
        if not (event.option_list.id or "").startswith("git-"):
            return
        event.stop()
        key = event.option.id
        if not key or event.option.disabled:
            return
        self._detail_seq += 1
        self._load_detail(self._detail_seq, key)

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        lid = event.option_list.id or ""
        if not lid.startswith("git-"):
            return
        event.stop()
        key = event.option.id or ""
        if lid == "git-files":
            self.action_toggle_stage()
        elif lid == "git-log":
            self.commit_menu()
        elif lid == "git-branches":
            self.switch_selected_branch()
        elif lid == "git-stashes":
            self.stash_menu_for(key)
        elif lid == "git-remotes":
            self.remote_menu_for(key)

    def on_menu_requested(self, event: MenuRequested) -> None:
        lid = event.source.id or ""
        if not lid.startswith("git-"):
            return
        event.stop()
        key = event.key
        at = (event.screen_x, event.screen_y)
        if lid == "git-files":
            change = self.files.get(key)
            path = change[0].path if change else ""
            staged = bool(change and change[1])
            items = [("Unstage" if staged else "Stage", "toggle"), ("Open in editor", "open"), ("Copy path", "copy")]
            if not staged:
                items.append(("Discard changes...", "discard"))

            def done(choice: str) -> None:
                {"toggle": self.action_toggle_stage, "open": self.action_open_in_editor,
                 "copy": lambda: self.copy(path), "discard": self.action_discard}[choice]()

            self.menu(items, "", done, at)
        elif lid == "git-log":
            self.commit_menu(at)
        elif lid == "git-branches":
            b = self.branch_items.get(key)
            if b is None:
                return
            items = [] if b.current else [("Switch to this branch", "switch"), ("Merge into current branch", "merge")]
            items += [("New branch from here...", "new-sel"), ("Rebase current onto this", "rebase-sel"),
                      ("Rename...", "rename-sel"), ("Delete...", "delete-sel"), ("Copy name", "copy")]

            def pick(choice: str) -> None:
                if choice == "switch":
                    self.switch_selected_branch()
                elif choice == "merge":
                    self.merge_into_current(b.name)
                elif choice == "copy":
                    self.copy(b.name)
                else:
                    self._branch_sel_menu(choice, b)

            self.menu(items, "", pick, at)
        elif lid == "git-stashes":
            self.stash_menu_for(key, at)
        elif lid == "git-remotes":
            kind, _, name = key.partition(":")
            label = "Remove remote..." if kind == "R" else "Delete tag..."

            def act(choice: str) -> None:
                if choice == "copy":
                    self.copy(name)
                else:
                    self.remote_menu_for(key)

            self.menu([(label, "remove"), ("Copy name", "copy")], "", act, at)

    @work(thread=True, exclusive=True, group="git-detail")
    def _load_detail(self, seq: int, key: str) -> None:
        root = self.root
        kind, _, rest = key.partition(":")
        renderable = None
        if kind in ("S", "U", "C") and key in self.files:
            change, staged = self.files[key]
            renderable = diff_renderable(g.file_diff(root, change, staged), self.plain)
        elif kind == "L":
            renderable = diff_renderable(g.show_commit(root, rest), self.plain)
        elif kind == "B":
            res = g.git(root, "log", "--graph", "--oneline", "--decorate", "-n40", "--color=never", rest)
            renderable = Text(f"Last commits on {rest}\n\n" + res.output)
        elif kind == "T":
            renderable = diff_renderable(g.show_stash(root, rest), self.plain)
        elif kind == "R":
            res = g.git(root, "remote", "show", "-n", rest)
            renderable = Text(res.output)
        elif kind == "G":
            res = g.git(root, "show", "--stat", "--no-color", "--format=%H%n%an, %ar%n%n%s", rest)
            renderable = Text(g.clip(res.output))
        if renderable is None:
            return
        try:
            self.app.call_from_thread(self._show_detail, seq, renderable)
        except Exception:
            pass

    def _show_detail(self, seq: int, renderable) -> None:
        if seq != self._detail_seq or not self.is_attached:
            return
        self.query_one("#git-detail", Static).update(renderable)
        self.query_one("#git-right").scroll_home(animate=False)

    def run(self, label: str, fn, *args, then=None) -> None:
        if self.busy:
            self.notify(f"Git is still busy: {self.busy}. Try again when it finishes.", severity="warning", timeout=3)
            return
        self.busy = label
        self._show_busy()
        self._run(label, fn, args, then)

    @work(thread=True, group="git-op")
    def _run(self, label: str, fn, args: tuple, then) -> None:
        try:
            res = fn(*args)
        except Exception as exc:
            res = g.Result(False, label, str(exc))
        try:
            self.app.call_from_thread(self._done, label, res, then)
        except Exception:
            pass

    def _show_busy(self) -> None:
        try:
            self.query_one("#git-busy", Static).update(f"Running: {self.busy}..." if self.busy else "")
        except Exception:
            pass

    def _done(self, label: str, res: g.Result, then) -> None:
        self.busy = ""
        self._show_busy()
        stamp = time.strftime("%H:%M:%S")
        self.output_log.append(f"[{stamp}] {res.command}\n{res.output or '(no output)'}\n")
        self.output_log = self.output_log[-200:]
        if res.ok:
            self.notify(f"{label}: {res.summary}", timeout=3)
            if then is not None:
                then()
        else:
            lines = [ln for ln in res.output.splitlines() if ln.strip()][:6]
            self.notify(f"{label} failed:\n" + "\n".join(lines) + "\n(Output button shows everything.)", severity="error", timeout=10)
        if self.is_attached:
            self.reload()

    def confirm(self, question: str, label: str, detail: str, callback, danger: bool = True) -> None:
        def done(ok: bool | None) -> None:
            if ok:
                callback()

        self.app.push_screen(ConfirmDialog(question, label, detail, danger=danger), done)

    def ask(self, title: str, callback, initial: str = "", placeholder: str = "", hint: str = "", ok: str = "OK (Enter)") -> None:
        def done(value: str | None) -> None:
            if value:
                callback(value)

        self.app.push_screen(InputPrompt(title, initial, placeholder, ok, hint), done)

    def menu(self, items: list[tuple[str, str]], button_id: str, callback, at: tuple[int, int] | None = None) -> None:
        if at is not None:
            x, y = at
        else:
            try:
                region = self.query_one(f"#{button_id}").region
                x, y = region.x, region.y + 1
            except Exception:
                x, y = 10, 5
        self.app.push_screen(ContextMenu(items, x, y), lambda key: key and callback(key))

    def _require_repo(self) -> bool:
        if self.status is None or not self.status.is_repo:
            self.notify("This workspace is not a git repository yet.", severity="warning", timeout=3)
            return False
        return True

    def action_toggle_stage(self) -> None:
        key = self.selected("#git-files")
        if not key or key not in self.files:
            return
        change, staged = self.files[key]
        if staged:
            self.run("Unstage", g.unstage, self.root, [change.path])
        else:
            self.run("Stage", g.stage, self.root, [change.path])

    def action_discard(self) -> None:
        key = self.selected("#git-files")
        if not key or key not in self.files:
            return
        change, staged = self.files[key]
        if staged:
            self.notify("Unstage the file first, then discard its changes.", timeout=3)
            return
        detail = "This deletes the file. It cannot be undone." if change.untracked else "Your uncommitted edits to this file are lost. This cannot be undone."
        self.confirm(f"Discard changes to {change.path}?", "Discard", detail, lambda: self.run("Discard", g.discard, self.root, [change]))

    def action_open_in_editor(self) -> None:
        key = self.selected("#git-files")
        if not key or key not in self.files:
            self.notify("Select a changed file first.", timeout=3)
            return
        change, _ = self.files[key]
        target = self.root / change.path
        if not target.exists():
            self.notify(f"{change.path} was deleted, so there is nothing to open.", timeout=3)
            return
        self.app.open_in_editor(target, root=self.root)

    def discard_all(self) -> None:
        if not self._require_repo():
            return
        changes = self.status.unstaged
        if not changes:
            self.notify("There are no unstaged changes to discard.", timeout=3)
            return
        self.confirm(f"Discard all changes in {len(changes)} file(s)?", "Discard all",
                     "Unstaged edits are lost and new untracked files are deleted. Staged changes stay. This cannot be undone.",
                     lambda: self.run("Discard all", g.discard, self.root, changes))

    def action_focus_message(self) -> None:
        if self.view != "changes":
            self.query_one("#git-views", TabbedContent).active = "git-v-changes"
        self.query_one("#git-msg", CommitBox).start_typing()

    def _message(self) -> str:
        return self.query_one("#git-msg", TextArea).text.strip()

    def _clear_message(self) -> None:
        self.query_one("#git-msg", TextArea).text = ""

    def action_commit(self, push: bool = False) -> None:
        if not self._require_repo():
            return
        st = self.status
        msg = self._message()
        if st.conflicts:
            self.notify("Resolve the merge conflicts first, then stage the fixed files.", severity="warning", timeout=4)
            return
        if not msg:
            self.notify("Type a commit message first.", severity="warning", timeout=3)
            self.action_focus_message()
            return
        root = self.root

        def after() -> None:
            self._clear_message()
            if push:
                self.run("Push", g.push, root)

        if st.staged:
            self.run("Commit", g.commit, root, msg, then=after)
            return
        if not st.unstaged:
            self.notify("There are no changes to commit.", timeout=3)
            return

        def stage_and_commit() -> g.Result:
            res = g.stage_all(root)
            return res if not res.ok else g.commit(root, msg)

        self.confirm("Nothing is staged. Stage all changes and commit them?", "Stage all and commit",
                     f"{len(st.unstaged)} changed file(s) will be included.",
                     lambda: self.run("Commit", stage_and_commit, then=after), danger=False)

    def amend(self) -> None:
        if not self._require_repo():
            return
        msg = self._message()
        root = self.root
        detail = ("Replaces the last commit with the staged changes and the new message." if msg
                  else "Adds the staged changes to the last commit and keeps its message.")
        if self.status and self.status.upstream and not self.status.ahead:
            detail += " The last commit is already pushed, so you would need to force push afterwards."
        self.confirm("Amend the last commit?", "Amend", detail, lambda: self.run("Amend", g.commit, root, msg, True, then=self._clear_message))

    def action_fetch(self) -> None:
        if self._require_repo():
            self.run("Fetch", g.fetch, self.root)

    def action_pull(self) -> None:
        if self._require_repo():
            self.run("Pull", g.pull, self.root)

    def action_push(self) -> None:
        if not self._require_repo():
            return
        st = self.status
        if not st.upstream and not g.remotes(self.root):
            self.notify("This repository has no remote yet. Use Remotes > Add remote.", severity="warning", timeout=5)
            return
        if not st.upstream:
            self.confirm(f"Publish {st.branch}?", "Publish", f"Pushes {st.branch} to {g.first_remote(self.root)} and sets it as the upstream.",
                         lambda: self.run("Publish", g.push, self.root), danger=False)
            return
        self.run("Push", g.push, self.root)

    def action_sync(self) -> None:
        if self._require_repo():
            self.run("Sync", g.sync, self.root)

    def force_push(self) -> None:
        if self._require_repo():
            self.confirm("Force push?", "Force push",
                         "Overwrites the remote branch with yours (uses --force-with-lease, so it refuses if someone else pushed in the meantime).",
                         lambda: self.run("Force push", g.push, self.root, True))

    def undo_last_commit(self) -> None:
        if self._require_repo():
            self.confirm("Undo the last commit?", "Undo commit",
                         "The commit is removed and its changes go back to staged. Nothing in your files changes.",
                         lambda: self.run("Undo last commit", g.undo_last_commit, self.root), danger=False)

    def _branch_names(self, include_remote: bool = True, exclude_current: bool = False) -> list[tuple[str, str]]:
        out = []
        for b in g.branches(self.root):
            if b.remote and not include_remote:
                continue
            if exclude_current and b.current:
                continue
            label = f"{'* ' if b.current else ''}{b.name}{'  (remote)' if b.remote else ''}  {b.date}"
            out.append((label, b.name))
        return out

    def action_switch_branch(self) -> None:
        if not self._require_repo():
            return
        items = self._branch_names(exclude_current=True)
        if not items:
            self.notify("There are no other branches.", timeout=3)
            return

        def done(name: str | None) -> None:
            if name:
                branch = next((b for b in g.branches(self.root) if b.name == name), name)
                self.run(f"Switch to {name}", g.checkout, self.root, branch)

        self.app.push_screen(PickDialog("Switch to branch", items), done)

    def switch_selected_branch(self) -> None:
        key = self.selected("#git-branches")
        if not key or key not in self.branch_items:
            return
        b = self.branch_items[key]
        if b.current:
            self.notify(f"Already on {b.name}.", timeout=2)
            return
        self.run(f"Switch to {b.name}", g.checkout, self.root, b)

    def action_new_branch(self, start: str = "") -> None:
        if not self._require_repo():
            return
        root = self.root

        def create(name: str) -> None:
            if not g.valid_ref_name(root, name):
                self.notify(f"'{name}' is not a valid branch name.", severity="error", timeout=4)
                return
            self.run(f"Create branch {name}", g.create_branch, root, name, start)

        where = f" from {start}" if start else f" from {self.status.branch if self.status else 'HEAD'}"
        self.ask(f"New branch{where}", create, placeholder="feature/my-change", hint="Hivemind switches to the new branch after creating it.", ok="Create (Enter)")

    def new_branch_from(self) -> None:
        if not self._require_repo():
            return
        items = self._branch_names()

        def done(name: str | None) -> None:
            if name:
                self.action_new_branch(start=name)

        self.app.push_screen(PickDialog("Create the new branch from", items), done)

    def rename_branch(self, old: str = "") -> None:
        if not self._require_repo():
            return
        old = old or (self.status.branch if self.status else "")
        if not old or (self.status and self.status.detached):
            return

        def go(new: str) -> None:
            if not g.valid_ref_name(self.root, new):
                self.notify(f"'{new}' is not a valid branch name.", severity="error", timeout=4)
                return
            self.run(f"Rename {old}", g.rename_branch, self.root, old, new)

        self.ask(f"Rename branch {old}", go, initial=old, ok="Rename (Enter)")

    def delete_branch(self, branch: g.Branch | None = None) -> None:
        if not self._require_repo():
            return
        if branch is None:
            items = [(lbl, n) for lbl, n in self._branch_names(exclude_current=True)]

            def picked(name: str | None) -> None:
                b = next((x for x in g.branches(self.root) if x.name == name), None)
                if b:
                    self.delete_branch(b)

            self.app.push_screen(PickDialog("Delete which branch?", items), picked)
            return
        if branch.current:
            self.notify("You can't delete the branch you are on. Switch first.", severity="warning", timeout=4)
            return
        if branch.remote:
            self.confirm(f"Delete the remote branch {branch.name}?", "Delete on remote",
                         "This removes the branch from the remote for everyone.", lambda: self.run(f"Delete {branch.name}", g.delete_branch, self.root, branch))
            return
        root = self.root

        def go() -> None:
            def try_delete() -> g.Result:
                res = g.delete_branch(root, branch)
                if not res.ok and "not fully merged" in res.output:
                    res.output = "The branch has commits that are not merged. Use Force delete from the branch menu to delete it anyway.\n" + res.output
                return res

            self.run(f"Delete {branch.name}", try_delete)

        self.confirm(f"Delete branch {branch.name}?", "Delete", "Only deletes it if it is fully merged.", go)

    def force_delete_branch(self) -> None:
        key = self.selected("#git-branches")
        b = self.branch_items.get(key or "")
        if not b or b.remote or b.current:
            self.notify("Select a local branch you are not on.", timeout=3)
            return
        self.confirm(f"Force delete {b.name}?", "Force delete", "Its unmerged commits will be lost unless another branch has them.",
                     lambda: self.run(f"Delete {b.name}", g.delete_branch, self.root, b, True))

    def merge_into_current(self, name: str = "") -> None:
        if not self._require_repo():
            return
        current = self.status.branch
        if name:
            self.confirm(f"Merge {name} into {current}?", "Merge", "Conflicts, if any, show up under Merge conflicts in Changes.",
                         lambda: self.run(f"Merge {name}", g.merge, self.root, name), danger=False)
            return

        def done(choice: str | None) -> None:
            if choice:
                self.merge_into_current(choice)

        self.app.push_screen(PickDialog(f"Merge which branch into {current}?", self._branch_names(exclude_current=True)), done)

    def rebase_onto(self, name: str = "") -> None:
        if not self._require_repo():
            return
        current = self.status.branch
        if name:
            self.confirm(f"Rebase {current} onto {name}?", "Rebase", "Rewrites the commits on your branch. Don't rebase commits others already pulled.",
                         lambda: self.run(f"Rebase onto {name}", g.rebase, self.root, name))
            return

        def done(choice: str | None) -> None:
            if choice:
                self.rebase_onto(choice)

        self.app.push_screen(PickDialog(f"Rebase {current} onto", self._branch_names(exclude_current=True)), done)

    def commit_menu(self, at: tuple[int, int] | None = None) -> None:
        key = self.selected("#git-log")
        c = self.commits.get(key or "")
        if not c:
            return
        items = [
            ("Copy commit hash", "copy"),
            ("Create branch here...", "branch"),
            ("Create tag here...", "tag"),
            ("Checkout this commit (detached)", "checkout"),
            ("Cherry-pick onto current branch", "pick"),
            ("Revert this commit", "revert"),
            ("Reset current branch here (keep changes)", "reset-mixed"),
            ("Reset current branch here (discard changes)", "reset-hard"),
        ]
        root = self.root

        def done(choice: str) -> None:
            if choice == "copy":
                self.copy(c.sha)
            elif choice == "branch":
                self.action_new_branch(start=c.sha)
            elif choice == "tag":
                self.new_tag(c.sha)
            elif choice == "checkout":
                self.confirm(f"Checkout {c.sha}?", "Checkout", "You will be on a detached HEAD. Create a branch to keep new work.",
                             lambda: self.run(f"Checkout {c.sha}", g.checkout_commit, root, c.sha), danger=False)
            elif choice == "pick":
                self.run(f"Cherry-pick {c.sha}", g.cherry_pick, root, c.sha)
            elif choice == "revert":
                self.confirm(f"Revert {c.sha}?", "Revert", "Creates a new commit that undoes it.", lambda: self.run(f"Revert {c.sha}", g.revert, root, c.sha), danger=False)
            elif choice == "reset-mixed":
                self.confirm(f"Reset to {c.sha}?", "Reset", "Later commits are removed from the branch; their changes stay in your files, unstaged.",
                             lambda: self.run(f"Reset to {c.sha}", g.reset_to, root, c.sha, "mixed"))
            elif choice == "reset-hard":
                self.confirm(f"Hard reset to {c.sha}?", "Hard reset", "Later commits and all uncommitted changes are lost. This cannot be undone.",
                             lambda: self.run(f"Hard reset to {c.sha}", g.reset_to, root, c.sha, "hard"))

        self.menu(items, "git-commit-menu", done, at)

    def copy(self, text: str) -> None:
        from hivemind.clipboard import set_clipboard

        if not set_clipboard(text):
            self.app.copy_to_clipboard(text)
        self.notify(f"Copied {text}", timeout=2)

    def new_tag(self, sha: str = "") -> None:
        if not self._require_repo():
            return

        def go(name: str) -> None:
            if name.startswith("-") or any(ch.isspace() for ch in name):
                self.notify(f"'{name}' is not a valid tag name.", severity="error", timeout=4)
                return
            self.run(f"Tag {name}", g.create_tag, self.root, name, sha)

        self.ask(f"New tag at {sha or 'HEAD'}", go, placeholder="v1.0.0", ok="Create (Enter)")

    def add_remote(self) -> None:
        if not self._require_repo():
            return

        def got_url(url: str) -> None:
            if url.startswith("-"):
                self.notify("That is not a valid URL.", severity="error", timeout=4)
                return
            default = "origin" if "origin" not in [n for n, _ in g.remotes(self.root)] else ""

            def got_name(name: str) -> None:
                if name.startswith("-") or any(ch.isspace() for ch in name):
                    self.notify(f"'{name}' is not a valid remote name.", severity="error", timeout=4)
                    return
                self.run(f"Add remote {name}", g.add_remote, self.root, name, url)

            self.ask("Remote name", got_name, initial=default, placeholder="origin")

        self.ask("Remote URL", got_url, placeholder="https://github.com/you/repo.git")

    def remote_menu_for(self, key: str) -> None:
        kind, _, name = (key or "").partition(":")
        if kind == "R":
            self.confirm(f"Remove remote {name}?", "Remove", "Only removes it from this repository's settings.",
                         lambda: self.run(f"Remove remote {name}", g.remove_remote, self.root, name))
        elif kind == "G":
            self.confirm(f"Delete tag {name}?", "Delete", "Deletes the local tag only.", lambda: self.run(f"Delete tag {name}", g.delete_tag, self.root, name))

    def stash_push(self, staged_only: bool = False) -> None:
        if not self._require_repo():
            return
        if not self.status.changes:
            self.notify("There are no changes to stash.", timeout=3)
            return

        def go(message: str) -> None:
            self.run("Stash", g.stash_push, self.root, "" if message == "-" else message, True, staged_only)

        self.ask("Stash message (optional, type - for none)", go, initial="-", ok="Stash (Enter)")

    def stash_menu_for(self, key: str, at: tuple[int, int] | None = None) -> None:
        s = self.stash_items.get(key or "")
        if not s:
            return
        items = [("Apply (keep the stash)", "apply"), ("Pop (apply and delete)", "pop"), ("Drop (delete)", "drop")]

        def done(choice: str) -> None:
            self.stash_action(choice, s)

        self.menu(items, "git-st-apply", done, at)

    def stash_action(self, choice: str, s: g.Stash | None = None) -> None:
        if s is None:
            s = self.stash_items.get(self.selected("#git-stashes") or "")
        if s is None:
            stashes = g.stashes(self.root)
            if not stashes:
                self.notify("There are no stashes.", timeout=3)
                return
            s = stashes[0]
        if choice == "apply":
            self.run(f"Apply {s.ref}", g.stash_apply, self.root, s.ref)
        elif choice == "pop":
            self.run(f"Pop {s.ref}", g.stash_apply, self.root, s.ref, True)
        elif choice == "drop":
            self.confirm(f"Drop {s.ref}?", "Drop", f"Deletes the stash '{s.subject}'. This cannot be undone.",
                         lambda: self.run(f"Drop {s.ref}", g.stash_drop, self.root, s.ref))

    def action_show_output(self) -> None:
        body = "\n".join(self.output_log[-80:]) or "No git commands have run yet."
        self.app.push_screen(TextViewer("Git output", body, markdown=False))

    def init_repo(self) -> None:
        self.confirm(f"Make {self.root} a git repository?", "Initialize", "Runs git init. Nothing is committed.",
                     lambda: self.run("git init", g.init, self.root), danger=False)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        bid = event.button.id or ""
        if not bid.startswith("git-"):
            return
        event.stop()
        root = self.root
        simple = {
            "git-fetch": self.action_fetch, "git-pull": self.action_pull, "git-push": self.action_push, "git-sync": self.action_sync,
            "git-output": self.action_show_output, "git-refresh": self.action_reload, "git-commit": self.action_commit,
            "git-commit-push": lambda: self.action_commit(push=True), "git-amend": self.amend,
            "git-toggle": self.action_toggle_stage, "git-discard": self.action_discard, "git-open": self.action_open_in_editor,
            "git-stage-all": lambda: self.run("Stage all", g.stage_all, root),
            "git-unstage-all": lambda: self.run("Unstage all", g.unstage_all, root),
            "git-commit-menu": self.commit_menu, "git-br-switch": self.switch_selected_branch,
            "git-br-new": self.action_new_branch, "git-st-push": self.stash_push,
            "git-st-apply": lambda: self.stash_action("apply"), "git-st-pop": lambda: self.stash_action("pop"),
            "git-st-drop": lambda: self.stash_action("drop"), "git-rm-add": self.add_remote,
            "git-tag-new": self.new_tag, "git-tag-push": lambda: self.run("Push tags", g.push_tags, root),
            "git-init": self.init_repo,
        }
        if bid in simple:
            simple[bid]()
        elif bid == "git-copy-hash":
            c = self.commits.get(self.selected("#git-log") or "")
            if c:
                self.copy(c.sha)
        elif bid == "git-log-all":
            self.log_all = not self.log_all
            self.reload()
        elif bid == "git-br-merge":
            b = self.branch_items.get(self.selected("#git-branches") or "")
            self.merge_into_current(b.name if b and not b.current else "")
        elif bid == "git-rm-delete":
            key = self.selected("#git-remotes")
            if key:
                self.remote_menu_for(key)
        elif bid == "git-op-abort":
            op = self.status.operation if self.status else ""
            self.confirm(f"Abort the {op}?", "Abort", "Goes back to how things were before it started.", lambda: self.run(f"Abort {op}", g.abort, root, op))
        elif bid == "git-op-continue":
            op = self.status.operation if self.status else ""
            self.run(f"Continue {op}", g.continue_op, root, op)
        elif bid == "git-branch-menu":
            self.menu([
                ("Switch branch... (b)", "switch"), ("New branch... (Shift+B)", "new"), ("New branch from...", "new-from"),
                ("Rename current branch...", "rename"), ("Delete branch...", "delete"), ("Merge branch into current...", "merge"),
                ("Rebase current onto...", "rebase"), ("Publish current branch", "publish"),
            ], bid, self._branch_menu)
        elif bid == "git-br-menu":
            b = self.branch_items.get(self.selected("#git-branches") or "")
            self.menu([
                ("Rebase current onto this branch", "rebase-sel"), ("Rename this branch...", "rename-sel"),
                ("Delete this branch", "delete-sel"), ("Force delete this branch", "force-delete"),
                ("New branch from this branch...", "new-sel"),
            ], bid, lambda k: self._branch_sel_menu(k, b))
        elif bid == "git-stash-menu":
            self.menu([
                ("Stash all changes...", "push"), ("Stash staged changes only...", "push-staged"),
                ("Apply latest stash", "apply"), ("Pop latest stash", "pop"), ("Show stashes", "show"),
            ], bid, self._stash_menu)
        elif bid == "git-more":
            self.menu([
                ("Pull (rebase)", "pull-rebase"), ("Fetch (keep deleted remote branches)", "fetch-noprune"),
                ("Push (force with lease)...", "force-push"), ("Undo last commit", "undo"),
                ("Discard all changes...", "discard-all"), ("Stage all", "stage-all"), ("Unstage all", "unstage-all"),
                ("Add remote...", "add-remote"), ("New tag at HEAD...", "tag"), ("Push tags", "push-tags"),
                ("Copy branch name", "copy-branch"),
            ], bid, self._more_menu)

    def _branch_menu(self, key: str) -> None:
        actions = {
            "switch": self.action_switch_branch, "new": self.action_new_branch, "new-from": self.new_branch_from,
            "rename": self.rename_branch, "delete": self.delete_branch, "merge": self.merge_into_current,
            "rebase": self.rebase_onto, "publish": self.action_push,
        }
        if key in actions:
            actions[key]()

    def _branch_sel_menu(self, key: str, b: g.Branch | None) -> None:
        if b is None:
            self.notify("Select a branch in the list first.", timeout=3)
            return
        if key == "rebase-sel":
            self.rebase_onto(b.name)
        elif key == "rename-sel":
            if b.remote:
                self.notify("Remote branches can't be renamed from here.", timeout=3)
            else:
                self.rename_branch(b.name)
        elif key == "delete-sel":
            self.delete_branch(b)
        elif key == "force-delete":
            self.force_delete_branch()
        elif key == "new-sel":
            self.action_new_branch(start=b.name)

    def _stash_menu(self, key: str) -> None:
        if key == "push":
            self.stash_push()
        elif key == "push-staged":
            self.stash_push(staged_only=True)
        elif key in ("apply", "pop"):
            stashes = g.stashes(self.root)
            if not stashes:
                self.notify("There are no stashes.", timeout=3)
                return
            self.stash_action(key, stashes[0])
        elif key == "show":
            self.query_one("#git-views", TabbedContent).active = "git-v-stashes"

    def _more_menu(self, key: str) -> None:
        root = self.root
        if key == "pull-rebase":
            self.run("Pull (rebase)", g.pull, root, True)
        elif key == "fetch-noprune":
            self.run("Fetch", g.fetch, root, False)
        elif key == "force-push":
            self.force_push()
        elif key == "undo":
            self.undo_last_commit()
        elif key == "discard-all":
            self.discard_all()
        elif key == "stage-all":
            self.run("Stage all", g.stage_all, root)
        elif key == "unstage-all":
            self.run("Unstage all", g.unstage_all, root)
        elif key == "add-remote":
            self.add_remote()
        elif key == "tag":
            self.new_tag()
        elif key == "push-tags":
            self.run("Push tags", g.push_tags, root)
        elif key == "copy-branch" and self.status:
            self.copy(self.status.branch)
