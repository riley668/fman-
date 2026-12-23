# cfman — a file manager for the terminal, in C

`cfman` is a terminal file manager written in C against ncursesw. It gives you
what a desktop file manager gives you — a virtualised list that opens a
20,000-file folder in 22 ms, tabs, a preview pane, copy and move with a live
progress bar, a freedesktop trash, USB sticks and phones in tabs — as one
small binary with no runtime of its own.

```
 1 ~/projects
 ~/projects  ·  7 items
  ▸ Documents/                                       -  2026-12-23 13:59
  ▸ Music/                                           -  2026-12-23 13:59
  ▸ Pictures/                                        -  2026-12-23 13:59
  ▸ src/                                             -  2026-12-23 13:59
    Makefile                                       1 B  2026-12-23 13:59
    notes.md                                       1 B  2026-12-23 13:59
    todo.txt                                       1 B  2026-12-23 13:59

 Documents  ·  folder  ·  modified 2026-12-23 13:59   [1/7]
 F1 Help ^c Copy ^x Cut ^v Paste F2 Rename F3 Preview F4 Theme F5 Refresh
```

## Build

```bash
git clone https://github.com/riley668/fman-.git
cd fman-/cfman
make                 # builds ./cfman (debug symbols, 381 KB)
make release         # -Os and stripped: 80 KB
./cfman ~/Downloads
```

Requirements: a C11 compiler, `pkg-config`, and **ncursesw** 6.x. Nothing else.

```sh
sudo dnf install gcc ncurses-devel pkg-config            # Fedora
sudo apt install build-essential libncursesw5-dev pkg-config   # Debian/Ubuntu
sudo pacman -S gcc ncurses pkgconf                       # Arch
```

Put it on the `PATH`:

```sh
install -Dm755 cfman.release ~/.local/bin/cfman     # or: ln -sf "$PWD/cfman" ~/.local/bin/cfman
```

## Usage

```
cfman [PATH] [-t THEME]
```

`PATH` may be a plain path or a `file://` URI, so a location copied from a browser
or another file manager works. `F4` cycles the three themes (`carl`, `osaka-jade`,
`plain`); `F1` lists every key.

### Keys

| keys | action |
|---|---|
| `j` `k` / arrows | move the cursor |
| `l` `enter` / `→` | open a folder, or a file with the desktop app |
| `h` `backspace` / `←` | parent folder |
| `home` `end` `pgup` `pgdn` | first, last, a screenful |
| `space` `ctrl+a` `esc` | select, select all, clear the selection |
| `.` `ctrl+h` | show or hide dotfiles |
| `ctrl+c` `ctrl+x` `ctrl+v` | copy, cut, paste (also onto the desktop clipboard) |
| `ctrl+n` `f2` | new folder, rename |
| `delete` `shift+delete` | move to the trash, or delete for good |
| `ctrl+z` | undo (trash, paste, rename, new folder) |
| `f3` `f4` | preview pane, next theme |
| `f5` `r` `ctrl+s` | refresh, cycle sort: name → size → modified |
| `ctrl+f` `/` | filter this folder by name |
| `ctrl+t` `ctrl+w` | new tab, close tab |
| `ctrl+pgup` `ctrl+pgdn` `alt+1…9` | switch tabs |
| `alt+d` | devices: sticks and phones (`enter` opens, `e` ejects, `r` rescans) |
| `ctrl+e` | eject the device the current tab is on |
| `alt+t` | open the trash in a tab |
| `f1` `?` | help |
| `ctrl+q` | quit |

Pasting over an existing name asks: **keep both**, **replace**, or **skip**. `Esc`
stops a running copy or move after the current file.

## Features

- **Listing** — name / size / modified sort, dotfiles, name filter; 20,000 entries
  in ~22 ms because only the rows on screen are ever formatted.
- **Tabs** — each remembers folder, cursor, selection, filter and sort.
- **Selection** — `space` or `ctrl+click`; the marker is painted, never cached.
- **Copy / cut / paste** — on a worker thread, with a timer, throughput and item
  counter; `Esc` stops it. A move inside one filesystem is a rename per item.
- **Trash** — the freedesktop trash layout, so other file managers see the same
  trash; cross-filesystem deletes fall back to a copy and say so.
- **Undo** — trash, paste, rename and new folder.
- **Preview pane** — the head of a text file, the pixel size of a PNG/JPEG/GIF/WebP
  read from its header, plus permissions and times for anything.
- **Devices** — USB sticks and phones appear in a tab when plugged in; `ctrl+e`
  ejects; quitting or closing a tab unmounts first and stays open if the device
  refuses, so nothing is pulled with writes still in flight.
- **Mouse** — click, double-click to open, wheel to scroll.
- Survives odd names: spaces, tabs, newlines, CJK, dangling symlinks.

## Performance

Measured on x86-64 Linux (NVMe), comparing this C implementation with the
Python/Textual one it replaced, same folder:

| | Python/Textual | cfman |
|---|---|---|
| cold start | 205 ms, 37.5 MB RSS | **~3 ms, 2.9 MB RSS** |
| open a 20,000-entry folder | 205 ms | **22 ms** |
| open + draw a frame (20k) | — | **20 ms**, 4.2 MB |
| on disk | ~15 MB venv + sources | **80 KB** binary |
| metadata syscalls per copied file | 14 | **~4** |
| merging 400 same-named files | 81,400 syscalls | **~800** |

The Python version had eight measured performance problems: a preview pane doing
disk I/O on every keystroke, trash on the UI thread, mount and eject blocking for
up to 15 s, unbounded concurrent listings, a row cache that went stale when the
list narrowed, 14 syscalls per copy, quadratic unique-name probing, and an O(n)
selection toggle. cfman is structured so each cannot recur:

| problem | how cfman avoids it |
|---|---|
| preview blocking the UI | the pane is rebuilt only when the cursor's path or mtime changes, and the row it draws is never cached |
| trash on the UI thread | a `rename` when possible, a copy + remove across filesystems, and the dialog says so first |
| mount/eject blocking | every `udisksctl`/`gio` call runs on a worker behind `dialog_busy()`; the watcher has its own thread and the UI reads a snapshot |
| unbounded listings | one loader thread; a newer request replaces the pending one and stale results are freed on arrival |
| stale rows | no row cache — the visible rows are formatted every frame |
| 14 syscalls per copy | `dest_dir` is resolved once per job, one `lstat` per name check, and `d_type` from `scandir` replaces re-`stat`ing |
| quadratic names | `unique_dest()` carries a hint that walks forward across a job |
| O(n) selection | the selection is a hash set of names; a toggle touches one entry |

## Devices

`cfman/src/devices.c` holds all of it:

- `lsblk -P` (flat `KEY="value"` lines, so no JSON parser) finds removable
  partitions; `lsusb` finds phones; gvfs folders (`/run/user/N/gvfs`) are mounted
  phones; `gio mount -l` only supplies a phone's friendly name, because it costs
  ~0.5 s.
- Mounting is `udisksctl mount` with an `lsblk` follow-up; unmounting tries udisks,
  then `gio mount -u`, then `fusermount3`.
- **Every subprocess runs off the UI thread.** The watcher is a thread publishing a
  snapshot under a mutex; a mount or eject from a key or dialog runs on a worker
  while a box counts the time.
- An **ejected stick is not re-mounted** while it stays plugged in, and a phone that
  refuses to mount (locked, charge-only) is retried with a 1, 2, 4, 8 poll back-off.

## Code layout

```
cfman/src/util.[ch]        xmalloc, arrays, StrBuf, UTF-8 width, the selection set, URIs
cfman/src/entry.[ch]       one folder into a block arena; sorting; sizes and times
cfman/src/fsops.[ch]       the transfer job (a thread), unique names, delete, tree size
cfman/src/trash.[ch]       the freedesktop trash, with cross-device fallback
cfman/src/preview.[ch]     text head, image header sniffing, the facts about a path
cfman/src/clipboard.[ch]   the desktop clipboard as a text/uri-list
cfman/src/devices.[ch]     lsblk/lsusb/gvfs parsing, udisks mounting, the watcher
cfman/src/screen.[ch]      the Screen interface: put / bar / caret / clear / flush
cfman/src/screen_nc.c      the terminal backend (colour pairs per style and bar kind)
cfman/src/screen_dump.c    a text-buffer backend, for --dump and the UI tests
cfman/src/theme.c          the carl and osaka-jade palettes, hex → xterm-256
cfman/src/keys.[ch]        escape-sequence decoding into one key space
cfman/src/view.[ch]        the virtual list: only visible rows are ever formatted
cfman/src/dialog.[ch]      prompt, confirm, clash, transfer progress, devices, help
cfman/src/app.[ch]         tabs, actions, the loader thread, the main loop
cfman/src/main.c           argument parsing, --dump, signal handling
```

Two ideas keep the rest simple:

* **A `Screen` is not a terminal.** Everything above `screen_nc.c` draws through
  `screen_text()` and `screen_fill()`, so the same code that paints a terminal
  paints a text buffer — which is why the layout can be tested without a pty.
* **Nothing blocking happens on the UI thread.** Listing, transfers and the device
  watcher each run on their own thread; the UI polls at 50 ms.

## Tests

```bash
cd cfman
make test           # 75 engine checks: listing, sorting, unique names, transfer,
                    #   trash, preview, UTF-8 widths, URIs, the clipboard payload,
                    #   the device parsers and the watcher, a 20k speed check
make ui-test        # 31 checks: layout and keys, headless, plus a pty start/quit
make session-test   # 11 checks: a scripted session on a real pty — copy, the clash
                    #   dialog, undo, rename, new folder, trash, tabs, one window
make check          # all three (117 checks)
```

`--dump` draws one frame into a text buffer instead of a terminal; that is the seam
that makes the UI tests cheap:

```sh
./cfman --dump=100x16 --keys=jj ~/projects      # one frame, as text
CFMAN_PREVIEW=1 ./cfman --dump=120x40 ~/projects
```

## History

This project began as **fman**, a Python/Textual TUI, and before that as a Tauri +
React desktop app. `cfman` is a C rewrite of fman with the same layout and key map.
The earlier implementations are not part of this repository.

## License

MIT — see [LICENSE](LICENSE).

## Limitations

- Linux only: the device layer is built on `lsblk`, `udisksctl` and gvfs. The rest
  of the app is plain POSIX and ncursesw.
- Ejecting relies on `udisksctl` flushing writes; there is no explicit sync call.
- `ctrl+f` filters the current folder only; there is no recursive search.
- No configuration file: the theme is not persisted and key bindings are not remappable.
