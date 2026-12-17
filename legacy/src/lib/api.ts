import type {
  AppEntry,
  Bootstrap,
  ConflictMode,
  DirListing,
  Entry,
  InfoReport,
  JobStatus,
  PreviewPayload,
  RecentFile,
  RenamePreview,
  RenameRule,
  TrashEntry,
  TrashSummary,
  UndoPeek,
  Volume,
} from "./types";

/**
 * Two transports, one API.
 *
 * - Inside Tauri we `invoke()` the Rust commands in `src-tauri`.
 * - In a plain browser we call the Rust dev bridge (`cargo run --bin finder-devserver`).
 *
 * Both end up in `finder_core`, so behaviour is identical.
 */
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const runtime: "tauri" | "dev" = isTauri ? "tauri" : "dev";

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let invokeImpl: Invoke | null = null;
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!invokeImpl) {
    const mod = await import("@tauri-apps/api/core");
    invokeImpl = mod.invoke as Invoke;
  }
  return invokeImpl<T>(cmd, args);
}

async function http<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    // 502/500 here almost always means the Vite proxy had nothing to talk to.
    throw new Error(
      res.status >= 500
        ? "The Rust bridge isn’t running — start it with «npm run dev:all»."
        : `Request failed (${res.status})`,
    );
  }
  const json = (await res.json()) as { ok: boolean; data?: T; error?: string };
  if (!json.ok) throw new Error(json.error ?? "Unknown error");
  return json.data as T;
}

function q(path: string, params: Record<string, string | number | undefined>) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) usp.set(k, String(v));
  }
  return `${path}?${usp.toString()}`;
}

export const api = {
  bootstrap: (): Promise<Bootstrap> =>
    isTauri ? invoke<Bootstrap>("bootstrap") : http<Bootstrap>("/api/bootstrap"),

  list: (path: string): Promise<DirListing> =>
    isTauri ? invoke<DirListing>("list_dir", { path }) : http<DirListing>(q("/api/list", { path })),

  search: (root: string, query: string, limit = 400): Promise<Entry[]> =>
    isTauri
      ? invoke<Entry[]>("search_in", { root, query, limit })
      : http<Entry[]>(q("/api/search", { root, q: query, limit })),

  info: (path: string): Promise<InfoReport> =>
    isTauri ? invoke<InfoReport>("get_info", { path }) : http<InfoReport>(q("/api/info", { path })),

  preview: (path: string): Promise<PreviewPayload> =>
    isTauri
      ? invoke<PreviewPayload>("read_preview", { path })
      : http<PreviewPayload>(q("/api/preview", { path })),

  text: (path: string, max = 400_000): Promise<string> =>
    isTauri ? invoke<string>("read_text_cmd", { path, max }) : http<string>(q("/api/text", { path, max })),

  /** A URL the webview can load directly for images, PDFs, audio and video. */
  rawUrl: (path: string): string => {
    if (isTauri) {
      // Asset protocol is enabled in tauri.conf.json for the whole filesystem.
      return `asset://localhost/${encodeURIComponent(path)}`;
    }
    return q("/api/raw", { path });
  },

  volumes: (): Promise<Volume[]> =>
    isTauri ? invoke<Volume[]>("volumes_cmd") : http<Volume[]>("/api/volumes"),

  tags: (): Promise<Record<string, string[]>> =>
    isTauri ? invoke<Record<string, string[]>>("tags_cmd") : http<Record<string, string[]>>("/api/tags"),

  recent: (): Promise<RecentFile[]> =>
    isTauri ? invoke<RecentFile[]>("recent_cmd") : http<RecentFile[]>("/api/recent"),

  setTag: (path: string, tag: string, add: boolean): Promise<Record<string, string[]>> =>
    isTauri
      ? invoke<Record<string, string[]>>("set_tag_cmd", { path, tag, add })
      : http<Record<string, string[]>>("/api/tag", { path, tag, add }),

  createFolder: (parent: string, name: string): Promise<string> =>
    isTauri
      ? invoke<string>("create_dir_cmd", { parent, name })
      : http<string>("/api/mkdir", { parent, name }),

  rename: (path: string, name: string): Promise<string> =>
    isTauri ? invoke<string>("rename_cmd", { path, name }) : http<string>("/api/rename", { path, name }),

  copy: (paths: string[], dest: string): Promise<string[]> =>
    isTauri
      ? invoke<string[]>("copy_entries", { paths, dest })
      : http<string[]>("/api/copy", { paths, dest }),

  move: (paths: string[], dest: string): Promise<string[]> =>
    isTauri
      ? invoke<string[]>("move_entries", { paths, dest })
      : http<string[]>("/api/move", { paths, dest }),

  trash: (paths: string[]): Promise<number> =>
    isTauri ? invoke<number>("trash_entries", { paths }) : http<number>("/api/trash", { paths }),

  remove: (paths: string[]): Promise<number> =>
    isTauri ? invoke<number>("delete_entries", { paths }) : http<number>("/api/delete", { paths }),

  duplicate: (path: string): Promise<string> =>
    isTauri ? invoke<string>("duplicate_entry", { path }) : http<string>("/api/duplicate", { path }),

  emptyTrash: (): Promise<number> =>
    isTauri ? invoke<number>("empty_trash_cmd") : http<number>("/api/empty-trash", {}),

  /** Everything currently in the Trash, newest first. */
  trashList: (): Promise<TrashEntry[]> =>
    isTauri ? invoke<TrashEntry[]>("trash_list") : http<TrashEntry[]>("/api/trash/list"),

  /** Count and total size, for the sidebar badge. */
  trashSummary: (): Promise<TrashSummary> =>
    isTauri ? invoke<TrashSummary>("trash_summary") : http<TrashSummary>("/api/trash/summary"),

  /** Put items back where they came from. */
  trashRestore: (ids: string[]): Promise<number> =>
    isTauri
      ? invoke<number>("trash_restore", { ids })
      : http<number>("/api/trash/restore", { paths: ids }),

  /** Delete items from the Trash for good. */
  trashPurge: (ids: string[]): Promise<number> =>
    isTauri
      ? invoke<number>("trash_purge", { ids })
      : http<number>("/api/trash/purge", { paths: ids }),

  /** Names in `dest` that already exist, so the UI can ask what to do. */
  conflicts: (names: string[], dest: string): Promise<string[]> =>
    isTauri
      ? invoke<string[]>("conflicts_cmd", { body: { names, dest } })
      : http<string[]>("/api/conflicts", { names, dest }),

  /** Start a background copy/move; poll `jobStatus` for progress. */
  transfer: (
    kind: "copy" | "move",
    paths: string[],
    dest: string,
    mode: ConflictMode,
  ): Promise<string> =>
    isTauri
      ? invoke<string>("transfer_cmd", { kind, paths, dest, mode })
      : http<string>("/api/transfer", { kind, paths, dest, mode }),

  jobStatus: (id: string): Promise<JobStatus | null> =>
    isTauri ? invoke<JobStatus | null>("job_status", { id }) : http<JobStatus>(q("/api/job", { id })),

  cancelJob: (id: string): Promise<boolean> =>
    isTauri ? invoke<boolean>("job_cancel", { id }) : http<boolean>("/api/job/cancel", { id }),

  forgetJob: (id: string): Promise<void> =>
    isTauri
      ? invoke<void>("job_forget", { id })
      : http<boolean>("/api/job/forget", { id }).then(() => undefined),

  undoPeek: (): Promise<UndoPeek | null> =>
    isTauri ? invoke<UndoPeek | null>("undo_peek") : http<UndoPeek | null>("/api/undo"),

  undo: (): Promise<string> =>
    isTauri ? invoke<string>("undo_last_cmd") : http<string>("/api/undo", {}),

  redoPeek: (): Promise<UndoPeek | null> =>
    isTauri ? invoke<UndoPeek | null>("redo_peek") : http<UndoPeek | null>("/api/redo"),

  redo: (): Promise<string> =>
    isTauri ? invoke<string>("redo_last_cmd") : http<string>("/api/redo", {}),

  renamePreview: (paths: string[], rule: RenameRule): Promise<RenamePreview[]> =>
    isTauri
      ? invoke<RenamePreview[]>("rename_preview", { paths, rule })
      : http<RenamePreview[]>("/api/rename-batch", { paths, rule, dry_run: true }),

  renameApply: (paths: string[], rule: RenameRule): Promise<[string, string][]> =>
    isTauri
      ? invoke<[string, string][]>("rename_apply", { paths, rule })
      : http<[string, string][]>("/api/rename-batch", { paths, rule, dry_run: false }),

  compress: (paths: string[], dest: string): Promise<string> =>
    isTauri
      ? invoke<string>("compress_cmd", { paths, dest })
      : http<string>("/api/compress", { paths, dest }),

  extract: (paths: string[], dest: string): Promise<string[]> =>
    isTauri
      ? invoke<string[]>("extract_cmd", { paths, dest })
      : http<string[]>("/api/extract", { paths, dest }),

  /** Mount a device node or GVfs URI; resolves to its folder. */
  mount: (target: string): Promise<string> =>
    isTauri
      ? invoke<string>("mount_volume_cmd", { target })
      : http<string>("/api/mount", { target }),

  unmount: (target: string): Promise<void> =>
    isTauri
      ? invoke<void>("unmount_volume_cmd", { target })
      : http<boolean>("/api/unmount", { target }).then(() => undefined),

  eject: (path: string): Promise<boolean> =>
    isTauri ? invoke<boolean>("eject_cmd", { path }) : http<boolean>("/api/eject", { path }),

  /** Open a second Finder window (native window in Tauri, a tab in the browser). */
  newWindow: async (): Promise<void> => {
    if (!isTauri) {
      window.open(window.location.href, "_blank");
      return;
    }
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const win = new WebviewWindow(`finder-${Date.now()}`, {
      url: "index.html",
      width: 1140,
      height: 720,
      minWidth: 820,
      minHeight: 520,
      title: "Finder",
      decorations: false,
      transparent: true,
      dragDropEnabled: false,
    });
    void win.once("tauri://error", () => undefined);
  },

  /** Close this window (Ctrl+W). */
  closeWindow: async (): Promise<void> => {
    if (!isTauri) {
      window.close();
      return;
    }
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  },

  /** Applications that can open this item. */
  appsFor: (path: string): Promise<AppEntry[]> =>
    isTauri
      ? invoke<AppEntry[]>("apps_for_cmd", { path })
      : http<AppEntry[]>(q("/api/apps", { path })),

  /** Launch a specific application (its .desktop path) on an item. */
  openWith: (path: string, app: string): Promise<void> =>
    isTauri
      ? invoke<void>("open_with_cmd", { path, app })
      : http<boolean>("/api/open-with", { path, app }).then(() => undefined),

  /**
   * Put the paths on the desktop clipboard. By default this publishes the GNOME
   * file formats so another file manager can paste the files; `asText` copies
   * just the paths, and `cut` marks a move.
   */
  copyPaths: (
    paths: string[],
    opts?: { cut?: boolean; asText?: boolean },
  ): Promise<void> =>
    isTauri
      ? invoke<void>("copy_paths_cmd", {
          paths,
          cut: opts?.cut ?? false,
          asText: opts?.asText ?? false,
        })
      : http<boolean>("/api/clipboard", {
          paths,
          cut: opts?.cut ?? false,
          as_text: opts?.asText ?? false,
        }).then(() => undefined),

  /** Connect to an SMB/SSH/FTP/WebDAV server; resolves to its folder. */
  connectServer: (address: string): Promise<string> =>
    isTauri
      ? invoke<string>("connect_server_cmd", { address })
      : http<string>("/api/connect-server", { address }),

  /** Artwork for a video or Office document, generated on demand if needed. */
  thumbnail: (path: string): Promise<string | null> =>
    isTauri
      ? invoke<string | null>("thumbnail_cmd", { path })
      : http<string | null>(q("/api/thumbnail", { path })),

  /**
   * Show the desktop window after the first real frame is ready. It is created
   * hidden so the transparent surface never exposes the desktop while loading.
   */
  revealWindow: async (): Promise<void> => {
    if (!isTauri) return;
    await invoke<void>("reveal_window");
  },

  openTerminal: (path: string): Promise<void> =>
    isTauri
      ? invoke<void>("open_terminal_cmd", { path })
      : http<boolean>("/api/terminal", { path }).then(() => undefined),

  /** Open a file in the editor (nvim in a terminal). */
  open: (path: string): Promise<void> =>
    isTauri
      ? invoke<void>("open_entry", { path })
      : http<boolean>("/api/opened", { path }).then(() => undefined),

  /** Open with the desktop's own default application instead. */
  openDefault: (path: string): Promise<void> =>
    isTauri
      ? invoke<void>("open_default_cmd", { path })
      : http<boolean>("/api/open-default", { path }).then(() => undefined),
};
