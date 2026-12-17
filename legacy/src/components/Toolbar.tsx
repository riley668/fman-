import { useEffect, useRef, useState } from "react";
import { useFinder, useStore } from "../store";
import { api } from "../lib/api";
import { Icon } from "../lib/icons";
import { Popover, PopoverRow } from "./Popover";
import { Slider } from "./Slider";
import { MenuItem, MenuSeparator } from "./ContextMenu";
import type { ViewMode } from "../lib/types";

function Crumbs() {
  const cwd = useStore((s) => s.cwd);
  const trashOpen = useStore((s) => s.trashOpen);
  const closeTrash = useStore((s) => s.closeTrash);
  const navigate = useStore((s) => s.navigate);
  const setDialog = useStore((s) => s.setDialog);
  const editing = useStore((s) => s.pathEditing);
  const setPathEditing = useStore((s) => s.setPathEditing);
  const [overflowOpen, setOverflowOpen] = useState<DOMRect | null>(null);
  const [draft, setDraft] = useState(cwd);
  const inputRef = useRef<HTMLInputElement>(null);

  // Entering path mode shows the whole path, already selected, so ⌘C copies it
  // and typing replaces it.
  useEffect(() => {
    if (!editing) return;
    setDraft(cwd);
    // Highlight the whole path so ⌘C copies it straight away. The select runs
    // on the next frame (the input is mounted by then) and again 60 ms later,
    // because the keypress that opened the field is still in flight and Chrome
    // collapses the selection as it lands.
    const select = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (el.selectionStart === el.selectionEnd) el.select();
    };
    const frame = requestAnimationFrame(select);
    const timer = window.setTimeout(select, 60);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [editing, cwd]);

  if (editing) {
    return (
      <div className="crumbs editing">
        <input
          ref={inputRef}
          className="crumb-input"
          value={draft}
          spellCheck={false}
          aria-label="Current folder path"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setPathEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setPathEditing(false);
              void navigate(draft.trim() || cwd, { columnReset: true });
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setPathEditing(false);
            }
          }}
        />
      </div>
    );
  }

  // The Trash is not a folder on disk, so it gets a single honest crumb.
  if (trashOpen) {
    return (
      <div className="crumbs">
        <button className="crumb current" onClick={closeTrash} title="Back to the folder">
          <Icon name="trash" size={12} /> Trash
        </button>
      </div>
    );
  }

  const parts = cwd === "/" ? [] : cwd.split("/").filter(Boolean);
  const nodes = [
    { label: "Macintosh HD", path: "/" },
    ...parts.map((p, i) => ({ label: p, path: "/" + parts.slice(0, i + 1).join("/") })),
  ];
  const collapse = nodes.length > 4;
  const head = collapse ? nodes.slice(0, 1) : nodes;
  const hidden = collapse ? nodes.slice(1, nodes.length - 2) : [];
  const tail = collapse ? nodes.slice(-2) : [];

  return (
    <div className="crumbs">
      {head.map((n) => (
        <span key={n.path} style={{ display: "contents" }}>
          <button
            className={`crumb${n.path === cwd ? " current" : ""}`}
            onClick={() => void navigate(n.path, { columnReset: true })}
            title={n.path}
          >
            {n.label}
          </button>
          {nodes.length > 1 ? (
            <span className="crumb-sep">
              <Icon name="chevronRightSmall" size={11} strokeWidth={2} />
            </span>
          ) : null}
        </span>
      ))}
      {hidden.length ? (
        <>
          <button
            className="crumb"
            onClick={(e) => setOverflowOpen(e.currentTarget.getBoundingClientRect())}
          >
            …
          </button>
          <span className="crumb-sep">
            <Icon name="chevronRightSmall" size={11} strokeWidth={2} />
          </span>
        </>
      ) : null}
      {tail.map((n, i) => (
        <span key={n.path} style={{ display: "contents" }}>
          <button
            className={`crumb${n.path === cwd ? " current" : ""}`}
            onClick={() => void navigate(n.path, { columnReset: true })}
            title={n.path}
          >
            {n.label}
          </button>
          {i < tail.length - 1 ? (
            <span className="crumb-sep">
              <Icon name="chevronRightSmall" size={11} strokeWidth={2} />
            </span>
          ) : null}
        </span>
      ))}
      {overflowOpen ? (
        <Popover anchor={overflowOpen} onClose={() => setOverflowOpen(null)} width={210}>
          {hidden.map((n) => (
            <PopoverRow
              key={n.path}
              onClick={() => {
                setOverflowOpen(null);
                void navigate(n.path, { columnReset: true });
              }}
            >
              {n.label}
            </PopoverRow>
          ))}
          <div className="popover-divider" />
          <PopoverRow
            onClick={() => {
              setOverflowOpen(null);
              setDialog({ kind: "goto", value: cwd });
            }}
          >
            Go to Folder…
          </PopoverRow>
        </Popover>
      ) : null}
    </div>
  );
}

const VIEW_MODES: { id: ViewMode; icon: string; label: string }[] = [
  { id: "icon", icon: "grid", label: "as Icons" },
  { id: "list", icon: "listView", label: "as List" },
  { id: "column", icon: "columns", label: "as Columns" },
  { id: "gallery", icon: "gallery", label: "as Gallery" },
];

export function Toolbar() {
  const s = useFinder((st) => ({
    back: st.back,
    boot: st.boot,
    closeTrash: st.closeTrash,
    cwd: st.cwd,
    emptyTrashNow: st.emptyTrashNow,
    foldersOnTop: st.foldersOnTop,
    forward: st.forward,
    groupBy: st.groupBy,
    history: st.history,
    historyIndex: st.historyIndex,
    iconSize: st.iconSize,
    listing: st.listing,
    navigate: st.navigate,
    newTab: st.newTab,
    pathEditing: st.pathEditing,
    query: st.query,
    redo: st.redo,
    redoLabel: st.redoLabel,
    refresh: st.refresh,
    runSearch: st.runSearch,
    setDialog: st.setDialog,
    setFoldersOnTop: st.setFoldersOnTop,
    setGroup: st.setGroup,
    setIconSize: st.setIconSize,
    setPathEditing: st.setPathEditing,
    setQuery: st.setQuery,
    setSettingsOpen: st.setSettingsOpen,
    setShowHidden: st.setShowHidden,
    setSidebarCollapsed: st.setSidebarCollapsed,
    setSort: st.setSort,
    setTheme: st.setTheme,
    setViewMode: st.setViewMode,
    showHidden: st.showHidden,
    sidebarCollapsed: st.sidebarCollapsed,
    sortDir: st.sortDir,
    sortKey: st.sortKey,
    theme: st.theme,
    trashOpen: st.trashOpen,
    undo: st.undo,
    undoLabel: st.undoLabel,
    viewMode: st.viewMode,
  }));
  const [sortAnchor, setSortAnchor] = useState<DOMRect | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<DOMRect | null>(null);
  const [query, setQuery] = useState(s.query);
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<number | null>(null);

  useEffect(() => {
    setQuery(s.query);
  }, [s.query]);

  useEffect(() => {
    const onFocusSearch = () => {
      setSearchOpen(true);
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("finder:focus-search", onFocusSearch);
    return () => window.removeEventListener("finder:focus-search", onFocusSearch);
  }, []);

  const changeQuery = (value: string) => {
    setQuery(value);
    s.setQuery(value);
    if (debounce.current) window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => {
      void s.runSearch(value);
    }, 260);
  };

  const clearSearch = () => {
    setQuery("");
    s.setQuery("");
    if (debounce.current) window.clearTimeout(debounce.current);
    void s.runSearch("");
  };

  const darkNow =
    s.theme === "dark" ||
    (s.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const canBack = s.historyIndex > 0;
  const canForward = s.historyIndex < s.history.length - 1;

  return (
    <header className="toolbar" data-tauri-drag-region>
      <div className="traffic-lights no-drag" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>

      <div className="nav-group">
        <button className="nav-btn" onClick={s.back} disabled={!canBack} title="Back (⌘[)">
          <Icon name="chevronLeft" size={15} strokeWidth={2} />
        </button>
        <button
          className="nav-btn"
          onClick={s.forward}
          disabled={!canForward}
          title="Forward (⌘])"
        >
          <Icon name="chevronRight" size={15} strokeWidth={2} />
        </button>
        <button
          className="nav-btn undo-btn"
          onClick={() => void s.undo()}
          disabled={!s.undoLabel}
          title={s.undoLabel ? `Undo ${s.undoLabel} (⌘Z)` : "Nothing to undo"}
        >
          <Icon name="undo" size={15} strokeWidth={1.9} />
        </button>
        <button
          className="nav-btn redo-btn"
          onClick={() => void s.redo()}
          disabled={!s.redoLabel}
          title={s.redoLabel ? `Redo ${s.redoLabel} (⇧⌘Z)` : "Nothing to redo"}
        >
          <Icon name="undo" size={15} strokeWidth={1.9} style={{ transform: "scaleX(-1)" }} />
        </button>
      </div>

      <div className="title-area" data-tauri-drag-region>
        <Crumbs />
        <button
          className="crumb-menu"
          title="Go to Folder (⇧⌘G)"
          onClick={() => s.setDialog({ kind: "goto", value: s.cwd })}
        >
          <Icon name="chevronDown" size={12} strokeWidth={2} />
        </button>
      </div>

      <div className={`search-wrap${searchOpen ? " open" : ""}`}>
        <div
          className="search-field"
          onMouseDown={() => {
            // In a narrow window the field is icon-sized; clicking expands it.
            if (!searchOpen) {
              setSearchOpen(true);
              window.setTimeout(() => inputRef.current?.focus(), 0);
            }
          }}
        >
          <Icon name="search" size={13} strokeWidth={1.9} />
          <input
            ref={inputRef}
            value={query}
            placeholder={s.listing ? `Search “${s.listing.name}”` : "Search"}
            onChange={(e) => changeQuery(e.target.value)}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => {
              if (!query) setSearchOpen(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                clearSearch();
                (e.target as HTMLInputElement).blur();
                setSearchOpen(false);
              }
            }}
          />
          {query ? (
            <button className="search-clear" onClick={clearSearch} title="Clear">
              <Icon name="x" size={9} strokeWidth={2.6} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="segmented" role="group" aria-label="View">
        {VIEW_MODES.map((v) => (
          <button
            key={v.id}
            className={s.viewMode === v.id ? "active" : ""}
            title={`View ${v.label}`}
            onClick={() => s.setViewMode(v.id)}
          >
            <Icon name={v.icon} size={15} strokeWidth={1.7} />
          </button>
        ))}
      </div>

      <button
        className={`icon-btn${s.groupBy !== "none" || s.sortKey !== "name" ? " on" : ""}`}
        title="Sort and Group"
        onClick={(e) => setSortAnchor(e.currentTarget.getBoundingClientRect())}
      >
        <Icon name="sort" size={15} />
      </button>

      <button
        className="icon-btn new-folder"
        title="New Folder (⇧⌘N)"
        onClick={() => s.setDialog({ kind: "newFolder", value: "untitled folder" })}
      >
        <Icon name="folderPlus" size={16} />
      </button>

      <span className="toolbar-sep" />

      <button
        className="icon-btn"
        title="More"
        onClick={(e) => setMenuAnchor(e.currentTarget.getBoundingClientRect())}
      >
        <Icon name="ellipsis" size={16} strokeWidth={2.4} />
      </button>

      <button
        className={`icon-btn${s.sidebarCollapsed ? "" : " on"}`}
        title="Show Sidebar (⌥⌘S)"
        onClick={() => s.setSidebarCollapsed(!s.sidebarCollapsed)}
      >
        <Icon name="sidebar" size={16} />
      </button>

      {sortAnchor ? (
        <Popover anchor={sortAnchor} onClose={() => setSortAnchor(null)} width={236} align="right">
          <div className="popover-title">Sort By</div>
          {(
            [
              ["name", "Name"],
              ["kind", "Kind"],
              ["modified", "Date Modified"],
              ["created", "Date Created"],
              ["size", "Size"],
            ] as const
          ).map(([key, label]) => (
            <PopoverRow
              key={key}
              active={s.sortKey === key}
              hint={s.sortKey === key ? (s.sortDir === 1 ? "▲" : "▼") : undefined}
              onClick={() => s.setSort(key)}
            >
              {label}
            </PopoverRow>
          ))}
          <div className="popover-divider" />
          <PopoverRow
            active={s.foldersOnTop}
            hint={s.foldersOnTop ? "✓" : undefined}
            onClick={() => s.setFoldersOnTop(!s.foldersOnTop)}
          >
            Keep Folders on Top
          </PopoverRow>
          <div className="popover-divider" />
          <div className="popover-title">Group By</div>
          {(
            [
              ["none", "None"],
              ["kind", "Kind"],
              ["modified", "Date Modified"],
              ["size", "Size"],
            ] as const
          ).map(([key, label]) => (
            <PopoverRow key={key} active={s.groupBy === key} onClick={() => s.setGroup(key)}>
              {label}
            </PopoverRow>
          ))}
          {s.viewMode === "icon" ? (
            <>
              <div className="popover-divider" />
              <div className="popover-title">Icon Size</div>
              <Slider
                min={48}
                max={176}
                step={4}
                value={s.iconSize}
                onChange={s.setIconSize}
                label="Icon size"
              />
            </>
          ) : null}
        </Popover>
      ) : null}

      {menuAnchor ? (
        <Popover anchor={menuAnchor} onClose={() => setMenuAnchor(null)} width={250} align="right">
          <MenuItem
            label="New Folder"
            icon="folderPlus"
            shortcut="⇧⌘N"
            onClick={() => {
              setMenuAnchor(null);
              s.setDialog({ kind: "newFolder", value: "untitled folder" });
            }}
          />
          <MenuItem
            label="New Tab"
            icon="plus"
            shortcut="⌃T"
            onClick={() => {
              setMenuAnchor(null);
              void s.newTab();
            }}
          />
          <MenuItem
            label="New Window"
            icon="plus"
            shortcut="⌘N"
            onClick={() => {
              setMenuAnchor(null);
              void api.newWindow();
            }}
          />
          <MenuItem
            label="Go to Folder…"
            icon="arrowUpFolder"
            shortcut="⇧⌘G"
            onClick={() => {
              setMenuAnchor(null);
              s.setDialog({ kind: "goto", value: s.cwd });
            }}
          />
          <MenuSeparator />
          <MenuItem
            label={s.showHidden ? "Hide Hidden Files" : "Show Hidden Files"}
            icon="eye"
            shortcut="⇧⌘."
            onClick={() => {
              setMenuAnchor(null);
              s.setShowHidden(!s.showHidden);
            }}
          />
          <MenuItem
            label="Settings…"
            icon="gear"
            shortcut="⌘,"
            onClick={() => {
              setMenuAnchor(null);
              s.setSettingsOpen(true);
            }}
          />
          <MenuItem
            label="Show View Options"
            icon="gear"
            onClick={() => {
              const el = document.querySelector(".segmented");
              setMenuAnchor(null);
              if (el) setSortAnchor(el.getBoundingClientRect());
            }}
          />
          <MenuSeparator />
          <MenuItem
            label={darkNow ? "Use Light Appearance" : "Use Dark Appearance"}
            icon={darkNow ? "star" : "eye"}
            onClick={() => {
              s.setTheme(darkNow ? "light" : "dark");
            }}
          />
          <MenuItem
            label="Follow System Appearance"
            icon="gear"
            onClick={() => {
              s.setTheme("system");
              setMenuAnchor(null);
            }}
          />
          <MenuSeparator />
          <MenuItem
            label="Empty the Trash…"
            icon="trash"
            onClick={() => {
              setMenuAnchor(null);
              s.setDialog({
                kind: "confirm",
                title: "Empty the Trash?",
                message: "Items in the Trash will be deleted permanently. This cannot be undone.",
                confirmLabel: "Empty Trash",
                onConfirm: () => void s.emptyTrashNow(),
              });
            }}
          />
          <MenuItem
            label="Reload"
            icon="refresh"
            shortcut="⌘R"
            onClick={() => {
              setMenuAnchor(null);
              void s.refresh();
            }}
          />
          <MenuSeparator />
          <MenuItem
            label={`Runtime: ${s.boot?.mode === "tauri" ? "Tauri + Rust" : "Rust dev bridge"}`}
            icon="info"
            disabled
          />
        </Popover>
      ) : null}

    </header>
  );
}

