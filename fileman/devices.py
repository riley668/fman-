"""Device detection and mounting: USB sticks over udisks2, phones over gvfs/MTP.

Everything that touches the outside world goes through `_run`, so tests can swap it
out and check the parsing and the mounting decisions without any real hardware.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote

ANDROID_VENDORS = {
    "18d1": "Google",
    "04e8": "Samsung",
    "22b8": "Motorola",
    "0fce": "Sony",
    "2717": "Xiaomi",
    "2a70": "OnePlus",
    "12d1": "Huawei",
    "1004": "LG",
    "339b": "Qualcomm",
    "2916": "Yota",
}


def _run(cmd: list[str], timeout: float = 8.0) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, proc.stdout, proc.stderr
    except (OSError, subprocess.SubprocessError) as exc:
        return 1, "", str(exc)


@dataclass
class Device:
    """One mounted (or mountable) thing worth opening a tab on."""

    name: str
    path: Path | None
    kind: str = "usb"  # usb | phone | other
    device: str = ""
    uri: str = ""
    unmounted: bool = field(default=False)

    @property
    def label(self) -> str:
        icon = "📱" if self.kind == "phone" else "▸"
        return f"{icon} {self.name}"


# --------------------------------------------------------------------- parsing


def parse_lsblk(payload: str) -> list[dict]:
    """Pull removable filesystems out of `lsblk -J` output."""
    try:
        data = json.loads(payload or "{}")
    except json.JSONDecodeError:
        return []
    found: list[dict] = []

    def walk(node: dict) -> None:
        for child in node.get("children") or []:
            walk(child)
        fstype = (node.get("fstype") or "").strip()
        if not fstype or fstype in ("swap", "crypto_LUKS"):
            return
        hotplug = str(node.get("hotplug", "0")) in ("1", "True", "true")
        removable = str(node.get("rm", "0")) in ("1", "True", "true")
        if not (hotplug or removable):
            return
        mounts = node.get("mountpoints") or node.get("mountpoint") or []
        if isinstance(mounts, str):
            mounts = [mounts]
        mount = next((m for m in mounts if m), "")
        found.append(
            {
                "name": (node.get("label") or node.get("name") or "device").strip(),
                "device": node.get("path") or f"/dev/{node.get('name', '')}",
                "fstype": fstype,
                "size": (node.get("size") or "").strip(),
                "mount": mount,
            }
        )

    for node in data.get("blockdevices") or []:
        walk(node)
    return found


def parse_gio_mounts(payload: str) -> list[dict]:
    """Pull MTP/phone mounts out of `gio mount -l` output."""
    found: list[dict] = []
    current: dict = {}
    for raw in (payload or "").splitlines():
        line = raw.strip()
        if line.startswith("Mount("):
            if current.get("uri"):
                found.append(current)
            current = {"name": "", "uri": ""}
            if "→" in line:
                label = line.split("→", 1)[1].strip()
                uri = label.rsplit(" ", 1)[-1]
                current["name"] = label.rsplit(" ", 1)[0].strip() or "phone"
                current["uri"] = uri
        elif line.startswith("activation_root=") and current:
            current["uri"] = line.split("=", 1)[1].strip()
    if current.get("uri"):
        found.append(current)
    return [m for m in found if m["uri"].startswith(("mtp:", "gphoto2:"))]


def parse_lsusb(payload: str) -> list[dict]:
    """Read `lsusb` lines: Bus 003 Device 007: ID 18d1:4ee1 Google Pixel (MTP)."""
    devices = []
    for line in (payload or "").splitlines():
        parts = line.split()
        if "ID" not in parts:
            continue
        at = parts.index("ID")
        if at + 1 >= len(parts):
            continue
        vendor_id, _, product_id = parts[at + 1].partition(":")
        bus = parts[1] if len(parts) > 1 else "?"
        devnum = parts[3].rstrip(":") if len(parts) > 3 else "?"
        devices.append(
            {
                "id": f"{bus}-{devnum}",
                "bus": bus,
                "dev": devnum,
                "vendor": vendor_id.lower(),
                "product": product_id.lower(),
                "description": " ".join(parts[at + 2 :]),
                "android": vendor_id.lower() in ANDROID_VENDORS,
            }
        )
    return devices


def gvfs_root() -> Path:
    return Path(f"/run/user/{os.getuid()}/gvfs")


def gvfs_mounts() -> list[dict]:
    """Mounted gvfs shares (phones show up here as plain folders)."""
    root = gvfs_root()
    if not root.is_dir():
        return []
    mounts = []
    try:
        for entry in sorted(root.iterdir()):
            if not entry.is_dir():
                continue
            kind = "phone" if entry.name.startswith(("mtp:", "gphoto2:")) else "other"
            mounts.append({"name": _gvfs_label(entry.name), "path": str(entry), "kind": kind})
    except OSError:
        return []
    return mounts


def _gvfs_label(name: str) -> str:
    """Readable name for a gvfs mount folder, used when no volume name is known."""
    raw = unquote(name.split("=", 1)[-1] if "=" in name else name)
    if raw.startswith("["):
        return f"Phone {raw.strip('[]')}"
    cleaned = raw.replace("_", " ").strip()
    return cleaned.split("-")[0] or name


# ------------------------------------------------------------------- mounting


def removable_devices() -> list[dict]:
    rc, out, _ = _run(["lsblk", "-J", "-o", "NAME,PATH,LABEL,FSTYPE,SIZE,TYPE,RM,HOTPLUG,MOUNTPOINTS"])
    if rc != 0 or not out.strip():
        return []
    return parse_lsblk(out)


def mount_device(device: str) -> Path | None:
    """`udisksctl mount -b /dev/sdb1`, then return where it landed."""
    rc, out, err = _run(["udisksctl", "mount", "-b", device])
    if rc != 0:
        return None
    text = f"{out}\n{err}"
    candidates: list[str] = []
    match = re.search(r"\bat\s+(\S+)", text)
    if match:
        candidates.append(match.group(1).strip("'\".,"))
    candidates += [token.strip("'\".,") for token in text.split() if token.startswith("/")]
    for candidate in candidates:
        if candidate.startswith("/dev/"):
            continue
        if Path(candidate).is_dir():
            return Path(candidate)
    # udisks sometimes stays quiet about the path: ask lsblk for this exact device
    rc, out, _ = _run(["lsblk", "-J", "-o", "PATH,MOUNTPOINTS", device])
    for path in _mountpoints_for_device(out, device):
        if Path(path).is_dir():
            return Path(path)
    return None


def _mountpoints_for_device(payload: str, device: str) -> list[str]:
    try:
        data = json.loads(payload or "{}")
    except json.JSONDecodeError:
        return []
    found: list[str] = []

    def walk(node: dict) -> None:
        mounts = node.get("mountpoints") or node.get("mountpoint") or []
        if isinstance(mounts, str):
            mounts = [mounts]
        if node.get("path") == device or node.get("name") == Path(device).name:
            found.extend(m for m in mounts if m)
        for child in node.get("children") or []:
            walk(child)

    for node in data.get("blockdevices") or []:
        walk(node)
    return found


def unmount_path(device: str) -> bool:
    rc, _, _ = _run(["udisksctl", "unmount", "-b", device])
    return rc == 0


def unmount_any(path: Path) -> bool:
    """Unmount whatever is at `path`: a udisks partition or a gvfs mount."""
    for entry in removable_devices():
        if entry["mount"] and Path(entry["mount"]) == path:
            return unmount_path(entry["device"])
    for mount in gvfs_mounts():
        if Path(mount["path"]) != path:
            continue
        uri = gvfs_uri_from_dirname(Path(mount["path"]).name)
        if uri and shutil.which("gio"):
            rc, _, _ = _run(["gio", "mount", "-u", uri], timeout=15)
            if rc == 0:
                return True
        if shutil.which("fusermount3"):
            rc, _, _ = _run(["fusermount3", "-u", str(path)])
            return rc == 0
    return False


def mtp_volume_names() -> list[str]:
    """Friendly names gvfs has for attached phones, e.g. ['Redmi Note 13']."""
    rc, out, _ = _run(["gio", "mount", "-l"])
    if rc != 0:
        return []
    names: list[str] = []
    pending: str | None = None
    for raw in (out or "").splitlines():
        line = raw.strip()
        if line.startswith("Volume(") and ":" in line:
            pending = line.split(":", 1)[1].strip()
        elif line.startswith("Type:") and pending is not None:
            if "MonitorMTP" in line or "MonitorGPhoto2" in line:
                names.append(pending)
            pending = None
    return names


def phone_uris(usb_devices: list[dict] | None = None) -> list[str]:
    """`mtp://[usb:003,013]/` for each attached phone -- the form gvfs accepts.

    Bare `mtp://` is rejected by gvfs ("No device specified"), so the USB address
    from lsusb is required.
    """
    if usb_devices is None:
        usb_devices = parse_lsusb(_run(["lsusb"])[1])
    uris: list[str] = []
    for device in usb_devices:
        if not device.get("android"):
            continue
        bus, dev = device.get("bus", ""), device.get("dev", "")
        if not bus or not dev:
            continue
        address = f"[usb:{int(bus):03d},{int(dev):03d}]"
        uris.append(f"mtp://{address}/")
        uris.append(f"gphoto2://{address}/")
    return uris


def mount_phones(usb_devices: list[dict] | None = None, timeout: float = 10.0) -> bool:
    """Mount the attached phone with gvfs. Returns True if anything mounted.

    libmtp can wedge (PTP_ERROR_IO) when the phone is locked or a stale session is
    open, and then `gio mount` blocks, so every attempt has a hard timeout.
    """
    if not shutil.which("gio"):
        return False
    if any(m["kind"] == "phone" for m in gvfs_mounts()):
        return False  # already mounted
    for uri in phone_uris(usb_devices):
        rc, _, _ = _run(["gio", "mount", uri], timeout=timeout)
        if rc != 0:
            continue
        # gio can return before the fuse mount shows up, so give it a moment
        for _ in range(15):
            if any(m["kind"] == "phone" for m in gvfs_mounts()):
                return True
            time.sleep(0.2)
    return False


def gvfs_uri_from_dirname(name: str) -> str | None:
    """Turn a /run/user/N/gvfs folder name back into a mount URI."""
    if ":" not in name:
        return None
    scheme, rest = name.split(":", 1)
    host = rest[5:] if rest.startswith("host=") else rest
    return f"{scheme}://{unquote(host)}/"


# -------------------------------------------------------------------- watcher


class DeviceWatcher(threading.Thread):
    """Polls for plugged-in storage and phones, mounts them, and reports what is new."""

    def __init__(self, notify, interval: float = 2.0, phone_retry: float = 12.0) -> None:
        super().__init__(daemon=True, name="fman-devices")
        self.notify = notify  # called with a Device
        self.interval = interval
        self.phone_retry = phone_retry
        self._stop = threading.Event()
        self.seen_paths: set[str] = set()
        self.seen_usb: set[str] = set()
        self.first_pass = True
        self._last_phone_try = 0.0
        self._phone_failures = 0
        self._mounted_here: set[str] = set()

    def stop(self) -> None:
        self._stop.set()

    def run(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                for device in self.poll_once():
                    self.notify(device)
            except Exception:  # keep the watcher alive no matter what
                continue

    def _seed(self) -> None:
        self.seen_paths = {m["path"] for m in gvfs_mounts()}
        self.seen_paths |= {d["mount"] for d in removable_devices() if d["mount"]}
        self.seen_usb = {d["id"] for d in parse_lsusb(_run(["lsusb"])[1])}

    def poll_once(self) -> list[Device]:
        appeared: list[Device] = []
        phone_names = mtp_volume_names()

        # 1. an unmounted USB stick/SD card is attached: mount it
        for part in removable_devices():
            if part["mount"]:
                continue
            landed = mount_device(part["device"])
            if landed is not None:
                self.seen_paths.add(str(landed))
                self._mounted_here.add(str(landed))
                appeared.append(
                    Device(name=part["name"], path=landed, kind="usb", device=part["device"])
                )

        # 2. a phone is attached but not mounted: ask gvfs for it. This also covers a
        #    phone that was already plugged in when fman started, and retries later in
        #    case the phone was still in charge-only mode the first time.
        usb = parse_lsusb(_run(["lsusb"])[1])
        self.seen_usb |= {d["id"] for d in usb}
        phones = [d for d in usb if d.get("android")]
        now = time.monotonic()
        wait = min(90.0, self.phone_retry * (2 ** min(self._phone_failures, 3)))
        if phones and now - self._last_phone_try >= wait:
            self._last_phone_try = now
            if mount_phones(usb):
                self._phone_failures = 0
                phone_names = mtp_volume_names() or phone_names
            else:
                self._phone_failures += 1

        # 3. report anything that is mounted but was not known before
        mounts = gvfs_mounts() + [
            {"name": d["name"], "path": d["mount"], "kind": "usb"}
            for d in removable_devices()
            if d["mount"]
        ]
        for mount in mounts:
            path = mount["path"]
            if path in self.seen_paths:
                continue
            self.seen_paths.add(path)
            # on the very first look only report things we mounted ourselves or a
            # phone that was already attached, so opening fman does not spray tabs
            # for the drives that were already sitting there
            already_ours = path in self._mounted_here or mount["kind"] == "phone"
            if self.first_pass and not already_ours:
                continue
            name = mount["name"]
            if mount["kind"] == "phone":
                name = phone_names[0] if phone_names else name
            appeared.append(Device(name=name, path=Path(path), kind=mount["kind"]))
        self.first_pass = False
        return appeared

    def forget(self, path: Path) -> None:
        self.seen_paths.discard(str(path))
        self._mounted_here.discard(str(path))
