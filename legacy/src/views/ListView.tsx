import { Fragment, memo, useMemo, useState } from "react";
import { useFinder, useStore } from "../store";
import { api } from "../lib/api";
import { Icon } from "../lib/icons";
import { RowIcon } from "../components/EntryIcon";
import { RenameInput } from "../components/RenameInput";
import { groupEntries } from "../lib/group";
import { capGroups } from "../lib/cap";
import { formatDate, formatSizeOrZero } from "../lib/format";
import { tagHex } from "../lib/types";
import type { Entry, SortKey } from "../lib/types";
import { dropIsCopy } from "../lib/dnd";

const COLUMNS: { key: SortKey | null; label: string; numeric?: boolean }[] = [
  { key: "name", label: "Name" },
  { key: "modified", label: "Date Modified" },
  { key: "created", label: "Date Created" },
  { key: "size", label: "Size", numeric: true },
  { key: "kind", label: "Kind" },
];

const EMPTY_TAGS: string[] = [];

/**
 * One row. Memoised and told only what it draws, so selecting thousands of rows
 * does not re-render the whole list.
 */
const ListRow = memo(function ListRow({
  entry,
  depth,
  expanded,
  onToggle,
  selected,
  renaming,
  tags,
}: {
  entry: Entry;
  depth: number;
  expanded: Record<string, Entry[]>;
  onToggle: (entry: Entry) => void;
  selected: boolean;
  renaming: boolean;
  tags: string[];
}) {
  const s = useStore.getState();
  const [over, setOver] = useState(false);
  const kids = expanded[entry.path];
  const isOpen = Array.isArray(kids);

  return (
    <>
      <div
        className={`list-row${selected ? " selected" : ""}${over ? " drag-over" : ""}`}
        data-path={entry.path}
        style={{ "--depth": depth } as React.CSSProperties}
        onMouseDown={() => s.singleClickOpen && s.cancelPendingOpen()}
        onClick={(e) => {
          e.stopPropagation();
          const additive = e.metaKey || e.ctrlKey || e.shiftKey;
          s.toggleSelection(entry.path, additive, e.shiftKey);
          if (s.singleClickOpen && !additive) s.scheduleOpen(entry);
        }}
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
        draggable
        onDragStart={(e) => {
          const paths = selected ? s.selection : [entry.path];
          if (!selected) s.setSelection([entry.path], entry.path);
          e.dataTransfer.setData("x-finder-paths", JSON.stringify(paths));
          e.dataTransfer.effectAllowed = "copyMove";
        }}
        onDragOver={(e) => {
          if (!entry.is_dir || !e.dataTransfer.types.includes("x-finder-paths")) return;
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
      >
        <div className="cell name-cell">
          <button
            className={`disclosure${isOpen ? " open" : ""}${entry.is_dir ? "" : " hidden"}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggle(entry);
            }}
            tabIndex={-1}
          >
            <Icon name="chevronRightSmall" size={11} strokeWidth={2.4} />
          </button>
          <RowIcon entry={entry} />
          <span className="label">{entry.name}</span>
          {tags.length ? (
            <span className="tag-strip">
              {tags.slice(0, 3).map((t) => (
                <span
                  key={t}
                  className="tag-dot"
                  style={{ background: tagHex(t), width: 6, height: 6 }}
                />
              ))}
            </span>
          ) : null}
          {renaming ? (
            <RenameInput
              entry={entry}
              align="left"
              onCommit={(name) => void s.doRename(entry.path, name)}
              onCancel={() => s.setRenaming(null)}
            />
          ) : null}
        </div>
        <div className="cell">{formatDate(entry.modified)}</div>
        <div className="cell">{formatDate(entry.created)}</div>
        <div className="cell numeric">{entry.is_dir ? "—" : formatSizeOrZero(entry.size)}</div>
        <div className="cell kind">{entry.kind}</div>
      </div>
      {isOpen
        ? kids.map((child) => (
            <ListRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              selected={false}
              renaming={false}
              tags={EMPTY_TAGS}
            />
          ))
        : null}
    </>
  );
});

export function ListView() {
  const s = useFinder((st) => ({
    cancelPendingOpen: st.cancelPendingOpen,
    doRename: st.doRename,
    entries: st.entries,
    groupBy: st.groupBy,
    moveTo: st.moveTo,
    openEntry: st.openEntry,
    renaming: st.renaming,
    scheduleOpen: st.scheduleOpen,
    selection: st.selection,
    setContext: st.setContext,
    setRenaming: st.setRenaming,
    setSelection: st.setSelection,
    setSort: st.setSort,
    singleClickOpen: st.singleClickOpen,
    sortDir: st.sortDir,
    sortKey: st.sortKey,
    tags: st.tags,
    toast: st.toast,
    toggleSelection: st.toggleSelection,
  }));
  const [expanded, setExpanded] = useState<Record<string, Entry[]>>({});
  const entries = s.entries;
  const groupBy = s.groupBy;
  const selection = s.selection;
  const tags = s.tags;
  const renaming = s.renaming;
  const capped = useMemo(() => capGroups(groupEntries(entries, groupBy)), [entries, groupBy]);
  const groups = capped.groups;
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  const toggle = async (entry: Entry) => {
    const copy = { ...expanded };
    if (copy[entry.path]) {
      delete copy[entry.path];
      setExpanded(copy);
      return;
    }
    try {
      const listing = await api.list(entry.path);
      setExpanded({ ...copy, [entry.path]: listing.entries });
    } catch {
      s.toast(`“${entry.name}” can’t be opened.`, "error");
    }
  };

  return (
    <div className="list-view">
      <div className="list-head">
        {COLUMNS.map((c) => (
          <div
            key={c.label}
            className={`col${c.numeric ? " numeric" : ""}${c.key ? " sortable" : ""}`}
            onClick={() => c.key && s.setSort(c.key)}
          >
            <span>{c.label}</span>
            {s.sortKey === c.key ? (
              <span className="sort-caret">
                <Icon name={s.sortDir === 1 ? "chevronUp" : "chevronDown"} size={9} strokeWidth={3} />
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <div
        onClick={(e) => {
          if (e.target === e.currentTarget) s.setSelection([]);
        }}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            s.setSelection([]);
            s.setContext({ x: e.clientX, y: e.clientY, target: "background" });
          }
        }}
      >
        {groups.map((g) => (
          <Fragment key={g.label || "_all"}>
            {g.label ? (
              <div className="list-group-head">
                <span>{g.label}</span>
                <span style={{ marginLeft: "auto", color: "var(--text-3)", fontWeight: 400 }}>
                  {g.entries.length}
                </span>
              </div>
            ) : null}
            {g.entries.map((entry) => (
              <ListRow
                key={entry.path}
                entry={entry}
                selected={selectedSet.has(entry.path)}
                renaming={renaming === entry.path}
                tags={tags[entry.path] ?? EMPTY_TAGS}
                depth={0}
                expanded={expanded}
                onToggle={toggle}
              />
            ))}
          </Fragment>
        ))}
        {capped.shown < capped.total ? (
          <div className="view-cap">
            Showing the first {capped.shown.toLocaleString()} of{" "}
            {capped.total.toLocaleString()} items — narrow the folder or search to
            see the rest.
          </div>
        ) : null}
      </div>
    </div>
  );
}
