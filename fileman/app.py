"""A GUI-style file manager for the terminal, built with Textual."""

from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from rich.text import Text
from textual import events
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.widgets import Footer, Static

from .commands import CommandMixin
from .devices import (
    Device,
    DeviceWatcher,
    gvfs_mounts,
    mount_device,
    mtp_volume_names,
    removable_devices,
    unmount_any,
)
from .dialogs import DevicesScreen
from .fsops import Entry, human_size, list_dir, open_with_default
from .preview import preview as preview_text
from .themes import THEME_ORDER, palette_for, register as register_themes
from .views import FileView

SORT_LABEL = {"name": "name", "size": "size", "mtime": "modified"}

# Files opened in nvim instead of the desktop's default application.
NVIM_SUFFIXES = {".md", ".markdown", ".mdown", ".mkd", ".mdx", ".rst", ".org"}


@dataclass
class Tab:
    """Everything a tab remembers: where it is and what you were doing there."""

    path: Path
    label: str = ""
    filter_text: str = ""
    sort: str = "name"
    selection: set[Path] = field(default_factory=set)
    cursor_name: str = ""


def _tab_bindings() -> list[Binding]:
    return [
        Binding(f"alt+{n}", f"goto_tab({n - 1})", f"Tab {n}", show=False)
        for n in range(1, 10)
    ]


class FileMan(CommandMixin, App):
    """Two-zone layout: path bar, file list, status line, key footer."""

    TITLE = "fman"
    ENABLE_COMMAND_PALETTE = False

    CSS = """
    Screen {
        background: $surface;
    }
    #tabs {
        height: 1;
        background: $panel;
        color: $text-muted;
        padding: 0 1;
        text-wrap: nowrap;
        text-overflow: ellipsis;
    }
    #pathbar {
        height: 1;
        background: $boost;
        color: $primary;
        text-style: bold;
        padding: 0 1;
        text-wrap: nowrap;
        text-overflow: ellipsis;
    }
    #body {
        height: 1fr;
    }
    #files {
        height: 1fr;
        width: 1fr;
        background: $surface;
        padding: 0 1;
    }
    #preview {
        width: 44;
        height: 1fr;
        display: none;
        background: $surface;
        border-left: solid $boost;
        padding: 0 1;
        text-wrap: nowrap;
        text-overflow: ellipsis;
    }
    #body.with-preview #preview {
        display: block;
    }
    #status {
        height: 1;
        background: $panel;
        color: $text-muted;
        padding: 0 1;
        text-wrap: nowrap;
        text-overflow: ellipsis;
    }
    /* the transparent theme draws on the user's own background, where the sand chrome is
       near-white: Textual tags the app with -theme-<name>, so the bars can go transparent
       and their text charcoal only for carl-clear */
    App.-theme-carl-clear #tabs,
    App.-theme-carl-clear #pathbar,
    App.-theme-carl-clear #status {
        background: transparent;
        color: #3a3a3a;
    }
    """

    BINDINGS = [
        Binding("j", "cursor_down", "Down", show=False),
        Binding("k", "cursor_up", "Up", show=False),
        Binding("right,l", "open", "Open", show=False),
        Binding("v", "view_markdown", "Open (nvim)", show=False),
        Binding("left,backspace,h", "parent", "Up one level", show=False),
        Binding("home", "goto_top", "Top", show=False),
        Binding("end", "goto_bottom", "Bottom", show=False),
        Binding("pageup", "page_up", "Page up", show=False),
        Binding("pagedown", "page_down", "Page down", show=False),
        Binding("space", "toggle_select", "Select", show=False),
        Binding("ctrl+a", "select_all", "All", show=False),
        Binding("escape", "clear_selection", "Unselect", show=False),
        Binding(".", "toggle_hidden", "Hidden", show=False),
        Binding("ctrl+h", "toggle_hidden", "Hidden", show=False),
        Binding("ctrl+c", "copy", "Copy"),
        Binding("ctrl+x", "cut", "Cut"),
        Binding("ctrl+v", "paste", "Paste"),
        Binding("ctrl+shift+n", "new_folder", "New folder", show=False),
        Binding("f2", "rename", "Rename", show=False),
        Binding("f3", "toggle_preview", "Preview"),
        Binding("f4", "cycle_theme", "Theme"),
        Binding("delete", "delete", "Delete", show=False),
        Binding("shift+delete", "delete_permanent", "Delete for good", show=False),
        Binding("ctrl+z", "undo", "Undo"),
        Binding("alt+t", "open_trash", "Trash", show=False),
        Binding("alt+d", "devices", "Devices", show=False),
        Binding("ctrl+e", "eject", "Eject", show=False),
        Binding("ctrl+f", "filter", "Filter", show=False),
        Binding("slash", "filter", "Filter", show=False),
        Binding("ctrl+s", "cycle_sort", "Sort", show=False),
        Binding("f5", "refresh", "Refresh", show=False),
        Binding("r", "refresh", "Refresh", show=False),
        Binding("f1", "help", "Help"),
        Binding("question_mark", "help", "Help", show=False),
        Binding("ctrl+t", "new_tab", "New tab"),
        Binding("ctrl+w", "close_tab", "Close tab", show=False),
        Binding("ctrl+pageup", "prev_tab", "Prev tab", show=False),
        Binding("ctrl+pagedown", "next_tab", "Next tab", show=False),
        Binding("ctrl+q", "quit", "Quit"),
    ] + _tab_bindings()

    def __init__(self, start: Path | None = None, watch_devices: bool = True,
                 theme: str | None = None) -> None:
        super().__init__()
        self.theme_override = theme
        self.watch_devices = watch_devices
        self.watcher: DeviceWatcher | None = None
        try:
            first = Path(start or Path.cwd()).expanduser().resolve()
        except OSError:
            first = Path.home()
        if not first.is_dir():
            first = first.parent if first.parent.is_dir() else Path.home()
        self.tabs: list[Tab] = [Tab(path=first)]
        self.active = 0
        self.entries: list[Entry] = []
        self.show_hidden = False
        self.clip: list[Path] = []
        self.clip_mode = ""
        self.undo_stack: list[tuple[str, object]] = []
        self.show_preview = False
        self._row_width = 0

    # --------------------------------------------------------------- tab state

    @property
    def tab(self) -> Tab:
        return self.tabs[self.active]

    @property
    def cwd(self) -> Path:
        return self.tab.path

    @cwd.setter
    def cwd(self, value: Path) -> None:
        self.tab.path = value

    @property
    def filter_text(self) -> str:
        return self.tab.filter_text

    @filter_text.setter
    def filter_text(self, value: str) -> None:
        self.tab.filter_text = value

    @property
    def sort(self) -> str:
        return self.tab.sort

    @sort.setter
    def sort(self, value: str) -> None:
        self.tab.sort = value

    @property
    def selection(self) -> set[Path]:
        return self.tab.selection

    @selection.setter
    def selection(self, value: set[Path]) -> None:
        self.tab.selection = value

    # ------------------------------------------------------------------ layout

    def compose(self) -> ComposeResult:
        with Vertical():
            yield Static("", id="tabs")
            yield Static("", id="pathbar")
            with Horizontal(id="body"):
                yield FileView(self.row_for_index, id="files")
                yield Static("", id="preview")
            yield Static("", id="status")
            yield Footer()

    def on_mount(self) -> None:
        register_themes(self)
        self.theme = self.theme_override or load_theme() or "carl"
        self.query_one("#files", FileView).focus()
        self.call_later(self.reload)
        if self.watch_devices:
            self.start_watching()

    # ------------------------------------------------------------------ devices

    def start_watching(self) -> None:
        """Watch for USB sticks and phones, and open each new one in its own tab."""
        if self.watcher is not None:
            return
        self.watcher = DeviceWatcher(
            lambda device: self.call_from_thread(self.device_appeared, device), interval=2.0
        )
        self.watcher.start()

    def device_appeared(self, device: Device) -> None:
        if device.path is None:
            return
        path = Path(device.path)
        if not path.is_dir():
            return
        if any(tab.path == path for tab in self.tabs):
            return
        self.open_tab(path, label=device.name)
        kind = "phone" if device.kind == "phone" else "device"
        self.notify_ok(f"{device.name} plugged in — opened in a new tab ({kind})")

    def gather_devices(self) -> list[Device]:
        found: list[Device] = []
        phone_names = mtp_volume_names()
        for mount in gvfs_mounts():
            name = mount["name"]
            if mount["kind"] == "phone" and phone_names:
                name = phone_names[0]
            found.append(Device(name=name, path=Path(mount["path"]), kind=mount["kind"]))
        for part in removable_devices():
            if part["mount"]:
                found.append(
                    Device(name=f"{part['name']}  {part['size']}", path=Path(part["mount"]),
                           kind="usb", device=part["device"])
                )
            else:
                found.append(
                    Device(name=f"{part['name']}  {part['size']}", path=None, kind="usb",
                           device=part["device"], unmounted=True)
                )
        return found

    def action_devices(self) -> None:
        self.push_screen(DevicesScreen(self.gather_devices), self.after_devices)

    def after_devices(self, result) -> None:
        if not result:
            return
        action, device = result
        if action == "open":
            path = device.path
            if path is None:
                path = mount_device(device.device)
            if path is not None and Path(path).is_dir():
                self.open_tab(Path(path), label=device.name)
                self.notify_ok(f"opened {device.name}")
            else:
                self.notify_error(f"could not mount {device.name}")
            return
        if action == "eject":
            self.eject_device(device)

    def eject_device(self, device: Device) -> None:
        if device.path is None or not unmount_any(Path(device.path)):
            self.notify_error(f"could not eject {device.name}")
            return
        root = str(device.path)
        self.tabs = [tab for tab in self.tabs if not str(tab.path).startswith(root)]
        if not self.tabs:
            self.tabs = [Tab(path=Path.home())]
        self.active = min(self.active, len(self.tabs) - 1)
        self.notify_ok(f"ejected {device.name}")
        if self.watcher is not None:
            self.watcher.forget(Path(root))
        self.call_later(self.reload, "")

    def action_eject(self) -> None:
        """Eject the device the current tab is sitting on."""
        current = str(self.cwd)
        for device in self.gather_devices():
            if device.path is not None and current.startswith(str(device.path)):
                self.eject_device(device)
                return
        self.notify_error("this tab is not on a removable device")

    def on_resize(self, event: events.Resize) -> None:
        if self.is_mounted and hasattr(self, "entries") and self._row_width != self.size.width:
            self.call_later(self.reload)

    # -------------------------------------------------------------- list build

    def visible_entries(self) -> list[Entry]:
        entries = list_dir(self.cwd, self.show_hidden, self.sort)
        needle = self.filter_text.casefold()
        if needle:
            entries = [e for e in entries if needle in e.name.casefold()]
        return entries

    async def reload(self, focus: str | None = None) -> None:
        """Re-read the folder and redraw the list, keeping the cursor sensible."""
        if not self.cwd.is_dir():
            self.cwd = Path.home() if Path.home().is_dir() else Path("/")
            self.notify_error("that folder is gone (device unplugged?) — back to home")
            focus = ""
        if focus is None:
            current = self.current_entry()
            focus = current.name if current else ""
        entries = self.visible_entries()
        self.entries = entries
        view = self._list()
        self._row_width = self.size.width
        found = next((i for i, e in enumerate(entries) if e.name == focus), None) if focus else None
        if found is not None:
            index = found
        elif focus:
            index = min(view.index or 0, max(len(entries) - 1, 0))
        else:
            index = 0
        self.tab.cursor_name = entries[index].name if entries else ""
        view.set_rows(len(entries), index)
        self.sync_selection_view()
        self.update_chrome()
        self.update_preview()

    def row_for_index(self, index: int) -> Text:
        """Build one list row on demand (called by the view for visible rows only)."""
        try:
            entry = self.entries[index]
        except IndexError:
            return Text("")
        return self.row_text(entry)

    def sync_selection_view(self) -> None:
        view = self._list()
        view.set_selected(
            i for i, entry in enumerate(self.entries) if entry.path in self.selection
        )

    def row_text(self, entry: Entry, width: int = 0) -> Text:
        rows = palette_for(self.theme)
        width = width or self.size.width
        name_width = max(14, width - 38)
        name = entry.name + ("/" if entry.is_dir else "")
        if len(name) > name_width:
            name = name[: name_width - 1] + "…"
        marker = "● " if entry.path in self.selection else "  "
        if entry.is_dir:
            glyph = "▸ "
        elif entry.is_link:
            glyph = "⇒ "
        else:
            glyph = "  "
        text = Text(no_wrap=True, overflow="ellipsis", end="")
        text.append(marker, style=rows["marker"])
        text.append(glyph, style=rows["glyph"])
        if entry.is_dir:
            style = rows["dir"]
        elif entry.is_link:
            style = rows["link"]
        elif entry.is_executable:
            style = rows["exec"]
        else:
            style = ""
        text.append(name.ljust(name_width), style=style)
        size_text = "-" if entry.is_dir else human_size(entry.size)
        text.append(" " + size_text.rjust(9), style=rows["size"])
        text.append("  " + entry.mtime_str, style=rows["mtime"])
        return text

    # ------------------------------------------------------------------ chrome

    def render_tabs(self) -> Text:
        text = Text(no_wrap=True, overflow="ellipsis", end="")
        for i, tab in enumerate(self.tabs):
            shown = tab.label or pretty_path(tab.path)
            label = f" {i + 1} {shorten(shown, 26)} "
            text.append(label, style="bold reverse" if i == self.active else "dim")
            text.append(" ")
        text.append("  ^t new tab   ^w close   ^pgup/^pgdn switch", style="dim")
        return text

    def update_chrome(self) -> None:
        self.query_one("#tabs", Static).update(self.render_tabs())
        bar = self.query_one("#pathbar", Static)
        path_text = Text(end="")
        path_text.append(" ", style="")
        path_text.append(pretty_path(self.cwd), style="bold")
        if self.tab.label:
            path_text.append(f"  [{self.tab.label}]", style="bold")
        extra = f"  ·  {len(self.entries)} items"
        if self.selection:
            extra += f"  ·  {len(self.selection)} selected"
        if self.clip:
            extra += f"  ·  clipboard: {len(self.clip)} {'cut' if self.clip_mode == 'cut' else 'copied'}"
        if self.filter_text:
            extra += f"  ·  filter: {self.filter_text}"
        if self.sort != "name":
            extra += f"  ·  sort: {SORT_LABEL[self.sort]}"
        path_text.append(extra, style="")
        bar.update(path_text)
        self.update_status()

    def update_status(self) -> None:
        status = self.query_one("#status", Static)
        entry = self.current_entry()
        text = Text(end="")
        if entry is None:
            text.append(" empty folder" if not self.filter_text else " no match for filter")
        else:
            kind = "folder" if entry.is_dir else ("link" if entry.is_link else "file")
            text.append(f" {entry.name}", style="bold")
            text.append(f"  ·  {kind}")
            if not entry.is_dir:
                text.append(f"  ·  {human_size(entry.size)}")
            text.append(f"  ·  modified {entry.mtime_str}")
            index = (self._list().index or 0) + 1
            text.append(f"   [{index}/{len(self.entries)}]", style="dim")
        status.update(text)

    # ------------------------------------------------------------ cursor utils

    def current_entry(self) -> Entry | None:
        if not self.entries:
            return None
        try:
            index = self._list().index
        except Exception:
            return None
        if index is None or not (0 <= index < len(self.entries)):
            return None
        return self.entries[index]

    def selected_or_current(self) -> list[Path]:
        """Selection when there is one, otherwise just the cursor row (GUI rule)."""
        if self.selection:
            return sorted(self.selection, key=lambda p: p.name.casefold())
        entry = self.current_entry()
        return [entry.path] if entry else []

    def _list(self) -> FileView:
        return self.query_one("#files", FileView)

    def on_file_view_cursor_moved(self, event: FileView.CursorMoved) -> None:
        entry = self.current_entry()
        if entry is not None:
            self.tab.cursor_name = entry.name
        self.update_status()
        self.update_preview()

    def on_file_view_activated(self, event: FileView.Activated) -> None:
        self.action_open()

    def on_file_view_toggled(self, event: FileView.Toggled) -> None:
        self.action_toggle_select()

    def action_toggle_preview(self) -> None:
        self.show_preview = not self.show_preview
        self.query_one("#body").set_class(self.show_preview, "with-preview")
        self.update_preview()
        self.notify_ok("preview on" if self.show_preview else "preview off")

    def update_preview(self) -> None:
        if not self.show_preview:
            return
        pane = self.query_one("#preview", Static)
        entry = self.current_entry()
        if entry is None:
            pane.update(Text("nothing to preview", style="dim"))
            return
        width = 44
        try:
            width = pane.size.width or 44
        except Exception:
            pass
        pane.update(preview_text(entry.path, width))


    def notify_ok(self, message: str) -> None:
        self.notify(message, timeout=3)

    def notify_error(self, message: str) -> None:
        self.notify(message, title="Problem", severity="error", timeout=6)

    # --------------------------------------------------------------- navigation

    def action_cursor_down(self) -> None:
        self._list().action_cursor_down()

    def action_cursor_up(self) -> None:
        self._list().action_cursor_up()

    def action_goto_top(self) -> None:
        self._list().action_goto_top()

    def action_goto_bottom(self) -> None:
        self._list().action_goto_bottom()

    def action_page_up(self) -> None:
        self._list().action_page_up()

    def action_page_down(self) -> None:
        self._list().action_page_down()

    def action_open(self) -> None:
        entry = self.current_entry()
        if entry is None:
            return
        if entry.is_dir:
            self.cwd = entry.path
            self.selection.clear()
            self.filter_text = ""
            self.call_later(self.reload)
            return
        if entry.path.suffix.lower() in NVIM_SUFFIXES:
            self.view_markdown(entry.path)
            return
        if not open_with_default(entry.path):
            self.notify_error(f"no desktop opener for {entry.name}")

    def action_view_markdown(self) -> None:
        entry = self.current_entry()
        if entry is None or entry.is_dir:
            return
        self.view_markdown(entry.path)

    def view_markdown(self, path: Path) -> None:
        """Open `path` in nvim, then come back to the TUI."""
        if not shutil.which("nvim"):
            self.notify_error("nvim is not installed")
            return
        try:
            with self.suspend():
                subprocess.call(["nvim", str(path)])
        except (OSError, subprocess.SubprocessError) as exc:
            self.notify_error(f"nvim failed: {exc}")
        self.call_later(self.reload)

    def action_parent(self) -> None:
        if self.cwd.parent == self.cwd:
            return
        previous = self.cwd
        self.cwd = self.cwd.parent
        self.selection.clear()
        self.call_later(self.reload, previous.name)

    # ---------------------------------------------------------------- selection

    def action_toggle_select(self) -> None:
        entry = self.current_entry()
        if entry is None:
            return
        if entry.path in self.selection:
            self.selection.discard(entry.path)
        else:
            self.selection.add(entry.path)
        self.sync_selection_view()
        self._list().action_cursor_down()
        self.update_chrome()

    def action_select_all(self) -> None:
        self.selection = {entry.path for entry in self.entries}
        self.sync_selection_view()
        self.update_chrome()

    def action_clear_selection(self) -> None:
        self.selection.clear()
        self.sync_selection_view()
        self.update_chrome()

    def action_toggle_hidden(self) -> None:
        self.show_hidden = not self.show_hidden
        self.notify_ok("showing dotfiles" if self.show_hidden else "hiding dotfiles")
        self.call_later(self.reload)

    def action_refresh(self) -> None:
        alive = {e.path for e in list_dir(self.cwd, self.show_hidden, self.sort)}
        self.selection &= alive
        self.call_later(self.reload)

    def action_cycle_sort(self) -> None:
        order = ["name", "size", "mtime"]
        self.sort = order[(order.index(self.sort) + 1) % len(order)]
        self.notify_ok(f"sorted by {SORT_LABEL[self.sort]}")
        self.call_later(self.reload)

    # ------------------------------------------------------------------- themes

    def action_cycle_theme(self) -> None:
        order = [name for name in THEME_ORDER if name in self.available_themes] or ["carl"]
        current = self.theme if self.theme in order else order[0]
        self.theme = order[(order.index(current) + 1) % len(order)]
        save_theme(self.theme)
        self.notify_ok(f"theme: {self.theme}")
        self.call_later(self.reload)  # row colours come from the palette

    # --------------------------------------------------------------------- undo

    def push_undo(self, label: str, undo) -> None:
        self.undo_stack.append((label, undo))
        if len(self.undo_stack) > 50:
            self.undo_stack.pop(0)

    def action_undo(self) -> None:
        if not self.undo_stack:
            self.notify_ok("nothing to undo")
            return
        label, undo = self.undo_stack.pop()
        self.notify_ok(f"undo: {label}")
        undo()

    # --------------------------------------------------------------------- tabs

    def save_cursor(self) -> None:
        entry = self.current_entry()
        if entry is not None:
            self.tab.cursor_name = entry.name

    def switch_to(self, index: int) -> None:
        if not (0 <= index < len(self.tabs)) or index == self.active:
            return
        self.save_cursor()
        self.active = index
        self.call_later(self.reload, self.tab.cursor_name or "")

    def action_new_tab(self) -> None:
        """Open a new tab on the folder you are looking at."""
        self.save_cursor()
        self.tabs.append(Tab(path=self.cwd))
        self.active = len(self.tabs) - 1
        self.call_later(self.reload, "")

    def open_tab(self, path: Path, label: str = "") -> None:
        """Open `path` in a fresh tab and switch to it (used by device mounting)."""
        self.save_cursor()
        self.tabs.append(Tab(path=path, label=label))
        self.active = len(self.tabs) - 1
        self.call_later(self.reload, "")

    def action_close_tab(self) -> None:
        if len(self.tabs) == 1:
            self.exit()
            return
        self.tabs.pop(self.active)
        self.active = min(self.active, len(self.tabs) - 1)
        self.call_later(self.reload, self.tab.cursor_name or "")

    def action_next_tab(self) -> None:
        self.switch_to((self.active + 1) % len(self.tabs))

    def action_prev_tab(self) -> None:
        self.switch_to((self.active - 1) % len(self.tabs))

    def action_goto_tab(self, index: int) -> None:
        self.switch_to(index)

    def action_quit(self) -> None:
        if self.watcher is not None:
            self.watcher.stop()
        self.exit()


# ------------------------------------------------------------------- helpers


def shorten(text: str, width: int) -> str:
    if len(text) <= width:
        return text
    return text[: width - 1] + "…"


def pretty_path(path: Path) -> str:
    home = Path.home()
    try:
        rel = path.relative_to(home)
        return "~" if str(rel) == "." else f"~/{rel}"
    except ValueError:
        return str(path)


def config_path() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "fman" / "theme"


def load_theme() -> str | None:
    try:
        name = config_path().read_text().strip()
    except OSError:
        return None
    return name or None


def save_theme(name: str) -> None:
    try:
        path = config_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name + "\n")
    except OSError:
        pass


def main() -> None:
    import sys

    args = [a for a in sys.argv[1:]]
    theme = None
    rest: list[str] = []
    index = 0
    while index < len(args):
        arg = args[index]
        if arg in ("-t", "--theme") and index + 1 < len(args):
            theme = args[index + 1]
            index += 2
            continue
        if arg.startswith("--theme="):
            theme = arg.split("=", 1)[1]
            index += 1
            continue
        if arg in ("-h", "--help"):
            print("usage: fman [PATH] [-t THEME]\n\n"
                  "  -t, --theme NAME   carl (default), carl-clear, textual-dark, gruvbox, ...\n"
                  "  F4 cycles themes inside the app.")
            return
        rest.append(arg)
        index += 1
    start = Path(rest[0]) if rest else None
    FileMan(start, theme=theme).run()


if __name__ == "__main__":
    main()
