import { useEffect, useRef, useState } from "react";
import { useFinder } from "../store";
import { api } from "../lib/api";
import { Icon } from "../lib/icons";
import { EntryIcon, RowIcon } from "../components/EntryIcon";
import { formatDate, formatSize } from "../lib/format";
import { naturalCompare } from "../lib/format";
import type { Entry } from "../lib/types";

function chainOf(start: string, end: string): string[] {
  if (!end.startsWith(start)) return [end];
  const rest = end.slice(start === "/" ? 1 : start.length);
  const segs = rest.split("/").filter(Boolean);
  const out = [start];
  let cur = start;
  for (const s of segs) {
    cur = cur === "/" ? `/${s}` : `${cur}/${s}`;
    out.push(cur);
  }
  return out;
}

export function ColumnView() {
  const s = useFinder((st) => ({
    cancelPendingOpen: st.cancelPendingOpen,
    columnStart: st.columnStart,
    cwd: st.cwd,
    entries: st.entries,
    navigate: st.navigate,
    openEntry: st.openEntry,
    scheduleOpen: st.scheduleOpen,
    selection: st.selection,
    setContext: st.setContext,
    setQuickLook: st.setQuickLook,
    setSelection: st.setSelection,
    showHidden: st.showHidden,
    singleClickOpen: st.singleClickOpen,
    toggleSelection: st.toggleSelection,
  }));
  const [cache, setCache] = useState<Record<string, Entry[]>>({});
  const inflight = useRef<Set<string>>(new Set());

  const chain = chainOf(s.columnStart || "/", s.cwd);

  useEffect(() => {
    for (const path of chain) {
      if (cache[path] || inflight.current.has(path)) continue;
      inflight.current.add(path);
      api
        .list(path)
        .then((l) => setCache((c) => ({ ...c, [path]: l.entries })))
        .catch(() => setCache((c) => ({ ...c, [path]: [] })))
        .finally(() => inflight.current.delete(path));
    }
  }, [chain, cache]);

  // Invalidate the cached copy of the folder that just changed (current cwd).
  useEffect(() => {
    const t = window.setTimeout(() => {
      setCache((c) => {
        if (!c[s.cwd]) return c;
        const next = { ...c };
        delete next[s.cwd];
        return next;
      });
    }, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.entries]);

  const selectedFile = s.entries.find((e) => e.path === s.selection[0]) ?? null;

  const sorted = (entries: Entry[]) => {
    const shown = s.showHidden ? entries : entries.filter((e) => !e.hidden);
    return [...shown].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      return naturalCompare(a.name, b.name);
    });
  };

  return (
    <div className="column-view">
      {chain.map((path, index) => {
        const entries = cache[path];
        const next = chain[index + 1];
        return (
          <div className="column" key={path}>
            {!entries ? (
              <div className="col-empty">Loading…</div>
            ) : entries.length === 0 ? (
              <div className="col-empty">This folder is empty.</div>
            ) : (
              sorted(entries).map((entry) => {
                const selected = next ? entry.path === next : s.selection.includes(entry.path);
                return (
                  <div
                    key={entry.path}
                    className={`col-row${selected ? " selected" : ""}`}
                    data-path={entry.path}
                    onMouseDown={() => s.singleClickOpen && s.cancelPendingOpen()}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (entry.is_dir) {
                        void s.navigate(entry.path);
                        s.setSelection([], null);
                        return;
                      }
                      const additive = e.metaKey || e.ctrlKey || e.shiftKey;
                      s.toggleSelection(entry.path, additive, e.shiftKey);
                      if (s.singleClickOpen && !additive) s.scheduleOpen(entry);
                    }}
                    onDoubleClick={() => {
                      s.cancelPendingOpen();
                      void s.openEntry(entry);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!s.selection.includes(entry.path)) s.setSelection([entry.path], entry.path);
                      s.setContext({ x: e.clientX, y: e.clientY, target: "file", path: entry.path });
                    }}
                    title={entry.name}
                  >
                    <RowIcon entry={entry} />
                    <span className="label">{entry.name}</span>
                    {entry.is_dir ? (
                      <span className="chev">
                        <Icon name="chevronRightSmall" size={11} strokeWidth={2.2} />
                      </span>
                    ) : (
                      <span className="cell-sub">{formatSize(entry.size)}</span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        );
      })}

      {selectedFile ? (
        <div className="column col-preview-col">
          <div className="col-preview">
            <EntryIcon entry={selectedFile} size={92} />
            <div className="preview-name">{selectedFile.name}</div>
            <div className="preview-sub">
              {selectedFile.kind}
              <br />
              {selectedFile.is_dir ? "" : `${formatSize(selectedFile.size)} · `}
              {formatDate(selectedFile.modified)}
            </div>
            <div className="col-actions">
              <button onClick={() => void s.openEntry(selectedFile)}>
                {selectedFile.is_dir ? "Open" : "Open File"}
              </button>
              <button onClick={() => s.setQuickLook(s.entries.findIndex((e) => e.path === selectedFile.path))}>
                Quick Look
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
