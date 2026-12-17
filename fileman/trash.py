"""Freedesktop trash support: delete is restorable, also from GUI file managers.

The layout is the standard one, so Nautilus/Dolphin/Files see the same trash:

    ~/.local/share/Trash/files/<name>
    ~/.local/share/Trash/info/<name>.trashinfo
"""

from __future__ import annotations

import configparser
import os
import shutil
import time
from pathlib import Path
from urllib.parse import quote, unquote

from .fsops import unique_dest


def trash_home() -> Path:
    data = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(data) / "Trash"


def _dirs() -> tuple[Path, Path]:
    home = trash_home()
    files, info = home / "files", home / "info"
    files.mkdir(parents=True, exist_ok=True)
    info.mkdir(parents=True, exist_ok=True)
    return files, info


def _info_text(original: Path) -> str:
    stamp = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime())
    return f"[Trash Info]\nPath={quote(str(original), safe='/')}\nDeletionDate={stamp}\n"


def trash_paths(paths: list[Path]) -> tuple[list[Path], list[tuple[Path, str]]]:
    """Move paths into the trash. Returns (trashed paths, [(path, error)])."""
    files, info = _dirs()
    trashed: list[Path] = []
    failed: list[tuple[Path, str]] = []
    for src in paths:
        try:
            original = src.resolve()
            target = unique_dest(files / src.name)
            shutil.move(str(src), str(target))
            (info / f"{target.name}.trashinfo").write_text(_info_text(original))
            trashed.append(target)
        except OSError as exc:
            failed.append((src, exc.strerror or str(exc)))
    return trashed, failed


def original_path(trashed: Path) -> Path | None:
    """Read back where a trashed item came from."""
    info = trash_home() / "info" / f"{trashed.name}.trashinfo"
    try:
        parser = configparser.ConfigParser()
        parser.read(info)
        raw = parser["Trash Info"]["Path"]
    except (OSError, KeyError, configparser.Error):
        return None
    return Path(unquote(raw))


def restore_paths(trashed: list[Path]) -> tuple[list[Path], list[tuple[Path, str]]]:
    """Put trashed items back where they came from. Returns (restored, failures)."""
    home_files = trash_home() / "files"
    restored: list[Path] = []
    failed: list[tuple[Path, str]] = []
    for item in trashed:
        original = original_path(item)
        if original is None:
            failed.append((item, "no .trashinfo record"))
            continue
        try:
            original.parent.mkdir(parents=True, exist_ok=True)
            target = unique_dest(original)
            shutil.move(str(item), str(target))
            (trash_home() / "info" / f"{item.name}.trashinfo").unlink(missing_ok=True)
            restored.append(target)
        except OSError as exc:
            failed.append((item, exc.strerror or str(exc)))
    _ = home_files
    return restored, failed


def trash_entries() -> list[Path]:
    """Everything currently in the trash (newest first)."""
    files = trash_home() / "files"
    if not files.is_dir():
        return []
    items = [p for p in files.iterdir()]
    items.sort(key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True)
    return items


def empty_trash() -> tuple[int, list[tuple[Path, str]]]:
    removed = 0
    failed: list[tuple[Path, str]] = []
    for item in trash_entries():
        try:
            if item.is_dir() and not item.is_symlink():
                shutil.rmtree(item)
            else:
                item.unlink()
            (trash_home() / "info" / f"{item.name}.trashinfo").unlink(missing_ok=True)
            removed += 1
        except OSError as exc:
            failed.append((item, exc.strerror or str(exc)))
    return removed, failed
