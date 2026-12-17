import { useEffect, useState } from "react";
import { useFinder } from "../store";
import { api } from "../lib/api";
import { Icon } from "../lib/icons";
import { EntryIcon } from "./EntryIcon";
import { formatDate, formatFullDate, formatSize } from "../lib/format";
import type { InfoReport, PreviewPayload } from "../lib/types";

export function QuickLook() {
  const s = useFinder((st) => ({
    entries: st.entries,
    openEntry: st.openEntry,
    quickLook: st.quickLook,
    setQuickLook: st.setQuickLook,
    stepQuickLook: st.stepQuickLook,
  }));
  const index = s.quickLook;
  const entry = index !== null ? s.entries[index] : null;
  const [payload, setPayload] = useState<PreviewPayload | null>(null);
  const [info, setInfo] = useState<InfoReport | null>(null);
  /** Artwork for videos and Office documents (listings only carry cached ones). */
  const [thumb, setThumb] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!entry) return;
    let cancelled = false;
    setPayload(null);
    setInfo(null);
    setError(null);
    setThumb(entry.thumb ?? null);
    if (!entry.thumb) {
      // Ask the backend to generate one; harmless (and quick) for other types.
      api
        .thumbnail(entry.path)
        .then((t) => !cancelled && t && setThumb(t))
        .catch(() => undefined);
    }
    if (entry.is_dir) {
      api
        .info(entry.path)
        .then((i) => !cancelled && setInfo(i))
        .catch((e) => !cancelled && setError((e as Error).message));
      return () => {
        cancelled = true;
      };
    }
    api
      .preview(entry.path)
      .then((p) => !cancelled && setPayload(p))
      .catch((e) => !cancelled && setError((e as Error).message));
    api
      .info(entry.path)
      .then((i) => !cancelled && setInfo(i))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Keyed on the values, not the entry object: a live refresh replaces every
    // entry object and used to make Quick Look re-read the file each poll.
  }, [entry?.path, entry?.is_dir, entry?.thumb]);

  if (!entry) return null;

  const kind = entry.is_dir ? "folder" : payload?.kind ?? "none";
  const close = () => s.setQuickLook(null);

  return (
    <div className="ql-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="ql-window" role="dialog" aria-label={`Quick Look: ${entry.name}`}>
        <div className="ql-head">
          <Icon name={entry.is_dir ? "folder" : "document"} size={14} />
          <span className="ql-name">
            {entry.name}
            <span className="ql-sub">
              {entry.is_dir ? "Folder" : formatSize(entry.size)}
              {info && !entry.is_dir ? ` · ${formatDate(entry.modified)}` : ""}
            </span>
          </span>
          <button className="ql-btn" title="Open" onClick={() => void s.openEntry(entry)}>
            <Icon name="share" size={14} />
          </button>
          {index !== null && index > 0 ? (
            <button className="ql-btn" title="Previous" onClick={() => s.stepQuickLook(-1)}>
              <Icon name="chevronLeft" size={14} strokeWidth={2.2} />
            </button>
          ) : null}
          {index !== null && index < s.entries.length - 1 ? (
            <button className="ql-btn" title="Next" onClick={() => s.stepQuickLook(1)}>
              <Icon name="chevronRight" size={14} strokeWidth={2.2} />
            </button>
          ) : null}
          <button className="ql-btn close" title="Close (Esc)" onClick={close}>
            <Icon name="x" size={13} strokeWidth={2.4} />
          </button>
        </div>

        <div className={`ql-body${kind === "text" ? " plain" : ""}`}>
          {error ? (
            <div className="gallery-placeholder">
              <Icon name="info" size={26} />
              <div style={{ color: "rgba(255,255,255,.8)", maxWidth: 420 }}>{error}</div>
            </div>
          ) : entry.is_dir ? (
            <div className="gallery-placeholder">
              <EntryIcon entry={entry} size={150} />
              <div className="big-name">{entry.name}</div>
              <div>{info?.items != null ? `${info.items} items` : "Folder"}</div>
            </div>
          ) : !payload ? (
            <div className="gallery-placeholder">Loading…</div>
          ) : kind === "image" ? (
            <img src={api.rawUrl(entry.path)} alt={entry.name} />
          ) : kind === "pdf" ? (
            <iframe src={api.rawUrl(entry.path)} title={entry.name} />
          ) : kind === "video" ? (
            <video
              src={api.rawUrl(entry.path)}
              poster={thumb ? api.rawUrl(thumb) : undefined}
              controls
              autoPlay
            />
          ) : kind === "audio" ? (
            <div className="ql-audio">
              <EntryIcon entry={entry} size={132} />
              <div style={{ fontSize: 14 }}>{entry.name}</div>
              <audio src={api.rawUrl(entry.path)} controls autoPlay />
            </div>
          ) : kind === "text" ? (
            <pre className="ql-text">
              {payload.text}
              {payload.truncated ? "\n\n…truncated preview" : ""}
            </pre>
          ) : kind === "binary" ? (
            <>
              <div className="gallery-placeholder" style={{ paddingBottom: 0 }}>
                {thumb ? (
                  <img className="ql-thumb" src={api.rawUrl(thumb)} alt={entry.name} />
                ) : (
                  <EntryIcon entry={entry} size={120} />
                )}
                <div>{entry.kind}</div>
                <div style={{ fontSize: 11, opacity: 0.7 }}>
                  {thumb ? "Preview of the first page" : "No preview available · showing raw bytes"}
                </div>
              </div>
              <pre
                className="ql-text"
                style={{ background: "transparent", color: "#c9c9d1", fontSize: 10.5 }}
              >
                {payload.hex}
              </pre>
            </>
          ) : (
            <div className="gallery-placeholder">
              <EntryIcon entry={entry} size={140} />
              <div className="big-name">{entry.name}</div>
              <div>No preview available for this file type.</div>
            </div>
          )}

          {index !== null && index > 0 ? (
            <button className="ql-nav prev" onClick={() => s.stepQuickLook(-1)} title="Previous">
              <Icon name="chevronLeft" size={17} strokeWidth={2.2} />
            </button>
          ) : null}
          {index !== null && index < s.entries.length - 1 ? (
            <button className="ql-nav next" onClick={() => s.stepQuickLook(1)} title="Next">
              <Icon name="chevronRight" size={17} strokeWidth={2.2} />
            </button>
          ) : null}
        </div>

        <div className="ql-foot">
          <span>{entry.kind}</span>
          {!entry.is_dir ? <span>{formatSize(entry.size)}</span> : null}
          <span>{formatFullDate(entry.modified)}</span>
          {info?.mode_string ? <span style={{ fontFamily: "var(--font-mono)" }}>{info.mode_string}</span> : null}
          <span className="spacer" />
          <span>{index !== null ? `${index + 1} of ${s.entries.length}` : ""}</span>
          <span>Space or Esc to close</span>
        </div>
      </div>
    </div>
  );
}
