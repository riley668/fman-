import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { api, runtime } from "./lib/api";
import type {
  Bootstrap,
  ConflictMode,
  DirListing,
  Entry,
  GroupBy,
  JobStatus,
  RenameRule,
  SortKey,
  TrashEntry,
  TrashSummary,
  ViewMode,
  Volume,
} from "./lib/types";
import { basename, sortEntries } from "./lib/format";

export interface DialogState {
  kind:
    | "newFolder"
    | "rename"
    | "info"
    | "goto"
    | "error"
    | "confirm"
    | "conflict"
    | "batchRename"
    | "compress"
    | "openWith"
    | "connectServer";
  title?: string;
  message?: string;
  path?: string;
  value?: string;
  paths?: string[];
  /** Names that already exist at the destination (conflict sheet). */
  names?: string[];
  confirmLabel?: string;
  onConfirm?: () => void;
}

export interface ContextState {
  x: number;
  y: number;
  target: "file" | "background" | "sidebar" | "trash";
  path?: string;
  sidebar?: { type: string; id: string };
}

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error" | "success";
}

export interface TabState {
  id: string;
  name: string;
  cwd: string;
  columnStart: string;
  history: string[];
  historyIndex: number;
  selection: string[];
}

let tabCounter = 0;
export const nextTabId = () => `tab-${++tabCounter}`;
export const blankTab = (cwd: string): TabState => ({
  id: nextTabId(),
  name: "…",
  cwd,
  columnStart: cwd,
  history: [],
  historyIndex: -1,
  selection: [],
});

const PREFS_KEY = "finder.prefs.v1";
/** Which tabs were open last time, so a relaunch lands where you left off. */
const SESSION_KEY = "finder.session.v1";

interface Session {
  tabs: string[];
  active: number;
}

function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (!Array.isArray(parsed?.tabs) || !parsed.tabs.length) return null;
    return { tabs: parsed.tabs.filter((t) => typeof t === "string"), active: parsed.active | 0 };
  } catch {
    return null;
  }
}

function writeSession(tabs: string[], active: number) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tabs, active }));
  } catch {
    /* storage may be unavailable; the session simply is not restored */
  }
}
/**
 * The clipboard lives in localStorage, not just in memory: every Finder window
 * is a separate webview in Tauri (and a separate tab in the browser), so an
 * in-memory clipboard would be invisible to the window you paste into.
 */
const CLIPBOARD_KEY = "finder.clipboard.v1";

export interface Clipboard {
  paths: string[];
  cut: boolean;
}

function readClipboard(): Clipboard | null {
  try {
    const raw = localStorage.getItem(CLIPBOARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Clipboard;
    if (!Array.isArray(parsed?.paths) || !parsed.paths.length) return null;
    return { paths: parsed.paths.filter((p) => typeof p === "string"), cut: !!parsed.cut };
  } catch {
    return null;
  }
}

function writeClipboard(clip: Clipboard | null) {
  try {
    if (clip && clip.paths.length) localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(clip));
    else localStorage.removeItem(CLIPBOARD_KEY);
  } catch {
    /* storage may be unavailable; the in-memory copy still works */
  }
}

/** Tauri rejects with plain strings; browsers with Error objects. */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as Error).message);
  return "Something went wrong.";
}

export type Prefs = {
  viewMode: ViewMode;
  sortKey: SortKey;
  sortDir: 1 | -1;
  groupBy: GroupBy;
  iconSize: number;
  showHidden: boolean;
  foldersOnTop: boolean;
  sidebarWidth: number;
  singleClickOpen: boolean;
  autoMount: boolean;
  theme: "dark" | "light" | "system";
  sectionOpen: Record<string, boolean>;
  extraFavorites: { label: string; path: string }[];
};

export const DEFAULT_PREFS: Prefs = {
  viewMode: "icon",
  sortKey: "name",
  sortDir: 1,
  groupBy: "none",
  iconSize: 84,
  showHidden: false,
  foldersOnTop: true,
  sidebarWidth: 232,
  singleClickOpen: true,
  autoMount: true,
  theme: "dark",
  sectionOpen: { favorites: true, locations: true, tags: true, recent: true },
  extraFavorites: [],
};

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export interface FinderStore extends Prefs {
  boot: Bootstrap | null;
  tabs: TabState[];
  activeTabId: string;
  cwd: string;
  columnStart: string;
  history: string[];
  historyIndex: number;
  listing: DirListing | null;
  entries: Entry[];
  loading: boolean;
  error: string | null;
  selection: string[];
  anchor: string | null;
  renaming: string | null;
  query: string;
  searching: boolean;
  searchResults: Entry[] | null;
  clipboard: { paths: string[]; cut: boolean } | null;
  quickLook: number | null; // index into visible list
  context: ContextState | null;
  dialog: DialogState | null;
  toasts: Toast[];
  tags: Record<string, string[]>;
  volumes: Volume[];
  recent: { path: string; name: string; modified: number; is_dir: boolean; kind: string }[];
  statusText: string | null;
  sidebarCollapsed: boolean;
  tagFilter: string | null;
  settingsOpen: boolean;
  /** The breadcrumbs are replaced by an editable path field (Ctrl+L). */
  pathEditing: boolean;

  /* ------------------------------------------------------------- Trash */
  /** The browser is showing the Trash instead of a folder. */
  trashOpen: boolean;
  trashEntries: TrashEntry[];
  trashSummary: TrashSummary;
  /** Ids (not paths) of the selected Trash items. */
  trashSelection: string[];
  trashAnchor: string | null;
  trashLoading: boolean;
  trashError: string | null;

  init: () => Promise<void>;
  navigate: (path: string, opts?: { push?: boolean; columnReset?: boolean }) => Promise<void>;
  newTab: (path?: string) => Promise<void>;
  closeTab: (id?: string) => Promise<void>;
  /** Close every tab except this one. */
  closeOtherTabs: (id: string) => Promise<void>;
  activateTab: (id: string) => Promise<void>;
  cycleTab: (delta: number) => Promise<void>;
  back: () => void;
  forward: () => void;
  up: () => void;
  refresh: () => Promise<void>;
  /** Reload silently when something else changed the folder on disk. */
  refreshIfChanged: () => Promise<void>;
  setSelection: (paths: string[], anchor?: string | null) => void;
  toggleSelection: (path: string, additive: boolean, range?: boolean) => void;
  selectAll: () => void;
  setViewMode: (mode: ViewMode) => void;
  setSort: (key: SortKey) => void;
  setGroup: (groupBy: GroupBy) => void;
  setIconSize: (size: number) => void;
  setShowHidden: (show: boolean) => void;
  setFoldersOnTop: (v: boolean) => void;
  setSingleClickOpen: (v: boolean) => void;
  setAutoMount: (v: boolean) => void;
  refreshVolumes: () => Promise<void>;
  scheduleOpen: (entry: Entry) => void;
  cancelPendingOpen: () => void;
  setSidebarWidth: (w: number) => void;
  toggleSection: (key: string) => void;
  setTheme: (theme: "system" | "light" | "dark") => void;
  setQuery: (q: string) => void;
  runSearch: (q: string) => Promise<void>;
  setRenaming: (path: string | null) => void;
  setQuickLook: (index: number | null) => void;
  stepQuickLook: (delta: number) => void;
  setContext: (ctx: ContextState | null) => void;
  setDialog: (d: DialogState | null) => void;
  toast: (text: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
  setStatus: (text: string | null) => void;
  setSidebarCollapsed: (v: boolean) => void;
  setTagFilter: (tag: string | null) => void;
  setSettingsOpen: (open: boolean) => void;
  setPathEditing: (v: boolean) => void;
  resetSettings: () => void;
  copySelection: (cut: boolean) => void;
  paste: (dest?: string) => Promise<void>;
  /** Start a background copy/move, asking about conflicts when needed. */
  startTransfer: (
    kind: "copy" | "move",
    paths: string[],
    dest: string,
    mode?: ConflictMode,
    fromCut?: boolean,
  ) => Promise<void>;
  /** Answer the conflict sheet: keep both, replace or skip. */
  resolveTransfer: (mode: ConflictMode) => Promise<void>;
  cancelJob: (id: string) => Promise<void>;
  dismissJob: (id: string) => void;
  jobs: JobStatus[];
  pendingTransfer: {
    kind: "copy" | "move";
    paths: string[];
    dest: string;
    /** The clipboard held a cut, so it is cleared once the move succeeds. */
    cut?: boolean;
  } | null;
  undoLabel: string | null;
  redoLabel: string | null;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  refreshUndo: () => Promise<void>;
  openBatchRename: (paths: string[]) => void;
  applyBatchRename: (paths: string[], rule: RenameRule) => Promise<void>;
  compressPaths: (paths: string[], name: string, format: string) => Promise<void>;
  extractPaths: (paths: string[]) => Promise<void>;
  newFolder: (name: string) => Promise<void>;
  doRename: (path: string, name: string) => Promise<void>;
  trashPaths: (paths: string[]) => Promise<void>;
  deletePaths: (paths: string[]) => Promise<void>;
  duplicatePaths: (paths: string[]) => Promise<void>;
  /**
   * Drag-and-drop into a folder. `copy` mirrors the modifier the drop used, so
   * Ctrl/⌘+drag copies instead of moving the originals away.
   */
  moveTo: (paths: string[], dest: string, copy?: boolean) => Promise<void>;
  /** Copy the selected paths as text, ready to paste elsewhere. */
  copyPath: (paths: string[]) => Promise<void>;
  /** Create a folder and move the selection into it. */
  newFolderWithSelection: (paths: string[]) => Promise<void>;
  openWithSheet: (path: string) => void;
  /** Mount an SMB/SSH/… address and open it. */
  connectServer: (address: string) => Promise<void>;
  openInTerminal: (path: string) => Promise<void>;
  toggleTag: (path: string, tag: string) => Promise<void>;
  addFavorite: (path: string) => void;
  removeFavorite: (path: string) => void;
  visibleEntries: () => Entry[];
  openEntry: (entry: Entry) => Promise<void>;

  /* ------------------------------------------------------------- Trash */
  openTrash: () => Promise<void>;
  closeTrash: () => void;
  loadTrash: () => Promise<void>;
  refreshTrashSummary: () => Promise<void>;
  setTrashSelection: (ids: string[], anchor?: string | null) => void;
  toggleTrashSelection: (id: string, additive: boolean, range?: boolean) => void;
  selectAllTrash: () => void;
  restoreTrash: (ids: string[]) => Promise<void>;
  /** Ask before deleting Trash items for good. */
  confirmPurgeTrash: (ids: string[]) => void;
  purgeTrash: (ids: string[]) => Promise<void>;
  emptyTrashNow: () => Promise<void>;
}

let toastId = 1;
/** Where each transfer is heading, so finished jobs can refresh the right pane. */
const jobDest = new Map<string, string>();
/** Transfers that came from a cut: their clipboard entry is dropped on success. */
const jobCut = new Set<string>();
/** Bumped by every navigation, so a slow listing cannot land in a newer folder. */
let navSeq = 0;
/** Bumped by every search, so a slow search cannot reappear after it is cleared. */
let searchSeq = 0;
/** Devices we already tried to auto-mount in this session. */
const mountAttempted = new Set<string>();
/** Pending single-click open, cancelled when another click arrives first. */
let pendingOpen: number | null = null;
/** True while a live-refresh listing is in flight, so polls cannot pile up. */
let liveRefreshBusy = false;

/**
 * Subscribe to just the fields a component uses.
 *
 * `useStore()` with no selector re-renders on every store change (a toast, a
 * hovered job, another tab's listing). This picks the named fields and compares
 * them shallowly, so a component only re-renders when its own data changes.
 */
export function useFinder<T extends object>(pick: (s: FinderStore) => T): T {
  return useStore(useShallow(pick));
}

export const useStore = create<FinderStore>((set, get) => {
  const savePrefs = () => {
    const s = get();
    const prefs: Prefs = {
      viewMode: s.viewMode,
      sortKey: s.sortKey,
      sortDir: s.sortDir,
      groupBy: s.groupBy,
      iconSize: s.iconSize,
      showHidden: s.showHidden,
      foldersOnTop: s.foldersOnTop,
      sidebarWidth: s.sidebarWidth,
      singleClickOpen: s.singleClickOpen,
      autoMount: s.autoMount,
      theme: s.theme,
      sectionOpen: s.sectionOpen,
      extraFavorites: s.extraFavorites,
    };
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  };

  const computeEntries = (): Entry[] => {
    const s = get();
    const tagOk = (e: Entry) => !s.tagFilter || (s.tags[e.path] ?? []).includes(s.tagFilter);
    if (s.searchResults) {
      return sortEntries(
        s.searchResults.filter((e) => (s.showHidden || !e.hidden) && tagOk(e)),
        s.sortKey,
        s.sortDir,
        s.foldersOnTop,
      );
    }
    const list = s.listing?.entries ?? [];
    return sortEntries(
      list.filter((e) => (s.showHidden || !e.hidden) && tagOk(e)),
      s.sortKey,
      s.sortDir,
      s.foldersOnTop,
    );
  };

  const applyListing = () => set({ entries: computeEntries() });

  /** Remember the open tabs, so a relaunch lands where you left off. */
  const persistSession = () => {
    const st = get();
    const tabs = st.tabs
      .map((t) => (t.id === st.activeTabId ? st.cwd : t.cwd))
      .filter((p) => !!p);
    if (!tabs.length) return;
    const active = Math.max(0, st.tabs.findIndex((t) => t.id === st.activeTabId));
    writeSession(tabs, active);
  };

  /** Copy live view state into the active tab record. */
  const patchActiveTab = (patch: Partial<TabState> = {}) => {
    const st = get();
    if (!st.tabs.length) return;
    set({
      tabs: st.tabs.map((t) =>
        t.id === st.activeTabId
          ? {
              ...t,
              cwd: st.cwd,
              name: st.listing?.name ?? t.name,
              columnStart: st.columnStart,
              history: st.history,
              historyIndex: st.historyIndex,
              selection: st.selection,
              ...patch,
            }
          : t,
      ),
    });
    persistSession();
  };

  return {
    ...loadPrefs(),
    boot: null,
    tabs: [],
    activeTabId: "",
    cwd: "",
    columnStart: "/",
    history: [],
    historyIndex: -1,
    listing: null,
    entries: [],
    loading: false,
    error: null,
    selection: [],
    anchor: null,
    renaming: null,
    query: "",
    searching: false,
    searchResults: null,
    clipboard: readClipboard(),
    quickLook: null,
    context: null,
    dialog: null,
    toasts: [],
    tags: {},
    volumes: [],
    recent: [],
    statusText: null,
    sidebarCollapsed: false,
    tagFilter: null,
    settingsOpen: false,
    pathEditing: false,
    trashOpen: false,
    trashEntries: [],
    trashSummary: { count: 0, size: 0 },
    trashSelection: [],
    trashAnchor: null,
    trashLoading: false,
    trashError: null,
    jobs: [],
    pendingTransfer: null,
    undoLabel: null,
    redoLabel: null,

    init: async () => {
      try {
        const boot = await api.bootstrap();
        // `cwd` honours a folder passed on the command line — the desktop entry
        // passes the one you double-clicked — and falls back to $HOME.
        const start = boot.cwd || boot.home;

        // Reopen last session's tabs, but only when the app was not handed a
        // folder to open (a double-clicked folder always wins).
        const explicit = !!boot.cwd && boot.cwd !== boot.home;
        const restored = explicit ? null : readSession();
        const wanted = restored
          ? restored.tabs.filter((p) => p.trim().length > 0)
          : [start];
        const tabs = (wanted.length ? wanted : [start]).map((p) => blankTab(p));
        const active = Math.min(Math.max(restored?.active ?? 0, 0), tabs.length - 1);
        const first = tabs[active];
        set({
          boot,
          volumes: boot.volumes,
          tags: boot.tags,
          recent: boot.recent,
          tabs,
          activeTabId: first.id,
        });
        await get().navigate(first.cwd, { push: true, columnReset: true });
        void get().refreshUndo();
        void get().refreshTrashSummary();
        // Keep the Locations list live: native events in Tauri, polling in a tab.
        if (runtime === "tauri") {
          const { listen } = await import("@tauri-apps/api/event");
          await listen<Volume[]>("volumes://changed", (event) => {
            set({ volumes: event.payload });
            void get().refreshVolumes();
          });
        } else {
          window.setInterval(() => {
            if (!document.hidden) void get().refreshVolumes();
          }, 5000);
        }
        window.addEventListener("focus", () => {
          // Another window may have copied or moved things meanwhile.
          set({ clipboard: readClipboard() });
          void get().refreshVolumes();
        });
        // Tabs in the browser get a storage event when a sibling copies.
        window.addEventListener("storage", (event) => {
          if (event.key === CLIPBOARD_KEY) set({ clipboard: readClipboard() });
        });
        void get().refreshVolumes();
        // Phones come from a cache that a worker thread fills within a few
        // hundred ms (GVfs is slow), so ask again shortly after start-up.
        window.setTimeout(() => void get().refreshVolumes(), 900);
        // Live refresh: files copied in by another app (a download, a build,
        // a phone drop) appear without pressing ⌘R.
        window.setInterval(() => {
          const st = get();
          if (document.hidden || st.loading || st.dialog || st.renaming || st.searching) return;
          if (!st.cwd || st.searchResults) return;
          void st.refreshIfChanged();
        }, 2500);
      } catch (e) {
        set({ error: (e as Error).message });
      }
    },

    navigate: async (path, opts) => {
      const s = get();
      const seq = ++navSeq;
      set({
        loading: true,
        error: null,
        query: "",
        searchResults: null,
        renaming: null,
        trashOpen: false,
        trashSelection: [],
      });
      try {
        const listing = await api.list(path);
        // Two quick navigations can answer out of order; only the newest one
        // may set the folder, or the window shows a folder you already left.
        if (seq !== navSeq) return;
        const history = [...s.history];
        let index = s.historyIndex;
        if (opts?.push !== false) {
          const existing = index >= 0 ? history[index] : null;
          if (existing !== listing.path) {
            history.splice(index + 1);
            history.push(listing.path);
            index = history.length - 1;
          }
        }
        set({
          listing,
          cwd: listing.path,
          history,
          historyIndex: index,
          loading: false,
          selection: [],
          anchor: null,
          quickLook: null,
          columnStart: opts?.columnReset ? listing.path : get().columnStart,
          statusText: null,
          tagFilter: null,
        });
        applyListing();
        patchActiveTab({
          cwd: listing.path,
          name: listing.name,
          history,
          historyIndex: index,
          selection: [],
        });
      } catch (e) {
        if (seq !== navSeq) return;
        const message = (e as Error).message;
        set({ loading: false, error: message });
        get().toast(message, "error");
      }
    },

    back: () => {
      const { history, historyIndex } = get();
      if (historyIndex > 0) {
        const target = history[historyIndex - 1];
        set({ historyIndex: historyIndex - 1 });
        void get().navigate(target, { push: false });
      }
    },

    forward: () => {
      const { history, historyIndex } = get();
      if (historyIndex < history.length - 1) {
        const target = history[historyIndex + 1];
        set({ historyIndex: historyIndex + 1 });
        void get().navigate(target, { push: false });
      }
    },

    up: () => {
      const { listing, cwd } = get();
      if (listing?.parent && listing.parent !== cwd) {
        void get().navigate(listing.parent);
      }
    },

    /* ------------------------------------------------------------- tabs */

    newTab: async (path) => {
      const st = get();
      patchActiveTab();
      const target = path ?? st.cwd;
      const tab = blankTab(target);
      set({
        tabs: [...get().tabs, tab],
        activeTabId: tab.id,
        history: [],
        historyIndex: -1,
        columnStart: target,
        selection: [],
        quickLook: null,
      });
      await get().navigate(target, { push: true, columnReset: true });
    },

    closeTab: async (id) => {
      const st = get();
      const closing = id ?? st.activeTabId;
      if (st.tabs.length <= 1) {
        // Last tab: closing it closes the window, like a real tabbed app.
        void api.closeWindow();
        return;
      }
      const index = st.tabs.findIndex((t) => t.id === closing);
      const remaining = st.tabs.filter((t) => t.id !== closing);
      const wasActive = closing === st.activeTabId;
      const nextActive = wasActive
        ? remaining[Math.min(Math.max(index, 0), remaining.length - 1)].id
        : st.activeTabId;
      set({ tabs: remaining });
      if (wasActive) await get().activateTab(nextActive);
    },

    closeOtherTabs: async (id) => {
      const st = get();
      const keep = st.tabs.find((t) => t.id === id);
      if (!keep || st.tabs.length <= 1) return;
      if (id === st.activeTabId) {
        // The visible folder is already the one that stays.
        patchActiveTab();
        set({ tabs: [keep] });
        return;
      }
      set({ tabs: [keep] });
      await get().activateTab(id);
    },

    activateTab: async (id) => {
      const st = get();
      if (id === st.activeTabId) return;
      const tab = st.tabs.find((t) => t.id === id);
      if (!tab) return;
      patchActiveTab();
      set({
        activeTabId: id,
        history: tab.history,
        historyIndex: tab.historyIndex,
        columnStart: tab.columnStart,
        selection: [],
        quickLook: null,
        renaming: null,
      });
      await get().navigate(tab.cwd, { push: false });
      const keep = new Set(get().entries.map((e) => e.path));
      set({ selection: tab.selection.filter((p) => keep.has(p)) });
    },

    cycleTab: async (delta) => {
      const st = get();
      if (st.tabs.length < 2) return;
      const index = st.tabs.findIndex((t) => t.id === st.activeTabId);
      const next = (index + delta + st.tabs.length) % st.tabs.length;
      await get().activateTab(st.tabs[next].id);
    },

    refreshIfChanged: async () => {
      const s = get();
      // A slow folder (a network share, /usr/lib) can take longer to list than
      // the poll interval. Without this guard the polls stack up and every
      // reply is a full listing held in memory, which grows without limit.
      if (liveRefreshBusy || !s.cwd || s.searchResults) return;
      liveRefreshBusy = true;
      const startedIn = s.cwd;
      const startedAt = navSeq;
      let listing: DirListing;
      try {
        listing = await api.list(startedIn);
      } catch {
        return;
      } finally {
        liveRefreshBusy = false;
      }
      // The folder may have changed while this poll was in flight: its answer
      // then describes a directory that is no longer open.
      if (startedAt !== navSeq || get().cwd !== startedIn) return;
      // Cheap signature: another app's writes change mtime or the entry set.
      const signature = (list: Entry[]) =>
        list.map((e) => `${e.name}|${e.modified}|${e.size}`).join("\n");
      if (signature(listing.entries) === signature(s.listing?.entries ?? [])) return;
      set({ listing });
      applyListing();
      const alive = new Set(get().entries.map((e) => e.path));
      set({ selection: get().selection.filter((p) => alive.has(p)) });
    },

    refresh: async () => {
      const s = get();
      if (!s.cwd) return;
      const startedIn = s.cwd;
      const startedAt = navSeq;
      try {
        if (s.searchResults && s.query) {
          await get().runSearch(s.query);
          return;
        }
        const listing = await api.list(startedIn);
        if (startedAt !== navSeq || get().cwd !== startedIn) return;
        set({ listing, error: null });
        applyListing();
        const alive = new Set(get().entries.map((e) => e.path));
        set({ selection: get().selection.filter((p) => alive.has(p)) });
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    setSelection: (paths, anchor) => set({ selection: paths, anchor: anchor ?? null }),

    toggleSelection: (path, additive, range) => {
      const s = get();
      const entries = s.entries;
      if (range && s.anchor) {
        const from = entries.findIndex((e) => e.path === s.anchor);
        const to = entries.findIndex((e) => e.path === path);
        if (from >= 0 && to >= 0) {
          const [a, b] = from < to ? [from, to] : [to, from];
          const paths = entries.slice(a, b + 1).map((e) => e.path);
          set({ selection: additive ? Array.from(new Set([...s.selection, ...paths])) : paths });
          return;
        }
      }
      if (additive) {
        const has = s.selection.includes(path);
        set({
          selection: has ? s.selection.filter((p) => p !== path) : [...s.selection, path],
          anchor: path,
        });
      } else {
        set({ selection: [path], anchor: path });
      }
    },

    selectAll: () => set({ selection: get().entries.map((e) => e.path) }),

    setViewMode: (viewMode) => {
      set({ viewMode });
      savePrefs();
    },

    setSort: (key) => {
      const s = get();
      if (s.sortKey === key) {
        set({ sortDir: (s.sortDir === 1 ? -1 : 1) as 1 | -1 });
      } else {
        set({ sortKey: key, sortDir: 1 });
      }
      savePrefs();
      applyListing();
    },

    setGroup: (groupBy) => {
      set({ groupBy });
      savePrefs();
    },

    setIconSize: (iconSize) => {
      set({ iconSize: Math.min(180, Math.max(48, iconSize)) });
      savePrefs();
    },

    setShowHidden: (showHidden) => {
      set({ showHidden });
      savePrefs();
      applyListing();
    },

    setFoldersOnTop: (foldersOnTop) => {
      set({ foldersOnTop });
      savePrefs();
      applyListing();
    },

    setSingleClickOpen: (singleClickOpen) => {
      set({ singleClickOpen });
      savePrefs();
    },

    setAutoMount: (autoMount) => {
      set({ autoMount });
      savePrefs();
      if (autoMount) void get().refreshVolumes();
    },

    /** Re-read the volume table, and connect new removable media if asked to. */
    refreshVolumes: async () => {
      let list: Volume[];
      try {
        list = await api.volumes();
      } catch {
        return;
      }
      set({ volumes: list });
      if (!get().autoMount) return;

      const fresh = list.filter(
        (v) => !v.mounted && !!v.device && (v.kind === "external" || v.kind === "phone"),
      );
      for (const volume of fresh) {
        const target = volume.device as string;
        // One attempt per device per session; the sidebar can retry by hand.
        if (mountAttempted.has(target)) continue;
        mountAttempted.add(target);
        try {
          await api.mount(target);
          const after = await api.volumes();
          set({ volumes: after });
          get().toast(`“${volume.name}” connected`, "success");
        } catch {
          // A dismissed polkit prompt is not an error worth a modal.
        }
      }
    },

    // The short delay lets a double-click cancel the first click's open, so one
    // gesture never launches two windows.
    scheduleOpen: (entry) => {
      if (pendingOpen) window.clearTimeout(pendingOpen);
      pendingOpen = window.setTimeout(() => {
        pendingOpen = null;
        void get().openEntry(entry);
      }, 190);
    },

    cancelPendingOpen: () => {
      if (pendingOpen) {
        window.clearTimeout(pendingOpen);
        pendingOpen = null;
      }
    },

    setSidebarWidth: (w) => {
      set({ sidebarWidth: Math.min(400, Math.max(170, w)) });
      savePrefs();
    },

    toggleSection: (key) => {
      set({ sectionOpen: { ...get().sectionOpen, [key]: !get().sectionOpen[key] } });
      savePrefs();
    },

    setTheme: (theme) => {
      set({ theme });
      savePrefs();
    },

    setQuery: (query) => set({ query }),

    runSearch: async (query) => {
      const s = get();
      const q = query.trim();
      const seq = ++searchSeq;
      const root = s.cwd;
      if (!q) {
        set({ searchResults: null, searching: false, entries: computeEntries() });
        return;
      }
      set({ searching: true, quickLook: null });
      try {
        const results = await api.search(root, q, 400);
        // A cleared or newer search, or a folder change, wins over this reply.
        if (seq !== searchSeq || get().cwd !== root) return;
        set({ searchResults: results, searching: false, selection: [] });
        applyListing();
      } catch (e) {
        if (seq !== searchSeq) return;
        set({ searching: false });
        get().toast((e as Error).message, "error");
      }
    },

    setRenaming: (renaming) => set({ renaming }),

    setQuickLook: (index) => set({ quickLook: index }),

    stepQuickLook: (delta) => {
      const s = get();
      if (s.quickLook === null) return;
      const next = s.quickLook + delta;
      if (next < 0 || next >= s.entries.length) return;
      set({ quickLook: next, selection: [s.entries[next].path], anchor: s.entries[next].path });
    },

    setContext: (context) => set({ context }),

    setDialog: (dialog) => set({ dialog }),

    toast: (text, tone = "info") => {
      const id = toastId++;
      set({ toasts: [...get().toasts, { id, text, tone }] });
      window.setTimeout(() => get().dismissToast(id), 4200);
    },

    dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

    setStatus: (statusText) => set({ statusText }),

    setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),

    setTagFilter: (tagFilter) => set({ tagFilter, selection: [] }),

    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),

    setPathEditing: (pathEditing) => set({ pathEditing }),

    resetSettings: () => {
      // Wipe the persisted block and fall back to the shipped defaults.
      localStorage.removeItem(PREFS_KEY);
      set({
        ...DEFAULT_PREFS,
        settingsOpen: true,
        selection: [],
      });
      const s = get();
      void s.refresh();
    },

    copySelection: (cut) => {
      const { selection } = get();
      if (!selection.length) return;
      const clip: Clipboard = { paths: selection, cut };
      writeClipboard(clip);
      set({ clipboard: clip });
      const label = `${cut ? "Cut" : "Copied"} ${selection.length} item${
        selection.length > 1 ? "s" : ""
      }`;
      // Also publish the paths on the desktop clipboard, the way Nautilus does,
      // so ⌘C followed by a paste in a terminal gives the path itself.
      api
        .copyPaths(selection, { cut })
        .then(() => get().toast(label))
        .catch(() =>
          get().toast(
            `${label} inside Finder — install wl-clipboard or xclip to copy outside it`,
            "info",
          ),
        );
    },

    paste: async (dest) => {
      const s = get();
      // Prefer storage: another window may have set the clipboard.
      const clip = readClipboard() ?? s.clipboard;
      if (!clip || !clip.paths.length) {
        // Only complain when the user explicitly asked (menu), not on stray keys.
        if (dest) get().toast("Nothing to paste — copy some items first.", "info");
        return;
      }
      const target = dest ?? s.cwd;
      const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
      // Cutting back into the same folder is a no-op. Copying into it is not:
      // the core deliberately lands the copy beside the original as
      // "name copy", so only a cut is refused here.
      if (clip.cut && clip.paths.every((p) => parentOf(p) === target)) {
        get().toast("Those items are already here — nothing to move.", "info");
        return;
      }
      // The clipboard is cleared by the job tracker once the move has actually
      // finished, so a cancelled conflict sheet or a failed move cannot lose
      // the cut.
      await get().startTransfer(clip.cut ? "move" : "copy", clip.paths, target, undefined, clip.cut);
    },

    startTransfer: async (kind, paths, dest, mode, fromCut = false) => {
      if (!paths.length) return;
      const verb = kind === "move" ? "Move" : "Copy";
      try {
        if (!mode) {
          // Ask before clobbering anything that is already there.
          const names = paths.map((p) => p.split("/").pop() ?? p);
          const clash = await api.conflicts(names, dest);
          if (clash.length) {
            set({
              pendingTransfer: { kind, paths, dest, cut: fromCut },
              dialog: {
                kind: "conflict",
                title:
                  clash.length === 1
                    ? `An item named “${clash[0]}” already exists`
                    : `${clash.length} items already exist`,
                message: `“${dest.split("/").pop() || "/"}” already contains ${
                  clash.length === 1 ? "an item with that name" : "items with those names"
                }. What would you like to do?`,
                names: clash,
              },
            });
            return;
          }
        }
        const id = await api.transfer(kind, paths, dest, mode ?? "rename");
        jobDest.set(id, dest);
        if (fromCut) jobCut.add(id);
        set({
          jobs: [
            ...get().jobs,
            {
              id,
              kind,
              phase: "running",
              total: paths.length,
              done: 0,
              current: "",
              bytes_done: 0,
              bytes_total: 0,
              copied: 0,
              skipped: 0,
              replaced: 0,
              error: null,
              conflicts: [],
              can_undo: true,
            },
          ],
        });
        trackJob(id);
        get().setStatus(`${verb}ing ${paths.length} item${paths.length === 1 ? "" : "s"}…`);
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    resolveTransfer: async (mode) => {
      const pending = get().pendingTransfer;
      set({ pendingTransfer: null, dialog: null });
      if (!pending) return;
      await get().startTransfer(
        pending.kind,
        pending.paths,
        pending.dest,
        mode,
        pending.cut ?? false,
      );
    },

    cancelJob: async (id) => {
      await api.cancelJob(id).catch(() => false);
    },

    dismissJob: (id) => {
      set({ jobs: get().jobs.filter((j) => j.id !== id) });
      void api.forgetJob(id).catch(() => undefined);
    },

    refreshUndo: async () => {
      try {
        const [undo, redo] = await Promise.all([api.undoPeek(), api.redoPeek()]);
        set({ undoLabel: undo?.label ?? null, redoLabel: redo?.label ?? null });
      } catch {
        set({ undoLabel: null, redoLabel: null });
      }
    },

    undo: async () => {
      try {
        const label = await api.undo();
        get().toast(`Undid: ${label}`, "success");
        set({ selection: [] });
        await get().refresh();
        await get().refreshUndo();
      } catch (e) {
        get().toast(errorText(e), "error");
        await get().refreshUndo();
      }
    },

    redo: async () => {
      try {
        const label = await api.redo();
        get().toast(`Redid: ${label}`, "success");
        set({ selection: [] });
        await get().refresh();
        await get().refreshUndo();
      } catch (e) {
        get().toast(errorText(e), "error");
        await get().refreshUndo();
      }
    },

    openBatchRename: (paths) => {
      if (!paths.length) return;
      set({
        dialog: { kind: "batchRename", paths, title: `Rename ${paths.length} items` },
      });
    },

    applyBatchRename: async (paths, rule) => {
      try {
        const done = await api.renameApply(paths, rule);
        await get().refresh();
        await get().refreshUndo();
        set({ selection: done.map(([to]) => to) });
        get().toast(`Renamed ${done.length} item${done.length === 1 ? "" : "s"}`, "success");
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    compressPaths: async (paths, name, format) => {
      const s = get();
      const ext = format === "zip" ? "zip" : format === "tar" ? "tar" : "tar.gz";
      const dest = `${s.cwd}/${name}.${ext}`;
      try {
        const made = await api.compress(paths, dest);
        await get().refresh();
        await get().refreshUndo();
        get().toast(`Created “${made.split("/").pop()}”`, "success");
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    extractPaths: async (paths) => {
      const s = get();
      try {
        const created = await api.extract(paths, s.cwd);
        await get().refresh();
        await get().refreshUndo();
        const n = created.length;
        get().toast(n ? `Extracted ${n} item${n === 1 ? "" : "s"}` : "Nothing to extract", "success");
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    newFolder: async (name) => {
      const s = get();
      try {
        const made = await api.createFolder(s.cwd, name);
        await get().refresh();
        await get().refreshUndo();
        set({ selection: [made], anchor: made, renaming: made });
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    doRename: async (path, name) => {
      try {
        const made = await api.rename(path, name);
        set({ renaming: null });
        await get().refresh();
        await get().refreshUndo();
        set({ selection: [made], anchor: made });
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    trashPaths: async (paths) => {
      if (!paths.length) return;
      try {
        await api.trash(paths);
        set({ selection: [] });
        await get().refresh();
        await get().refreshUndo();
        void get().refreshTrashSummary();
        get().toast(`Moved ${paths.length} item${paths.length > 1 ? "s" : ""} to the Trash`, "success");
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    deletePaths: async (paths) => {
      if (!paths.length) return;
      try {
        await api.remove(paths);
        set({ selection: [] });
        await get().refresh();
        await get().refreshUndo();
        get().toast(`Deleted ${paths.length} item${paths.length > 1 ? "s" : ""}`, "success");
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    duplicatePaths: async (paths) => {
      try {
        let last = "";
        for (const p of paths) last = await api.duplicate(p);
        await get().refresh();
        await get().refreshUndo();
        if (last) set({ selection: [last], anchor: last });
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    copyPath: async (paths) => {
      if (!paths.length) return;
      try {
        await api.copyPaths(paths, { asText: true });
        get().toast(
          paths.length === 1 ? `Copied the path of “${basename(paths[0])}”` : `Copied ${paths.length} paths`,
          "success",
        );
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    newFolderWithSelection: async (paths) => {
      if (!paths.length) return;
      const s = get();
      try {
        const folder = await api.createFolder(s.cwd, "New Folder");
        await api.move(paths, folder);
        await get().refresh();
        set({ selection: [folder], anchor: folder, renaming: folder });
        await get().refreshUndo();
        get().toast(`Created “${basename(folder)}” with ${paths.length} item${paths.length === 1 ? "" : "s"}`, "success");
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    openWithSheet: (path) => set({ dialog: { kind: "openWith", path } }),

    connectServer: async (address) => {
      const target = address.trim();
      if (!target) return;
      try {
        const path = await api.connectServer(target);
        await get().refreshVolumes();
        get().toast(`Connected to “${target}”`, "success");
        if (path) await get().navigate(path, { columnReset: true });
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    openInTerminal: async (path) => {
      try {
        await api.openTerminal(path);
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    moveTo: async (paths, dest, copy = false) => {
      if (!paths.length) return;
      if (dest === get().cwd) {
        // Over the same folder nothing can be moved, but a copy still lands
        // beside the original as "name copy".
        if (copy) await get().startTransfer("copy", paths, dest);
        return;
      }
      // A move takes the items out of the folder, so the selection goes too.
      if (!copy) set({ selection: [] });
      await get().startTransfer(copy ? "copy" : "move", paths, dest);
    },

    toggleTag: async (path, tag) => {
      const current = get().tags[path] ?? [];
      const add = !current.includes(tag);
      try {
        const tags = await api.setTag(path, tag, add);
        set({ tags });
      } catch (e) {
        get().toast((e as Error).message, "error");
      }
    },

    addFavorite: (path) => {
      const s = get();
      const name = path.split("/").filter(Boolean).pop() ?? path;
      if (s.extraFavorites.some((f) => f.path === path)) return;
      set({ extraFavorites: [...s.extraFavorites, { label: name, path }] });
      savePrefs();
      get().toast(`Added “${name}” to the sidebar`, "success");
    },

    removeFavorite: (path) => {
      set({ extraFavorites: get().extraFavorites.filter((f) => f.path !== path) });
      savePrefs();
    },

    visibleEntries: () => get().entries,

    /* ----------------------------------------------------------- Trash */

    openTrash: async () => {
      // The Trash replaces the folder pane, so drop anything folder-specific
      // that could leak into it (search results, Quick Look, tag filters).
      set({
        trashOpen: true,
        trashSelection: [],
        trashAnchor: null,
        quickLook: null,
        searchResults: null,
        query: "",
        tagFilter: null,
        context: null,
      });
      await get().loadTrash();
    },

    closeTrash: () => set({ trashOpen: false, trashSelection: [], trashAnchor: null, context: null }),

    loadTrash: async () => {
      set({ trashLoading: true, trashError: null });
      try {
        const entries = await api.trashList();
        const size = entries.reduce((n, e) => n + (e.is_dir ? 0 : e.size), 0);
        const alive = new Set(entries.map((e) => e.id));
        set({
          trashEntries: entries,
          trashSummary: { count: entries.length, size },
          trashLoading: false,
          trashSelection: get().trashSelection.filter((id) => alive.has(id)),
        });
      } catch (e) {
        set({ trashLoading: false, trashError: errorText(e), trashEntries: [] });
      }
    },

    refreshTrashSummary: async () => {
      try {
        set({ trashSummary: await api.trashSummary() });
      } catch {
        // A Trash we cannot read simply has no badge; browsing reports the why.
      }
    },

    setTrashSelection: (ids, anchor) => set({ trashSelection: ids, trashAnchor: anchor ?? null }),

    toggleTrashSelection: (id, additive, range) => {
      const s = get();
      const entries = s.trashEntries;
      if (range && s.trashAnchor) {
        const from = entries.findIndex((e) => e.id === s.trashAnchor);
        const to = entries.findIndex((e) => e.id === id);
        if (from >= 0 && to >= 0) {
          const [a, b] = from < to ? [from, to] : [to, from];
          const ids = entries.slice(a, b + 1).map((e) => e.id);
          set({ trashSelection: additive ? Array.from(new Set([...s.trashSelection, ...ids])) : ids });
          return;
        }
      }
      if (additive) {
        const has = s.trashSelection.includes(id);
        set({
          trashSelection: has ? s.trashSelection.filter((x) => x !== id) : [...s.trashSelection, id],
          trashAnchor: id,
        });
      } else {
        set({ trashSelection: [id], trashAnchor: id });
      }
    },

    selectAllTrash: () =>
      set({ trashSelection: get().trashEntries.map((e) => e.id) }),

    restoreTrash: async (ids) => {
      if (!ids.length) return;
      try {
        const n = await api.trashRestore(ids);
        set({ trashSelection: [], trashAnchor: null });
        get().toast(`Restored ${n} item${n === 1 ? "" : "s"} from the Trash`, "success");
        await get().loadTrash();
        await get().refresh();
        await get().refreshUndo();
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    confirmPurgeTrash: (ids) => {
      if (!ids.length) return;
      const name = get().trashEntries.find((e) => e.id === ids[0])?.name;
      set({
        dialog: {
          kind: "confirm",
          title:
            ids.length === 1 ? `Delete “${name ?? "this item"}” permanently?` : `Delete ${ids.length} items permanently?`,
          message: "These items will be removed from the Trash. This cannot be undone.",
          confirmLabel: "Delete Immediately",
          onConfirm: () => void get().purgeTrash(ids),
        },
      });
    },

    purgeTrash: async (ids) => {
      if (!ids.length) return;
      try {
        const n = await api.trashPurge(ids);
        set({ trashSelection: [], trashAnchor: null });
        get().toast(`Deleted ${n} item${n === 1 ? "" : "s"} permanently`, "success");
        await get().loadTrash();
        await get().refresh();
        await get().refreshUndo();
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    emptyTrashNow: async () => {
      try {
        const n = await api.emptyTrash();
        set({ trashSelection: [], trashAnchor: null });
        get().toast(
          n ? `Emptied the Trash — ${n} item${n === 1 ? "" : "s"} deleted` : "The Trash is already empty",
          "success",
        );
        await get().loadTrash();
      } catch (e) {
        get().toast(errorText(e), "error");
      }
    },

    openEntry: async (entry) => {
      if (entry.is_dir) {
        await get().navigate(entry.path);
      } else {
        await api.open(entry.path).catch((e) => get().toast((e as Error).message, "error"));
      }
    },
  };
});

/**
 * Poll one transfer until it finishes, then refresh and clear the card.
 * Polling (rather than Tauri events) keeps both transports identical.
 */
function trackJob(id: string) {
  const tick = async () => {
    const store = useStore.getState();
    let status;
    try {
      status = await api.jobStatus(id);
    } catch {
      store.dismissJob(id);
      return;
    }
    if (!status) {
      store.dismissJob(id);
      return;
    }
    useStore.setState({ jobs: useStore.getState().jobs.map((j) => (j.id === id ? status! : j)) });
    if (status.phase === "running") {
      window.setTimeout(() => void tick(), 220);
      return;
    }

    const dest = jobDest.get(id) ?? "";
    jobDest.delete(id);
    useStore.setState({ statusText: null });
    const state = useStore.getState();
    if (status.phase === "done" && jobCut.delete(id)) {
      // The cut really happened: the clipboard is spent.
      writeClipboard(null);
      useStore.setState({ clipboard: null });
    } else {
      jobCut.delete(id);
    }
    if (status.phase === "done") {
      const where = dest.split("/").pop() || "/";
      const skipped = status.skipped ? `, ${status.skipped} skipped` : "";
      state.toast(
        `${status.kind === "move" ? "Moved" : "Copied"} ${status.copied} item${
          status.copied === 1 ? "" : "s"
        } to “${where}”${skipped}`,
        "success",
      );
    } else if (status.phase === "cancelled") {
      state.toast(
        `Stopped after ${status.done} item${status.done === 1 ? "" : "s"}`,
        "info",
      );
    } else if (status.error) {
      state.toast(status.error, "error");
    }
    await state.refresh();
    await state.refreshUndo();
    // Leave the finished card up for a moment so the result is visible.
    window.setTimeout(() => useStore.getState().dismissJob(id), 3200);
  };
  void tick();
}

/** Keep the DOM theme attribute in sync with the preference. */
export function applyTheme(theme: "system" | "light" | "dark") {
  const root = document.documentElement;
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
}
