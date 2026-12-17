"""Modal dialogs: text prompt, yes/no confirm, and the key help panel."""

from __future__ import annotations

from typing import TYPE_CHECKING

from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Input, Label, OptionList, Static
from textual.widgets.option_list import Option


class PromptScreen(ModalScreen[str | None]):
    """Ask for one line of text. Dismisses with the string, or None on cancel."""

    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    CSS = """
    PromptScreen {
        align: center middle;
    }
    #prompt-box {
        width: 60;
        max-width: 90%;
        height: auto;
        border: thick $accent;
        background: $surface;
        padding: 1 2;
    }
    #prompt-title {
        width: 100%;
        text-style: bold;
    }
    #prompt-hint {
        width: 100%;
        color: $text-muted;
        height: auto;
    }
    #prompt-input {
        margin-top: 1;
        width: 100%;
    }
    #prompt-buttons {
        height: auto;
        align-horizontal: right;
        margin-top: 1;
    }
    #prompt-buttons Button {
        margin-left: 2;
        min-width: 10;
    }
    """

    def __init__(self, title: str, value: str = "", hint: str = "") -> None:
        super().__init__()
        self.title_text = title
        self.value = value
        self.hint = hint

    def compose(self) -> ComposeResult:
        with Vertical(id="prompt-box"):
            yield Label(self.title_text, id="prompt-title")
            if self.hint:
                yield Static(self.hint, id="prompt-hint")
            yield Input(value=self.value, id="prompt-input")
            with Horizontal(id="prompt-buttons"):
                yield Button("Cancel", id="cancel")
                yield Button("OK", id="ok", variant="primary")

    def on_mount(self) -> None:
        field = self.query_one(Input)
        field.focus()
        field.cursor_position = len(self.value)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        self.dismiss(event.value)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "ok":
            self.dismiss(self.query_one(Input).value)
        else:
            self.dismiss(None)

    def action_cancel(self) -> None:
        self.dismiss(None)


class ConfirmScreen(ModalScreen[bool]):
    """Yes/no question. Dismisses with True or False."""

    BINDINGS = [
        Binding("escape", "no", "Cancel"),
        Binding("y", "yes", "Yes", show=False),
        Binding("n", "no", "No", show=False),
    ]

    CSS = """
    ConfirmScreen {
        align: center middle;
    }
    #confirm-box {
        width: 62;
        max-width: 90%;
        height: auto;
        border: thick $warning;
        background: $surface;
        padding: 1 2;
    }
    #confirm-text {
        width: 100%;
        height: auto;
    }
    #confirm-buttons {
        height: auto;
        align-horizontal: right;
        margin-top: 1;
    }
    #confirm-buttons Button {
        margin-left: 2;
        min-width: 10;
    }
    """

    def __init__(self, question: str, danger: bool = False) -> None:
        super().__init__()
        self.question = question
        self.danger = danger

    def compose(self) -> ComposeResult:
        with Vertical(id="confirm-box"):
            yield Static(self.question, id="confirm-text")
            with Horizontal(id="confirm-buttons"):
                yield Button("No", id="no")
                yield Button("Yes", id="yes", variant="error" if self.danger else "primary")

    def on_mount(self) -> None:
        self.query_one("#no", Button).focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.dismiss(event.button.id == "yes")

    def action_yes(self) -> None:
        self.dismiss(True)

    def action_no(self) -> None:
        self.dismiss(False)


class HelpScreen(ModalScreen[None]):
    """Cheat sheet of every key."""

    BINDINGS = [
        Binding("escape", "close", "Close"),
        Binding("f1", "close", "Close", show=False),
        Binding("?", "close", "Close", show=False),
    ]

    CSS = """
    HelpScreen {
        align: center middle;
    }
    #help-box {
        width: 74;
        max-width: 95%;
        height: auto;
        max-height: 90%;
        border: thick $accent;
        background: $surface;
        padding: 1 2;
        overflow-y: auto;
    }
    """

    TABLE = (
        ("up / down   k / j", "move the cursor"),
        ("enter / right / l", "open folder, or open file with the default app"),
        ("backspace / left / h", "go to the parent folder"),
        ("home / end", "jump to first / last row"),
        ("pageup / pagedown", "jump a screenful"),
        ("double-click", "open the row"),
        ("space  ctrl+click", "toggle the cursor row in the selection"),
        ("ctrl+a  esc", "select all / clear the selection"),
        (".  ctrl+h", "show or hide dotfiles"),
        ("ctrl+c", "copy the selection (or the cursor row) to the clipboard"),
        ("ctrl+x", "cut the selection"),
        ("ctrl+v", "paste into this folder (timer + Esc to stop)"),
        ("clash dialog", "k keep both · r replace · s skip · Esc cancel the job"),
        ("ctrl+shift+n", "new folder"),
        ("f2", "rename"),
        ("delete", "move to the trash (asks first)"),
        ("shift+delete", "delete for good, skipping the trash"),
        ("ctrl+z", "undo the last trash / paste / rename / new folder"),
        ("alt+t", "open the trash in a new tab"),
        ("alt+d", "devices: open a USB stick or phone in a new tab"),
        ("ctrl+e", "eject the device this tab is on"),
        ("f3", "preview pane"),
        ("f4", "next theme (carl, carl-clear, gruvbox, …)"),
        ("ctrl+t  ctrl+w", "open a new tab / close this tab"),
        ("ctrl+pgdn  ctrl+pgup", "next / previous tab"),
        ("alt+1 … alt+9", "jump straight to a tab"),
        ("ctrl+f  /", "filter this folder by name"),
        ("ctrl+s", "cycle sort: name, size, modified"),
        ("f5  r", "refresh"),
        ("f1  ?", "this help"),
        ("ctrl+q", "quit"),
    )

    def compose(self) -> ComposeResult:
        with Vertical(id="help-box"):
            yield Static(Text("Keys", style="bold"))
            for keys, what in self.TABLE:
                yield Static(f"  {keys:<24} {what}")

    def action_close(self) -> None:
        self.dismiss(None)


class DevicesScreen(ModalScreen[tuple[str, "Device"] | None]):
    """Pick a device: Enter opens it in a new tab, `e` ejects it."""

    BINDINGS = [
        Binding("escape", "cancel", "Close"),
        Binding("e", "eject", "Eject"),
        Binding("r", "reload_devices", "Rescan", show=False),
    ]

    CSS = """
    DevicesScreen {
        align: center middle;
    }
    #devices-box {
        width: 78;
        max-width: 95%;
        height: auto;
        max-height: 80%;
        border: thick $accent;
        background: $surface;
        padding: 1 2;
    }
    #devices-title {
        width: 100%;
        text-style: bold;
    }
    #devices-hint {
        width: 100%;
        color: $text-muted;
        height: auto;
    }
    #devices-list {
        height: auto;
        max-height: 20;
        margin-top: 1;
        background: $surface;
    }
    """

    def __init__(self, loader) -> None:
        super().__init__()
        self.loader = loader
        self.devices: list = []

    def compose(self) -> ComposeResult:
        with Vertical(id="devices-box"):
            yield Static("Devices", id="devices-title")
            yield Static("Enter opens it in a new tab · e ejects · r rescans · Esc closes",
                         id="devices-hint")
            yield OptionList(id="devices-list")

    def on_mount(self) -> None:
        self.devices = self.loader()
        self.fill()
        self.query_one(OptionList).focus()

    def fill(self) -> None:
        listing = self.query_one(OptionList)
        listing.clear_options()
        if not self.devices:
            listing.add_option(Option(" no devices mounted right now", id="none", disabled=True))
            return
        for index, device in enumerate(self.devices):
            where = str(device.path) if device.path else "not mounted — Enter mounts it"
            listing.add_option(Option(f" {device.label}   {where}", id=str(index)))

    def action_reload_devices(self) -> None:
        self.devices = self.loader()
        self.fill()

    def _highlighted(self):
        option = self.query_one(OptionList).highlighted_option
        if option is None or option.id is None or option.id == "none":
            return None
        return self.devices[int(option.id)]

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        device = self._highlighted()
        if device is not None:
            self.dismiss(("open", device))

    def action_eject(self) -> None:
        device = self._highlighted()
        if device is not None:
            self.dismiss(("eject", device))

    def action_cancel(self) -> None:
        self.dismiss(None)


if TYPE_CHECKING:  # pragma: no cover
    from .devices import Device


class ConflictScreen(ModalScreen[str]):
    """A name already exists in the target folder. Returns keep/replace/skip/cancel.

    `keep-all`, `replace-all` and `skip-all` are returned when you ask for the answer to
    apply to everything left in the job.
    """

    BINDINGS = [
        Binding("k", "keep", "Keep both", show=False),
        Binding("r", "replace", "Replace", show=False),
        Binding("s", "skip", "Skip", show=False),
        Binding("escape", "cancel", "Cancel job"),
    ]

    CSS = """
    ConflictScreen {
        align: center middle;
    }
    #conflict-box {
        width: 76;
        max-width: 95%;
        height: auto;
        border: thick $warning;
        background: $surface;
        padding: 1 2;
    }
    #conflict-title {
        width: 100%;
        text-style: bold;
    }
    #conflict-what {
        width: 100%;
        color: $text-muted;
        height: auto;
    }
    #conflict-buttons {
        height: auto;
        align-horizontal: right;
        margin-top: 1;
    }
    #conflict-buttons Button {
        margin-left: 1;
        min-width: 12;
    }
    """

    def __init__(self, name: str, existing_hint: str = "", incoming_hint: str = "") -> None:
        super().__init__()
        self.file_name = name
        self.existing_hint = existing_hint
        self.incoming_hint = incoming_hint

    def compose(self) -> ComposeResult:
        with Vertical(id="conflict-box"):
            yield Static(f"{self.file_name} already exists here", id="conflict-title")
            yield Static(
                f"existing: {self.existing_hint}\nthis copy: {self.incoming_hint}",
                id="conflict-what", markup=False,
            )
            with Horizontal(id="conflict-buttons"):
                yield Button("Keep both", id="keep")
                yield Button("Replace", id="replace")
                yield Button("Skip", id="skip")
                yield Button("Cancel job", id="cancel")

    def on_mount(self) -> None:
        self.query_one("#keep", Button).focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.dismiss(event.button.id or "skip")

    def action_keep(self) -> None:
        self.dismiss("keep")

    def action_replace(self) -> None:
        self.dismiss("replace")

    def action_skip(self) -> None:
        self.dismiss("skip")

    def action_cancel(self) -> None:
        self.dismiss("cancel")
