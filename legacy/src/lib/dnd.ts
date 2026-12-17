import type React from "react";

/**
 * Does this drop mean "copy" or "move"?
 *
 * The desktop convention for dragging inside one app is that a plain drag moves
 * and a Ctrl / ⌘ / Alt drag copies. The drop handlers used to call `moveTo`
 * unconditionally, so holding Ctrl destroyed the originals instead of
 * duplicating them.
 */
export function dropIsCopy(e: React.DragEvent): boolean {
  return e.ctrlKey || e.metaKey || e.altKey;
}
