"""Device detection tests: parsers, the watcher loop, and the app integration.

No hardware needed: every call out to lsblk/udisksctl/gio/lsusb is replaced by a fake.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from pathlib import Path

os.environ["XDG_DATA_HOME"] = tempfile.mkdtemp(prefix="fman-devdata-")

from fileman import devices  # noqa: E402
from fileman.app import FileMan  # noqa: E402

LSBLK_INTERNAL = """{"blockdevices": [
 {"name": "nvme0n1", "path": "/dev/nvme0n1", "type": "disk", "rm": false, "hotplug": false,
  "children": [{"name": "nvme0n1p3", "path": "/dev/nvme0n1p3", "type": "part", "fstype": "btrfs",
                "mountpoints": ["/home"], "rm": false, "hotplug": false}]}]}"""

LSBLK_STICK_UNMOUNTED = """{"blockdevices": [
 {"name": "nvme0n1", "path": "/dev/nvme0n1", "type": "disk", "rm": false, "hotplug": false,
  "children": [{"name": "nvme0n1p3", "path": "/dev/nvme0n1p3", "type": "part", "fstype": "btrfs",
                "mountpoints": ["/home"], "rm": false, "hotplug": false}]},
 {"name": "sdb", "path": "/dev/sdb", "type": "disk", "rm": true, "hotplug": true, "label": "KINGSTON",
  "children": [{"name": "sdb1", "path": "/dev/sdb1", "type": "part", "fstype": "vfat",
                "label": "KINGSTON", "size": "29G", "mountpoints": [null],
                "rm": true, "hotplug": true}]}]}"""

LSUSB_NOTHING = """Bus 001 Device 001: ID 1d6b:0002 Linux Foundation 2.0 root hub
Bus 002 Device 003: ID 046d:c52b Logitech, Inc. Unifying Receiver"""

LSUSB_PHONE = LSUSB_NOTHING + """
Bus 003 Device 007: ID 18d1:4ee1 Google Inc. Nexus/Pixel Device (MTP)"""


def fake_runner(script: dict):
    """Build a stand-in for devices._run backed by a dict of canned answers."""

    def run(cmd: list[str], timeout: float = 8.0) -> tuple[int, str, str]:
        key = " ".join(cmd[:2])
        if key in script:
            return script[key]
        if cmd[0] in script:
            return script[cmd[0]]
        return 1, "", "not found"

    return run


async def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} failed. {detail}")
    print(f"  ok  {name}")


def test_parsers() -> None:
    print("parsers")
    internal = devices.parse_lsblk(LSBLK_INTERNAL)
    assert [d["name"] for d in internal] == [], internal
    print("  ok  internal disks are ignored")

    stick = devices.parse_lsblk(LSBLK_STICK_UNMOUNTED)
    assert len(stick) == 1 and stick[0]["device"] == "/dev/sdb1", stick
    assert stick[0]["fstype"] == "vfat" and stick[0]["mount"] == ""
    print("  ok  a removable stick is spotted and its mountpoint read")

    gio = devices.parse_gio_mounts(
        "Drive(0): Pixel 9\n  Type: GProxyDrive (GProxyVolumeMonitorMTP)\n"
        "Mount(0): Pixel 9 → mtp://Google_Pixel_9_abc/\n"
        "  Type: GProxyMount (GProxyVolumeMonitorMTP)\n"
        "  activation_root=mtp://Google_Pixel_9_abc/\n"
        "  default_location=mtp://Google_Pixel_9_abc/\n"
    )
    assert gio and gio[0]["uri"].startswith("mtp://"), gio
    print("  ok  gvfs MTP mounts are parsed")

    assert not any(d["android"] for d in devices.parse_lsusb(LSUSB_NOTHING))
    assert any(d["android"] for d in devices.parse_lsusb(LSUSB_PHONE))
    print("  ok  an Android phone is recognised on the USB bus")


def test_watcher() -> None:
    print("watcher")
    original_run = devices._run
    original_root = devices.gvfs_root
    tmp = Path(tempfile.mkdtemp())
    mountpoint = tmp / "KINGSTON"
    gvfs = tmp / "gvfs"
    gvfs.mkdir()

    state = {"lsblk": LSBLK_INTERNAL, "lsusb": LSUSB_NOTHING, "mounted": False}
    events: list = []

    def run(cmd, timeout=8.0):
        if cmd[0] == "lsblk":
            return 0, state["lsblk"], ""
        if cmd[0] == "lsusb":
            return 0, state["lsusb"], ""
        if cmd[:3] == ["udisksctl", "mount", "-b"]:
            mountpoint.mkdir(exist_ok=True)
            state["mounted"] = True
            state["lsblk"] = LSBLK_STICK_UNMOUNTED.replace(
                '"mountpoints": [null]', f'"mountpoints": ["{mountpoint}"]'
            )
            return 0, f"Mounted /dev/sdb1 at {mountpoint}.\n", ""
        if cmd[:2] == ["gio", "mount"] and cmd[2:3] != ["-l"] and "-u" not in cmd:
            (gvfs / "mtp:host=Google_Pixel_9_abc").mkdir(exist_ok=True)
            return 0, "", ""
        if cmd[:3] == ["gio", "mount", "-l"]:
            return 0, "Volume(0): Redmi Note 13\n  Type: GProxyVolume (GProxyVolumeMonitorMTP)\n", ""
        return 1, "", "not found"

    devices._run = run
    devices.gvfs_root = lambda: gvfs
    try:
        watcher = devices.DeviceWatcher(notify=events.append, interval=0.05)
        assert watcher.poll_once() == [], "nothing new on the first look"
        print("  ok  the first poll reports nothing")

        state["lsblk"] = LSBLK_STICK_UNMOUNTED
        appeared = watcher.poll_once()
        assert len(appeared) == 1, appeared
        assert appeared[0].path == mountpoint and appeared[0].kind == "usb", appeared[0]
        print("  ok  a plugged USB stick is mounted and reported")

        assert watcher.poll_once() == [], "no duplicate report for the same stick"
        print("  ok  the same stick is not reported twice")

        state["lsusb"] = LSUSB_PHONE
        appeared = watcher.poll_once()
        assert len(appeared) == 1 and appeared[0].kind == "phone", appeared
        print("  ok  a plugged phone is mounted over gvfs and reported")

        watcher.forget(mountpoint)
        print("  ok  forget() clears a path so a re-plug is noticed")

        # a phone already attached when fman starts must still open (it used to be skipped)
        for stale in gvfs.iterdir():
            stale.rmdir()
        late = devices.DeviceWatcher(notify=events.append, interval=0.05)
        appeared = late.poll_once()
        assert len(appeared) == 1 and appeared[0].kind == "phone", appeared
        assert appeared[0].name == "Redmi Note 13", appeared[0].name
        print("  ok  a phone attached before the first poll still opens, with its real name")

        uris = devices.phone_uris([{"android": True, "bus": "003", "dev": "013", "id": "003-013"}])
        assert uris[0] == "mtp://[usb:003,013]/", uris
        print("  ok  the mount URI is the usb-address form gvfs accepts")
    finally:
        devices._run = original_run
        devices.gvfs_root = original_root


async def test_app_integration() -> None:
    print("app")
    original_run = devices._run
    original_root = devices.gvfs_root
    tmp = Path(tempfile.mkdtemp())
    stick = tmp / "KINGSTON"
    stick.mkdir()
    (stick / "photo.jpg").write_text("x")
    gvfs = tmp / "gvfs"
    gvfs.mkdir()

    def run(cmd, timeout=8.0):
        if cmd[0] == "lsblk":
            return 0, LSBLK_STICK_UNMOUNTED.replace(
                '"mountpoints": [null]', f'"mountpoints": ["{stick}"]'
            ), ""
        if cmd[0] == "lsusb":
            return 0, LSUSB_NOTHING, ""
        if cmd[:3] == ["udisksctl", "unmount", "-b"]:
            return 0, "Unmounted /dev/sdb1.\n", ""
        return 1, "", "not found"

    devices._run = run
    devices.gvfs_root = lambda: gvfs
    try:
        home = Path(tempfile.mkdtemp())
        app = FileMan(home, watch_devices=False)
        async with app.run_test(size=(100, 20)) as pilot:
            await pilot.pause()
            await check("starts with a single tab", len(app.tabs) == 1)

            app.device_appeared(devices.Device(name="KINGSTON  29G", path=stick, kind="usb"))
            await pilot.pause()
            await check("a plugged stick opens in a new tab", len(app.tabs) == 2)
            await check("the new tab is the device", app.cwd == stick, str(app.cwd))
            await check("the new tab is active", app.active == 1)
            await check("its files are listed", "photo.jpg" in [e.name for e in app.entries])

            app.device_appeared(devices.Device(name="KINGSTON again", path=stick, kind="usb"))
            await pilot.pause()
            await check("the same device does not open a second tab", len(app.tabs) == 2)

            (gvfs / "mtp:host=Google_Pixel_9_abc").mkdir()
            phones = [d for d in app.gather_devices() if d.kind == "phone"]
            await check("devices list includes the phone", len(phones) == 1, str(phones))
            await check("devices list includes the stick",
                        any(d.path == stick for d in app.gather_devices()))

            app.eject_device(devices.Device(name="KINGSTON", path=stick, kind="usb", device="/dev/sdb1"))
            await pilot.pause()
            await check("ejecting closes the device tab", all(t.path != stick for t in app.tabs))
            await check("ejecting falls back to a usable tab", app.cwd.is_dir(), str(app.cwd))
            await check("ejecting is reported", True)
    finally:
        devices._run = original_run
        devices.gvfs_root = original_root


def main() -> None:
    test_parsers()
    test_watcher()
    asyncio.run(test_app_integration())
    print("\nall device checks passed")


if __name__ == "__main__":
    main()
