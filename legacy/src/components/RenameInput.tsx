import { useEffect, useRef, useState } from "react";
import type { Entry } from "../lib/types";
import { fileNameSplit } from "../lib/format";

/**
 * Inline rename, macOS style: the name is selected except for the extension,
 * Return commits, Escape cancels and clicking away commits.
 */
export function RenameInput({
  entry,
  onCommit,
  onCancel,
  align = "center",
}: {
  entry: Entry;
  onCommit: (name: string) => void;
  onCancel: () => void;
  align?: "center" | "left";
}) {
  const { stem, ext } = fileNameSplit(entry.name);
  const [value, setValue] = useState(entry.is_dir ? entry.name : stem + ext);
  const ref = useRef<HTMLInputElement>(null);
  const committed = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // Select the stem only, so typing replaces the name but keeps ".png".
    el.setSelectionRange(0, entry.is_dir ? entry.name.length : stem.length);
  }, [entry.name, entry.is_dir, stem.length]);

  const commit = () => {
    if (committed.current) return;
    committed.current = true;
    const next = value.trim();
    if (!next || next === entry.name) {
      onCancel();
      return;
    }
    onCommit(next);
  };

  return (
    <input
      ref={ref}
      className="rename-box"
      value={value}
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          committed.current = true;
          onCancel();
        }
      }}
      style={{
        left: align === "center" ? "50%" : 0,
        top: "100%",
        transform: align === "center" ? "translate(-50%, -2px)" : undefined,
        width: Math.min(210, Math.max(96, value.length * 8 + 22)),
      }}
    />
  );
}
