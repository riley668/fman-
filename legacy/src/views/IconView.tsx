import { Fragment, memo, useMemo, useState } from "react";
import { useFinder, useStore } from "../store";
import { EntryIcon, LinkBadge } from "../components/EntryIcon";
import { RenameInput } from "../components/RenameInput";
import { groupEntries } from "../lib/group";
import { capGroups } from "../lib/cap";
import { tagHex } from "../lib/types";
import type { Entry } from "../lib/types";
import { dropIsCopy } from "../lib/dnd";

const EMPTY_TAGS: string[] = [];

/**
 * One grid cell. It is memoised and takes only the few values it displays, so a
 * folder with thousands of items does not re-render every cell when the
 * selection changes — actions are read from the store at click time instead.
 */
const IconItem = memo(function IconItem({
  entry,
  selected,
  renaming,
  tags,
  iconSize,
}: {
  entry: Entry;
  selected: boolean;
  renaming: boolean;
  tags: string[];
  iconSize: number;
}) {
  const s = useStore.getState();
  const [over, setOver] = useState(false);

  const select = (e: React.MouseEvent) => {
    e.stopPropagation();
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    s.toggleSelection(entry.path, additive, e.shiftKey);
    if (s.singleClickOpen && !additive) s.scheduleOpen(entry);
  };

  return (
    <div
      className={`icon-item${selected ? " selected" : ""}${entry.hidden ? " dim" : ""}${
        over ? " drag-over" : ""
      }`}
      data-path={entry.path}
      onMouseDown={() => s.singleClickOpen && s.cancelPendingOpen()}
      onClick={select}
      onDoubleClick={(e) => {
        e.stopPropagation();
        s.cancelPendingOpen();
        void s.openEntry(entry);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!selected) s.setSelection([entry.path], entry.path);
        s.setContext({ x: e.clientX, y: e.clientY, target: "file", path: entry.path });
      }}
      draggable={!renaming}
      onDragStart={(e) => {
        const paths = selected ? s.selection : [entry.path];
        if (!selected) s.setSelection([entry.path], entry.path);
        e.dataTransfer.setData("x-finder-paths", JSON.stringify(paths));
        e.dataTransfer.setData("text/plain", entry.path);
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      onDragOver={(e) => {
        if (!entry.is_dir) return;
        if (!e.dataTransfer.types.includes("x-finder-paths")) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!entry.is_dir) return;
        const raw = e.dataTransfer.getData("x-finder-paths");
        if (!raw) return;
        e.preventDefault();
        e.stopPropagation();
        void s.moveTo(JSON.parse(raw) as string[], entry.path, dropIsCopy(e));
      }}
      title={`${entry.name}\n${entry.kind}`}
    >
      <div className="art">
        <EntryIcon entry={entry} size={iconSize} />
      </div>
      {renaming ? (
        <RenameInput
          entry={entry}
          onCommit={(name) => void s.doRename(entry.path, name)}
          onCancel={() => s.setRenaming(null)}
        />
      ) : (
        <span className="name">{entry.name}</span>
      )}
      {tags.length ? (
        <span className="tag-strip">
          {tags.slice(0, 3).map((t) => (
            <span key={t} className="tag-dot" style={{ background: tagHex(t), width: 6, height: 6 }} />
          ))}
        </span>
      ) : null}
      {entry.is_symlink ? <LinkBadge broken={entry.broken} /> : null}
    </div>
  );
});

export function IconView() {
  const s = useFinder((st) => ({
    cancelPendingOpen: st.cancelPendingOpen,
    cwd: st.cwd,
    doRename: st.doRename,
    entries: st.entries,
    groupBy: st.groupBy,
    iconSize: st.iconSize,
    moveTo: st.moveTo,
    openEntry: st.openEntry,
    renaming: st.renaming,
    scheduleOpen: st.scheduleOpen,
    selection: st.selection,
    setContext: st.setContext,
    setRenaming: st.setRenaming,
    setSelection: st.setSelection,
    singleClickOpen: st.singleClickOpen,
    tags: st.tags,
    toggleSelection: st.toggleSelection,
  }));
  const entries = s.entries;
  const groupBy = s.groupBy;
  const selection = s.selection;
  const renaming = s.renaming;
  const tags = s.tags;
  const capped = useMemo(() => capGroups(groupEntries(entries, groupBy)), [entries, groupBy]);
  const groups = capped.groups;
  const selectedSet = useMemo(() => new Set(selection), [selection]);
  const cell = s.iconSize + 30;
  const labelSize = s.iconSize >= 110 ? 12.5 : 11.5;

  return (
    <div
      className="icon-view"
      style={
        {
          "--cell": `${cell}px`,
          "--icon-size": `${s.iconSize}px`,
          "--label-size": `${labelSize}px`,
        } as React.CSSProperties
      }
      onContextMenu={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          s.setSelection([]);
          s.setContext({ x: e.clientX, y: e.clientY, target: "background" });
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) s.setSelection([]);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("x-finder-paths")) e.preventDefault();
      }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData("x-finder-paths");
        if (!raw || !s.cwd) return;
        e.preventDefault();
        void s.moveTo(JSON.parse(raw) as string[], s.cwd, dropIsCopy(e));
      }}
    >
      {groups.map((g) => (
        <Fragment key={g.label || "_all"}>
          {g.label ? <div className="icon-group-head">{g.label}</div> : null}
          {g.entries.map((entry) => (
            <IconItem
              key={entry.path}
              entry={entry}
              selected={selectedSet.has(entry.path)}
              renaming={renaming === entry.path}
              tags={tags[entry.path] ?? EMPTY_TAGS}
              iconSize={s.iconSize}
            />
          ))}
        </Fragment>
      ))}
      {capped.shown < capped.total ? (
        <div className="view-cap">
          Showing the first {capped.shown.toLocaleString()} of {" "}
          {capped.total.toLocaleString()} items — narrow the folder or search to see
          the rest.
        </div>
      ) : null}
    </div>
  );
}
