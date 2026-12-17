import { useEffect, useRef, useState } from "react";
import { applyTheme, useFinder, useStore } from "./store";
import { Toolbar } from "./components/Toolbar";
import { TabBar } from "./components/TabBar";
import { Sidebar } from "./components/Sidebar";
import { FileBrowser } from "./components/FileBrowser";
import { QuickLook } from "./components/QuickLook";
import { ContextMenu } from "./components/ContextMenu";
import { Dialogs } from "./components/Dialogs";
import { ProgressCenter } from "./components/ProgressCenter";
import { Settings } from "./components/Settings";
import { formatSizeOrZero } from "./lib/format";
import { Icon } from "./lib/icons";
import { api } from "./lib/api";

function StatusBar() {
  const s = useFinder((st) => ({
    statusText: st.statusText,
    selection: st.selection,
    entries: st.entries,
    clipboard: st.clipboard,
    cwd: st.cwd,
  }));
  const selected = s.selection.length;
  const items = s.entries.length;
  const files = s.entries.filter((e) => !e.is_dir).length;
  const totalSize = s.entries.reduce((acc, e) => acc + (e.is_dir ? 0 : e.size), 0);
  return (
    <footer className="status-bar">
      <span className="live">
        {s.statusText ? (
          <>
            <Icon name="refresh" size={10} /> {s.statusText}
          </>
        ) : selected ? (
          `${selected} of ${items} selected`
        ) : (
          `${items} item${items === 1 ? "" : "s"}`
        )}
      </span>
      {/* A folder of empty files still has a size to report ("Zero bytes"). */}
      {!selected && files ? <span>{formatSizeOrZero(totalSize)}</span> : null}
      {s.clipboard && s.clipboard.paths.length ? (
        <span className="live" title={s.clipboard.paths.join("\n")}>
          <Icon name={s.clipboard.cut ? "cut" : "copy"} size={10} />
          {s.clipboard.paths.length} on the clipboard · press ⌘V / Ctrl+V to paste
        </span>
      ) : null}
      <span className="spacer" />
      <span
        className="truncate"
        style={{ maxWidth: "55%", direction: "rtl", textAlign: "right", paddingRight: 2 }}
        title={s.cwd}
      >
        {s.cwd}
      </span>
    </footer>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} onClick={() => dismiss(t.id)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const s = useFinder((st) => ({
    theme: st.theme,
    sidebarWidth: st.sidebarWidth,
    quickLook: st.quickLook,
    setSidebarWidth: st.setSidebarWidth,
  }));
  const init = useStore((st) => st.init);
  const [dragging, setDragging] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // The window starts hidden (tauri.conf.json) so the desktop never shows
    // through its transparent surface while WebKit loads. Reveal it once the
    // startup state has rendered; main.rs keeps a 2 s native fallback in case
    // the frontend cannot ask.
    void init().finally(() => {
      window.setTimeout(() => void api.revealWindow(), 50);
    });
  }, [init]);

  useEffect(() => {
    applyTheme(s.theme);
    if (s.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [s.theme]);

  useEffect(() => {
    document.documentElement.style.setProperty("--sidebar-w", `${s.sidebarWidth}px`);
  }, [s.sidebarWidth]);

  /* ------------------------------------------------------ sidebar resizing */
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const next = window.innerWidth - e.clientX;
      s.setSidebarWidth(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
  }, [dragging, s]);

  /* ---------------------------------------------------- keyboard shortcuts */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Read the store on each keypress instead of re-binding this listener
      // every time any state changes (the old dependency was the whole store).
      const s = useStore.getState();
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      // WebKitGTK sometimes reports a modified letter with an empty `key`, so
      // match on the physical key as well.
      const letter = (e.key || (e.code.startsWith("Key") ? e.code.slice(3) : "")).toLowerCase();
      const key = e.key;

      if (key === "Escape") {
        if (s.quickLook !== null) return s.setQuickLook(null);
        if (s.context) return s.setContext(null);
        if (s.dialog) return s.setDialog(null);
        if (s.trashOpen) {
          if (s.trashSelection.length) return s.setTrashSelection([]);
          return s.closeTrash();
        }
        if (s.renaming) return s.setRenaming(null);
        if (s.tagFilter) return s.setTagFilter(null);
        if (s.selection.length) return s.setSelection([]);
        return;
      }

      if (typing) return;

      // The Trash browses trashed items, not files, so it keeps its own verbs
      // and never runs the folder shortcuts (trash, rename, paste, …).
      if (s.trashOpen) {
        if (mod && letter === "a") {
          e.preventDefault();
          s.selectAllTrash();
          return;
        }
        if (mod && key.toLowerCase() === "r") {
          e.preventDefault();
          void s.loadTrash();
          return;
        }
        if (key === "Delete" || (e.shiftKey && key === "Delete")) {
          e.preventDefault();
          s.confirmPurgeTrash(s.trashSelection);
          return;
        }
        if (key === "Enter") {
          e.preventDefault();
          if (s.trashSelection.length) void s.restoreTrash(s.trashSelection);
          return;
        }
        if (key === "Backspace") {
          e.preventDefault();
          s.closeTrash();
          return;
        }
        return;
      }

      const selected = s.selection;

      // Quick Look has its own keys while it is open.
      if (s.quickLook !== null && (key === "ArrowLeft" || key === "ArrowRight")) {
        e.preventDefault();
        s.stepQuickLook(key === "ArrowRight" ? 1 : -1);
        return;
      }

      // Undo and redo, the way Finder and every text editor split them.
      if (mod && letter === "z") {
        e.preventDefault();
        if (e.shiftKey) void s.redo();
        else void s.undo();
        return;
      }

      if (mod && e.shiftKey && key.toLowerCase() === "r") {
        e.preventDefault();
        s.openBatchRename(selected);
        return;
      }

      // ⇧⌘C copies the path as text, the way a terminal user expects.
      if (mod && e.shiftKey && key.toLowerCase() === "c") {
        e.preventDefault();
        void s.copyPath(selected.length ? selected : [s.cwd]);
        return;
      }
      if (mod && key.toLowerCase() === "c") {
        e.preventDefault();
        s.copySelection(false);
        return;
      }
      if (mod && key.toLowerCase() === "x") {
        e.preventDefault();
        s.copySelection(true);
        return;
      }
      if (mod && key.toLowerCase() === "v") {
        e.preventDefault();
        if (s.clipboard) void s.paste();
        return;
      }
      if (mod && key.toLowerCase() === "a") {
        e.preventDefault();
        s.selectAll();
        return;
      }
      if (mod && key.toLowerCase() === "d") {
        e.preventDefault();
        if (selected.length) void s.duplicatePaths(selected);
        return;
      }
      if (mod && key.toLowerCase() === "i") {
        e.preventDefault();
        const paths = selected.length ? selected : [s.cwd];
        s.setDialog({ kind: "info", paths });
        return;
      }
      // ---- GNOME Files (Nautilus) style shortcuts ------------------------
      if (mod && key.toLowerCase() === "h") {
        e.preventDefault();
        s.setShowHidden(!s.showHidden);
        return;
      }
      if (key === "F5") {
        e.preventDefault();
        void s.refresh();
        return;
      }
      if (mod && (key === "1" || key === "2" || key === "3" || key === "4")) {
        e.preventDefault();
        s.setViewMode(({ "1": "icon", "2": "list", "3": "column", "4": "gallery" } as const)[key]);
        return;
      }
      if (mod && key.toLowerCase() === "t") {
        e.preventDefault();
        void s.newTab();
        return;
      }
      if (mod && key === "Tab") {
        e.preventDefault();
        void s.cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (mod && (key === "PageDown" || key === "PageUp")) {
        e.preventDefault();
        void s.cycleTab(key === "PageDown" ? 1 : -1);
        return;
      }
      if (mod && key.toLowerCase() === "w") {
        e.preventDefault();
        // One tab left: closing it closes the window, like a real tabbed app.
        void s.closeTab();
        return;
      }
      if (mod && (key === "+" || key === "=")) {
        e.preventDefault();
        s.setIconSize(s.iconSize + 12);
        return;
      }
      if (mod && (key === "-" || key === "_")) {
        e.preventDefault();
        s.setIconSize(s.iconSize - 12);
        return;
      }
      if (mod && key === "0") {
        e.preventDefault();
        s.setIconSize(84);
        return;
      }
      if (e.altKey && key === "Home") {
        e.preventDefault();
        if (s.boot) void s.navigate(s.boot.home, { columnReset: true });
        return;
      }
      if (e.altKey && key === "Return") {
        e.preventDefault();
        s.setDialog({ kind: "info", paths: selected.length ? selected : [s.cwd] });
        return;
      }
      if (e.shiftKey && key === "Delete") {
        e.preventDefault();
        if (!selected.length) return;
        const name = selected[0].split("/").pop() ?? selected[0];
        s.setDialog({
          kind: "confirm",
          title:
            selected.length === 1
              ? `Delete “${name}” permanently?`
              : `Delete ${selected.length} items permanently?`,
          message: "This bypasses the Trash and cannot be undone.",
          confirmLabel: "Delete",
          onConfirm: () => void s.deletePaths(selected),
        });
        return;
      }

      if (mod && key.toLowerCase() === "r") {
        e.preventDefault();
        void s.refresh();
        return;
      }
      if (mod && key.toLowerCase() === "n") {
        e.preventDefault();
        if (e.shiftKey) s.setDialog({ kind: "newFolder", value: "untitled folder" });
        else void api.newWindow();
        return;
      }
      if (mod && key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new Event("finder:focus-search"));
        return;
      }
      if (mod && key === ",") {
        e.preventDefault();
        s.setSettingsOpen(true);
        return;
      }
      // Ctrl+L shows the full path in place, selected: read it, copy it, or
      // type a new one and press Return.
      if (mod && key.toLowerCase() === "l") {
        e.preventDefault();
        s.setPathEditing(true);
        return;
      }
      if (mod && e.shiftKey && (key === "." || key === ">" || e.code === "Period")) {
        e.preventDefault();
        s.setShowHidden(!s.showHidden);
        return;
      }
      if (mod && e.altKey && (key.toLowerCase() === "s" || key.toLowerCase() === "ß")) {
        e.preventDefault();
        s.setSidebarCollapsed(!s.sidebarCollapsed);
        return;
      }
      if (mod && key === "[") {
        e.preventDefault();
        s.back();
        return;
      }
      if (mod && key === "]") {
        e.preventDefault();
        s.forward();
        return;
      }
      if (e.altKey && key === "ArrowLeft") {
        e.preventDefault();
        s.back();
        return;
      }
      if (e.altKey && key === "ArrowRight") {
        e.preventDefault();
        s.forward();
        return;
      }
      if (e.altKey && key === "ArrowUp") {
        e.preventDefault();
        s.up();
        return;
      }
      if (key === "Backspace") {
        e.preventDefault();
        s.up();
        return;
      }
      if (key === "Delete") {
        e.preventDefault();
        if (selected.length) void s.trashPaths(selected);
        return;
      }
      if (key === "F2") {
        e.preventDefault();
        if (selected.length === 1) s.setRenaming(selected[0]);
        return;
      }
      if (key === " ") {
        // A focused button or link owns the space bar; stealing it opened
        // Quick Look instead of pressing the control.
        if (target && (target.tagName === "BUTTON" || target.tagName === "A")) return;
        e.preventDefault();
        if (s.quickLook !== null) {
          s.setQuickLook(null);
          return;
        }
        const first = selected[0] ?? s.entries[0]?.path;
        const index = s.entries.findIndex((x) => x.path === first);
        if (index >= 0) {
          if (!selected.length) s.setSelection([s.entries[index].path], s.entries[index].path);
          s.setQuickLook(index);
        }
        return;
      }
      if (key === "Enter") {
        e.preventDefault();
        if (selected.length === 1) {
          const entry = s.entries.find((x) => x.path === selected[0]);
          if (entry) void s.openEntry(entry);
        }
        return;
      }
      if (e.shiftKey && mod && key.toLowerCase() === "g") {
        e.preventDefault();
        s.setDialog({ kind: "goto", value: s.cwd });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="app-shell">
      <div className="window">
        <Toolbar />
        <TabBar />
        <div className="workarea">
          <FileBrowser />
          <div
            className={`resize-handle${dragging ? " dragging" : ""}`}
            onMouseDown={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDoubleClick={() => s.setSidebarWidth(232)}
            title="Drag to resize the sidebar"
          />
          <Sidebar />
        </div>
        <StatusBar />
        <ProgressCenter />
        {s.quickLook !== null ? <QuickLook /> : null}
        <ContextMenu />
        <Settings />
        <Dialogs />
        <Toasts />
      </div>
    </div>
  );
}
