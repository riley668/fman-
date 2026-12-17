import { useEffect, useRef, useState } from "react";
import { useFinder } from "../store";
import { api } from "../lib/api";
import { EntryIcon } from "./EntryIcon";
import { TAG_COLORS } from "../lib/types";
import { basename, formatFullDate, formatSize } from "../lib/format";
import type { AppEntry, Entry, InfoReport, RenamePreview, RenameRule } from "../lib/types";
import { errorText } from "../store";
import { createPortal } from "react-dom";

function useAutoFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement) el.select();
  }, []);
  return ref;
}

/** Escape closes any sheet. */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
}

export function Dialogs() {
  const s = useFinder((st) => ({ dialog: st.dialog, setDialog: st.setDialog }));
  const dialog = s.dialog;
  if (!dialog) return null;
  const close = () => s.setDialog(null);

  return createPortal(
    <div className="sheet-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      {dialog.kind === "newFolder" ? (
        <NewFolderSheet onClose={close} />
      ) : dialog.kind === "goto" ? (
        <GotoSheet onClose={close} />
      ) : dialog.kind === "rename" ? (
        <RenameSheet onClose={close} />
      ) : dialog.kind === "info" ? (
        <InfoSheet paths={dialog.paths ?? []} onClose={close} />
      ) : dialog.kind === "confirm" ? (
        <ConfirmSheet onClose={close} />
      ) : dialog.kind === "conflict" ? (
        <ConflictSheet onClose={close} />
      ) : dialog.kind === "batchRename" ? (
        <BatchRenameSheet onClose={close} />
      ) : dialog.kind === "compress" ? (
        <CompressSheet onClose={close} />
      ) : dialog.kind === "openWith" ? (
        <OpenWithSheet path={dialog.path ?? ""} onClose={close} />
      ) : dialog.kind === "connectServer" ? (
        <ConnectServerSheet onClose={close} />
      ) : (
        <ErrorSheet onClose={close} />
      )}
    </div>,
    document.body,
  );
}

function NewFolderSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({
    newFolder: st.newFolder,
    listing: st.listing,
    dialog: st.dialog,
  }));
  const [name, setName] = useState(s.dialog?.value || "untitled folder");
  const ref = useAutoFocus<HTMLInputElement>();
  useEscape(onClose);
  const submit = () => {
    void s.newFolder(name.trim() || "untitled folder");
    onClose();
  };
  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>New Folder</h2>
      <p>Enter a name for the folder in “{s.listing?.name ?? "this folder"}”.</p>
      <input
        ref={ref}
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
      />
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Create
        </button>
      </div>
    </div>
  );
}

function GotoSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({ cwd: st.cwd, navigate: st.navigate }));
  const [value, setValue] = useState(s.cwd);
  const ref = useAutoFocus<HTMLInputElement>();
  useEscape(onClose);
  const submit = () => {
    onClose();
    void s.navigate(value.trim() || s.cwd);
  };
  return (
    <div className="sheet wide" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Go to Folder</h2>
      <p>Enter a path or a folder name such as “Documents” or “~/Downloads”.</p>
      <input
        ref={ref}
        type="text"
        value={value}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
        style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
      />
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Go
        </button>
      </div>
    </div>
  );
}

function ConnectServerSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({ connectServer: st.connectServer }));
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useAutoFocus<HTMLInputElement>();
  useEscape(onClose);
  const submit = async () => {
    const address = value.trim();
    if (!address || busy) return;
    setBusy(true);
    await s.connectServer(address);
    setBusy(false);
    onClose();
  };
  return (
    <div className="sheet wide" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Connect to Server</h2>
      <p>
        Enter the address of a file server. SMB shares look like “smb://nas/Public”; SSH
        servers like “ssh://user@host” (a bare host name means SSH).
      </p>
      <input
        ref={ref}
        type="text"
        value={value}
        spellCheck={false}
        placeholder="smb://server/share or ssh://user@host"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
        style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
      />
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || !value.trim()} onClick={() => void submit()}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </div>
  );
}

function RenameSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({
    dialog: st.dialog,
    selection: st.selection,
    entries: st.entries,
    doRename: st.doRename,
  }));
  const path = s.dialog?.path ?? s.selection[0] ?? "";
  const entry = s.entries.find((e) => e.path === path);
  const [value, setValue] = useState(entry?.name ?? basename(path));
  const ref = useAutoFocus<HTMLInputElement>();
  useEscape(onClose);
  const submit = () => {
    onClose();
    void s.doRename(path, value.trim());
  };
  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Rename</h2>
      <p>Enter a new name for this item.</p>
      <input
        ref={ref}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
      />
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Rename
        </button>
      </div>
    </div>
  );
}

function ConfirmSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({ dialog: st.dialog }));
  const dialog = s.dialog!;
  useEscape(onClose);
  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>{dialog.title ?? "Are you sure?"}</h2>
      <p>{dialog.message}</p>
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn danger"
          onClick={() => {
            onClose();
            dialog.onConfirm?.();
          }}
        >
          {dialog.confirmLabel ?? "Delete"}
        </button>
      </div>
    </div>
  );
}

/** "An item named X already exists" — keep both, replace, or skip. */
function ConflictSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({ dialog: st.dialog, resolveTransfer: st.resolveTransfer }));
  const dialog = s.dialog!;
  useEscape(onClose);
  const answer = (mode: "rename" | "replace" | "skip") => {
    onClose();
    void s.resolveTransfer(mode);
  };
  const names = dialog.names ?? [];
  return (
    <div className="sheet wide" onMouseDown={(e) => e.stopPropagation()}>
      <h2>{dialog.title}</h2>
      <p>{dialog.message}</p>
      {names.length ? (
        <div className="conflict-list">
          {names.slice(0, 6).map((n) => (
            <span key={n} className="conflict-chip">
              {n}
            </span>
          ))}
          {names.length > 6 ? <span className="conflict-chip more">+{names.length - 6}</span> : null}
        </div>
      ) : null}
      <div className="sheet-actions spread">
        <button className="btn" onClick={() => answer("skip")}>
          Skip Existing
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => answer("replace")}>
          Replace
        </button>
        <button className="btn primary" onClick={() => answer("rename")}>
          Keep Both
        </button>
      </div>
    </div>
  );
}

const EMPTY_RULE: RenameRule = {
  find: "",
  replace: "",
  pattern: "",
  counter_start: 1,
  counter_pad: 2,
};

/** Batch rename with a live, Rust-computed preview. */
function BatchRenameSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({
    dialog: st.dialog,
    applyBatchRename: st.applyBatchRename,
  }));
  const paths = s.dialog?.paths ?? [];
  const [mode, setMode] = useState<"pattern" | "replace">("pattern");
  const [rule, setRule] = useState<RenameRule>({
    ...EMPTY_RULE,
    pattern: "%n",
  });
  /** Remembered while the pattern field is hidden, so switching back restores it. */
  const [patternDraft, setPatternDraft] = useState("%n");
  const [rows, setRows] = useState<RenamePreview[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  useEffect(() => {
    if (!paths.length) return;
    let live = true;
    api
      .renamePreview(paths, rule)
      .then((r) => live && (setRows(r), setError(null)))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [paths, rule]);

  const changed = rows.filter((r) => r.ok).length;
  const blocked = rows.filter((r) => !r.ok && r.reason && r.reason !== "Unchanged").length;
  const patch = (p: Partial<RenameRule>) => setRule((r) => ({ ...r, ...p }));

  /**
   * The core prefers `pattern` whenever it is non-empty, so Find & Replace must
   * send an empty pattern — otherwise its rules were silently ignored and the
   * sheet reported every item as "Unchanged".
   */
  const switchMode = (next: "pattern" | "replace") => {
    if (next === mode) return;
    if (next === "replace") {
      setPatternDraft(rule.pattern || "%n");
      patch({ pattern: "" });
    } else {
      patch({ pattern: patternDraft || "%n" });
    }
    setMode(next);
  };

  return (
    <div className="sheet wide" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Rename {paths.length} Items</h2>
      <div className="seg-row">
        <button
          className={`seg${mode === "pattern" ? " on" : ""}`}
          onClick={() => switchMode("pattern")}
        >
          Pattern
        </button>
        <button
          className={`seg${mode === "replace" ? " on" : ""}`}
          onClick={() => switchMode("replace")}
        >
          Find &amp; Replace
        </button>
      </div>

      {mode === "pattern" ? (
        <>
          <label className="field">
            <span>Format</span>
            <input
              type="text"
              value={rule.pattern}
              spellCheck={false}
              onChange={(e) => {
                setPatternDraft(e.target.value);
                patch({ pattern: e.target.value });
              }}
              placeholder="%n-%c"
            />
          </label>
          <p className="hint">
            <code>%n</code> original name · <code>%e</code> extension · <code>%c</code> counter
          </p>
          <div className="field-row">
            <label className="field">
              <span>Start at</span>
              <input
                type="number"
                min={0}
                value={rule.counter_start}
                onChange={(e) => patch({ counter_start: Number(e.target.value) || 1 })}
              />
            </label>
            <label className="field">
              <span>Digits</span>
              <input
                type="number"
                min={0}
                max={6}
                value={rule.counter_pad}
                onChange={(e) => patch({ counter_pad: Number(e.target.value) || 0 })}
              />
            </label>
          </div>
        </>
      ) : (
        <div className="field-row">
          <label className="field">
            <span>Find</span>
            <input
              type="text"
              value={rule.find}
              spellCheck={false}
              onChange={(e) => patch({ find: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Replace with</span>
            <input
              type="text"
              value={rule.replace}
              spellCheck={false}
              onChange={(e) => patch({ replace: e.target.value })}
            />
          </label>
        </div>
      )}

      <div className="preview-table" role="table" aria-label="Rename preview">
        {rows.slice(0, 8).map((r) => (
          <div key={r.path || r.original} className={`preview-row${r.ok ? "" : " off"}`} role="row">
            <span className="from" title={r.original}>
              {r.original}
            </span>
            <span className="arrow">→</span>
            <span className="to" title={r.name}>
              {r.name}
            </span>
            {!r.ok && r.reason && r.reason !== "Unchanged" ? (
              <span className="why">{r.reason}</span>
            ) : null}
          </div>
        ))}
        {rows.length > 8 ? <p className="hint">and {rows.length - 8} more…</p> : null}
      </div>
      {error ? <p className="hint error">{error}</p> : null}

      <div className="sheet-actions">
        <span className="hint" style={{ flex: 1, textAlign: "left" }}>
          {changed} will be renamed{blocked ? `, ${blocked} can’t be` : ""}
        </span>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={!changed}
          onClick={() => {
            onClose();
            void s.applyBatchRename(paths, rule);
          }}
        >
          Rename
        </button>
      </div>
    </div>
  );
}

/** "Open With…" — every application that claims this file's type. */
function OpenWithSheet({ path, onClose }: { path: string; onClose: () => void }) {
  const s = useFinder((st) => ({ refresh: st.refresh, toast: st.toast }));
  const [apps, setApps] = useState<AppEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  useEffect(() => {
    let cancelled = false;
    api
      .appsFor(path)
      .then((list) => !cancelled && setApps(list))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [path]);

  const choose = (app: AppEntry) => {
    onClose();
    void api
      .openWith(path, app.file)
      .then(() => s.refresh())
      .catch((e) => s.toast(errorText(e), "error"));
  };

  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Open With</h2>
      <p className="mono" style={{ marginTop: -8 }}>
        {basename(path)}
      </p>
      {error ? (
        <p>{error}</p>
      ) : !apps ? (
        <p>Looking for applications…</p>
      ) : apps.length === 0 ? (
        <p>No application on this system claims this file type.</p>
      ) : (
        <div className="app-list">
          {apps.map((app) => (
            <button key={app.id} className="app-row" onClick={() => choose(app)}>
              <span className="truncate">{app.name}</span>
              {app.exact ? <span className="app-tag">Recommended</span> : null}
            </button>
          ))}
        </div>
      )}
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** "Compress “docs”" — choose a name and a format. */
function CompressSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({
    dialog: st.dialog,
    compressPaths: st.compressPaths,
    cwd: st.cwd,
  }));
  const paths = s.dialog?.paths ?? [];
  const first = paths[0] ?? "";
  const suggested = basename(first).replace(/\.[^.]+$/, "") || "Archive";
  const [name, setName] = useState(paths.length > 1 ? `${paths.length} items` : suggested);
  const [format, setFormat] = useState("zip");
  const ref = useAutoFocus<HTMLInputElement>();
  useEscape(onClose);
  const ext = format === "zip" ? "zip" : format === "tar" ? "tar" : "tar.gz";
  const submit = () => {
    onClose();
    void s.compressPaths(paths, name.trim() || "Archive", format);
  };
  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>Compress</h2>
      <p>
        {paths.length === 1 ? "Create an archive of this item." : `Create one archive from ${paths.length} items.`}
      </p>
      <label className="field">
        <span>Name</span>
        <input
          ref={ref}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
      </label>
      <div className="seg-row">
        {["zip", "tar.gz", "tar"].map((f) => (
          <button key={f} className={`seg${format === f ? " on" : ""}`} onClick={() => setFormat(f)}>
            {f}
          </button>
        ))}
      </div>
      <p className="hint">
        Saves “{name || "Archive"}.{ext}” in {basename(s.cwd) || "this folder"}.
      </p>
      <div className="sheet-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Compress
        </button>
      </div>
    </div>
  );
}

function ErrorSheet({ onClose }: { onClose: () => void }) {
  const s = useFinder((st) => ({ dialog: st.dialog }));
  const dialog = s.dialog!;
  useEscape(onClose);
  return (
    <div className="sheet" onMouseDown={(e) => e.stopPropagation()}>
      <h2>{dialog.title ?? "Something went wrong"}</h2>
      <p style={{ marginBottom: 8 }}>{dialog.message}</p>
      <div className="sheet-actions">
        <button className="btn primary" onClick={onClose}>
          OK
        </button>
      </div>
    </div>
  );
}

function InfoSheet({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const s = useFinder((st) => ({
    tags: st.tags,
    toggleTag: st.toggleTag,
    navigate: st.navigate,
  }));
  const path = paths[0];
  const [info, setInfo] = useState<InfoReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  useEffect(() => {
    if (!path) return;
    setInfo(null);
    api
      .info(path)
      .then(setInfo)
      .catch((e) => setError((e as Error).message));
  }, [path]);

  const synthetic: Entry | null = info
    ? {
        name: info.name,
        path: info.path,
        is_dir: info.is_dir,
        is_symlink: info.is_symlink,
        broken: false,
        size: info.size,
        modified: info.modified,
        created: info.created,
        accessed: info.accessed,
        mode: 0,
        readonly: !info.writable,
        hidden: false,
        ext: info.name.includes(".") ? info.name.split(".").pop()! : "",
        kind: info.kind,
      }
    : null;

  const activeTags = s.tags[path] ?? [];

  return (
    <div className="sheet wide" onMouseDown={(e) => e.stopPropagation()}>
      <div className="info-head">
        {synthetic ? <EntryIcon entry={synthetic} size={52} /> : null}
        <div className="titles">
          <h2>{info?.name ?? basename(path)}</h2>
          <span>{info?.kind ?? ""}</span>
        </div>
        <button className="ql-btn close" style={{ marginLeft: "auto" }} onClick={onClose}>
          ✕
        </button>
      </div>
      {error ? (
        <p>{error}</p>
      ) : !info ? (
        <p>Reading information…</p>
      ) : (
        <>
          <dl className="info-grid">
            <dt>Size</dt>
            <dd>
              {info.is_dir
                ? `${(info.items ?? 0).toLocaleString()} items · ${formatSize(info.size)}${
                    info.partial ? " (at least)" : ""
                  }`
                : `${formatSize(info.size)} (${info.size.toLocaleString()} bytes)`}
            </dd>
            <dt>Where</dt>
            <dd>{info.path.replace(/\/[^/]+$/, "") || "/"}</dd>
            {info.target ? (
              <>
                <dt>Original</dt>
                <dd className="mono">{info.target}</dd>
              </>
            ) : null}
            <dt>Created</dt>
            <dd>{formatFullDate(info.created)}</dd>
            <dt>Modified</dt>
            <dd>{formatFullDate(info.modified)}</dd>
            <dt>Accessed</dt>
            <dd>{formatFullDate(info.accessed)}</dd>
            <dt>Permissions</dt>
            <dd className="mono">
              {info.mode_string} · {info.writable ? "Read & Write" : "Read only"}
            </dd>
            <dt>Owner</dt>
            <dd>
              {info.owner} · {info.group}
            </dd>
          </dl>
          <div className="info-tags">
            <span style={{ fontSize: 11.5, color: "var(--text-2)", marginRight: 4 }}>Tags</span>
            {TAG_COLORS.map((t) => (
              <button
                key={t.id}
                className={`swatch${activeTags.includes(t.id) ? " on" : ""}`}
                style={{ background: t.hex }}
                title={t.label}
                onClick={() => void s.toggleTag(path, t.id)}
              />
            ))}
          </div>
        </>
      )}
      <div className="sheet-actions">
        <button className="btn" onClick={() => void s.navigate(path)} disabled={!info?.is_dir}>
          Open
        </button>
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}
