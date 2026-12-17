"""Performance guard: big folders must open and scroll without the UI crawling."""

from __future__ import annotations

import asyncio
import tempfile
import time
from pathlib import Path

from fileman.app import FileMan
from fileman.fsops import list_dir

ENTRIES = 20000
LIST_BUDGET_MS = 600.0     # os.scandir pass
RELOAD_BUDGET_MS = 1500.0  # list + build the visible slice + chrome
MOVE_BUDGET_MS = 400.0     # one cursor move, including pilot's frame sync


def build(n: int) -> Path:
    root = Path(tempfile.mkdtemp(prefix="fman-perf-"))
    for i in range(n):
        (root / f"file-{i:05d}.txt").write_text("x" * 64)
    for i in range(20):
        (root / f"dir-{i:02d}").mkdir()
    return root


def check(name: str, ok: bool, detail: str = "") -> bool:
    print(f"  {'ok  ' if ok else 'FAIL'} {name}  {detail}")
    return ok


async def main() -> None:
    root = build(ENTRIES)
    total = ENTRIES + 20
    print(f"{total} entries")

    started = time.perf_counter()
    entries = list_dir(root, True)
    list_ms = (time.perf_counter() - started) * 1000
    ok_all = check("listing a big folder is fast", list_ms < LIST_BUDGET_MS, f"{list_ms:.0f} ms")

    app = FileMan(root, watch_devices=False)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        started = time.perf_counter()
        await app.reload()
        reload_ms = (time.perf_counter() - started) * 1000
        ok_all &= check("opening it is fast", reload_ms < RELOAD_BUDGET_MS, f"{reload_ms:.0f} ms")
        ok_all &= check("every entry is listed", len(app.entries) == total, str(len(app.entries)))

        started = time.perf_counter()
        await pilot.press("down")
        await pilot.pause()
        move_ms = (time.perf_counter() - started) * 1000
        ok_all &= check("one cursor move is quick", move_ms < MOVE_BUDGET_MS, f"{move_ms:.0f} ms")

        started = time.perf_counter()
        await pilot.press("end")
        await pilot.pause()
        jump_ms = (time.perf_counter() - started) * 1000
        ok_all &= check("jumping to the last row is quick", jump_ms < MOVE_BUDGET_MS, f"{jump_ms:.0f} ms")
        ok_all &= check("End lands on the last entry", app._list().index == total - 1)

        view = app._list()
        view.top_row = 0
        view.refresh()
        await pilot.pause()
        built = len(view._cache)
        await pilot.press("end")
        await pilot.pause()
        ok_all &= check("only visible rows get built (no 20k widgets)",
                        built <= 200, f"{built} rows built so far")

        started = time.perf_counter()
        for _ in range(10):
            view.scroll_by(5)
        await pilot.pause()
        scroll_ms = (time.perf_counter() - started) * 1000
        ok_all &= check("scrolling is cheap", scroll_ms < 200, f"{scroll_ms:.0f} ms for 10 scrolls")

    if not ok_all:
        raise SystemExit("performance budget exceeded")
    print("\nall performance checks passed")


if __name__ == "__main__":
    asyncio.run(main())
