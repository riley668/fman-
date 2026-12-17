import type { Entry } from "./types";

const KB = 1000;
const MB = KB * 1000;
const GB = MB * 1000;
const TB = GB * 1000;

/** Finder shows sizes with decimal units, e.g. "1.4 MB" or "512 KB". */
export function formatSize(bytes: number): string {
  if (!bytes) return "—";
  if (bytes < KB) return `${bytes} bytes`;
  if (bytes < MB) return `${(bytes / KB).toFixed(bytes < 10 * KB ? 1 : 0)} KB`;
  if (bytes < GB) return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
  if (bytes < TB) return `${(bytes / GB).toFixed(2)} GB`;
  return `${(bytes / TB).toFixed(2)} TB`;
}

/** "Zero KB" is what Finder prints for empty files. */
export function formatSizeOrZero(bytes: number): string {
  return bytes === 0 ? "Zero bytes" : formatSize(bytes);
}

const DAY = 86_400_000;

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDate(ms: number, withTime = true): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startOfToday) return withTime ? `Today at ${formatTime(ms)}` : "Today";
  if (ms >= startOfToday - DAY) return withTime ? `Yesterday at ${formatTime(ms)}` : "Yesterday";
  if (ms >= startOfToday - 6 * DAY) {
    const name = d.toLocaleDateString(undefined, { weekday: "long" });
    return withTime ? `${name} at ${formatTime(ms)}` : name;
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  const date = d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return withTime ? `${date} at ${formatTime(ms)}` : date;
}

export function formatFullDate(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Finder-like natural order: case-insensitive, numbers compared numerically. */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

export function compareEntries(
  a: Entry,
  b: Entry,
  key: string,
  dir: 1 | -1,
  foldersOnTop = true,
): number {
  // Finder's "Keep folders on top" is a preference, not a rule.
  if (foldersOnTop && a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
  let delta = 0;
  switch (key) {
    case "modified":
      delta = a.modified - b.modified;
      break;
    case "created":
      delta = a.created - b.created;
      break;
    case "size":
      delta = a.size - b.size;
      break;
    case "kind":
      delta = naturalCompare(a.kind, b.kind);
      break;
    default:
      delta = naturalCompare(a.name, b.name);
  }
  if (delta === 0) delta = naturalCompare(a.name, b.name);
  return delta * dir;
}

export function sortEntries(
  entries: Entry[],
  key: string,
  dir: 1 | -1,
  foldersOnTop = true,
): Entry[] {
  return [...entries].sort((a, b) => compareEntries(a, b, key, dir, foldersOnTop));
}

/** Stable grouping buckets, in the order macOS shows them. */
export function groupKey(entry: Entry, groupBy: string): string {
  if (groupBy === "kind") return entry.is_dir ? "Folders" : entry.kind;
  if (groupBy === "size") {
    if (entry.is_dir) return "Folders";
    if (entry.size < 100 * KB) return "Small (under 100 KB)";
    if (entry.size < MB) return "Medium (100 KB – 1 MB)";
    if (entry.size < 100 * MB) return "Large (1 MB – 100 MB)";
    return "Huge (over 100 MB)";
  }
  if (groupBy === "modified") {
    const now = Date.now();
    const start = new Date();
    const startOfToday = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    if (entry.modified >= startOfToday) return "Today";
    if (entry.modified >= startOfToday - 7 * DAY) return "Previous 7 Days";
    if (entry.modified >= startOfToday - 30 * DAY) return "Previous 30 Days";
    if (entry.modified >= startOfToday - 365 * DAY) return "This Year";
    return `Before ${new Date(now).getFullYear()}`;
  }
  return "";
}

export function groupOrder(label: string): number {
  const order = [
    "Folders",
    "Today",
    "Yesterday",
    "Previous 7 Days",
    "Previous 30 Days",
    "This Year",
    "Small (under 100 KB)",
    "Medium (100 KB – 1 MB)",
    "Large (1 MB – 100 MB)",
    "Huge (over 100 MB)",
  ];
  const i = order.indexOf(label);
  return i === -1 ? order.length : i;
}

export function fileNameSplit(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

export function parentOf(path: string): string {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export function basename(path: string): string {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || "/";
}

export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}
