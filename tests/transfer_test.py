"""Transfer engine tests: conflict choices, cancellation and progress accounting."""

from __future__ import annotations

import tempfile
import threading
from pathlib import Path

from fileman.fsops import Progress, transfer


class Report:
    """Collects check results so one failure does not hide the rest."""

    def __init__(self) -> None:
        self.failures = 0

    def ok(self, name: str, condition: bool, detail: str = "") -> None:
        if condition:
            print(f"  ok  {name}")
        else:
            self.failures += 1
            print(f"  FAIL {name}  {detail}")


def make(tmp: Path, name: str, body: str) -> Path:
    path = tmp / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)
    return path


def test_keep(r: Report, root: Path) -> None:
    src_dir, dest = root / "keep-src", root / "keep-dest"
    src = make(src_dir, "report.txt", "new")
    make(dest, "report.txt", "old")
    done, failed = transfer([src], dest, on_conflict=lambda s, t: "keep")
    r.ok("keep makes report (2).txt", (dest / "report (2).txt").read_text() == "new", str(done))
    r.ok("keep leaves the original alone", (dest / "report.txt").read_text() == "old")
    r.ok("keep reports the pair", len(done) == 1 and done[0][1].name == "report (2).txt")


def test_replace_file(r: Report, root: Path) -> None:
    src_dir, dest = root / "rep-src", root / "rep-dest"
    src = make(src_dir, "report.txt", "new content")
    make(dest, "report.txt", "old")
    done, failed = transfer([src], dest, on_conflict=lambda s, t: "replace")
    r.ok("replace overwrites the existing file", (dest / "report.txt").read_text() == "new content")
    r.ok("replace leaves no duplicate", not (dest / "report (2).txt").exists())
    r.ok("replace reports the overwritten name", done and done[0][1].name == "report.txt", str(done))


def test_replace_dir(r: Report, root: Path) -> None:
    src = make(root / "dir-src", "photos/summer.txt", "new").parent  # .../dir-src/photos
    make(root / "dir-dest/photos", "stale.txt", "old")
    transfer([src], root / "dir-dest", on_conflict=lambda s, t: "replace")
    r.ok("replace swaps a whole folder",
         (root / "dir-dest/photos/summer.txt").exists() and not (root / "dir-dest/photos/stale.txt").exists())


def test_skip(r: Report, root: Path) -> None:
    src_dir, dest = root / "skip-src", root / "skip-dest"
    src = make(src_dir, "report.txt", "new")
    make(dest, "report.txt", "old")
    done, failed = transfer([src], dest, on_conflict=lambda s, t: "skip")
    r.ok("skip copies nothing", (dest / "report.txt").read_text() == "old" and not done)
    r.ok("skip is reported as skipped", failed and failed[0][1] == "skipped", str(failed))
    r.ok("skip leaves the source in place", src.exists())


def test_replace_all(r: Report, root: Path) -> None:
    src_dir, dest = root / "all-src", root / "all-dest"
    for name in ("a.txt", "b.txt", "c.txt"):
        make(src_dir, name, "new")
        make(dest, name, "old")
    asked: list[str] = []

    def decide(source, target) -> str:
        asked.append(target.name)
        return "replace-all"

    transfer([src_dir / "a.txt", src_dir / "b.txt", src_dir / "c.txt"], dest, on_conflict=decide)
    r.ok("replace-all asks only once", len(asked) == 1, str(asked))
    r.ok("replace-all replaces every clash",
         all((dest / n).read_text() == "new" for n in ("a.txt", "b.txt", "c.txt")))


def test_self_replace_guard(r: Report, root: Path) -> None:
    src = make(root / "self", "report.txt", "keep me")
    done, failed = transfer([src], root / "self", on_conflict=lambda s, t: "replace")
    r.ok("replacing a file with itself never deletes it", src.exists() and src.read_text() == "keep me")
    r.ok("that case degrades to a duplicate",
         (root / "self/report (2).txt").exists() and not failed, str(failed))


def test_conflict_cancel(r: Report, root: Path) -> None:
    src_dir, dest = root / "cx-src", root / "cx-dest"
    make(src_dir, "a.txt", "new")
    make(dest, "a.txt", "old")
    done, failed = transfer([src_dir / "a.txt"], dest, on_conflict=lambda s, t: "cancel")
    r.ok("cancelling from the dialog copies nothing", not done)
    r.ok("cancelling from the dialog is reported", any(e == "cancelled" for _, e in failed), str(failed))


def test_progress_and_cancel(r: Report, root: Path) -> None:
    src_dir, dest = root / "prog-src", root / "prog-dest"
    dest.mkdir()
    for n in range(60):
        make(src_dir, f"f{n:02d}.txt", "x" * 500)
    seen: list[Progress] = []
    stop = threading.Event()

    def watch(progress: Progress) -> None:
        seen.append(progress)
        if progress.index >= 4:
            stop.set()

    done, failed = transfer(
        [src_dir / f"f{n:02d}.txt" for n in range(60)],
        dest, move=True, on_progress=watch, cancel=stop,
    )
    r.ok("progress ticks once per item", len(seen) >= 3, str(len(seen)))
    r.ok("progress knows the item totals", seen[0].total == 60)
    r.ok("progress counts real bytes", max(p.bytes_done for p in seen) > 0)
    r.ok("cancelling stops the job", len(done) < 60, f"{len(done)} of 60")
    r.ok("finished items stay in the destination", all(p.parent == dest for _, p in done))
    r.ok("the rest is marked cancelled", any(e == "cancelled" for _, e in failed))


def test_cross_device_move(r: Report, root: Path) -> None:
    """A move inside one filesystem is a rename; bytes still get accounted for."""
    src_dir, dest = root / "mv-src", root / "mv-dest"
    dest.mkdir()
    src = make(src_dir, "big.bin", "y" * 4096)
    seen: list[Progress] = []
    done, failed = transfer([src], dest, move=True, on_progress=seen.append)
    r.ok("move lands in the destination", (dest / "big.bin").exists() and not src.exists())
    r.ok("move reports bytes", seen and seen[-1].bytes_done >= 4096, str(seen[-1].bytes_done if seen else None))
    r.ok("move finishes the progress bar", seen and seen[-1].fraction == 1.0)


def main() -> None:
    r = Report()
    root = Path(tempfile.mkdtemp(prefix="fman-transfer-"))
    test_keep(r, root)
    test_replace_file(r, root)
    test_replace_dir(r, root)
    test_skip(r, root)
    test_replace_all(r, root)
    test_self_replace_guard(r, root)
    test_conflict_cancel(r, root)
    test_progress_and_cancel(r, root)
    test_cross_device_move(r, root)
    if r.failures:
        raise SystemExit(f"{r.failures} check(s) failed")
    print("\nall transfer checks passed")


if __name__ == "__main__":
    main()
