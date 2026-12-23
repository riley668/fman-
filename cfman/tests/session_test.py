#!/usr/bin/env python3
"""A scripted session on a real pty: every key path, end to end.

Checks the filesystem effects (a copy appears, an item lands in the trash, a
rename sticks, undo puts it back) and that the process survives the whole tour
and exits cleanly. This is the test that catches "the modal never returned".
"""
from __future__ import annotations

import os
import pty
import select
import shutil
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / "cfman"

failures = 0


def check(ok: bool, what: str, detail: str = "") -> None:
    global failures
    print(f"  {'ok  ' if ok else 'FAIL'} {what}{'  ' + detail if detail else ''}")
    if not ok:
        failures += 1


class Session:
    def __init__(self, cwd: Path, data_home: Path, path_prefix: str = "") -> None:
        self.output = b""
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.environ["TERM"] = "xterm-256color"
            os.environ["LINES"] = "30"
            os.environ["COLUMNS"] = "100"
            os.environ["XDG_DATA_HOME"] = str(data_home)
            if path_prefix:
                os.environ["PATH"] = path_prefix + ":" + os.environ["PATH"]
            os.environ["HOME"] = str(cwd)
            os.execv(str(BINARY), [str(BINARY), str(cwd)])
            os._exit(127)

    def pump(self, seconds: float = 0.25) -> None:
        deadline = time.time() + seconds
        while time.time() < deadline:
            ready, _, _ = select.select([self.fd], [], [], 0.02)
            if not ready:
                continue
            try:
                chunk = os.read(self.fd, 65536)
            except OSError:
                return
            if not chunk:
                return
            self.output += chunk

    def send(self, text: str, pause: float = 0.2) -> None:
        os.write(self.fd, text.encode())
        self.pump(pause)

    def alive(self) -> bool:
        done, _ = os.waitpid(self.pid, os.WNOHANG)
        return done == 0

    def quit(self) -> int:
        self.send("\x11", 0.4)  # ctrl+q
        for _ in range(20):
            done, status = os.waitpid(self.pid, os.WNOHANG)
            if done:
                return status
            self.pump(0.1)
        os.kill(self.pid, 9)
        os.waitpid(self.pid, 0)
        return -1


F3, F4, F5, F1, F2 = "\x1bOR", "\x1bOS", "\x1b[15~", "\x1bOP", "\x1bOQ"
DELETE = "\x1b[3~"


def main() -> int:
    if not BINARY.exists():
        raise SystemExit("build cfman first (make)")
    work = Path(tempfile.mkdtemp(prefix="cfman-session-"))
    data = Path(tempfile.mkdtemp(prefix="cfman-data-"))
    (work / "keep.txt").write_text("keep me\n")
    (work / "throw.txt").write_text("throw me\n")
    (work / "rename-me.txt").write_text("old name\n")
    (work / "sub").mkdir()
    (work / "sub" / "deep.txt").write_text("deep\n")

    session = Session(work, data)
    session.pump(0.8)
    check(b"keep.txt" in session.output, "the folder is drawn")

    print("keys")
    session.send("jj")                        # move down
    session.send(".", 0.3)                    # show dotfiles
    session.send(".", 0.3)                    # and hide them again
    session.send("\x13", 0.3)                 # ctrl+s sort by size
    session.send("\x13\x13", 0.3)             # back to name
    session.send(F3, 0.3)                     # preview on
    session.send(F3, 0.2)                     # preview off
    session.send(F4, 0.4)                     # theme
    session.send(F4, 0.3)
    session.send(F5, 0.4)                     # refresh
    session.send(F1, 0.3)                     # help
    session.send("x", 0.3)                    # any key closes it
    check(session.alive(), "the app survives every display key")

    print("selection and copy")
    session.send("\x01", 0.2)                 # ctrl+a
    session.send("\x1b", 0.2)                 # esc clears
    session.send("j ", 0.2)                   # select one row
    session.send("\x03", 0.3)                 # ctrl+c copy
    session.send("\x16", 0.6)                 # ctrl+v paste -> clash dialog
    session.send("k", 1.2)                    # keep both

    copies = [p for p in work.iterdir() if " (" in p.name]
    check(bool(copies), "a paste leaves a second copy behind",
          ", ".join(sorted(p.name for p in copies))[:60])

    check(session.alive(), "and the app is still running")

    print("undo")
    session.send("\x1a", 0.5)                 # ctrl+z
    copies = [p for p in work.iterdir() if " (" in p.name]
    check(not copies, "ctrl+z takes the copy away again")

    print("rename")
    session.send("k", 0.2)
    session.send("k", 0.2)
    session.send(F2, 0.4)
    session.send("\x15", 0.2)                 # ctrl+u clears the field
    session.send("renamed.txt", 0.2)
    session.send("\r", 0.6)
    check((work / "renamed.txt").exists() or any("renamed" in p.name for p in work.iterdir()),
          "F2 renames the row",
          ", ".join(sorted(p.name for p in work.iterdir()))[:60])

    print("new folder")
    session.send("\x0e", 0.4)                 # ctrl+n
    session.send("\x15", 0.2)
    session.send("made-here", 0.2)
    session.send("\r", 0.6)
    check(any(p.name == "made-here" for p in work.iterdir()), "ctrl+n creates a folder")

    print("trash")
    session.send("g", 0.1)
    session.send("\x1b[B" * 0, 0.1)
    # walk to throw.txt
    for _ in range(6):
        session.send("j", 0.05)
    session.send(DELETE, 0.5)                 # ask
    session.send("y", 0.8)                    # confirm
    trash_files = data / "Trash" / "files"
    check(trash_files.is_dir() and any(trash_files.iterdir()),
          "the trash holds what was deleted",
          ", ".join(p.name for p in trash_files.iterdir()) if trash_files.is_dir() else "no trash")

    print("opening a file")
    # a fake desktop opener: one entry per launch, so a double launch is visible
    fakebin = Path(tempfile.mkdtemp(prefix="cfman-fakebin-"))
    launches = fakebin / "launches.log"
    for name, extra in (("xdg-open", ""), ("gio", "")):
        script = fakebin / name
        script.write_text(f"#!/bin/sh\necho \"$0 $*\" >> {launches}\nexit 0\n")
        script.chmod(0o755)
    open_dir = Path(tempfile.mkdtemp(prefix="cfman-open-"))
    (open_dir / "script.lua").write_text("print(1)\n")
    opener = Session(open_dir, data, path_prefix=str(fakebin))
    opener.pump(0.8)
    opener.send("\r", 0.8)                      # open the file with the desktop app
    count = len(launches.read_text().strip().splitlines()) if launches.exists() else 0
    check(count == 1, "opening a file launches exactly one viewer",
          f"{count} launch(es)")
    opener.quit()
    shutil.rmtree(fakebin, ignore_errors=True)
    shutil.rmtree(open_dir, ignore_errors=True)

    print("tabs")
    session.send("\x14", 0.5)                 # ctrl+t
    session.send("\x17", 0.4)                 # ctrl+w
    check(session.alive(), "tabs open and close")

    status = session.quit()
    check(status == 0, "the session ends cleanly", f"status {status}")

    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(data, ignore_errors=True)
    if failures:
        print(f"\n{failures} check(s) failed")
        return 1
    print("\nthe scripted session passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
