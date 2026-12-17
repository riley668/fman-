import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A clamped, dismissable floating panel anchored to a rectangle.
 * Used for the sort/group menu, view options and the action menu.
 */
export function Popover({
  anchor,
  onClose,
  children,
  width = 240,
  align = "left",
}: {
  anchor: DOMRect;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  align?: "left" | "right";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom + 6 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let left = align === "right" ? anchor.right - rect.width : anchor.left;
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
    let top = anchor.bottom + 6;
    if (top + rect.height > window.innerHeight - 8) {
      top = Math.max(8, anchor.top - rect.height - 6);
    }
    setPos({ left, top });
  }, [anchor, align]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    // Defer so the click that opened the popover does not close it.
    const t = window.setTimeout(() => {
      window.addEventListener("mousedown", onDown);
    }, 0);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return createPortal(
    <div className="popover" ref={ref} style={{ left: pos.left, top: pos.top, width }}>
      {children}
    </div>,
    document.body,
  );
}

export function PopoverRow({
  children,
  onClick,
  active,
  hint,
}: {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  hint?: string;
}) {
  return (
    <button className={`popover-row${active ? " active" : ""}`} onClick={onClick}>
      <span className="check">{active ? "✓" : ""}</span>
      <span className="truncate">{children}</span>
      {hint ? <span className="hint">{hint}</span> : null}
    </button>
  );
}
