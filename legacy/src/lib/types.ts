export interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  broken: boolean;
  size: number;
  modified: number;
  created: number;
  accessed: number;
  mode: number;
  readonly: boolean;
  hidden: boolean;
  ext: string;
  kind: string;
  /** Cached artwork for videos and Office documents, if one exists. */
  thumb?: string | null;
}

export interface DirListing {
  path: string;
  name: string;
  parent: string | null;
  entries: Entry[];
  hidden_count: number;
  readonly: boolean;
}

export interface Volume {
  id: string;
  name: string;
  /** Mount point; empty when the device is plugged in but not mounted. */
  path: string;
  kind: "internal" | "volume" | "external" | "network" | "phone" | string;
  total: number;
  free: number;
  removable: boolean;
  mounted: boolean;
  /** "/dev/sdb1" for drives, "mtp://…" for phones. */
  device: string | null;
  fs_type: string | null;
  transport: string | null;
}

export interface InfoReport {
  path: string;
  name: string;
  kind: string;
  is_dir: boolean;
  is_symlink: boolean;
  target: string | null;
  size: number;
  items: number | null;
  /** Folder walk hit its budget: size/items are a lower bound. */
  partial: boolean;
  created: number;
  modified: number;
  accessed: number;
  mode_string: string;
  owner: string;
  group: string;
  writable: boolean;
  executable: boolean;
  tags: string[];
}

/** One application offered by "Open With…". */
export interface AppEntry {
  id: string;
  name: string;
  file: string;
  /** Advertises this file's mime type. */
  exact: boolean;
}

export interface RecentFile {
  path: string;
  name: string;
  modified: number;
  is_dir: boolean;
  kind: string;
  source: string;
}

/** One item in the freedesktop.org Trash (`finder_core::trashbin`). */
export interface TrashEntry {
  /** Stable identifier used to restore or delete it (the `.trashinfo` path). */
  id: string;
  name: string;
  original_path: string;
  original_parent: string;
  /** Seconds since the Unix epoch when it was deleted (0 when unknown). */
  deleted: number;
  is_dir: boolean;
  size: number;
}

/** Count and total file size of the Trash, for the sidebar badge. */
export interface TrashSummary {
  count: number;
  size: number;
}

export interface Bootstrap {
  home: string;
  /** Folder the first tab opens at: a command-line argument, else $HOME. */
  cwd: string;
  dirs: Record<string, string>;
  hostname: string;
  user: string;
  volumes: Volume[];
  tags: Record<string, string[]>;
  recent: RecentFile[];
  mode: "dev" | "tauri";
}

export type PreviewKind = "image" | "pdf" | "video" | "audio" | "text" | "binary" | "none";

export interface PreviewPayload {
  kind: PreviewKind;
  mime?: string;
  size?: number;
  text?: string;
  hex?: string;
  truncated?: boolean;
}

export type ViewMode = "icon" | "list" | "column" | "gallery";
export type SortKey = "name" | "modified" | "created" | "size" | "kind";
export type GroupBy = "none" | "kind" | "modified" | "size";

export const TAG_COLORS = [
  { id: "red", label: "Red", hex: "#ff5257" },
  { id: "orange", label: "Orange", hex: "#ff9f0a" },
  { id: "yellow", label: "Yellow", hex: "#ffd60a" },
  { id: "green", label: "Green", hex: "#32d74b" },
  { id: "blue", label: "Blue", hex: "#0a84ff" },
  { id: "purple", label: "Purple", hex: "#bf5af2" },
  { id: "gray", label: "Gray", hex: "#98989d" },
] as const;

export type TagId = (typeof TAG_COLORS)[number]["id"];

export function tagHex(id: string): string {
  return TAG_COLORS.find((t) => t.id === id)?.hex ?? "#98989d";
}

/** A running or finished copy/move from `finder_core::transfer`. */
export interface JobStatus {
  id: string;
  kind: "copy" | "move";
  phase: "running" | "done" | "cancelled" | "error";
  total: number;
  done: number;
  current: string;
  bytes_done: number;
  bytes_total: number;
  copied: number;
  skipped: number;
  replaced: number;
  error: string | null;
  conflicts: string[];
  can_undo: boolean;
}

export type ConflictMode = "rename" | "replace" | "skip";

export interface RenameRule {
  find: string;
  replace: string;
  pattern: string;
  counter_start: number;
  counter_pad: number;
}

export interface RenamePreview {
  /** The item this row is about; `apply` renames exactly this path. */
  path: string;
  original: string;
  name: string;
  ok: boolean;
  reason: string | null;
}

export interface UndoPeek {
  label: string;
}
