"""Filesystem operations for the file manager. No UI code lives here."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path

SORTS = ("name", "size", "mtime")


@dataclass(frozen=True)
class Entry:
    """One row in the file list."""

    path: Path
    name: str
    is_dir: bool
    is_link: bool
    size: int
    mtime: float

    @property
    def sort_name(self) -> str:
        return self.name.casefold()

    @property
    def mtime_str(self) -> str:
        return human_time(self.mtime)

    @property
    def is_executable(self) -> bool:
        return not self.is_dir and os.access(self.path, os.X_OK)


def stat_entry(path: Path) -> Entry | None:
    try:
        st = path.stat()  # follows symlinks
        lst = path.lstat()
    except OSError:
        return None
    is_link = path.is_symlink()
    try:
        is_dir = st.st_mode and os.path.isdir(path)
    except OSError:
        is_dir = False
    return Entry(
        path=path,
        name=path.name or str(path),
        is_dir=is_dir,
        is_link=is_link,
        size=0 if is_dir else st.st_size,
        mtime=st.st_mtime if not is_link else lst.st_mtime,
    )


def list_dir(path: Path, show_hidden: bool = False, sort: str = "name") -> list[Entry]:
    """List a directory. Directories come first, then the chosen sort."""
    try:
        names = os.listdir(path)
    except OSError:
        return []
    entries: list[Entry] = []
    for name in names:
        if not show_hidden and name.startswith("."):
            continue
        entry = stat_entry(path / name)
        if entry is not None:
            entries.append(entry)

    if sort == "size":
        key = lambda e: (not e.is_dir, -e.size, e.sort_name)  # noqa: E731
    elif sort == "mtime":
        key = lambda e: (not e.is_dir, -e.mtime, e.sort_name)  # noqa: E731
    else:
        key = lambda e: (not e.is_dir, e.sort_name)  # noqa: E731
    entries.sort(key=key)
    return entries


def human_size(n: int) -> str:
    if n < 0:
        return "-"
    if n < 1024:
        return f"{n} B"
    size = float(n)
    for unit in ("K", "M", "G", "T", "P"):
        size /= 1024
        if size < 1024:
            return f"{size:.1f} {unit}" if size < 10 else f"{size:.0f} {unit}"
    return f"{size:.0f} E"


def human_time(ts: float) -> str:
    now = time.time()
    try:
        lt = time.localtime(ts)
    except (OSError, ValueError):
        return "?"
    if abs(now - ts) < 60 * 60 * 24 * 180:
        return time.strftime("%Y-%m-%d %H:%M", lt)
    return time.strftime("%Y-%m-%d", lt)


_NUMBERED = re.compile(r"^(?P<base>.*) \((?P<n>\d+)\)$")


def _free(path: Path) -> bool:
    return not path.exists() and not path.is_symlink()


def unique_dest(dest: Path) -> Path:
    """Return dest if free, else ' (2)', ' (3)'... -- and never nest suffixes.

    "report.txt" -> "report (2).txt", "report (2).txt" -> "report (3).txt".
    """
    if _free(dest):
        return dest
    if dest.is_dir() and not dest.suffix:
        base, suffix, n = dest.name, "", 2
    else:
        stem, suffix = dest.stem, dest.suffix
        match = _NUMBERED.match(stem)
        if match:
            base, n = match.group("base"), int(match.group("n")) + 1
        else:
            base, n = stem, 2
    while True:
        candidate = dest.with_name(f"{base} ({n}){suffix}")
        if _free(candidate):
            return candidate
        n += 1


def _inside(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


def _copy_one(src: Path, dest: Path) -> Path:
    if src.is_dir() and not src.is_symlink():
        if _inside(dest, src):
            raise OSError(f"cannot copy {src.name} into itself")
        shutil.copytree(src, dest, symlinks=True)
    elif src.is_symlink():
        os.symlink(os.readlink(src), dest)
    else:
        shutil.copy2(src, dest)
    return dest


def _move_one(src: Path, dest: Path) -> Path:
    if src.is_dir() and _inside(dest, src):
        raise OSError(f"cannot move {src.name} into itself")
    shutil.move(str(src), str(dest))
    return dest


def transfer(
    srcs: list[Path], dest_dir: Path, move: bool = False
) -> tuple[list[tuple[Path, Path]], list[tuple[Path, str]]]:
    """Copy or move paths into dest_dir, auto-renaming on collision.

    Returns ([(source, new_path), ...], [(failed_path, error_message), ...]).
    """
    done: list[tuple[Path, Path]] = []
    failed: list[tuple[Path, str]] = []
    for src in srcs:
        if not src.exists() and not src.is_symlink():
            failed.append((src, "no longer exists"))
            continue
        try:
            same_place = src.parent.resolve() == dest_dir.resolve()
        except OSError:
            same_place = False
        if move and same_place:
            continue  # already here: moving a file into its own folder is a no-op
        try:
            target = unique_dest(dest_dir / src.name)
            if move:
                done.append((src, _move_one(src, target)))
            else:
                done.append((src, _copy_one(src, target)))
        except OSError as exc:
            failed.append((src, exc.strerror or str(exc)))
    return done, failed


def delete_paths(paths: list[Path]) -> tuple[int, list[tuple[Path, str]]]:
    removed = 0
    failed: list[tuple[Path, str]] = []
    for path in paths:
        try:
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                path.unlink()
            removed += 1
        except OSError as exc:
            failed.append((path, exc.strerror or str(exc)))
    return removed, failed


def make_dir(parent: Path, name: str) -> Path:
    target = parent / name
    target.mkdir()
    return target


def rename_path(path: Path, new_name: str) -> Path:
    target = path.with_name(new_name)
    if target.exists() and target != path:
        raise OSError(f"{new_name} already exists")
    path.rename(target)
    return target


def dir_size(path: Path, budget: int = 2000) -> int:
    """Cheap directory size: walk up to `budget` entries, ignore errors."""
    total = 0
    seen = 0
    for root, dirs, files in os.walk(path, onerror=lambda _e: None):
        for name in files:
            try:
                total += (Path(root) / name).lstat().st_size
            except OSError:
                continue
            seen += 1
            if seen >= budget:
                return total
    return total


def _clip_tool() -> tuple[list[str], str] | None:
    """Find a command that puts data on the graphical clipboard."""
    if os.environ.get("WAYLAND_DISPLAY") and shutil.which("wl-copy"):
        return (["wl-copy", "--type", "text/uri-list"], "text/uri-list")
    for cmd in ("xclip", "xsel"):
        if os.environ.get("DISPLAY") and shutil.which(cmd):
            if cmd == "xclip":
                return (["xclip", "-selection", "clipboard", "-t", "text/uri-list", "-i"], "text/uri-list")
            return (["xsel", "--clipboard", "--input"], "text/uri-list")
    return None


def copy_to_system_clipboard(paths: list[Path]) -> bool:
    """Publish the selection as file:// URIs so other GUI apps can paste it."""
    tool = _clip_tool()
    if tool is None or not paths:
        return False
    cmd, _ = tool
    payload = "".join(f"{p.resolve().as_uri()}\r\n" for p in paths) + "\r\n"
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        proc.communicate(payload.encode(), timeout=2)
        return proc.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def open_with_default(path: Path) -> bool:
    """Hand a file to the desktop's default application."""
    openers = []
    if shutil.which("xdg-open"):
        openers.append(["xdg-open", str(path)])
    if shutil.which("gio"):
        openers.append(["gio", "open", str(path)])
    for cmd in openers:
        try:
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
            return True
        except OSError:
            continue
    return False
