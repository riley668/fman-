"""Headless smoke test: drives the real app with Textual's Pilot."""

from __future__ import annotations

import asyncio
import os
import tempfile
from pathlib import Path

# keep test deletions out of the real trash
os.environ["XDG_DATA_HOME"] = tempfile.mkdtemp(prefix="fman-test-data-")
os.environ["XDG_CONFIG_HOME"] = tempfile.mkdtemp(prefix="fman-test-config-")

from fileman.app import FileMan  # noqa: E402
from fileman.trash import trash_home  # noqa: E402
from fileman import themes  # noqa: E402
from textual.widgets import Input  # noqa: E402


def make_tree(root: Path) -> None:
    (root / "alpha.txt").write_text("one\n")
    (root / "beta.txt").write_text("two\n")
    (root / ".hidden").write_text("shh\n")
    sub = root / "folder"
    sub.mkdir()
    (sub / "inner.txt").write_text("deep\n")
    (root / "zeta.md").write_text("z\n")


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
            await pilot.press("ctrl+v")
            await pilot.pause()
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
            await pilot.press("ctrl+v")
            await pilot.pause()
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

            # mouse: double-click opens, ctrl+click selects
            lv = app._list()
            row = lv.children[[e.name for e in app.entries].index("folder")]
            await pilot.double_click(row, offset=(4, 0))
            await pilot.pause()
            await check("double-click opens a folder", app.cwd == root / "folder")
            await pilot.press("backspace")
            await pilot.pause()
            row = app._list().children[[e.name for e in app.entries].index("alpha.txt")]
            await pilot.click(row, offset=(4, 0), control=True)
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
            await pilot.press("ctrl+v")
            await pilot.pause()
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
            for _ in range(len(themes.THEME_ORDER) - 1):
                await pilot.press("f4")
                await pilot.pause()
            await check("cycling wraps back to carl", app.theme == "carl", str(app.theme))
            gruvbox = FileMan(root, watch_devices=False, theme="gruvbox")
            await check("--theme can pick a built-in theme", gruvbox.theme_override == "gruvbox")

            # refuse to copy a folder into itself
            (root / "loop").mkdir(exist_ok=True)
            app.cwd = root / "loop"
            app.selection = {root / "loop"}
            app.clip = [root / "loop"]
            app.clip_mode = "copy"
            await pilot.press("ctrl+v")
            await pilot.pause()
            await check("cannot copy a folder into itself", not (root / "loop" / "loop").exists())

    print("\nall checks passed")


if __name__ == "__main__":
    asyncio.run(main())
