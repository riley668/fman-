# fman — a GUI-style file manager for the terminal

Windows-Explorer habits, keyboard-first, no mouse required. Cursor on a row, `Ctrl+C`
copies it, `Ctrl+V` pastes it — into another folder, or next to itself as `name (2).ext`.
Plug in a USB stick or a phone and it mounts itself and opens in a new tab.

```
./fman            # start in the current folder
./fman ~/Downloads
```

## Keys

| Key | Does |
| --- | --- |
| `↑` `↓` / `k` `j` | move the cursor |
| `Enter` / `→` / `l` | open folder, or open a file with the desktop default app |
| `Backspace` / `←` / `h` | up one level (cursor lands back on the folder you left) |
| `Home` `End` / `PgUp` `PgDn` | first / last / screenful |
| `Space` / `Ctrl+Click` | add or remove the cursor row from the selection |
| `Double-click` | same as Enter |
| `Ctrl+A` / `Esc` | select all / clear the selection |
| `.` or `Ctrl+H` | show or hide dotfiles |
| `Ctrl+C` | copy the selection (or just the cursor row) |
| `Ctrl+X` | cut the selection |
| `Ctrl+V` | paste into the folder you are in |
| `Ctrl+Shift+N` | new folder |
| `F2` | rename |
| `Delete` | move to the trash (asks first) |
| `Shift+Delete` | delete for good, skipping the trash |
| `Ctrl+Z` | undo the last trash / paste / rename / new folder |
| `Alt+T` | open the trash in a new tab |
| `Alt+D` | devices: open a USB stick or phone in a new tab, `e` ejects |
| `Ctrl+E` | eject the device this tab is sitting on |
| `F3` | preview pane on/off |
| `F4` | next theme (remembered) |
| `Ctrl+T` / `Ctrl+W` | new tab / close tab |
| `Ctrl+PgDn` / `Ctrl+PgUp` | next / previous tab |
| `Alt+1` … `Alt+9` | jump straight to a tab |
| `/` or `Ctrl+F` | filter this folder by name |
| `Ctrl+S` | cycle sort: name → size → modified |
| `F5` / `r` | refresh |
| `F1` / `?` | key cheat sheet |
| `Ctrl+Q` | quit |

## Theming — the "carl" palette

`carl` is left as `~/.local/bin/carl` on this machine but it is actually **nchat**, so the
theme is built straight from `~/.config/nchat/color.conf` (its keys are taken verbatim):

| fman slot | nchat key | colour |
| --- | --- | --- |
| foreground, plain files | `default_color_fg` | `#dedede` |
| sizes | `help_color_fg` | `#8a8a8a` |
| timestamps | `history_text_sent` | `#787878` |
| folder names | `history_name_recv` | `#d3c8b4` |
| links, glyphs | `history_name_recv_group` | `#b9a888` |
| executables | `history_name_sent` | `#b5c48f` |
| cursor row | `accent` (moss darkened) | `#6c7a52` |
| selection tint | `usercolor 3` | `#fdd633` at 22% |
| selected rows / borders | `listborder` | `#2e2e2e` |
| warnings / errors | usercolor 3 and 4 | `#fdd633` / `#f28b82` |

nchat leaves every background empty and marks selections with `reverse`, so fman supplies
matching backgrounds: `#1a1a17` page, `#1f201c` surface, `#24251f` panels, `#2e2e2e` bars.

Two variants ship:

- `carl` — solid warm near-black backgrounds (default).
- `carl-clear` — same palette with **transparent** background, so your wallpaper shows
  through, like nchat itself.

`F4` cycles `carl → carl-clear → textual-dark → gruvbox → tokyo-night → nord →
catppuccin-mocha → rose-pine → textual-light → catppuccin-latte` and back. The choice is
written to `~/.config/fman/theme` and restored next launch. `fman -t gruvbox`, or
`--theme=nord`, starts in a given theme. Row colours follow the theme: the carl palette
for carl themes, the stock Textual colours for everything else.

## Behaviour worth knowing

- **Tabs** each remember their own folder, filter, sort, selection and cursor; the
  clipboard is shared, like a desktop file manager. The tab bar shows the folder name.
- **Delete goes to the real trash** (`~/.local/share/Trash`, the same one Nautilus,
  Dolphin and Files use), so a delete is restorable from any of them. `Ctrl+Z` puts it
  back where it came from. `Shift+Delete` is the permanent, confirmed delete.
- **Undo** covers trash, paste (both copy and cut), rename and new folder, 50 steps deep.
- **Devices**: a background watcher (2 s poll, ~0.04 s CPU per 20 s) mounts newly plugged
  USB filesystems with `udisksctl` and phones over MTP with `gio mount mtp://[usb:BBB,DDD]/`
  (the USB address form; bare `mtp://` is rejected by gvfs with "No device specified").
  Each new mount opens in **its own tab**, named after the phone ("Redmi Note 13"), with a
  notification; a device already open is never opened twice. A phone that was already
  attached when fman started also opens. Unplugging falls back to home in that tab instead
  of showing an empty list. `Alt+D` lists everything mountable — including unmounted
  partitions, which Enter mounts — and `e` ejects safely.
- **Phone tips**: the tab appears only if the phone is unlocked and set to *File transfer
  (MTP)*. libmtp wedges with `PTP_ERROR_IO` when the screen is locked or a stale session
  is open; fman caps each mount attempt at 10 s and backs off (12 s → 24 s → 48 s → 90 s)
  so a stuck phone never blocks the watcher. Unplug and replug the phone to clear a wedged
  session.
- **Preview** (`F3`) shows file facts (size, mtime, permissions, symlink target) plus the
  first 200 lines of text, or PNG/JPEG/GIF/WebP pixel dimensions read from the header.
  No dependencies, no image decoding.
- Folders sort first, then the chosen sort; names are case-insensitive.
- Pasting never silently overwrites: a clash becomes `report (2).txt`, and an existing
  `report (2).txt` becomes `report (3).txt` rather than nesting.
- Cut + paste inside the same folder is a no-op; the clipboard clears once the files
  really move. Copying a folder into its own subtree is refused.
- `Ctrl+C` also puts `file://` URIs on the desktop clipboard (via `wl-copy`, `xclip` or
  `xsel`) when one is available, so a GUI app can paste the same files.
- Every filesystem error shows up as a notification instead of crashing the UI.

## Layout

```
fileman/fsops.py     listing, sizes, sort, copy/move/delete, unique names, clipboard helpers
fileman/app.py       the Textual app: tabs, list rendering, cursor, selection, devices
fileman/commands.py  copy / cut / paste / delete / trash / rename / new folder / filter / undo
fileman/trash.py     freedesktop trash: trash_paths, restore_paths, empty_trash
fileman/preview.py   preview pane content (text head, image headers, file facts)
fileman/devices.py   lsblk/lsusb/gvfs parsing, udisks mounting, DeviceWatcher thread
fileman/themes.py    the carl palette from nchat's color.conf, plus the row-colour map
fileman/dialogs.py   prompt, confirm, devices and help modal screens
tests/smoke.py       63 headless checks driven through Textual's Pilot
tests/devices_test.py 18 checks: parsers, watcher loop, mount/eject integration
shots/               screenshots exported from the real app
```

## Running the tests

```
PYTHONPATH=. .venv/bin/python tests/smoke.py
PYTHONPATH=. .venv/bin/python tests/devices_test.py
```

`smoke.py` covers dotfile hiding, folder-first sort, arrow and `j`/`k` movement,
`Ctrl+C`/`Ctrl+V` duplication, cut-then-paste-into-a-folder, folder navigation with
cursor memory, select-all/clear, tabs (open/switch/close/per-tab state/cursor memory),
new folder, `F2` rename, trash delete + `Ctrl+Z` restore, `Shift+Delete`, undo of
copy/paste/rename/new-folder, the trash tab, double-click and Ctrl+click, filter, sort
cycling, the preview pane (text, PNG size, binary), help open/close and the refusal to
copy a folder into itself.

`devices_test.py` fakes `lsblk`, `lsusb`, `udisksctl` and `gio`, so it needs no
hardware: it checks the parsers, that a plugged stick and a plugged phone are mounted
and reported once, and that the app opens exactly one new tab per device, lists devices
in the dialog and closes the tab on eject.

## Install

The launcher uses the repo's own venv and sets `PYTHONPATH`, so it works from anywhere:

```
cd /home/lesley/Workspace/macos_finder
ln -sfn "$PWD/fman" ~/.local/bin/fman
```

Screenshots live in `docs/screenshots/` (`main.png`, `tabs.png`, `preview.png`, `carl.png`).

## Legacy GUI app

This repository used to hold the Tauri + React GUI finder (`finder-linux`). All of it —
sources, `rust-core`, `src-tauri`, build output, and its own `.gitignore`, `README.md`,
`package.json` — now sits untouched under [`legacy/`](legacy/). Nothing was deleted and no
history was rewritten: git still has every commit, so the old app can be restored with

```
git checkout finder-gui-final -- .        # or just work inside legacy/
```

`legacy/` is excluded from the Python ignores above only for its build output
(`node_modules/`, `target/`, `dist/`). If you want the 6.6 GB of build output gone:

```
rm -rf legacy/node_modules legacy/src-tauri/target legacy/rust-core/target legacy/dist
```


Optional touches deliberately left out: dual panes, in-app file viewer, saved sessions,
archives (zip browsing). Ask and they get added.
