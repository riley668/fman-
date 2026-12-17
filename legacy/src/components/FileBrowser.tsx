import { useEffect, useRef } from "react";
import { useFinder } from "../store";
import { IconView } from "../views/IconView";
import { ListView } from "../views/ListView";
import { ColumnView } from "../views/ColumnView";
import { GalleryView } from "../views/GalleryView";
import { TrashView } from "./TrashView";
import { TAG_COLORS } from "../lib/types";
import { Icon } from "../lib/icons";

export function FileBrowser() {
  const s = useFinder((st) => ({
    entries: st.entries,
    selection: st.selection,
    anchor: st.anchor,
    viewMode: st.viewMode,
    iconSize: st.iconSize,
    trashOpen: st.trashOpen,
    loading: st.loading,
    error: st.error,
    listing: st.listing,
    query: st.query,
    searchResults: st.searchResults,
    tagFilter: st.tagFilter,
    setSelection: st.setSelection,
    setContext: st.setContext,
    setTagFilter: st.setTagFilter,
    runSearch: st.runSearch,
    toggleSelection: st.toggleSelection,
    navigate: st.navigate,
  }));
  const ref = useRef<HTMLDivElement>(null);

  // Arrow-key navigation. The step depends on how many cells fit in a row.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (s.trashOpen) return;
      const target = e.target as HTMLElement;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable))
        return;
      if (
        ![
          "ArrowDown",
          "ArrowUp",
          "ArrowLeft",
          "ArrowRight",
          "Home",
          "End",
          "PageDown",
          "PageUp",
        ].includes(e.key)
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (s.viewMode === "column") return;
      const entries = s.entries;
      if (!entries.length) return;
      e.preventDefault();

      const currentIndex = s.selection.length ? entries.findIndex((x) => x.path === s.selection[s.selection.length - 1]) : -1;
      const width = ref.current?.clientWidth ?? 800;
      let step = 1;
      if (s.viewMode === "icon") {
        const cell = s.iconSize + 30;
        const cols = Math.max(1, Math.floor((width - 32) / cell));
        step = cols;
      } else if (s.viewMode === "gallery") {
        step = 1;
      }

      let next = currentIndex;
      switch (e.key) {
        case "ArrowRight":
          next = currentIndex < 0 ? 0 : currentIndex + 1;
          break;
        case "ArrowLeft":
          next = currentIndex < 0 ? 0 : currentIndex - 1;
          break;
        case "ArrowDown":
          next = currentIndex < 0 ? 0 : currentIndex + step;
          break;
        case "ArrowUp":
          next = currentIndex < 0 ? 0 : currentIndex - step;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = entries.length - 1;
          break;
        case "PageDown":
          next = currentIndex < 0 ? 0 : currentIndex + step * 5;
          break;
        case "PageUp":
          next = currentIndex < 0 ? 0 : currentIndex - step * 5;
          break;
      }
      next = Math.max(0, Math.min(entries.length - 1, next));
      const target_entry = entries[next];
      // Shift extends from the anchor, the way every list on the desktop does.
      if (e.shiftKey && s.anchor) s.toggleSelection(target_entry.path, true, true);
      else s.setSelection([target_entry.path], target_entry.path);
      const el = ref.current?.querySelector(`[data-path="${CSS.escape(target_entry.path)}"]`);
      el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.entries, s.selection, s.viewMode, s.iconSize, s.trashOpen, s]);

  const tag = TAG_COLORS.find((t) => t.id === s.tagFilter);

  if (s.trashOpen) {
    return (
      <main className="browser" ref={ref}>
        <TrashView />
      </main>
    );
  }

  return (
    <main
      className="browser"
      ref={ref}
      onClick={(e) => {
        // A click on an item or on a control keeps the selection; a click on
        // any bare surface (the padding under the last row, the gallery stage,
        // the space around the icons) clears it.
        const el = e.target as HTMLElement;
        if (el.closest("[data-path], button, input, a, textarea, select")) return;
        if (s.selection.length) s.setSelection([]);
      }}
      onContextMenu={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          s.setSelection([]);
          s.setContext({ x: e.clientX, y: e.clientY, target: "background" });
        }
      }}
    >
      {s.loading ? <div className="loading-bar" /> : null}

      {s.searchResults ? (
        <div className="search-banner">
          <IconGlyph />
          <span>
            {s.entries.length === 0
              ? `No results for “${s.query}”`
              : `${s.entries.length}${s.entries.length >= 400 ? "+" : ""} items matching “${s.query}”`}
          </span>
          <span style={{ color: "var(--text-3)" }}>in {s.listing?.name ?? "folder"}</span>
          <button onClick={() => void s.runSearch("")}>Clear</button>
        </div>
      ) : null}

      {tag ? (
        <div className="search-banner">
          <span className="tag-dot" style={{ background: tag.hex, width: 10, height: 10 }} />
          <span>
            {s.entries.length === 0
              ? `No items tagged ${tag.label} here`
              : `${s.entries.length} item${s.entries.length === 1 ? "" : "s"} tagged ${tag.label}`}
          </span>
          <button onClick={() => s.setTagFilter(null)}>Show All</button>
        </div>
      ) : null}

      {s.error ? (
        <div className="empty-state">
          <Icon name="info" size={30} />
          <strong>Can’t open this folder</strong>
          <div className="hint">{s.error}</div>
          {s.listing?.parent ? (
            <button
              className="btn"
              style={{ marginTop: 6 }}
              onClick={() => void s.navigate(s.listing?.parent ?? "/")}
            >
              Go Back
            </button>
          ) : null}
        </div>
      ) : s.entries.length === 0 && !s.loading ? (
        <div className="empty-state">
          <Icon name="folder" size={40} />
          <strong>{s.searchResults ? "No matches" : "Folder is Empty"}</strong>
          <div className="hint">
            {s.searchResults
              ? "Try a different search term, or clear the search to browse this folder."
              : "Drop files here, or create a new folder with ⇧⌘N."}
          </div>
        </div>
      ) : s.viewMode === "list" ? (
        <div className="browser-scroll">
          <ListView />
        </div>
      ) : s.viewMode === "column" ? (
        <ColumnView />
      ) : s.viewMode === "gallery" ? (
        <GalleryView />
      ) : (
        <div className="browser-scroll">
          <IconView />
        </div>
      )}
    </main>
  );
}

function IconGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.9" strokeLinecap="round">
      <path d="M10.5 4.5 a6 6 0 1 0 0 12 a6 6 0 0 0 0 -12 M15 15 L20 20" />
    </svg>
  );
}
