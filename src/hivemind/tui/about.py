from __future__ import annotations

from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Static

from hivemind import __version__
from hivemind.tui.logo import TAGLINE, logo_text


class BigLogo(Static):
    def render(self) -> Text:
        app = self.app
        return logo_text(self.size.width, self.size.height, plain=getattr(app, "plain", False), theme=str(getattr(app, "theme", "")))


SPLASH_SECONDS = 1.8


class SplashScreen(ModalScreen[None]):
    DEFAULT_CSS = """
    SplashScreen { align: center middle; background: $background; }
    SplashScreen > Vertical { width: 100%; height: 100%; align: center middle; }
    SplashScreen BigLogo { width: 100%; height: 1fr; max-height: 32; content-align: center middle; }
    SplashScreen #splash-text { width: 100%; height: auto; text-align: center; margin-top: 1; }
    """

    def compose(self) -> ComposeResult:
        with Vertical():
            yield BigLogo()
            yield Static(Text.assemble(("Hivemind", "bold"), f"  {__version__}\n", (TAGLINE, "dim"), "\n\n",
                                       ("Press any key or click to continue.", "dim")), id="splash-text")

    def on_mount(self) -> None:
        self.set_timer(SPLASH_SECONDS, self.finish)

    def finish(self) -> None:
        if self.is_current:
            self.dismiss(None)

    def on_key(self, event) -> None:
        event.stop()
        event.prevent_default()
        self.finish()

    def on_click(self, event) -> None:
        event.stop()
        self.finish()


class AboutScreen(ModalScreen[None]):
    DEFAULT_CSS = """
    AboutScreen { align: center middle; background: $background 70%; }
    AboutScreen > Vertical { width: 76; max-width: 96%; height: auto; max-height: 96%; border: thick $accent; background: $surface; padding: 1 2; }
    AboutScreen BigLogo { width: 100%; height: 24; max-height: 70vh; content-align: center middle; }
    AboutScreen #about-text { height: auto; margin-top: 1; text-align: center; }
    AboutScreen #about-buttons { height: auto; align-horizontal: center; margin-top: 1; }
    """
    BINDINGS = [Binding("escape", "close", "Close"), Binding("enter", "close", "Close", show=False)]

    def compose(self) -> ComposeResult:
        with Vertical():
            yield BigLogo()
            yield Static(Text.assemble(("Hivemind", "bold"), f"  {__version__}\n", (TAGLINE, "dim"), "\n\n",
                                       ("Press ? for help, Ctrl+P for every command.", "dim")), id="about-text")
            with Horizontal(id="about-buttons"):
                yield Button("Close (Esc)", id="about-close", variant="primary")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.dismiss(None)

    def action_close(self) -> None:
        self.dismiss(None)
