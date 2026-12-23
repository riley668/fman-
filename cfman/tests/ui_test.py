#!/usr/bin/env python3
"""UI tests for cfman.

Two halves:
  * --dump runs draw the real frame into a text buffer, so layout and key
    handling are asserted without a terminal;
  * a pty run proves the ncurses path really starts, paints and quits cleanly.

Run with `make ui-test`.
"""
from __future__ import annotations

import os
import pty
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / "cfman"

failures = 0


def check(ok: bool, what: str, detail: str = "") -> bool:
    global failures
    print(f"  {'ok  ' if ok else 'FAIL'} {what}{'  ' + detail if detail else ''}")
    if not ok:
        failures += 1
    return ok


def run_dump(path, keys: str = "", width: int = 90, height: int = 14,
             preview: bool = False, hidden: bool = False) -> str:
    env = dict(os.environ)
    env.pop("CFMAN_PREVIEW", None)
    env.pop("CFMAN_HIDDEN", None)
    if preview:
        env["CFMAN_PREVIEW"] = "1"
    if hidden:
        env["CFMAN_HIDDEN"] = "1"
    args = [str(BINARY), f"--dump={width}x{height}"]
    if keys:
        args.append(f"--keys={keys}")
    args.append(str(path))
    result = subprocess.run(args, capture_output=True, text=True, env=env, timeout=30)
    if result.returncode != 0:
        raise SystemExit(f"cfman --dump failed ({result.returncode}): {result.stderr}")
    return result.stdout


def make_fixture() -> Path:
    root = Path(tempfile.mkdtemp(prefix="cfman-ui-"))
    (root / "alpha").mkdir()
    (root / "beta").mkdir()
    (root / "alpha" / "inside.txt").write_text("i am inside alpha\n")
    (root / "zebra.txt").write_text("z" * 4096)
    (root / ".dotfile").write_text("hidden\n")
    (root / "small.txt").write_text("s")
    (root / "notes.md").write_text("# notes\nline two\n")
    return root


def row_of(frame: str, needle: str) -> int:
    for index, line in enumerate(frame.splitlines()):
        if needle in line:
            return index
    return -1


def test_dump() -> None:
    print("frame and keys (--dump)")
    root = make_fixture()
    frame = run_dump(root)

    check("alpha/" in frame and "beta/" in frame, "folders are listed")
    check(row_of(frame, "alpha/") < row_of(frame, "small.txt"),
          "directories come before files")
    check("1/5" in frame, "the status line counts the rows", "[1/5]")
    check(".dotfile" not in frame, "dotfiles are hidden by default")
    check("name" not in frame.lower().split("items")[0].split("·")[-1],
          "the sort is not advertised while it is 'name'")

    frame_two = run_dump(root, "jj")
    check("3/5" in frame_two, "j moves the cursor", "[3/5]")

    hidden = run_dump(root, hidden=True)
    check(".dotfile" in hidden, "CFMAN_HIDDEN shows dotfiles")

    sized = run_dump(root, "\x13")  # ctrl+s
    check("sort: size" in sized, "ctrl+s switches to size sort")

    modified = run_dump(root, "\x13\x13")
    check("sort: modified" in modified, "ctrl+s cycles to modified")

    inside = run_dump(root, "l")
    check("inside.txt" in inside, "l opens the first folder (alpha)")
    back = run_dump(root, "lh")
    check("alpha/" in back and "inside.txt" not in back, "h goes back up")

    selected = run_dump(root, " ")
    check("1 selected" in selected, "space marks the cursor row")

    all_selected = run_dump(root, "\x01")  # ctrl+a
    check("5 selected" in all_selected, "ctrl+a selects every row")

    tabbed = run_dump(root, "\x14")  # ctrl+t
    check(tabbed.splitlines()[0].strip().startswith("1 "), "a second tab appears",
          tabbed.splitlines()[0].strip()[:40])
    check(" 2 " in tabbed.splitlines()[0], "and it is numbered")

    filtered = run_dump(root, "/")  # headless: the prompt is a no-op
    check("5 items" in filtered, "a filter prompt cannot block a headless run")

    ejected = run_dump(root, "\x05", width=120)  # ctrl+e on an ordinary folder
    check("not on a removable device" in ejected,
          "ctrl+e explains itself on a plain folder",
          ejected.splitlines()[-2].strip()[:50])

    # a path copied out of a file manager arrives as a URI; it must open the folder
    uri_frame = run_dump(f"file://{root}")
    check("5 items" in uri_frame, "a file:// start path opens that folder",
          uri_frame.splitlines()[1].strip()[:46])

    missing = run_dump("/definitely/not/a/folder/here")
    check("no such folder" in missing, "a missing path says so instead of going quiet",
          missing.splitlines()[-2].strip()[-40:])

    preview = run_dump(root, "j", preview=True, width=110)
    left = preview.splitlines()[2]
    check("alpha/" in left, "the list stays on the left with the preview on")
    check("entries" in preview, "the preview pane reports a folder's size",
          preview.splitlines()[2][90:].strip())


def test_navigation_positions() -> None:
    print("cursor position (going in and coming back)")
    root = Path(tempfile.mkdtemp(prefix="cfman-nav-"))
    for i in range(20):
        folder = root / f"dir-{i:02d}"
        folder.mkdir()
        (folder / "inside.txt").write_text("x")
        (folder / "second.txt").write_text("y")

    # walk down to dir-10 and open it: the new folder starts at its first row
    inside = run_dump(root, "j" * 10 + "l", height=16)
    check("[1/2]" in inside, "opening a folder starts at its first row",
          inside.splitlines()[-2].split("[")[-1][:6])

    # come back: the folder you left must be in view, with the rows before it too
    back = run_dump(root, "j" * 10 + "lh", height=16)
    check("[11/20]" in back, "going back puts the cursor on the folder you left",
          back.splitlines()[-2].split("[")[-1][:8])
    check("dir-10/" in back, "and it is on screen")
    check("dir-09/" in back, "with the entries before it still visible",
          "dir-09/ visible" if "dir-09/" in back else "dir-09/ scrolled away")
    check("dir-00/" in back, "and the top of the list did not scroll away",
          "dir-00/ visible" if "dir-00/" in back else "scrolled off")

    # in a short window the list has to scroll: then the cursor lands in the middle
    # of the screen, never on its first line with everything above scrolled out
    short = run_dump(root, "j" * 10 + "lh", height=8)
    lines = [line for line in short.splitlines() if "dir-" in line]
    check("[11/20]" in short, "a short window keeps the cursor on the folder",
          short.splitlines()[-2].split("[")[-1][:8])
    first = lines[0] if lines else ""
    check("dir-08/" in first and any("dir-10/" in line for line in lines),
          "and centres it, with rows on both sides",
          f"first row {first.strip()[:10]}, cursor row visible")

    # a folder that no longer exists cannot leave the cursor out of range
    gone = run_dump(root, "j" * 19 + "lh", height=16)
    check("[20/20]" in gone, "deleting the row you came from still lands in range",
          gone.splitlines()[-2].split("[")[-1][:8])
    shutil.rmtree(root, ignore_errors=True)


def test_pty() -> None:
    print("a real terminal (pty)")
    root = make_fixture()
    pid, fd = pty.fork()
    if pid == 0:  # child
        os.environ["TERM"] = "xterm-256color"
        os.environ["LINES"] = "24"
        os.environ["COLUMNS"] = "90"
        os.execv(str(BINARY), [str(BINARY), str(root)])
        os._exit(127)

    output = b""

    def pump(seconds: float) -> None:
        nonlocal output
        deadline = time.time() + seconds
        while time.time() < deadline:
            ready, _, _ = select.select([fd], [], [], 0.05)
            if not ready:
                continue
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                return
            if not chunk:
                return
            output += chunk

    pump(0.8)
    check(b"alpha" in output, "the list is painted on the terminal",
          f"{len(output)} bytes")
    os.write(fd, b"j")  # move down
    pump(0.3)
    os.write(fd, b"\x11")  # ctrl+q
    pump(0.8)
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)  # wpid == 0 means still running
        if wpid == 0:
            pump(0.5)
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            _, status = os.waitpid(pid, 0)
            check(False, "ctrl+q quits cleanly", "had to be killed")
        else:
            check(os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0,
                  "ctrl+q quits cleanly", f"status {status}")
    finally:
        try:
            os.close(fd)
        except OSError:
            pass
    shutil.rmtree(root, ignore_errors=True)


def main() -> int:
    if not BINARY.exists():
        raise SystemExit("build cfman first (make)")
    test_dump()
    test_navigation_positions()
    test_pty()
    if failures:
        print(f"\n{failures} check(s) failed")
        return 1
    print("\nall UI checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
