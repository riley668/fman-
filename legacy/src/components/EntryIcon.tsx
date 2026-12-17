import { useState } from "react";
import { api } from "../lib/api";
import { AppGlyph, FileGlyph, FolderGlyph, Icon } from "../lib/icons";
import type { Entry } from "../lib/types";

const IMAGE_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico",
]);

/**
 * A picture this small decodes in a few milliseconds, so it can be shown
 * directly. Anything bigger waits for the backend's 256 px thumbnail: decoding
 * a full photo for a tiny icon is what hung the window.
 */
const INLINE_IMAGE_LIMIT = 1_500_000;

export function isImage(entry: Entry): boolean {
  return !entry.is_dir && IMAGE_EXTS.has(entry.ext);
}

/**
 * One file's artwork: a live thumbnail for images, the macOS folder for
 * directories, a coloured document for everything else.
 */
export function EntryIcon({
  entry,
  size = 64,
  thumbs = true,
}: {
  entry: Entry;
  size?: number;
  thumbs?: boolean;
}) {
  const [broken, setBroken] = useState(false);

  if (entry.is_dir) {
    return <FolderGlyph size={size} />;
  }

  // Video and Office artwork, when a thumbnailer has already made one.
  if (thumbs && entry.thumb && !broken) {
    return (
      <img
        className="thumb"
        src={api.rawUrl(entry.thumb)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        style={{
          width: size,
          height: size * 0.86,
          objectFit: "cover",
          borderRadius: Math.max(2, size * 0.045),
          background: "var(--bg-input)",
        }}
        onError={() => setBroken(true)}
      />
    );
  }

  if (thumbs && isImage(entry) && !broken && entry.size > 0 && entry.size <= INLINE_IMAGE_LIMIT) {
    return (
      <img
        className="thumb"
        src={api.rawUrl(entry.path)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        style={{
          width: size,
          height: size * 0.86,
          objectFit: "cover",
          borderRadius: Math.max(2, size * 0.045),
          background: "var(--bg-input)",
        }}
        onError={() => setBroken(true)}
      />
    );
  }

  if (entry.ext === "desktop") {
    return <AppGlyph size={size * 0.84} letter={entry.name.slice(0, 1).toUpperCase()} />;
  }

  return <FileGlyph size={size} ext={entry.ext} />;
}

/** 16px inline icon for list rows and menus. */
export function RowIcon({ entry }: { entry: Entry }) {
  if (entry.is_dir) return <FolderGlyph size={16} />;
  if (entry.thumb) {
    return (
      <img
        className="thumb"
        src={api.rawUrl(entry.thumb)}
        alt=""
        loading="lazy"
        style={{ width: 16, height: 16, objectFit: "cover", borderRadius: 2.5 }}
        draggable={false}
      />
    );
  }
  if (isImage(entry) && entry.size <= INLINE_IMAGE_LIMIT) {
    return (
      <img
        className="thumb"
        src={api.rawUrl(entry.path)}
        alt=""
        loading="lazy"
        style={{ width: 16, height: 16, objectFit: "cover", borderRadius: 2.5 }}
        draggable={false}
      />
    );
  }
  return <FileGlyph size={16} ext={entry.ext} />;
}

/** Overlay shown on symlinks (and broken ones). */
export function LinkBadge({ broken }: { broken: boolean }) {
  return (
    <span className="badge-link" title={broken ? "Original item not found" : "Alias"}>
      <Icon name={broken ? "x" : "chevronRightSmall"} size={9} strokeWidth={2.4} />
    </span>
  );
}
