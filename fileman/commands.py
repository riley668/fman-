"""File actions mixed into the app: copy, cut, paste, delete, rename, filter, undo."""

from __future__ import annotations

import shutil
from pathlib import Path

from .dialogs import ConfirmScreen, HelpScreen, PromptScreen
from .fsops import (
    copy_to_system_clipboard,
    delete_paths,
    make_dir,
    rename_path,
)
from .transfer import TransferScreen, clock
from .trash import restore_paths, trash_home, trash_paths

BAD_NAME = ("", ".", "..")


def _count(n: int) -> str:
    return f"{n} item{'s' if n != 1 else ''}"


class CommandMixin:
    """Assumes the host app exposes cwd, clip, clip_mode, selection and helpers."""

    # --------------------------------------------------------------- clipboard

    def action_copy(self) -> None:
        paths = self.selected_or_current()  # type: ignore[attr-defined]
        if not paths:
            return
        self.clip = paths  # type: ignore[attr-defined]
        self.clip_mode = "copy"  # type: ignore[attr-defined]
        gui_ok = copy_to_system_clipboard(paths)
        self.notify_ok(  # type: ignore[attr-defined]
            f"copied {_count(len(paths))}" + (" (also on the desktop clipboard)" if gui_ok else "")
        )
        self.update_chrome()  # type: ignore[attr-defined]
        self.action_clear_selection()  # type: ignore[attr-defined]

    def action_cut(self) -> None:
        paths = self.selected_or_current()  # type: ignore[attr-defined]
        if not paths:
            return
        self.clip = paths  # type: ignore[attr-defined]
        self.clip_mode = "cut"  # type: ignore[attr-defined]
        self.notify_ok(f"cut {_count(len(paths))} — paste to move")
        self.update_chrome()  # type: ignore[attr-defined]
        self.action_clear_selection()  # type: ignore[attr-defined]

    def action_paste(self) -> None:
        """Hand the job to the progress dialog, which runs it in a worker thread."""
        clip = self.clip  # type: ignore[attr-defined]
        if not clip:
            self.notify_error("clipboard is empty")  # type: ignore[attr-defined]
            return
        dest = self.cwd  # type: ignore[attr-defined]
        move = self.clip_mode == "cut"  # type: ignore[attr-defined]
        self.push_screen(TransferScreen(clip, dest, move), self.after_paste)  # type: ignore[attr-defined]

    def after_paste(self, result: dict | None) -> None:
        if not result:
            return
        done = result["done"]
        failed = result["failed"]
        elapsed = result["elapsed"]
        cancelled = result["cancelled"]
        clip = self.clip  # type: ignore[attr-defined]
        move = self.clip_mode == "cut"  # type: ignore[attr-defined]
        dest = self.cwd  # type: ignore[attr-defined]
        focus = done[0][1].name if done else None
        if move and done:
            # anything that actually left its old home is off the cut clipboard
            self.clip = [p for p in clip if p.exists() or p.is_symlink()]  # type: ignore[attr-defined]
            if not self.clip:
                self.clip_mode = ""  # type: ignore[attr-defined]
        if done:
            what = "moved" if move else "copied"
            self.notify_ok(  # type: ignore[attr-defined]
                f"{what} {_count(len(done))} into {dest.name or dest} in {clock(elapsed)}"
            )
            self.push_undo(f"{what} {_count(len(done))}", self._undo_paste(done, move))  # type: ignore[attr-defined]
        if cancelled:
            self.notify_ok("stopped — finished items kept, a half-copied item is left in place")  # type: ignore[attr-defined]
        skipped = sum(1 for _, error in failed if error == "skipped")
        if skipped:
            self.notify_ok(f"skipped {_count(skipped)} that already existed")  # type: ignore[attr-defined]
        for path, error in failed:
            if error not in ("cancelled", "skipped"):
                self.notify_error(f"{path.name}: {error}")  # type: ignore[attr-defined]
        self.call_later(self.reload, focus)  # type: ignore[attr-defined]

    def _undo_paste(self, pairs: list[tuple[Path, Path]], move: bool):
        def undo() -> None:
            for src, target in pairs:
                try:
                    if move:
                        if target.exists() or target.is_symlink():
                            shutil.move(str(target), str(src))
                    elif target.is_dir() and not target.is_symlink():
                        shutil.rmtree(target)
                    else:
                        target.unlink(missing_ok=True)
                except OSError as exc:
                    self.notify_error(f"undo {target.name}: {exc}")  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        return undo

    # ------------------------------------------------------------------ delete

    def action_delete(self) -> None:
        """Send to the desktop trash so the delete can be undone."""
        paths = self.selected_or_current()  # type: ignore[attr-defined]
        if not paths:
            return
        what = f"[b]{paths[0].name}[/b]" if len(paths) == 1 else f"[b]{len(paths)} items[/b]"
        question = f"Move {what} to the trash?\n\n[i]ctrl+z[/i] puts it back."

        def after(confirmed: bool | None) -> None:
            if not confirmed:
                return
            trashed, failed = trash_paths(paths)
            if trashed:
                self.notify_ok(f"trashed {_count(len(trashed))} — ctrl+z restores")  # type: ignore[attr-defined]
                self.push_undo(f"trash {_count(len(trashed))}", self._undo_trash(trashed))  # type: ignore[attr-defined]
            for path, error in failed:
                self.notify_error(f"{path.name}: {error}")  # type: ignore[attr-defined]
            self.selection -= set(paths)  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        self.push_screen(ConfirmScreen(question), after)  # type: ignore[attr-defined]

    def _undo_trash(self, trashed: list[Path]):
        def undo() -> None:
            restored, failed = restore_paths(trashed)
            if restored:
                self.notify_ok(f"restored {_count(len(restored))}")  # type: ignore[attr-defined]
            for path, error in failed:
                self.notify_error(f"restore {path.name}: {error}")  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        return undo

    def action_delete_permanent(self) -> None:
        paths = self.selected_or_current()  # type: ignore[attr-defined]
        if not paths:
            return
        what = f"[b]{paths[0].name}[/b]" if len(paths) == 1 else f"[b]{len(paths)} items[/b]"
        question = f"Delete {what} for good?\n\nThis skips the trash and cannot be undone."

        def after(confirmed: bool | None) -> None:
            if not confirmed:
                return
            removed, failed = delete_paths(paths)
            if removed:
                self.notify_ok(f"deleted {_count(removed)}")  # type: ignore[attr-defined]
            for path, error in failed:
                self.notify_error(f"{path.name}: {error}")  # type: ignore[attr-defined]
            self.selection -= set(paths)  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        self.push_screen(ConfirmScreen(question, danger=True), after)  # type: ignore[attr-defined]

    # ------------------------------------------------------------------ rename

    def action_rename(self) -> None:
        entry = self.current_entry()  # type: ignore[attr-defined]
        if entry is None:
            return

        def after(new_name: str | None) -> None:
            if new_name is None:
                return
            new_name = new_name.strip()
            if new_name in BAD_NAME:
                self.notify_error("that name is not allowed")  # type: ignore[attr-defined]
                return
            if new_name == entry.name:
                return
            if "/" in new_name:
                self.notify_error("a name cannot contain /")  # type: ignore[attr-defined]
                return
            try:
                moved = rename_path(entry.path, new_name)
            except OSError as exc:
                self.notify_error(f"rename failed: {exc.strerror or exc}")  # type: ignore[attr-defined]
                return
            self.selection = {moved if p == entry.path else p for p in self.selection}  # type: ignore[attr-defined]
            self.notify_ok(f"renamed to {moved.name}")  # type: ignore[attr-defined]
            self.push_undo(f"rename to {moved.name}", self._undo_rename(moved, entry.path))  # type: ignore[attr-defined]
            self.call_later(self.reload, moved.name)  # type: ignore[attr-defined]

        self.push_screen(  # type: ignore[attr-defined]
            PromptScreen("Rename", value=entry.name, hint="Enter to confirm · Esc to cancel"),
            after,
        )

    def _undo_rename(self, current: Path, original: Path):
        def undo() -> None:
            try:
                current.rename(original)
                self.notify_ok(f"renamed back to {original.name}")  # type: ignore[attr-defined]
            except OSError as exc:
                self.notify_error(f"undo rename: {exc}")  # type: ignore[attr-defined]
            self.call_later(self.reload, original.name)  # type: ignore[attr-defined]

        return undo

    # -------------------------------------------------------------- new folder

    def action_new_folder(self) -> None:
        def after(name: str | None) -> None:
            if not name:
                return
            name = name.strip()
            if name in BAD_NAME or "/" in name:
                self.notify_error("that name is not allowed")  # type: ignore[attr-defined]
                return
            try:
                created = make_dir(self.cwd, name)  # type: ignore[attr-defined]
            except OSError as exc:
                self.notify_error(f"could not create folder: {exc.strerror or exc}")  # type: ignore[attr-defined]
                return
            self.notify_ok(f"created {created.name}")  # type: ignore[attr-defined]
            self.push_undo(f"new folder {created.name}", self._undo_new_folder(created))  # type: ignore[attr-defined]
            self.call_later(self.reload, created.name)  # type: ignore[attr-defined]

        self.push_screen(  # type: ignore[attr-defined]
            PromptScreen("New folder", value="untitled folder",
                         hint="Enter to create · Esc to cancel"),
            after,
        )

    def _undo_new_folder(self, created: Path):
        def undo() -> None:
            try:
                created.rmdir()
                self.notify_ok(f"removed {created.name}")  # type: ignore[attr-defined]
            except OSError:
                self.notify_error(f"{created.name} is no longer empty")  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        return undo

    # ------------------------------------------------------------------ filter

    def action_filter(self) -> None:
        def after(text: str | None) -> None:
            if text is None:
                return
            self.filter_text = text.strip()  # type: ignore[attr-defined]
            self.call_later(self.reload)  # type: ignore[attr-defined]

        hint = "Enter to filter · empty clears · Esc keeps the current filter"
        if self.filter_text:  # type: ignore[attr-defined]
            hint = f"current: {self.filter_text} · empty clears · Esc keeps it"
        self.push_screen(PromptScreen("Filter by name", value=self.filter_text, hint=hint), after)  # type: ignore[attr-defined]

    # ------------------------------------------------------------------- trash

    def action_open_trash(self) -> None:
        home = trash_home() / "files"
        home.mkdir(parents=True, exist_ok=True)
        self.open_tab(home)  # type: ignore[attr-defined]
        self.notify_ok("trash — delete things here to empty them for good")  # type: ignore[attr-defined]

    # -------------------------------------------------------------------- help

    def action_help(self) -> None:
        self.push_screen(HelpScreen())  # type: ignore[attr-defined]
