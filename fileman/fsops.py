"""Filesystem operations for the file manager. No UI code lives here."""

from __future__ import annotations

import os
import re
import stat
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
    mode: int = 0

    @property
    def sort_name(self) -> str:
        return self.name.casefold()

    @property
    def mtime_str(self) -> str:
        return human_time(self.mtime)

    @property
    def is_executable(self) -> bool:
        """Read from the cached mode bits: no extra syscall per row."""
        return not self.is_dir and bool(self.mode & 0o111)


def stat_entry(path: Path) -> Entry | None:
    """Metadata for one path (two syscalls; the listing path uses scandir instead)."""
    try:
        st = path.stat()  # follows symlinks
    except OSError:
        return None
    is_link = path.is_symlink()
    is_dir = stat.S_ISDIR(st.st_mode)
    return Entry(
        path=path,
        name=path.name or str(path),
        is_dir=is_dir,
        is_link=is_link,
        size=0 if is_dir else st.st_size,
        mtime=st.st_mtime,
        mode=st.st_mode,
    )


def _entry_from_direntry(dirent) -> Entry | None:
    """Build an Entry from an os.scandir result: one stat per name, no extra lookups."""
    try:
        is_link = dirent.is_symlink()
        is_dir = dirent.is_dir(follow_symlinks=True)
        info = dirent.stat(follow_symlinks=False)
    except OSError:
        return None
    path = Path(dirent.path)
    return Entry(
        path=path,
        name=dirent.name,
        is_dir=is_dir,
        is_link=is_link,
        size=0 if is_dir else info.st_size,
        mtime=info.st_mtime,
        mode=info.st_mode,
    )


def list_dir(path: Path, show_hidden: bool = False, sort: str = "name") -> list[Entry]:
    """List a directory. Directories come first, then the chosen sort.

    Uses os.scandir because the kernel already returns the file type and the (cached)
    stat, so a 20k-entry folder costs ~250 ms instead of three syscalls per name.
    """
    entries: list[Entry] = []
    try:
        with os.scandir(path) as scan:
            for dirent in scan:
                if not show_hidden and dirent.name.startswith("."):
                    continue
                entry = _entry_from_direntry(dirent)
                if entry is not None:
                    entries.append(entry)
    except OSError:
        return []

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


class Cancelled(Exception):
    """Raised inside a transfer when the caller asked to stop."""


@dataclass
class Progress:
    """One progress tick for a copy/move job."""

    index: int          # 1-based item being worked on
    total: int          # number of top-level items
    path: Path          # the item (or file inside it) being copied right now
    bytes_done: int     # across the whole job
    bytes_total: int    # 0 when unknown
    move: bool = False
    finished: bool = False

    @property
    def fraction(self) -> float:
        if self.bytes_total > 0:
            return min(1.0, self.bytes_done / self.bytes_total)
        return min(1.0, self.index / self.total) if self.total else 0.0


CHUNK = 1 << 20  # 1 MiB


def _tree_bytes(path: Path, cancel=None) -> int:
    """Bytes under a path, cheaply (symlinks are not followed)."""
    if path.is_symlink():
        return 0
    if path.is_dir():
        total = 0
        for root, _dirs, files in os.walk(path, onerror=lambda _e: None):
            for name in files:
                try:
                    total += (Path(root) / name).lstat().st_size
                except OSError:
                    continue
            if cancel is not None and cancel.is_set():
                break
        return total
    try:
        return path.lstat().st_size
    except OSError:
        return 0


class _Job:
    """Tracks bytes/items for one transfer and throttles progress callbacks."""

    def __init__(self, srcs: list[Path], move: bool, on_progress, cancel) -> None:
        self.total = len(srcs)
        self.index = 1
        self.move = move
        self.on_progress = on_progress
        self.cancel = cancel
        self.bytes_done = 0
        self.bytes_total = sum(_tree_bytes(src, cancel) for src in srcs)
        self.path: Path = srcs[0] if srcs else Path(".")
        self._last_emit = 0.0

    def cancelled(self) -> bool:
        return self.cancel is not None and self.cancel.is_set()

    def item(self, path: Path, index: int) -> None:
        self.index = index
        self.path = path
        self.emit(force=True)

    def add(self, n: int) -> None:
        self.bytes_done += n
        self.emit()

    def emit(self, force: bool = False) -> None:
        if self.on_progress is None:
            return
        now = time.monotonic()
        if not force and now - self._last_emit < 0.1:  # ~10 updates a second is plenty
            return
        self._last_emit = now
        self.on_progress(
            Progress(
                index=self.index,
                total=self.total,
                path=self.path,
                bytes_done=self.bytes_done,
                bytes_total=self.bytes_total,
                move=self.move,
            )
        )

    def finish(self) -> None:
        if self.on_progress is None:
            return
        self.on_progress(
            Progress(
                index=self.total,
                total=self.total,
                path=self.path,
                bytes_done=self.bytes_done,
                bytes_total=self.bytes_total or self.bytes_done,
                move=self.move,
                finished=True,
            )
        )


def _stream_copy(src: Path, dst: Path, job: _Job) -> None:
    with open(src, "rb") as handle_in, open(dst, "wb") as handle_out:
        while True:
            if job.cancelled():
                raise Cancelled
            chunk = handle_in.read(CHUNK)
            if not chunk:
                break
            handle_out.write(chunk)
            job.add(len(chunk))
    shutil.copystat(src, dst, follow_symlinks=False)


def _copy_tree(src: Path, dst: Path, job: _Job) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for root, dirs, files in os.walk(src, onerror=lambda _e: None):
        base = Path(root)
        rel = base.relative_to(src)
        target_root = dst if str(rel) == "." else dst / rel
        target_root.mkdir(parents=True, exist_ok=True)
        for name in list(dirs):
            link = base / name
            if link.is_symlink():
                os.symlink(os.readlink(link), target_root / name)
                dirs.remove(name)
        for name in files:
            if job.cancelled():
                raise Cancelled
            source = base / name
            target = target_root / name
            if source.is_symlink():
                os.symlink(os.readlink(source), target)
            else:
                _stream_copy(source, target, job)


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
    srcs: list[Path],
    dest_dir: Path,
    move: bool = False,
    on_progress=None,
    cancel=None,
    on_conflict=None,
) -> tuple[list[tuple[Path, Path]], list[tuple[Path, str]]]:
    """Copy or move paths into dest_dir, auto-renaming on collision.

    Reports throttled `Progress` objects through `on_progress` and stops early when
    the `cancel` event is set (already-finished items stay). When a name already exists,
    `on_conflict(source, target)` is asked and returns one of keep / replace / skip /
    keep-all / replace-all / skip-all / cancel. Returns
    ([(source, new_path), ...], [(failed_path, error_message), ...]).
    """
    done: list[tuple[Path, Path]] = []
    failed: list[tuple[Path, str]] = []
    job = _Job(srcs, move, on_progress, cancel)
    blanket: str | None = None
    for number, src in enumerate(srcs, start=1):
        if job.cancelled():
            failed.extend((rest, "cancelled") for rest in srcs[number - 1 :])
            break
        job.item(src, number)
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
            wanted = dest_dir / src.name
            clash = wanted.exists() or wanted.is_symlink()
            choice = "keep"
            if clash and on_conflict is not None:
                if blanket is None:
                    choice = on_conflict(src, wanted) or "keep"
                    if choice in ("keep-all", "replace-all", "skip-all"):
                        blanket = choice.rsplit("-", 1)[0]
                        choice = blanket
                else:
                    choice = blanket
            if choice == "cancel":
                failed.extend((rest, "cancelled") for rest in srcs[number - 1 :])
                break
            if choice == "skip":
                failed.append((src, "skipped"))
                continue
            if choice == "replace":
                if _same_path(src, wanted):
                    choice = "keep"  # never delete the source by replacing itself
                else:
                    _remove_existing(wanted)
            target = wanted if choice == "replace" else unique_dest(wanted)
            if src.is_dir() and not src.is_symlink() and _inside(target, src):
                raise OSError(f"cannot copy {src.name} into itself")
            if move and _same_device(src, dest_dir):
                os.replace(src, target)  # same filesystem: instant, no bytes to count
                job.add(_tree_bytes(target))
                done.append((src, target))
            elif move:
                # cross-device move: copy with progress, then drop the source
                if src.is_dir() and not src.is_symlink():
                    _copy_tree(src, target, job)
                    shutil.rmtree(src)
                else:
                    _stream_copy(src, target, job)
                    src.unlink()
                done.append((src, target))
            elif src.is_dir() and not src.is_symlink():
                _copy_tree(src, target, job)
                done.append((src, target))
            elif src.is_symlink():
                os.symlink(os.readlink(src), target)
                done.append((src, target))
            else:
                _stream_copy(src, target, job)
                done.append((src, target))
        except Cancelled:
            failed.append((src, "cancelled"))
            failed.extend((rest, "cancelled") for rest in srcs[number:])
            break
        except OSError as exc:
            failed.append((src, exc.strerror or str(exc)))
    job.finish()
    return done, failed


def _same_path(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return False


def _remove_existing(path: Path) -> None:
    """Clear the way for a replace, without following symlinks."""
    if path.is_symlink() or not path.is_dir():
        path.unlink()
    else:
        shutil.rmtree(path)


def _same_device(a: Path, b: Path) -> bool:
    try:
        return os.stat(a).st_dev == os.stat(b).st_dev
    except OSError:
        return False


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
