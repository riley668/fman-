import { useFinder } from "../store";
import { Icon } from "../lib/icons";
import { formatDate, formatSize } from "../lib/format";

/**
 * The Trash, shown in place of a folder pane.
 *
 * Everything the row does mirrors a normal selection: click selects, ⌘/Ctrl
 * click adds, Shift click extends, double-click or Return restores, Delete
 * deletes for good. Right-click opens the context menu with the same actions.
 */
export function TrashView() {
  const s = useFinder((st) => ({
    confirmPurgeTrash: st.confirmPurgeTrash,
    emptyTrashNow: st.emptyTrashNow,
    loadTrash: st.loadTrash,
    restoreTrash: st.restoreTrash,
    setContext: st.setContext,
    setDialog: st.setDialog,
    setTrashSelection: st.setTrashSelection,
    toggleTrashSelection: st.toggleTrashSelection,
    trashEntries: st.trashEntries,
    trashError: st.trashError,
    trashLoading: st.trashLoading,
    trashSelection: st.trashSelection,
  }));
  const entries = s.trashEntries;
  const selected = s.trashSelection;
  const totalSize = entries.reduce((n, e) => n + (e.is_dir ? 0 : e.size), 0);

  const confirmEmpty = () => {
    if (!entries.length) return;
    s.setDialog({
      kind: "confirm",
      title: "Empty the Trash?",
      message: `The ${entries.length} item${entries.length === 1 ? "" : "s"} in the Trash will be deleted permanently. This cannot be undone.`,
      confirmLabel: "Empty Trash",
      onConfirm: () => void s.emptyTrashNow(),
    });
  };

  return (
    <div className="trash-view">
      {s.trashLoading ? <div className="loading-bar" /> : null}

      <div className="trash-head">
        <div className="trash-head-title">
          <Icon name="trash" size={17} />
          <strong>Trash</strong>
          <span className="trash-meta">
            {entries.length
              ? `${entries.length} item${entries.length === 1 ? "" : "s"}${
                  totalSize ? ` · ${formatSize(totalSize)}` : ""
                }`
              : "Empty"}
          </span>
        </div>
        <div className="trash-actions">
          <button
            className="btn"
            disabled={!selected.length}
            onClick={() => void s.restoreTrash(selected)}
            title="Restore the selected items (Return)"
          >
            <Icon name="undo" size={12} /> Restore
          </button>
          <button
            className="btn danger"
            disabled={!selected.length}
            onClick={() => s.confirmPurgeTrash(selected)}
            title="Delete the selected items permanently (Delete)"
          >
            Delete Immediately
          </button>
          <button
            className="btn"
            disabled={!entries.length}
            onClick={confirmEmpty}
            title="Delete everything in the Trash permanently"
          >
            Empty Trash
          </button>
        </div>
      </div>

      {s.trashError ? (
        <div className="empty-state">
          <Icon name="info" size={30} />
          <strong>Can’t read the Trash</strong>
          <div className="hint">{s.trashError}</div>
          <button className="btn" style={{ marginTop: 6 }} onClick={() => void s.loadTrash()}>
            Try Again
          </button>
        </div>
      ) : !entries.length && !s.trashLoading ? (
        <div className="empty-state">
          <Icon name="trash" size={40} />
          <strong>Trash is Empty</strong>
          <div className="hint">
            Items you move to the Trash stay here until you empty it, and can be put back where
            they came from.
          </div>
        </div>
      ) : (
        <div
          className="trash-list"
          onContextMenu={(e) => {
            if (e.target !== e.currentTarget) return;
            e.preventDefault();
            s.setTrashSelection([]);
            s.setContext({ x: e.clientX, y: e.clientY, target: "trash" });
          }}
        >
          <div className="trash-row trash-headrow">
            <span>Name</span>
            <span>Original Location</span>
            <span>Date Deleted</span>
            <span className="trash-size">Size</span>
          </div>
          {entries.map((e) => (
            <div
              key={e.id}
              className={`trash-row${selected.includes(e.id) ? " selected" : ""}`}
              title={e.original_path}
              onClick={(ev) => s.toggleTrashSelection(e.id, ev.metaKey || ev.ctrlKey, ev.shiftKey)}
              onDoubleClick={() => void s.restoreTrash([e.id])}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (!selected.includes(e.id)) s.setTrashSelection([e.id]);
                s.setContext({ x: ev.clientX, y: ev.clientY, target: "trash", path: e.id });
              }}
            >
              <span className="trash-name">
                <Icon name={e.is_dir ? "folder" : "document"} size={14} />
                <span className="truncate">{e.name}</span>
              </span>
              <span className="trash-where truncate">{e.original_parent || "—"}</span>
              <span className="trash-when">{e.deleted ? formatDate(e.deleted * 1000) : "—"}</span>
              <span className="trash-size">{e.is_dir ? "—" : formatSize(e.size)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
