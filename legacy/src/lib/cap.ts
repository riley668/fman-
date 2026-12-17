/**
 * Chrome cannot lay out an unbounded list: one folder with tens of thousands of
 * entries locks the window for half a minute and looks like a freeze. Every view
 * renders at most `MAX_ROWS` rows and says so, which keeps huge folders (the
 * whole of /usr/lib, a 25k-file download dump) usable.
 */
export const MAX_ROWS = 6000;

export function capGroups<T extends { entries: unknown[] }>(
  groups: T[],
  cap = MAX_ROWS,
): { groups: T[]; shown: number; total: number } {
  let shown = 0;
  let total = 0;
  const out = groups.map((g) => {
    total += g.entries.length;
    const room = Math.max(0, cap - shown);
    const entries = g.entries.slice(0, room);
    shown += entries.length;
    return { ...g, entries };
  });
  return { groups: out, shown, total };
}
