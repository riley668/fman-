"""A virtualised file list: only the rows on screen are ever built or rendered.

The old version mounted one Textual widget per file, which cost ~0.6 s per cursor move in
a 1000-entry folder and made big folders unusable. This keeps the data as a plain list and
paints the visible slice into a single widget, so cost depends on the window height, not on
the folder size.
"""

from __future__ import annotations

from typing import Callable

from rich.errors import StyleSyntaxError
from rich.style import Style
from rich.text import Text
from textual import events
from textual.binding import Binding
from textual.color import Color
from textual.message import Message
from textual.widgets import Static


class FileView(Static, can_focus=True):
    """One-line-per-entry list with a cursor and a selection tint."""

    BINDINGS = [
        Binding("up", "cursor_up", "Up", show=False),
        Binding("down", "cursor_down", "Down", show=False),
        Binding("enter", "activate", "Open", show=False),
        Binding("pageup", "page_up", "Page up", show=False),
        Binding("pagedown", "page_down", "Page down", show=False),
        Binding("home", "goto_top", "Top", show=False),
        Binding("end", "goto_bottom", "Bottom", show=False),
    ]

    class CursorMoved(Message):
        """The cursor row changed."""

        def __init__(self, index: int | None) -> None:
            self.index = index
            super().__init__()

    class Activated(Message):
        """Enter or double-click on the cursor row."""

    class Toggled(Message):
        """Ctrl+click on a row: add/remove it from the selection."""

        def __init__(self, index: int) -> None:
            self.index = index
            super().__init__()

    def __init__(self, row_factory: Callable[[int], Text], id: str | None = None) -> None:
        super().__init__("", id=id)
        self.row_factory = row_factory
        self.count = 0
        self._index: int | None = None
        self.top_row = 0  # first visible row (not `offset`: that is a Textual CSS property)
        self.selected: set[int] = set()
        self._cache: dict[int, Text] = {}

    # ------------------------------------------------------------------- data

    def set_rows(self, count: int, index: int | None = None) -> None:
        """Replace the dataset, keeping the cursor at `index` if given."""
        self.count = count
        self._cache.clear()
        self.selected.clear()
        if count == 0:
            self._index = None
            self.top_row = 0
        else:
            wanted = 0 if index is None else max(0, min(count - 1, index))
            self._index = wanted
            self.ensure_visible()
        self.refresh()
        self.post_message(self.CursorMoved(self._index))

    def row(self, index: int) -> Text:
        """Build (and cache) one row's text."""
        cached = self._cache.get(index)
        if cached is None:
            cached = self.row_factory(index)
            self._cache[index] = cached
        return cached

    def set_selected(self, indexes) -> None:
        self.selected = set(indexes)
        self.refresh()

    # ----------------------------------------------------------------- cursor

    def move_to(self, index: int | None) -> None:
        if index is None or self.count == 0:
            return
        index = max(0, min(self.count - 1, index))
        if index == self._index:
            return
        self._index = index
        self.ensure_visible()
        self.refresh()
        self.post_message(self.CursorMoved(index))

    def ensure_visible(self) -> None:
        height = max(1, self.size.height)
        if self._index is None:
            self.top_row = 0
            return
        if self._index < self.top_row:
            self.top_row = self._index
        elif self._index >= self.top_row + height:
            self.top_row = self._index - height + 1
        self.top_row = max(0, self.top_row)

    def page(self) -> int:
        return max(1, self.size.height - 1)

    def action_cursor_down(self) -> None:
        if self.count:
            self.move_to((self._index if self._index is not None else -1) + 1)

    def action_cursor_up(self) -> None:
        if self.count:
            self.move_to((self._index if self._index is not None else 1) - 1)

    def action_page_down(self) -> None:
        self.move_to((self._index or 0) + self.page())

    def action_page_up(self) -> None:
        self.move_to((self._index or 0) - self.page())

    def action_goto_top(self) -> None:
        self.move_to(0)

    def action_goto_bottom(self) -> None:
        self.move_to(self.count - 1)

    def action_activate(self) -> None:
        if self.count:
            self.post_message(self.Activated())

    @property
    def index(self) -> int | None:
        """Cursor row. Assigning it moves the cursor (and refreshes the view)."""
        return self._index

    @index.setter
    def index(self, value: int | None) -> None:
        self.move_to(value)

    # --------------------------------------------------------------- rendering

    def render(self) -> Text:
        width = max(1, self.size.width)
        height = max(1, self.size.height)
        cursor_bg = self._theme("accent", "#0178d4")
        select_bg = self._theme("boost", "#2e2e2e")
        out = Text(no_wrap=True, overflow="crop", end="")
        for row_index in range(self.top_row, min(self.count, self.top_row + height)):
            line = self.row(row_index).copy()
            if row_index in self.selected:
                line.stylize(f"on {select_bg}")
            if row_index == self._index:
                line.stylize(f"bold on {cursor_bg}")
            if len(line.plain) < width:
                line.pad_right(width - len(line.plain))  # the bar spans the whole width
            out.append_text(line)
            out.append("\n")
        return out

    def _theme(self, name: str, default: str) -> str:
        try:
            value = getattr(self.app.current_theme, name, None)
        except Exception:
            value = None
        return self._rich_color(str(value), default) if value else default

    @staticmethod
    def _rich_color(value: str, default: str = "#2e2e2e") -> str:
        """Turn a Textual theme colour into one Rich can actually parse.

        Textual themes allow `#rrggbbaa` alpha, `transparent`, and `ansi_*` names; Rich's
        style parser allows none of them, so `stylize(f"on {value}")` raised MissingStyle
        and killed the app on the first selection repaint under the carl-clear theme.
        """
        candidate = value.strip()
        if candidate == "transparent":
            candidate = "default"  # let the terminal background show through
        elif candidate.startswith("ansi_"):
            candidate = candidate[5:]  # ansi_green -> green, ansi_default -> default
        try:
            Style.parse(f"on {candidate}")
        except StyleSyntaxError:
            try:
                r, g, b = Color.parse(value).rgb  # drop the alpha channel
            except Exception:
                return default
            return f"#{r:02x}{g:02x}{b:02x}"
        return candidate

    # ------------------------------------------------------------------- mouse

    def row_at(self, y: int) -> int | None:
        index = self.top_row + y
        return index if 0 <= index < self.count else None

    def on_click(self, event: events.Click) -> None:
        index = self.row_at(event.y)
        if index is None:
            return
        if event.ctrl:
            self.move_to(index)
            self.post_message(self.Toggled(index))
        elif event.chain == 2:
            self.move_to(index)
            self.post_message(self.Activated())
        else:
            self.move_to(index)

    def on_mouse_scroll_down(self, event: events.MouseScrollDown) -> None:
        self.scroll_by(3)

    def on_mouse_scroll_up(self, event: events.MouseScrollUp) -> None:
        self.scroll_by(-3)

    def scroll_by(self, rows: int) -> None:
        limit = max(0, self.count - max(1, self.size.height))
        self.top_row = max(0, min(limit, self.top_row + rows))
        self.refresh()
