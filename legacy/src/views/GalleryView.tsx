import { useEffect, useMemo, useRef, useState } from "react";
import { useFinder } from "../store";
import { api } from "../lib/api";
import { capGroups } from "../lib/cap";
import { EntryIcon } from "../components/EntryIcon";
import { formatDate, formatFullDate, formatSize } from "../lib/format";
import { tagHex } from "../lib/types";
import type { Entry } from "../lib/types";

function stageKind(entry: Entry): "image" | "pdf" | "video" | "audio" | "text" | "other" {
  if (entry.is_dir) return "other";
  const ext = entry.ext;
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["mp4", "m4v", "webm", "mkv", "mov", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "flac", "m4a", "aac", "ogg", "oga", "opus"].includes(ext)) return "audio";
  if (["txt", "md", "json", "rs", "ts", "tsx", "js", "css", "html", "log", "csv", "toml", "yaml", "yml", "sh", "py"].includes(ext))
    return "text";
  return "other";
}

export function GalleryView() {
  const s = useFinder((st) => ({
    entries: st.entries,
    selection: st.selection,
    tags: st.tags,
    singleClickOpen: st.singleClickOpen,
    scheduleOpen: st.scheduleOpen,
    cancelPendingOpen: st.cancelPendingOpen,
    openEntry: st.openEntry,
    setQuickLook: st.setQuickLook,
    setSelection: st.setSelection,
  }));
  const selected = s.entries.find((e) => s.selection.includes(e.path)) ?? s.entries[0] ?? null;
  const [text, setText] = useState<string | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const kind = selected ? stageKind(selected) : "other";
  // The strip is a list like any other: a folder with tens of thousands of
  // items must not try to render a thumbnail for every one of them.
  const capped = useMemo(
    () => capGroups([{ label: "", entries: s.entries }]),
    [s.entries],
  );
  const stripEntries = capped.groups[0]?.entries ?? [];

  useEffect(() => {
    let cancelled = false;
    setText(null);
    if (selected && kind === "text") {
      api
        .text(selected.path, 60_000)
        .then((t) => {
          if (!cancelled) setText(t);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [selected?.path, kind]);

  useEffect(() => {
    const el = stripRef.current?.querySelector(".gallery-thumb.active");
    el?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [selected?.path]);

  if (!selected) {
    return (
      <div className="gallery">
        <div className="gallery-main">
          <div className="gallery-stage">
            <div className="gallery-placeholder">Nothing to show</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="gallery">
      <div className="gallery-main">
        <div className="gallery-stage" onDoubleClick={() => void s.openEntry(selected)}>
          {kind === "image" ? (
            <img key={selected.path} src={api.rawUrl(selected.path)} alt={selected.name} />
          ) : kind === "pdf" ? (
            <iframe key={selected.path} src={api.rawUrl(selected.path)} title={selected.name} />
          ) : kind === "video" ? (
            <video key={selected.path} src={api.rawUrl(selected.path)} controls />
          ) : kind === "audio" ? (
            <div className="ql-audio" style={{ width: "100%" }}>
              <EntryIcon entry={selected} size={128} />
              <div className="big-name" style={{ color: "#fff", fontSize: 15 }}>
                {selected.name}
              </div>
              <audio src={api.rawUrl(selected.path)} controls style={{ width: "min(420px, 82%)" }} />
            </div>
          ) : kind === "text" ? (
            <pre
              className="ql-text"
              style={{
                background: "rgba(255,255,255,0.04)",
                color: "#e9e9ee",
                width: "100%",
                height: "100%",
                borderRadius: 6,
              }}
            >
              {text ?? "Loading…"}
            </pre>
          ) : (
            <div className="gallery-placeholder">
              <EntryIcon entry={selected} size={168} />
              <div className="big-name">{selected.name}</div>
              <div>
                {selected.kind}
                {selected.is_dir ? "" : ` · ${formatSize(selected.size)}`}
              </div>
            </div>
          )}
        </div>

        <aside className="gallery-info">
          <h3>{selected.name}</h3>
          <dl>
            <div className="meta-row">
              <dt>Kind</dt>
              <dd>{selected.kind}</dd>
            </div>
            {!selected.is_dir ? (
              <div className="meta-row">
                <dt>Size</dt>
                <dd>{formatSize(selected.size)}</dd>
              </div>
            ) : null}
            <div className="meta-row">
              <dt>Modified</dt>
              <dd>{formatDate(selected.modified)}</dd>
            </div>
            <div className="meta-row" title={formatFullDate(selected.created)}>
              <dt>Created</dt>
              <dd>{formatDate(selected.created, false)}</dd>
            </div>
            {selected.is_symlink ? (
              <div className="meta-row">
                <dt>Alias</dt>
                <dd>{selected.broken ? "Broken" : "Yes"}</dd>
              </div>
            ) : null}
            {s.tags[selected.path]?.length ? (
              <div className="meta-row">
                <dt>Tags</dt>
                <dd style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  {s.tags[selected.path].map((t) => (
                    <span
                      key={t}
                      className="tag-dot"
                      style={{ background: tagHex(t), width: 9, height: 9 }}
                    />
                  ))}
                </dd>
              </div>
            ) : null}
          </dl>
          <div style={{ marginTop: 16, display: "flex", gap: 6 }}>
            <button className="gbtn" onClick={() => void s.openEntry(selected)}>
              Open
            </button>
            <button
              className="gbtn"
              onClick={() => s.setQuickLook(s.entries.findIndex((e) => e.path === selected.path))}
            >
              Quick Look
            </button>
          </div>
        </aside>
      </div>

      <div className="gallery-strip" ref={stripRef}>
        {stripEntries.map((entry) => (
          <div
            key={entry.path}
            className={`gallery-thumb${entry.path === selected.path ? " active" : ""}`}
            data-path={entry.path}
            onMouseDown={() => s.singleClickOpen && s.cancelPendingOpen()}
            onClick={() => {
              s.setSelection([entry.path], entry.path);
              if (s.singleClickOpen) s.scheduleOpen(entry);
            }}
            onDoubleClick={() => {
              s.cancelPendingOpen();
              void s.openEntry(entry);
            }}
            title={entry.name}
          >
            <EntryIcon entry={entry} size={48} />
            <span className="thumb-label">{entry.name}</span>
          </div>
        ))}
        {capped.shown < capped.total ? (
          <div className="view-cap">
            Showing the first {capped.shown.toLocaleString()} of{" "}
            {capped.total.toLocaleString()} items
          </div>
        ) : null}
      </div>
    </div>
  );
}
