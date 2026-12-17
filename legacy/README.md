# Finder for Linux

A macOS Finder–inspired file manager for Linux, built with **Tauri 2**, **React + TypeScript** and a
**Rust** filesystem core. It talks to the real filesystem — no mocked listings — and keeps the
navigation sidebar on the **right** edge of the window, which is the one deliberate departure from
Finder's familiar layout.



## Architecture

```
macos_finder/
├── rust-core/                 ← all filesystem logic (no UI, no Tauri)
│   ├── src/model.rs           Entry / DirListing / InfoReport / Volume, kind labels, mime
│   ├── src/listing.rs         list_dir, recursive search, path resolution (~, ., ..)
│   ├── src/actions.rs         create, rename, copy, move, trash, delete, duplicate, eject
│   ├── src/preview.rs         text/base64/hex previews, Get Info metadata
│   ├── src/volumes.rs         mounted volumes from /proc/self/mounts + statvfs
│   ├── src/store.rs           colour tags + recently opened (XDG state dir)
│   ├── src/bootstrap.rs       one startup payload for both front ends
│   └── src/bin/finder-devserver.rs   std-only HTTP bridge used for browser preview
├── src-tauri/                 ← thin Tauri shell: 20 #[tauri::command] wrappers
├── src/                       ← React + TypeScript UI
│   ├── lib/api.ts             one API, two transports (invoke ⇄ HTTP)
│   ├── store.ts               zustand store: history, selection, clipboard, views, prefs
│   ├── components/            Toolbar, Sidebar, FileBrowser, QuickLook, menus, dialogs
│   ├── views/                 IconView, ListView, ColumnView, GalleryView
│   └── styles/                tokens (light/dark), layout, views, overlays
└── scripts/                   dev.sh (bridge + vite), gen-icons.mjs (PNG icons, no deps)
```

**One core, two shells.** `finder-core` is plain Rust with no Tauri dependency. The desktop app wraps
it in `#[tauri::command]`s; the dev bridge exposes the *same functions* over HTTP so the identical
React bundle can be exercised in a browser against the real disk. The frontend picks the transport in
`src/lib/api.ts` (`__TAURI_INTERNALS__` present → `invoke`, otherwise `fetch`).

That also makes the core testable on its own: `cargo test` covers create/rename/copy/move/delete,
guarded against copying a folder into itself and against invalid names, and
`rust-core/tests/api_surface.rs` pins every signature the shell calls.

## Running it

### Desktop app (Tauri)

```bash
sudo dnf install webkit2gtk4.1-devel javascriptcoregtk4.1-devel librsvg2-devel   # Fedora
sudo dnf install udisks2 gvfs-mtp gvfs-gphoto2                                  # drives + phones
# a polkit agent (e.g. hyprpolkitagent) must be running so udisks can ask for permission
sudo apt install libwebkit2gtk-4.1-dev librsvg2-dev                               # Debian/Ubuntu
npm install
npm run app              # tauri dev, hot reload
./scripts/install.sh     # build + install for the current user (~/.local), launcher entry included
./scripts/install.sh --system   # or install the RPM system-wide with sudo dnf
npm run app:build        # also leaves deb / rpm bundles in src-tauri/target/release/bundle
```

Once installed, launch **Finder** from your application launcher, or run `finder-linux`.

> **Build it with `npx tauri build` (or `./scripts/install.sh`, or `npm run app:build`), not with a
> bare `cargo build --release`.** The Tauri CLI enables the `tauri/custom-protocol` feature that
> embeds the built frontend into the binary. Without it, an optimised binary is still compiled in
> dev mode: it loads `http://localhost:5183` instead of the bundled `dist/`, so launching it
> without the Vite dev server running shows a blank window reading “Could not connect to
> localhost: Connection refused”.

### Browser preview (same UI, real filesystem)

Useful when WebKitGTK is not installed or you just want quick iteration:

```bash
npm run dev:all      # builds + starts the Rust bridge on :5184, then Vite on :5183
```

`http://127.0.0.1:5183` now browses your real disk; Vite proxies `/api/*` to the Rust bridge.

### Tests

```bash
npm run test:core    # cargo test on the filesystem core
npm run build        # tsc --noEmit + vite build
```

> **Verified on this machine:** the app was built with Tauri 2.13 + WebKitGTK 2.54, installed to
> `~/.local/bin/finder-linux` with a `.desktop` entry, launched on Wayland and screenshotted
> (`docs/screenshots/installed-app.png`). The Rust core and the UI were additionally exercised through
> the dev bridge against the live filesystem.

## Features

**Views** — icon (adjustable size 48–176 px), list (sortable Name / Date Modified / Size / Kind,
expandable folders), column (breadcrumb chain with a preview column), gallery (stage + metadata +
thumbnail strip). Group by kind, date or size.

**Opening files** — every file type opens in **nvim**, inside whichever terminal this machine has
(kitty, foot, alacritty, ghostty, wezterm, gnome-terminal, konsole, xfce4-terminal, urxvt), started in
the file's own folder. Handing files to `xdg-open` used to drop text files into a browser. “Open With
Default App” in the context menu still reaches the desktop default when you want it.

**Filesystem** — the clipboard is shared between windows (it lives in localStorage, because each
Tauri window is its own webview), so you can copy in one window and paste in another; browse, create
folder, rename inline (name stem
selected, extension preserved), copy/cut/paste, drag & drop onto folders and sidebar items, duplicate
(“copy”, “copy 2”…), move, move to the freedesktop trash, permanent delete, Get Info (size, items,
path, created/modified/accessed, `rwxr-xr-x`, owner, group), hidden-file toggle, recursive search,
sorting/filtering, colour tags, recents (own log + `recently-used.xbel`), volume list with real
capacities and unmount for removable media.

**Undo and redo** — every copy, move, rename, duplicate, new folder, trash, compress and extract is
journalled in `$XDG_STATE_HOME/finder-linux/undo.json`, so `⌘Z` / `Ctrl+Z` (or the toolbar arrow,
which names what it will reverse) undoes the last 30 operations — including restoring from the Trash.
`⇧⌘Z` / `Ctrl+Shift+Z` redoes them: each journal entry records how to repeat itself (which files to
copy again, which folder to re-create, which archive to unpack), so redo works after a restart too.
Both stacks survive a restart and are shared by every window.

**Stays current** — the visible folder is re-read every couple of seconds while the window is in
front, so a file another app writes (a download, a build, a phone drop) appears without pressing ⌘R.
Nothing is re-rendered when the folder has not changed.

**Get Info measures folders** — size and item count are the whole tree, not just the direct children
(bounded so a folder with a million files still answers immediately; it then says “at least”).

**Transfers** — copy and move run as background jobs in Rust with a real byte-level progress card
(bottom left): file count, bytes, current name and a stop button that cancels mid-file. Name clashes
raise a sheet with **Keep Both** (macOS-style “copy”), **Replace** and **Skip Existing** instead of
silently overwriting. Folders measure their whole tree first, so the bar is a true percentage.

**Batch rename** — select several items and press `⇧⌘R` / `Ctrl+Shift+R` (or
“Rename N Items…” in the context menu) for a live preview before anything moves: a pattern with
`%n` name, `%e` extension and `%c` counter (with start and digit count), or plain find & replace.
Clashes and invalid names are flagged per row, and the whole batch is one undo step.

**Archives** — “Compress…” writes `zip`, `tar.gz` or `tar` (choose the name and format); “Extract
Here” unpacks zip/tar/tar.gz into the current folder. Extraction refuses paths that escape the
destination. Both are undoable.

**Devices** — USB sticks, SD cards and phones appear under **Locations** the moment they are plugged
in (verified with a Redmi Note 13 over MTP — it mounts and its "Internal shared storage" browses like
any folder): a watcher polls every 3 s (a Tauri event in the app, a 5 s poll in the browser build) and the
sidebar shows disconnected media dimmed with a plug icon. Clicking connects and opens it; the eject
button disconnects. Drives mount through `udisks2`, phones (MTP/PTP) through GVfs, and auto-connect
can be turned off in Settings → Devices.

**Quick Look** — Space opens a floating panel; images, PDFs (native viewer), video, audio, text
(monospaced) and a hex dump for binary files; ←/→ to step through the folder, Space/Esc to close.

**Tabs** — `Ctrl+T` opens a tab at the current folder, `Ctrl+W` closes it (the last one closes the
window), `Ctrl+Tab` / `Ctrl+PageUp` / `Ctrl+PageDown` cycle, middle-click closes, and every tab keeps
its own folder, back/forward history and selection. The strip only appears once a second tab exists,
so a single-pane window still looks like Finder. “Open in New Tab” is in the folder context menu.

**Open With… / Open in Terminal** — “Open With…” lists the `.desktop` entries on this machine that
claim the file's type (recommended first) and launches the chosen one through `gio launch`, so file
names with spaces or quotes are safe. “Open in Terminal” finds whichever of gnome-terminal, konsole,
alacritty, kitty, foot, urxvt… is installed and opens it in that folder. “Copy Path” and “New Folder
with Selection” live in the background menu.

**Settings (⌘/Ctrl+,)** — a real preferences window with five panes: General (appearance, default
view, icon size, single- vs double-click opening, hidden files, keep folders on top), Sidebar
(sections, width, pinned folders), Tags (colour list with counts), Shortcuts, Advanced (runtime,
where settings live, reset all).

**Session** — the open tabs and the active one are remembered, so relaunching lands where you left
off (unless a folder was passed on the command line, which always wins).

**Shell** — frameless window with traffic lights and a blur-backed toolbar, breadcrumbs, resizable and
collapsible right sidebar, light/dark/system themes, toasts for every operation, permission errors
surfaced as readable sentences ("You don't have permission to view …").

### Keyboard

Both conventions work: macOS Finder's and GNOME Files (Nautilus)'s.

| | |
|---|---|
| ⌘/Ctrl+C, X, V | copy, cut, paste (clipboard is shared between windows) |
| ⌘/Ctrl+Z · ⇧⌘Z | undo · redo the last file operation |
| ↑ ↓ ← → · Home/End · PageUp/PageDown | move the selection (⇧ extends it) |
| ⇧⌘R / Ctrl+Shift+R | rename several items at once |
| ⌘/Ctrl+A | select all |
| ⌘/Ctrl+N / ⇧⌘N | new window / new folder |
| ⌘/Ctrl+F | search |
| ⌘/Ctrl+L | show the path in place, selected: ⌘C copies it, typing replaces it, Return goes there |
| ⇧⌘G | go to folder (dialog) |
| Space (in Quick Look) · ←/→ | close · step through the folder |
| ⌘/Ctrl+D · ⌘/Ctrl+I · Alt+Return | duplicate · Get Info · properties |
| Ctrl+H | show / hide hidden files |
| Ctrl+1 … Ctrl+4 | icon, list, column, gallery view |
| Ctrl++ / Ctrl+- / Ctrl+0 | bigger, smaller, reset icon size |
| F5 / ⌘R | reload |
| Ctrl+T · Ctrl+W | new tab · close tab (closes the window on the last one) |
| Ctrl+Tab · Ctrl+PageUp/PageDown | next / previous tab |
| ⌘/Ctrl+[ , ⌘/Ctrl+] , Alt+←/→ | back, forward |
| Backspace / Alt+↑ · Alt+Home | enclosing folder · home |
| Space · Return · F2 | Quick Look · open · rename |
| Delete · Shift+Delete | move to Trash · delete permanently |
| ⇧⌘. | toggle hidden files (macOS style) |
| ⌥⌘S | toggle sidebar |
| ⌘, / Ctrl+, | Settings (the Shortcuts tab lists all of these) |

## Palette

The dark theme is sampled from a reference screenshot, not eyeballed:

| element | value |
|---|---|
| window / page background | `#1a1e1e` |
| titlebar & toolbar | `#202225` |
| sidebar | `#1f2222` |
| status bar | `#222426` |
| raised pill / sidebar selection | `#2d3134` |
| accent | `#1f93f2` |
| primary text | `#e1dfdb` |
| secondary text | `#848c94` |

Contrast was checked against the background: primary text 12.6:1, secondary 6.8:1, tertiary 3.7:1.
The light theme keeps the original macOS-neutral greys. Switch in the ⋯ menu or `⌥⌘`-free
"Use Light/Dark Appearance"; the dark palette is the default.

## Design notes

* **Sidebar on the right.** The whole layout is a single flex row whose natural order is
  browser → resize handle → sidebar, so the sidebar is pinned right at any width and the resize handle
  works in the direction you expect (drag left to widen).
* **Tokens first.** `styles/tokens.css` defines the palette, radii, shadows and easings for both
  themes; every component consumes variables, so light/dark is a single `data-theme` attribute.
* **macOS details that matter.** 52 px toolbar with `backdrop-filter: blur(28px) saturate(180%)`,
  12 px traffic lights, 26 px rows, 11 px uppercase section headers, blue rounded-rect label behind a
  selected icon, grey (not blue) sidebar selection, hairline separators at 0.5 px, 9 px scrollbars.
* **Icons drawn, not imported.** `lib/icons.tsx` contains an SF-Symbols-flavoured stroke set plus
  hand-built gradient folder and document glyphs, so no icon font or asset pipeline is needed.
* **Accessibility of failure.** Unreadable entries never break a listing; a folder that cannot be
  opened shows the reason and a way back instead of an empty pane.
