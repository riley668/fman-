import type { Entry, GroupBy } from "./types";
import { groupKey, groupOrder } from "./format";

export interface Group {
  label: string;
  entries: Entry[];
}

/** Split a listing into the visible groups, in macOS order. */
export function groupEntries(entries: Entry[], groupBy: GroupBy): Group[] {
  if (groupBy === "none") return [{ label: "", entries }];
  const map = new Map<string, Entry[]>();
  for (const e of entries) {
    const key = groupKey(e, groupBy);
    const bucket = map.get(key);
    if (bucket) bucket.push(e);
    else map.set(key, [e]);
  }
  return [...map.entries()]
    .map(([label, items]) => ({ label, entries: items }))
    .sort((a, b) => groupOrder(a.label) - groupOrder(b.label) || a.label.localeCompare(b.label));
}
