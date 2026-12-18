"""Headless smoke test: drives the real app with Textual's Pilot."""

from __future__ import annotations

import asyncio
import os
import tempfile
import time
from pathlib import Path

# keep test deletions out of the real trash
os.environ["XDG_DATA_HOME"] = tempfile.mkdtemp(prefix="fman-test-data-")
os.environ["XDG_CONFIG_HOME"] = tempfile.mkdtemp(prefix="fman-test-config-")

from fileman.app import FileMan  # noqa: E402
from fileman.trash import trash_home  # noqa: E402
from fileman import themes  # noqa: E402
from rich.style import Style  # noqa: E402
from textual.color import Color  # noqa: E402
from textual.widgets import Input, Static  # noqa: E402


def make_tree(root: Path) -> None:
    (root / "alpha.txt").write_text("one\n")
    (root / "beta.txt").write_text("two\n")
    (root / ".hidden").write_text("shh\n")
    sub = root / "folder"
    sub.mkdir()
    (sub / "inner.txt").write_text("deep\n")
    (root / "zeta.md").write_text("z\n")


async def settle(pilot, app, seconds: float = 20.0) -> None:
    """Wait for a copy/move dialog to close."""
    await pilot.pause()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        stack = [type(screen).__name__ for screen in app.screen_stack]
        if "TransferScreen" not in stack and "ConflictScreen" not in stack:
            break
        await asyncio.sleep(0.02)
    await pilot.pause()


async def paste(pilot, app, choice: str = "k", seconds: float = 25.0) -> None:
    """Ctrl+V, answering any 'already exists' dialog with `choice`."""
    await pilot.press("ctrl+v")
    await pilot.pause()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        stack = [type(screen).__name__ for screen in app.screen_stack]
        if "ConflictScreen" in stack:
            await pilot.press(choice)
        elif "TransferScreen" not in stack:
            break
        await asyncio.sleep(0.02)
    await pilot.pause()


async def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} failed. {detail}")
    print(f"  ok  {name}")


async def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        make_tree(root)
        app = FileMan(root, watch_devices=False)
        async with app.run_test(size=(100, 30)) as pilot:
            await pilot.pause()
            names = [e.name for e in app.entries]
            await check("hides dotfiles by default", ".hidden" not in names, str(names))
            await check("folders listed first", names[0] == "folder", str(names))
            await check("cursor starts at row 0", app._list().index == 0, str(app._list().index))

            await pilot.press("down", "down")
            await pilot.pause()
            await check("arrow keys move the cursor", app._list().index == 2)
            await pilot.press("k")
            await pilot.pause()
            await check("k moves the cursor up", app._list().index == 1)

            app._list().index = [e.name for e in app.entries].index("beta.txt")
            await pilot.pause()
            await check("cursor resolves to an entry", app.current_entry().name == "beta.txt")

            # ctrl+c then ctrl+v -> GUI-style duplicate next to the original
            await pilot.press("ctrl+c")
            await pilot.pause()
            await check("ctrl+c fills the clipboard", app.clip == [root / "beta.txt"], str(app.clip))
            await paste(pilot, app)
            dup = root / "beta (2).txt"
            await check("ctrl+v pastes a copy", dup.exists(), str(sorted(p.name for p in root.iterdir())))
            await check("paste keeps the original", (root / "beta.txt").exists())
            await check("clipboard still holds the copy", app.clip == [root / "beta.txt"])
            await check("list reloaded after paste", "beta (2).txt" in [e.name for e in app.entries])

            # ctrl+x -> cut, paste -> move
            app._list().index = [e.name for e in app.entries].index("beta (2).txt")
            await pilot.press("space")
            await pilot.pause()
            await check("space selects the row", app.selection == {dup}, str(app.selection))
            await pilot.press("ctrl+x")
            await pilot.pause()
            await check("ctrl+x marks a cut", app.clip_mode == "cut")
            app._list().index = [e.name for e in app.entries].index("folder")
            await pilot.press("enter")
            await pilot.pause()
            await paste(pilot, app)
            await check("cut + paste moves the file into the folder",
                        not dup.exists() and (root / "folder" / "beta (2).txt").exists(),
                        str(sorted(p.name for p in (root / "folder").iterdir())))
            await check("cut clipboard is cleared after the move", app.clip == [] and app.clip_mode == "")
            await pilot.press("backspace")
            await pilot.pause()

            # enter a folder, then go back up with backspace
            app._list().index = [e.name for e in app.entries].index("folder")
            await pilot.press("enter")
            await pilot.pause()
            await check("enter opens a folder",
                        app.cwd == root / "folder" and "inner.txt" in [e.name for e in app.entries])
            await pilot.press("backspace")
            await pilot.pause()
            await check("backspace goes to the parent", app.cwd == root)
            await check("cursor returns to the folder we left", app.current_entry().name == "folder")

            # hidden files toggle
            await pilot.press(".")
            await pilot.pause()
            await check("dot toggles dotfiles on", ".hidden" in [e.name for e in app.entries])
            await pilot.press(".")
            await pilot.pause()
            await check("dot toggles dotfiles off", ".hidden" not in [e.name for e in app.entries])

            # select all / clear
            await pilot.press("ctrl+a")
            await pilot.pause()
            await check("ctrl+a selects everything", len(app.selection) == len(app.entries))
            await pilot.press("escape")
            await pilot.pause()
            await check("escape clears the selection", app.selection == set())

            # new folder through the prompt
            await pilot.press("ctrl+shift+n")
            await pilot.pause()
            field = app.screen.query_one(Input)
            field.value = "created-here"
            await pilot.press("enter")
            await pilot.pause()
            await check("ctrl+shift+n creates a folder", (root / "created-here").is_dir())

            # rename through the prompt
            app._list().index = [e.name for e in app.entries].index("zeta.md")
            await pilot.press("f2")
            await pilot.pause()
            app.screen.query_one(Input).value = "renamed.md"
            await pilot.press("enter")
            await pilot.pause()
            await check("f2 renames the file", (root / "renamed.md").exists() and not (root / "zeta.md").exists())

            # delete, confirming the dialog
            app._list().index = [e.name for e in app.entries].index("renamed.md")
            await pilot.press("delete")
            await pilot.pause()
            await pilot.press("y")
            await pilot.pause()
            await check("delete with confirm removes the file", not (root / "renamed.md").exists())

            # cancel a delete
            app._list().index = [e.name for e in app.entries].index("alpha.txt")
            await pilot.press("delete")
            await pilot.pause()
            await pilot.press("n")
            await pilot.pause()
            await check("saying no keeps the file", (root / "alpha.txt").exists())

            # mouse: double-click opens, ctrl+click selects, wheel scrolls
            lv = app._list()
            target = [e.name for e in app.entries].index("folder")
            await pilot.double_click(lv, offset=(4, target - lv.top_row))
            await pilot.pause()
            await check("double-click opens a folder", app.cwd == root / "folder")
            await pilot.press("backspace")
            await pilot.pause()
            lv = app._list()
            target = [e.name for e in app.entries].index("alpha.txt")
            await pilot.click(lv, offset=(4, target - lv.top_row), control=True)
            await pilot.pause()
            await check("ctrl+click selects a row", root / "alpha.txt" in app.selection, str(app.selection))
            await pilot.press("escape")
            await pilot.pause()

            # filter
            await pilot.press("slash")
            await pilot.pause()
            app.screen.query_one(Input).value = "inner"
            await pilot.press("enter")
            await pilot.pause()
            await check("filter narrows the list", app.entries == [], str([e.name for e in app.entries]))

            # sort cycle
            await pilot.press("ctrl+f")
            await pilot.pause()
            app.screen.query_one(Input).value = ""
            await pilot.press("enter")
            await pilot.pause()
            await pilot.press("ctrl+s")
            await pilot.pause()
            await check("ctrl+s changes the sort", app.sort == "size", app.sort)

            # help screen opens and closes
            await pilot.press("f1")
            await pilot.pause()
            await check("f1 opens help", type(app.screen).__name__ == "HelpScreen")
            await pilot.press("escape")
            await pilot.pause()
            await check("escape closes help", type(app.screen).__name__ != "HelpScreen")

            # tabs: independent folder, filter, sort and cursor per tab
            app.active = 0
            app.filter_text = ""
            app.sort = "name"
            await pilot.press("ctrl+f")
            await pilot.pause()
            app.screen.query_one(Input).value = ""
            await pilot.press("enter")
            await pilot.pause()
            await check("one tab to start", len(app.tabs) == 1, str(len(app.tabs)))
            await pilot.press("ctrl+t")
            await pilot.pause()
            await check("ctrl+t opens a second tab", len(app.tabs) == 2 and app.active == 1)
            app.cwd = root / "folder"
            app.sort = "size"
            await pilot.press("f5")
            await pilot.pause()
            await check("tab 2 shows its own folder", app.cwd == root / "folder" and app.tabs[0].path == root)
            await check("tab 2 keeps its own sort", app.sort == "size" and app.tabs[0].sort == "name")
            await pilot.press("alt+1")
            await pilot.pause()
            await check("alt+1 goes back to tab 1", app.active == 0 and app.cwd == root)
            await check("tab 1 kept its own sort", app.sort == "name")
            await pilot.press("ctrl+pagedown")
            await pilot.pause()
            await check("ctrl+pgdn switches to the next tab", app.active == 1 and app.cwd == root / "folder")
            await pilot.press("ctrl+pageup")
            await pilot.pause()
            await check("ctrl+pgup goes back", app.active == 0)
            app._list().index = [e.name for e in app.entries].index("alpha.txt")
            await pilot.press("ctrl+t")
            await pilot.pause()
            await check("new tab starts at the same folder", app.cwd == root)
            await pilot.press("alt+1")
            await pilot.pause()
            await check("switching tabs keeps the cursor remembered", app.current_entry().name == "alpha.txt")
            await pilot.press("ctrl+w")
            await pilot.pause()
            await check("ctrl+w closes a tab", len(app.tabs) == 2, str(len(app.tabs)))
            app.cwd = root
            app.filter_text = ""
            await pilot.press("f5")
            await pilot.pause()

            # trash + undo
            (root / "trashme.txt").write_text("bye\n")
            await pilot.press("f5")
            await pilot.pause()
            app._list().index = [e.name for e in app.entries].index("trashme.txt")
            await pilot.press("delete")
            await pilot.pause()
            await pilot.press("y")
            await pilot.pause()
            await check("delete moves the file to the trash", not (root / "trashme.txt").exists())
            await check("the trash has a .trashinfo record",
                        (trash_home() / "info" / "trashme.txt.trashinfo").is_file())
            await check("the file itself is in the trash folder",
                        (trash_home() / "files" / "trashme.txt").exists())
            await pilot.press("ctrl+z")
            await pilot.pause()
            await check("ctrl+z restores the trashed file", (root / "trashme.txt").exists())
            await check("restoring clears the trash record",
                        not (trash_home() / "info" / "trashme.txt.trashinfo").exists())

            # shift+delete skips the trash and asks with the danger dialog
            await pilot.press("f5")
            await pilot.pause()
            app._list().index = [e.name for e in app.entries].index("trashme.txt")
            await pilot.press("shift+delete")
            await pilot.pause()
            await check("shift+delete opens the danger dialog", type(app.screen).__name__ == "ConfirmScreen")
            await pilot.press("y")
            await pilot.pause()
            await check("shift+delete removes it for good", not (root / "trashme.txt").exists())
            await check("permanent delete skips the trash",
                        not (trash_home() / "files" / "trashme.txt").exists())

            # undo a copy-paste
            (root / "undome.txt").write_text("u\n")
            await pilot.press("f5")
            await pilot.pause()
            app._list().index = [e.name for e in app.entries].index("undome.txt")
            await pilot.press("ctrl+c")
            await pilot.pause()
            await paste(pilot, app)
            await check("copy made a duplicate", (root / "undome (2).txt").exists())
            await pilot.press("ctrl+z")
            await pilot.pause()
            await check("ctrl+z removes the pasted copy",
                        not (root / "undome (2).txt").exists() and (root / "undome.txt").exists())

            # undo a rename
            app._list().index = [e.name for e in app.entries].index("undome.txt")
            await pilot.press("f2")
            await pilot.pause()
            app.screen.query_one(Input).value = "undome-renamed.txt"
            await pilot.press("enter")
            await pilot.pause()
            await check("rename applied", (root / "undome-renamed.txt").exists())
            await pilot.press("ctrl+z")
            await pilot.pause()
            await check("ctrl+z undoes the rename",
                        (root / "undome.txt").exists() and not (root / "undome-renamed.txt").exists())

            # undo a new folder
            await pilot.press("ctrl+shift+n")
            await pilot.pause()
            app.screen.query_one(Input).value = "undodir"
            await pilot.press("enter")
            await pilot.pause()
            await check("new folder created", (root / "undodir").is_dir())
            await pilot.press("ctrl+z")
            await pilot.pause()
            await check("ctrl+z removes the new folder", not (root / "undodir").exists())

            # the trash gets its own tab
            await pilot.press("alt+t")
            await pilot.pause()
            await check("alt+t opens the trash in a new tab",
                        app.cwd == trash_home() / "files", str(app.cwd))
            await pilot.press("ctrl+w")
            await pilot.pause()

            # preview pane
            import struct
            import zlib
            (root / "readme.txt").write_text("first line\nsecond line\n")

            def tiny_png(path):
                def chunk(tag, data):
                    return struct.pack(">I", len(data)) + tag + data + struct.pack(
                        ">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
                raw = b"\x00\xff\x00\x00"
                body = (b"\x89PNG\r\n\x1a\n"
                        + chunk(b"IHDR", struct.pack(">IIBBBBB", 3, 2, 8, 2, 0, 0, 0))
                        + chunk(b"IDAT", zlib.compress(raw))
                        + chunk(b"IEND", b""))
                Path(path).write_bytes(body)

            tiny_png(root / "pixel.png")
            (root / "blob.bin").write_bytes(b"\x00\x01\x02binary")
            await pilot.press("f5")
            await pilot.pause()
            await pilot.press("f3")
            await pilot.pause()
            await check("f3 turns the preview on", app.show_preview and app.query_one("#body").has_class("with-preview"))
            app._list().index = [e.name for e in app.entries].index("readme.txt")
            await pilot.pause()
            shown = str(app.query_one("#preview").content)
            await check("text preview shows the file contents", "second line" in shown, shown[:60])
            app._list().index = [e.name for e in app.entries].index("pixel.png")
            await pilot.pause()
            shown = str(app.query_one("#preview").content)
            await check("image preview shows the pixel size", "PNG 3×2 px" in shown, shown[:80])
            app._list().index = [e.name for e in app.entries].index("blob.bin")
            await pilot.pause()
            shown = str(app.query_one("#preview").content)
            await check("binary files say so", "binary file" in shown, shown[:80])
            await pilot.press("f3")
            await pilot.pause()
            await check("f3 turns it off again", not app.show_preview)

            # theming: carl palette from ~/.config/nchat/color.conf
            await check("carl theme is the default", app.theme == "carl", str(app.theme))
            await check("carl-clear is registered too", "carl-clear" in app.available_themes)
            rows = themes.palette_for(app.theme)
            await check("folder rows use the carl sand colour",
                        rows["dir"] == "bold #d3c8b4", rows["dir"])
            await check("executables use the carl moss colour",
                        rows["exec"] == "#b5c48f", rows["exec"])
            carl = app.get_theme("carl")
            await check("theme foreground is nchat's default_color_fg",
                        carl.foreground == "#dedede", str(carl.foreground))
            await check("theme keeps the graphite border colour",
                        carl.boost == "#2e2e2e", str(carl.boost))
            clear = app.get_theme("carl-clear")
            await check("carl-clear is transparent", "transparent" in str(clear.background))

            await pilot.press("f4")
            await pilot.pause()
            await check("f4 cycles the theme", app.theme == "carl-clear", str(app.theme))
            await check("the choice is remembered on disk",
                        os.environ["XDG_CONFIG_HOME"] and
                        (Path(os.environ["XDG_CONFIG_HOME"]) / "fman" / "theme").read_text().strip()
                        == "carl-clear")
            # the clear theme draws on the user's own background: chrome text is charcoal
            # on transparent bars, never the near-white sand of the solid theme
            clear_rows = themes.palette_for("carl-clear")
            await check("carl-clear gives files and folders one charcoal colour",
                        "bold #3a3a3a" in clear_rows["dir"] and "#3a3a3a" in clear_rows["link"]
                        and "bold #3a3a3a" in clear_rows["exec"], str(clear_rows))
            bar = app.query_one("#pathbar", Static)
            await check("carl-clear makes the bars transparent",
                        bar.background_colors[1].a == 0, str(bar.background_colors))
            await check("carl-clear darkens the path bar text",
                        bar.styles.color == Color.parse("#3a3a3a"), str(bar.styles.color))
            app.theme = "carl"
            await pilot.pause()
            await check("the solid theme keeps the sand path bar",
                        bar.styles.color == Color.parse("#d3c8b4"), str(bar.styles.color))
            app.theme = "carl-clear"  # the selection checks below run under this theme
            await pilot.pause()
            # carl-clear's boost/panel colours carry alpha (#2e2e2e88); Rich cannot parse
            # those, so selecting under this theme used to kill the app on the repaint
            await pilot.press("ctrl+a")
            await pilot.pause()
            await check("ctrl+a under carl-clear does not kill the app",
                        len(app.selection) == len(app.entries), str(len(app.selection)))
            painted = app._list().render()  # raises MissingStyle if a colour is unparseable
            await check("carl-clear rows still render", len(painted.plain) > 0)
            await pilot.press("escape")
            await pilot.pause()
            # every registered theme must be able to paint a selection row: alpha hex
            # (carl-clear) and ansi_* / transparent names (ansi-dark, ansi-light) have no
            # Rich equivalent and used to raise MissingStyle mid-render. Text.stylize()
            # stores the string and only parses it when the row is rendered, so parse the
            # spans ourselves instead of trusting render() not to raise.
            app.selection = {e.path for e in app.entries}
            broken = []
            for name in sorted(app.available_themes):
                app.theme = name
                app._list().set_selected(range(len(app.entries)))  # the view's own tint
                for span in app._list().render().spans:
                    try:
                        Style.parse(str(span.style))
                    except Exception as exc:  # noqa: BLE001
                        broken.append(f"{name}: {span.style!r} ({type(exc).__name__})")
                        break
            await check("every theme paints selection rows with a parseable style",
                        not broken, str(broken))
            # and for real: a keystroke forces a compositor repaint, which is the path
            # that killed the process (`on #2e2e2e88` -> MissingStyle)
            app.selection = set()
            app._list().set_selected(())
            for name in ("carl-clear", "ansi-dark"):
                app.theme = name
                await pilot.press("ctrl+a")
                await pilot.pause()
                await check(f"ctrl+a under {name} repaints without dying",
                            len(app.selection) == len(app.entries), str(len(app.selection)))
                await pilot.press("escape")
                await pilot.pause()
            await check("ansi themes keep native colours, not a black fallback",
                        app._list()._rich_color("ansi_green") == "green"
                        and app._list()._rich_color("ansi_default") == "default")
            app.selection = set()
            app._list().set_selected(())
            app.theme = "carl-clear"  # the f4 cycling checks below assume we are here
            await pilot.pause()

            for _ in range(len(themes.THEME_ORDER) - 1):
                await pilot.press("f4")
                await pilot.pause()
            await check("cycling wraps back to carl", app.theme == "carl", str(app.theme))
            jade = app.get_theme("osaka-jade")
            jade_rows = themes.palette_for("osaka-jade")
            await check("osaka-jade is registered with its own page colour",
                        "osaka-jade" in app.available_themes
                        and str(jade.surface).lower() == "#111c18", str(jade.surface))
            await check("osaka-jade rows come from the omarchy palette",
                        jade_rows["dir"] == "bold #f7e8b2" and jade_rows["exec"] == "#63b07a"
                        and jade_rows["glyph"] == "#81b8a8", str(jade_rows))
            app.theme = "osaka-jade"
            await pilot.pause()
            await check("osaka-jade paints its page and selection from the palette",
                        app.screen.styles.background == Color.parse("#111c18")
                        and Color.parse(str(jade.boost)) == Color.parse("#32473b"),
                        f"{app.screen.styles.background} / {jade.boost}")
            app._list().set_selected(range(len(app.entries)))
            for span in app._list().render().spans:
                Style.parse(str(span.style))  # must not raise under the jade palette
            await check("osaka-jade paints selected rows",
                        app.query_one("#files").styles.color is not None)
            await check("osaka-jade cycles right after carl-clear",
                        themes.THEME_ORDER.index("osaka-jade")
                        == themes.THEME_ORDER.index("carl-clear") + 1)
            app.theme = "carl-clear"
            await pilot.pause()

            gruvbox = FileMan(root, watch_devices=False, theme="gruvbox")
            await check("--theme can pick a built-in theme", gruvbox.theme_override == "gruvbox")

            # copy/move timer
            from fileman.transfer import clock, TransferScreen
            from fileman.fsops import Progress
            await check("clock reads seconds under a minute", clock(7.4) == "7.4s", clock(7.4))
            await check("clock reads minutes after that", clock(67) == "1:07", clock(67))

            ticks = []
            original_apply = TransferScreen.apply

            def spy_apply(inner_self, progress):
                ticks.append((progress.index, progress.bytes_done, progress.fraction))
                original_apply(inner_self, progress)

            TransferScreen.apply = spy_apply
            try:
                (root / "big.bin").write_bytes(b"z" * (6 * 1024 * 1024))
                await pilot.press("f5")
                await pilot.pause()
                app._list().index = [e.name for e in app.entries].index("big.bin")
                await pilot.press("ctrl+c")
                await pilot.pause()
                await paste(pilot, app)
            finally:
                TransferScreen.apply = original_apply
            await check("the paste dialog reports live progress", len(ticks) >= 1, str(ticks[:3]))
            await check("progress carries the bytes copied",
                        max(b for _, b, _ in ticks) > 1024 * 1024,
                        str(max(b for _, b, _ in ticks)))
            await check("progress ends at 100%", ticks[-1][2] == 1.0, str(ticks[-1]))
            await check("the copy finished after the dialog closed", (root / "big (2).bin").exists())

            # the dialog itself: running timer, filling bar, working Esc
            class SlowTransfer(TransferScreen):
                def work(self) -> None:
                    for step in range(1, 7):
                        time.sleep(0.15)
                        self.app.call_from_thread(
                            self.apply,
                            Progress(index=step, total=6, path=Path("/tmp/some-file.bin"),
                                     bytes_done=step * 1000, bytes_total=6000),
                        )
                    self.app.call_from_thread(
                        self.finish,
                        {"done": [], "failed": [], "elapsed": 1.0, "cancelled": True},
                    )

            app.push_screen(SlowTransfer([root / "big.bin"], root, move=True))
            await pilot.pause()
            dialog = app.screen
            first = str(dialog.query_one("#transfer-title").content)
            await asyncio.sleep(0.5)
            second = str(dialog.query_one("#transfer-title").content)
            await check("the dialog titles a move as a move", "Moving" in second, second)
            await check("the timer counts up while it works", first != second, f"{first} -> {second}")
            await check("the bar fills", "█" in str(dialog.query_one("#transfer-bar").content))
            await check("stats show items and a speed",
                        "item" in str(dialog.query_one("#transfer-stats").content),
                        str(dialog.query_one("#transfer-stats").content))
            await pilot.press("escape")
            await pilot.pause()
            await check("esc asks the job to stop", dialog.cancel_event.is_set() and dialog.stopping)
            await asyncio.sleep(1.2)
            await pilot.pause()
            await check("the dialog closes when the worker stops",
                        type(app.screen).__name__ != "SlowTransfer")

            # cancellation in the transfer engine keeps finished items
            from fileman.fsops import transfer as do_transfer
            import threading
            src_dir = root / "many"
            src_dir.mkdir()
            for n in range(40):
                (src_dir / f"f{n}.txt").write_text("x" * 1000)
            target_dir = root / "many-target"
            target_dir.mkdir()
            stop = threading.Event()
            seen = []

            def note(progress):
                seen.append(progress.index)
                if progress.index >= 3:
                    stop.set()

            done, failed = do_transfer([src_dir / f"f{n}.txt" for n in range(40)],
                                       target_dir, move=True, on_progress=note, cancel=stop)
            await check("progress reports one tick per item", len(seen) >= 3, str(seen[:5]))
            await check("cancelling stops the job early", len(done) < 40, f"{len(done)} of 40")
            await check("finished items stay", all(p.parent == target_dir for _, p in done))
            await check("skipped items are reported as cancelled",
                        any(error == "cancelled" for _, error in failed))

            # a name clash asks what to do
            (root / "origin").mkdir(exist_ok=True)
            (root / "target").mkdir(exist_ok=True)
            (root / "origin" / "dupe.txt").write_text("NEW")
            (root / "target" / "dupe.txt").write_text("OLD")

            async def paste_clash(choice_key: str):
                app.active = 0
                app.cwd = root / "origin"
                await pilot.press("f5")
                await pilot.pause()
                app._list().index = [e.name for e in app.entries].index("dupe.txt")
                await pilot.press("ctrl+c")
                await pilot.pause()
                app.cwd = root / "target"
                await pilot.press("f5")
                await pilot.pause()
                await pilot.press("ctrl+v")
                await pilot.pause()
                deadline = time.monotonic() + 8
                while type(app.screen).__name__ == "TransferScreen" and time.monotonic() < deadline:
                    await asyncio.sleep(0.02)
                showed = type(app.screen).__name__ == "ConflictScreen"
                title = str(app.screen.query_one("#conflict-title").content) if showed else ""
                await pilot.press(choice_key)
                await settle(pilot, app)
                return showed, title

            showed, title = await paste_clash("k")
            await check("a clashing paste asks first", showed, type(app.screen).__name__)
            await check("the dialog names the file", "dupe.txt" in title, title)
            await check("keep both makes a numbered copy",
                        (root / "target/dupe (2).txt").read_text() == "NEW")
            await check("keep both leaves the original", (root / "target/dupe.txt").read_text() == "OLD")

            showed, _ = await paste_clash("s")
            await check("skip adds nothing", not (root / "target/dupe (3).txt").exists()
                        and (root / "target/dupe.txt").read_text() == "OLD")

            showed, _ = await paste_clash("r")
            await check("replace overwrites the target",
                        (root / "target/dupe.txt").read_text() == "NEW", str(showed))
            app.cwd = root
            await pilot.press("f5")
            await pilot.pause()

            # refuse to copy a folder into itself
            (root / "loop").mkdir(exist_ok=True)
            app.cwd = root / "loop"
            app.selection = {root / "loop"}
            app.clip = [root / "loop"]
            app.clip_mode = "copy"
            await paste(pilot, app)
            await check("cannot copy a folder into itself", not (root / "loop" / "loop").exists())

    print("\nall checks passed")


if __name__ == "__main__":
    asyncio.run(main())
