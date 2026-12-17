"""The copy/move progress dialog: what is moving, how far, and for how long."""

from __future__ import annotations

import threading
import time
from pathlib import Path

from rich.text import Text
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Vertical
from textual.screen import ModalScreen
from textual.widgets import Static

from .dialogs import ConflictScreen
from .fsops import Progress, human_size, transfer

BAR_CELLS = 34


def clock(seconds: float) -> str:
    """Elapsed time: 7.4s under a minute, then 1:07."""
    if seconds < 60:
        return f"{seconds:.1f}s"
    minutes, rest = divmod(int(seconds), 60)
    return f"{minutes}:{rest:02d}"


def bar(fraction: float, cells: int = BAR_CELLS) -> str:
    filled = max(0, min(cells, int(round(fraction * cells))))
    return "█" * filled + "░" * (cells - filled)


class TransferScreen(ModalScreen[dict]):
    """Shows a live timer while items are copied or moved, and lets you stop."""

    BINDINGS = [Binding("escape", "cancel", "Stop")]

    # DEFAULT_CSS so subclasses keep the centering too
    DEFAULT_CSS = """
    TransferScreen {
        align: center middle;
    }
    """
    CSS = """
    #transfer-box {
        width: 74;
        max-width: 96%;
        height: auto;
        border: thick $accent;
        background: $surface;
        padding: 1 2;
    }
    #transfer-title {
        width: 100%;
        text-style: bold;
    }
    #transfer-file {
        width: 100%;
        color: $text-muted;
        height: auto;
        text-wrap: nowrap;
        text-overflow: ellipsis;
    }
    #transfer-bar {
        width: 100%;
        height: auto;
        margin-top: 1;
        color: $accent;
    }
    #transfer-stats {
        width: 100%;
        color: $text-muted;
        height: auto;
    }
    #transfer-hint {
        width: 100%;
        color: $text-muted;
        height: auto;
        margin-top: 1;
    }
    """

    def __init__(self, srcs: list[Path], dest: Path, move: bool) -> None:
        super().__init__()
        self.srcs = srcs
        self.dest = dest
        self.move = move
        self.started = time.monotonic()
        self.cancel_event = threading.Event()
        self.latest: Progress | None = None
        self.stopping = False

    # ------------------------------------------------------------------ layout

    def compose(self) -> ComposeResult:
        verb = "Moving" if self.move else "Copying"
        what = f"{len(self.srcs)} item{'s' if len(self.srcs) != 1 else ''}"
        with Vertical(id="transfer-box"):
            yield Static(f"{verb} {what} → {self.dest.name or self.dest}", id="transfer-title")
            yield Static("working out the size…", id="transfer-file")
            yield Static(bar(0.0), id="transfer-bar")
            yield Static("", id="transfer-stats")
            yield Static("Esc stops after the current file", id="transfer-hint")

    def on_mount(self) -> None:
        self.set_interval(0.25, self.tick)
        self.run_worker(self.work, thread=True, exclusive=True, name="transfer")

    # ------------------------------------------------------------------- work

    def work(self) -> None:
        done, failed = transfer(
            self.srcs,
            self.dest,
            move=self.move,
            on_progress=lambda progress: self.app.call_from_thread(self.apply, progress),
            cancel=self.cancel_event,
            on_conflict=self.ask_conflict,
        )
        self.app.call_from_thread(
            self.finish,
            {
                "done": done,
                "failed": failed,
                "elapsed": time.monotonic() - self.started,
                "cancelled": self.cancel_event.is_set(),
            },
        )

    def ask_conflict(self, src: Path, target: Path) -> str:
        """Runs on the worker thread: show the dialog and block until it is answered."""
        answer: list[str] = []
        answered = threading.Event()

        def show() -> None:
            existing = _facts(target)
            incoming = _facts(src)
            self.app.push_screen(
                ConflictScreen(target.name, existing, incoming),
                lambda result: (answer.append(result or "skip"), answered.set()),
            )

        self.app.call_from_thread(show)
        # wait for the answer, but never block forever if the app is going away
        while not answered.wait(0.2):
            if not self.is_attached:
                return "skip"
            if self.cancel_event.is_set():
                return "skip"
        choice = answer[0] if answer else "skip"
        if choice == "cancel":
            self.cancel_event.set()
        return choice
        self.app.call_from_thread(
            self.finish, {"done": done, "failed": failed,
                          "elapsed": time.monotonic() - self.started,
                          "cancelled": self.cancel_event.is_set()}
        )

    def apply(self, progress: Progress) -> None:
        self.latest = progress
        self.query_one("#transfer-file", Static).update(
            Text(_short(progress.path), overflow="ellipsis", no_wrap=True)
        )
        self.query_one("#transfer-bar", Static).update(bar(progress.fraction))
        self.render_stats()

    def render_stats(self) -> None:
        progress = self.latest
        stats = Text(end="")
        if progress is not None:
            stats.append(f"item {progress.index}/{progress.total}")
            if progress.bytes_total:
                stats.append(
                    f"   {human_size(progress.bytes_done)} / {human_size(progress.bytes_total)}"
                )
                speed = self.speed()
                if speed:
                    stats.append(f"   {speed}")
        self.query_one("#transfer-stats", Static).update(stats)

    def speed(self) -> str:
        progress = self.latest
        elapsed = time.monotonic() - self.started
        if progress is None or elapsed < 0.4 or not progress.bytes_done:
            return ""
        rate = progress.bytes_done / elapsed
        return f"{human_size(int(rate))}/s"

    def tick(self) -> None:
        """The timer keeps counting even inside one enormous file."""
        elapsed = time.monotonic() - self.started
        progress = self.latest
        percent = f"  {progress.fraction * 100:.0f}%" if progress else ""
        self.query_one("#transfer-title", Static).update(
            f"{'Moving' if self.move else 'Copying'} — {clock(elapsed)}{percent}"
        )
        self.render_stats()

    def action_cancel(self) -> None:
        if self.stopping:
            return
        self.stopping = True
        self.cancel_event.set()
        self.query_one("#transfer-hint", Static).update("stopping after the current file…")

    def finish(self, result: dict) -> None:
        if self.is_attached:
            self.dismiss(result)


def _facts(path: Path) -> str:
    try:
        stats = path.stat()
    except OSError:
        return "unreadable"
    kind = "folder" if path.is_dir() else human_size(stats.st_size)
    return f"{kind}, {time.strftime('%Y-%m-%d %H:%M', time.localtime(stats.st_mtime))}"


def _short(path: Path, limit: int = 62) -> str:
    text = str(path)
    return text if len(text) <= limit else "…" + text[-(limit - 1):]
