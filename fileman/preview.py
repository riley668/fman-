"""Preview pane content: text head, image dimensions, file facts. No dependencies."""

from __future__ import annotations

import os
import stat
import struct
from pathlib import Path

from rich.text import Text

from .fsops import human_size, human_time

TEXT_LIMIT = 8192
MAX_LINES = 200


def _image_size(path: Path) -> tuple[int, int, str] | None:
    """Read a PNG/JPEG/GIF/WebP header for its pixel size (cheap, no decoder)."""
    try:
        with path.open("rb") as fh:
            head = fh.read(32)
            if head.startswith(b"\x89PNG\r\n\x1a\n"):
                width, height = struct.unpack(">II", head[16:24])
                return width, height, "PNG"
            if head.startswith(b"GIF8"):
                width, height = struct.unpack("<HH", head[6:10])
                return width, height, "GIF"
            if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
                return _webp_size(fh)
            if head.startswith(b"\xff\xd8"):
                return _jpeg_size(fh)
    except (OSError, struct.error):
        return None
    return None


def _webp_size(fh) -> tuple[int, int, str] | None:
    fh.seek(12)
    chunk = fh.read(16)
    if chunk[:4] == b"VP8X":
        width = 1 + int.from_bytes(chunk[8:11], "little")
        height = 1 + int.from_bytes(chunk[11:14], "little")
        return width, height, "WebP"
    try:
        fh.seek(26)
        data = fh.read(4)
        width = struct.unpack("<H", data[:2])[0] & 0x3FFF
        height = struct.unpack("<H", data[2:4])[0] & 0x3FFF
        return width, height, "WebP"
    except (OSError, struct.error):
        return None


def _jpeg_size(fh) -> tuple[int, int, str] | None:
    fh.seek(2)
    while True:
        marker = fh.read(2)
        if len(marker) < 2 or marker[0] != 0xFF:
            return None
        if marker[1] in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB):
            fh.read(3)
            data = fh.read(4)
            if len(data) < 4:
                return None
            height, width = struct.unpack(">HH", data)
            return width, height, "JPEG"
        length_bytes = fh.read(2)
        if len(length_bytes) < 2:
            return None
        length = struct.unpack(">H", length_bytes)[0]
        if length < 2:
            return None
        fh.seek(length - 2, os.SEEK_CUR)


def _is_text(path: Path) -> str | None:
    """Return decoded text if the file looks like text, else None."""
    try:
        with path.open("rb") as fh:
            chunk = fh.read(TEXT_LIMIT)
    except OSError:
        return None
    if b"\x00" in chunk:
        return None
    try:
        return chunk.decode("utf-8", errors="replace")
    except Exception:  # pragma: no cover - defensive
        return None


def _perms(path: str) -> str:
    try:
        return stat.filemode(os.lstat(path).st_mode)
    except OSError:
        return "?"


def preview(path: Path, width: int = 40) -> Text:
    """Build the preview pane body for one path."""
    out = Text(no_wrap=True, overflow="ellipsis", end="")
    try:
        st = path.stat()
    except OSError as exc:
        out.append(f"cannot read: {exc.strerror or exc}", style="red")
        return out

    out.append(path.name, style="bold")
    out.append("\n\n")
    if path.is_dir():
        try:
            count = sum(1 for _ in os.scandir(path))
            out.append(f"{count} entries", style="dim")
        except OSError:
            out.append("unreadable folder", style="dim")
        out.append("\n")
    else:
        out.append(f"{human_size(st.st_size)}", style="dim")
        out.append("\n")
    out.append(f"modified {human_time(st.st_mtime)}", style="dim")
    out.append("\n")
    out.append(f"{_perms(str(path))}", style="dim")
    out.append("\n")
    if path.is_symlink():
        try:
            out.append(f"→ {os.readlink(path)}", style="magenta")
            out.append("\n")
        except OSError:
            pass

    if not path.is_dir():
        size = _image_size(path)
        if size:
            w, h, kind = size
            out.append(f"\n{kind} {w}×{h} px\n", style="cyan")
            return out
        text = _is_text(path)
        out.append("\n")
        if text is None:
            out.append("binary file", style="yellow")
            return out
        lines = text.splitlines()[:MAX_LINES]
        if not lines:
            out.append("empty file", style="dim")
            return out
        inner = max(10, width - 2)
        for line in lines:
            line = line.replace("\t", "    ")
            out.append(line[:inner], style="")
            out.append("\n")
    return out
