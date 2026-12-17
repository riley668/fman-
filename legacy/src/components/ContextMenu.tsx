import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFinder, useStore } from "../store";
import { Icon } from "../lib/icons";
import { api } from "../lib/api";
import { TAG_COLORS } from "../lib/types";
import { basename } from "../lib/format";

/** Archives this app can extract. */
export function isArchive(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".zip") || lower.endsWith(".tar") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
}

export function MenuItem({
  label,
  icon,
  shortcut,
  onClick,
  disabled,
  danger,
}: {
  label: string;
  icon?: string;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      className={`menu-item${disabled ? " disabled" : ""}`}
      onClick={onClick}
      style={danger ? { color: "#ff453a" } : undefined}
    >
      <span className="mi-icon">{icon ? <Icon name={icon} size={13} /> : null}</span>
      <span className="truncate">{label}</span>
      {shortcut ? <span className="shortcut">{shortcut}</span> : null}
    </button>
  );
}

export function MenuSeparator() {
  return <div className="menu-sep" />;
}

export function ContextMenu() {
  const ctx = useStore((s) => s.context);
  const setContext = useStore((s) => s.setContext);
  const store = useFinder((st) => ({
    addFavorite: st.addFavorite,
    clipboard: st.clipboard,
    confirmPurgeTrash: st.confirmPurgeTrash,
    copyPath: st.copyPath,
    copySelection: st.copySelection,
    cwd: st.cwd,
    duplicatePaths: st.duplicatePaths,
    emptyTrashNow: st.emptyTrashNow,
    entries: st.entries,
    extractPaths: st.extractPaths,
    extraFavorites: st.extraFavorites,
    listing: st.listing,
    navigate: st.navigate,
    newFolderWithSelection: st.newFolderWithSelection,
    newTab: st.newTab,
    openBatchRename: st.openBatchRename,
    openEntry: st.openEntry,
    openInTerminal: st.openInTerminal,
    openWithSheet: st.openWithSheet,
    paste: st.paste,
    refresh: st.refresh,
    removeFavorite: st.removeFavorite,
    restoreTrash: st.restoreTrash,
    selectAll: st.selectAll,
    selection: st.selection,
    setDialog: st.setDialog,
    setRenaming: st.setRenaming,
    setSelection: st.setSelection,
    setShowHidden: st.setShowHidden,
    setSort: st.setSort,
    showHidden: st.showHidden,
    sortKey: st.sortKey,
    tags: st.tags,
    toggleTag: st.toggleTag,
    trashEntries: st.trashEntries,
    trashPaths: st.trashPaths,
    trashSelection: st.trashSelection,
    trashSummary: st.trashSummary,
  }));
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!ctx) return;
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.min(ctx.x, window.innerWidth - r.width - 8);
    const top = Math.min(ctx.y, window.innerHeight - r.height - 8);
    setPos({ left: Math.max(6, left), top: Math.max(6, top) });
  }, [ctx]);

  useEffect(() => {
    if (!ctx) return;
    const close = () => setContext(null);
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const t = window.setTimeout(() => window.addEventListener("mousedown", onDown), 0);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctx, setContext]);

  if (!ctx) return null;
  const close = () => setContext(null);
  const selection = store.selection;
  const targetPath = ctx.path ?? null;
  const items = selection.includes(targetPath ?? "") ? selection : targetPath ? [targetPath] : [];
  const entry = store.entries.find((e) => e.path === targetPath) ?? null;
  const tagsFor = (p: string) => store.tags[p] ?? [];
  const activeTags = tagsFor(targetPath ?? "");
  // In the Trash the identifier is the entry's `.trashinfo` path, not a file.
  const trashIds = !ctx.path
    ? store.trashSelection
    : store.trashSelection.includes(ctx.path)
      ? store.trashSelection
      : [ctx.path];

  const run = (fn: () => unknown) => () => {
    close();
    void fn();
  };

  const fileMenu = () => (
    <>
      <MenuItem
        label={entry?.is_dir ? "Open Folder" : "Open"}
        icon={entry?.is_dir ? "folder" : "document"}
        shortcut="⌘O"
        onClick={run(() => {
          if (!entry) return;
          void store.openEntry(entry);
        })}
      />
      <MenuItem
        label="Open in New Tab"
        icon="plus"
        disabled={!entry?.is_dir}
        onClick={run(() => {
          if (targetPath) void store.newTab(targetPath);
        })}
      />
      <MenuItem
        label="Open With Default App"
        icon="share"
        onClick={run(() => {
          if (targetPath) void api.openDefault(targetPath);
        })}
      />
      <MenuItem
        label="Open With…"
        icon="share"
        disabled={!targetPath}
        onClick={run(() => {
          if (targetPath) store.openWithSheet(targetPath);
        })}
      />
      <MenuItem
        label="Open in Terminal"
        icon="terminal"
        disabled={!targetPath}
        onClick={run(() => {
          if (targetPath) void store.openInTerminal(targetPath);
        })}
      />
      <MenuSeparator />
      <MenuItem
        label="Get Info"
        icon="info"
        shortcut="⌘I"
        onClick={run(() => store.setDialog({ kind: "info", paths: items }))}
      />
      <MenuItem
        label={items.length > 1 ? `Rename ${items.length} Items…` : "Rename"}
        icon="pencil"
        shortcut={items.length > 1 ? "⇧⌘R" : "↵"}
        onClick={run(() => {
          if (items.length > 1) store.openBatchRename(items);
          else store.setRenaming(targetPath);
        })}
      />
      <MenuItem
        label="Duplicate"
        icon="duplicate"
        shortcut="⌘D"
        onClick={run(() => store.duplicatePaths(items))}
      />
      <MenuSeparator />
      <MenuItem
        label={`Compress ${items.length > 1 ? `${items.length} Items` : `“${entry?.name ?? "item"}”`}…`}
        icon="archive"
        onClick={run(() => store.setDialog({ kind: "compress", paths: items }))}
      />
      {items.length === 1 && isArchive(entry?.name ?? "") ? (
        <MenuItem
          label="Extract Here"
          icon="archive"
          onClick={run(() => store.extractPaths(items))}
        />
      ) : null}
      <MenuSeparator />
      <MenuItem
        label="Copy"
        icon="copy"
        shortcut="⌘C"
        onClick={run(() => {
          store.setSelection(items);
          store.copySelection(false);
        })}
      />
      <MenuItem
        label="Cut"
        icon="cut"
        shortcut="⌘X"
        onClick={run(() => {
          store.setSelection(items);
          store.copySelection(true);
        })}
      />
      <MenuItem
        label="Paste Into Folder"
        icon="paste"
        shortcut="⌘V"
        disabled={!entry?.is_dir || !store.clipboard}
        onClick={run(() => {
          if (targetPath) void store.paste(targetPath);
        })}
      />
      <MenuSeparator />
      <div className="menu-label">Tags</div>
      <div className="menu-item" style={{ cursor: "default" }}>
        <span className="mi-icon">
          <Icon name="tag" size={13} />
        </span>
        <span className="swatches">
          {TAG_COLORS.map((t) => {
            const on = activeTags.includes(t.id);
            return (
              <button
                key={t.id}
                title={t.label}
                className={`swatch${on ? " on" : ""}`}
                style={{ background: t.hex }}
                onClick={run(() => {
                  for (const p of items) void store.toggleTag(p, t.id);
                })}
              />
            );
          })}
        </span>
      </div>
      <MenuSeparator />
      <MenuItem
        label="Add to Sidebar"
        icon="star"
        disabled={!entry?.is_dir}
        onClick={run(() => {
          if (targetPath) store.addFavorite(targetPath);
        })}
      />
      <MenuItem
        label="Move to Trash"
        icon="trash"
        shortcut="⌫"
        danger
        onClick={run(() => store.trashPaths(items))}
      />
    </>
  );

  const backgroundMenu = () => (
    <>
      <MenuItem
        label="New Folder"
        icon="folderPlus"
        shortcut="⇧⌘N"
        onClick={run(() => store.setDialog({ kind: "newFolder", value: "untitled folder" }))}
      />
      <MenuItem
        label="Paste Item"
        icon="paste"
        shortcut="⌘V"
        disabled={!store.clipboard}
        onClick={run(() => store.paste())}
      />
      <MenuItem label="Select All" icon="check" shortcut="⌘A" onClick={run(() => store.selectAll())} />
      <MenuSeparator />
      <MenuItem
        label="Get Info"
        icon="info"
        shortcut="⌘I"
        onClick={run(() => store.setDialog({ kind: "info", paths: [store.cwd] }))}
      />
      <MenuItem label="Reload" icon="refresh" shortcut="⌘R" onClick={run(() => store.refresh())} />
      <MenuSeparator />
      <MenuItem
        label="New Folder with Selection"
        icon="folderPlus"
        disabled={!store.selection.length}
        onClick={run(() => store.newFolderWithSelection(store.selection))}
      />
      <MenuItem
        label="Copy Path"
        icon="copy"
        disabled={!store.selection.length}
        onClick={run(() => store.copyPath(store.selection))}
      />
      <MenuItem
        label="Open in Terminal"
        icon="terminal"
        onClick={run(() => void store.openInTerminal(store.cwd))}
      />
      <MenuSeparator />
      <MenuItem
        label={store.showHidden ? "Hide Hidden Files" : "Show Hidden Files"}
        icon="eye"
        shortcut="⇧⌘."
        onClick={run(() => store.setShowHidden(!store.showHidden))}
      />
      <MenuSeparator />
      <div className="menu-label">Sort By</div>
      {(["name", "kind", "modified", "created", "size"] as const).map((k) => (
        <MenuItem
          key={k}
          label={
            {
              name: "Name",
              kind: "Kind",
              modified: "Date Modified",
              created: "Date Created",
              size: "Size",
            }[k]
          }
          onClick={run(() => store.setSort(k))}
          icon={store.sortKey === k ? "check" : undefined}
        />
      ))}
    </>
  );

  const emptyTrashWithConfirm = () => {
    store.setDialog({
      kind: "confirm",
      title: "Empty the Trash?",
      message: "Items in the Trash will be deleted permanently. This cannot be undone.",
      confirmLabel: "Empty Trash",
      onConfirm: () => void store.emptyTrashNow(),
    });
  };

  const trashMenu = () => (
    <>
      <MenuItem
        label="Restore"
        icon="undo"
        disabled={!trashIds.length}
        onClick={run(() => store.restoreTrash(trashIds))}
      />
      <MenuSeparator />
      <MenuItem
        label="Delete Immediately"
        icon="trash"
        danger
        disabled={!trashIds.length}
        onClick={run(() => store.confirmPurgeTrash(trashIds))}
      />
      <MenuSeparator />
      <MenuItem
        label="Empty the Trash"
        icon="trash"
        danger
        disabled={!store.trashSummary.count}
        onClick={run(emptyTrashWithConfirm)}
      />
    </>
  );

  const sidebarMenu = () => {
    const item = ctx.sidebar;
    const path = item?.id ?? "";
    const isFavorite = store.extraFavorites.some((f) => f.path === path);
    return (
      <>
        <MenuItem
          label="Open in This Window"
          icon="folder"
          onClick={run(() => void store.navigate(path, { columnReset: true }))}
        />
        <MenuItem
          label="Open in New Tab"
          icon="plus"
          onClick={run(() => void store.newTab(path))}
        />
        <MenuItem
          label="Get Info"
          icon="info"
          onClick={run(() => store.setDialog({ kind: "info", paths: [path] }))}
        />
        <MenuSeparator />
        <MenuItem
          label="Reveal in Enclosing Folder"
          icon="chevronRight"
          onClick={run(() => void store.navigate(path.replace(/\/[^/]+$/, "") || "/"))}
        />
        {isFavorite ? (
          <>
            <MenuSeparator />
            <MenuItem
              label="Remove from Sidebar"
              icon="trash"
              danger
              onClick={run(() => store.removeFavorite(path))}
            />
          </>
        ) : (
          <>
            <MenuSeparator />
            <MenuItem
              label="Add to Sidebar"
              icon="star"
              onClick={run(() => store.addFavorite(path))}
            />
          </>
        )}
        <MenuSeparator />
        <MenuItem label="Empty the Trash" icon="trash" onClick={run(emptyTrashWithConfirm)} />
      </>
    );
  };

  const title =
    ctx.target === "file"
      ? basename(targetPath ?? "")
      : ctx.target === "trash"
        ? (store.trashEntries.find((e) => e.id === ctx.path)?.name ?? "Trash")
        : ctx.target === "sidebar"
          ? basename(ctx.sidebar?.id ?? "")
          : store.listing?.name ?? "Finder";

  return createPortal(
    <div className="menu" ref={ref} style={{ left: pos.left, top: pos.top }} role="menu">
      <div className="menu-label">{title}</div>
      {ctx.target === "file"
        ? fileMenu()
        : ctx.target === "trash"
          ? trashMenu()
          : ctx.target === "sidebar"
            ? sidebarMenu()
            : backgroundMenu()}
    </div>,
    document.body,
  );
}
