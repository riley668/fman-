import { useId } from "react";

/* ---------------------------------------------------------------- UI glyphs */
/* SF-Symbols-flavoured strokes, drawn as 24×24 paths on a shared wrapper.    */

const GLYPHS: Record<string, string> = {
  // Navigation
  chevronLeft: "M15 5 L8.5 12 L15 19",
  chevronRight: "M9 5 L15.5 12 L9 19",
  chevronUp: "M6 15 L12 9 L18 15",
  chevronDown: "M6 9 L12 15 L18 9",
  chevronRightSmall: "M10 7 L15 12 L10 17",
  // Toolbar
  search: "M10.5 4.5 a6 6 0 1 0 0 12 a6 6 0 0 0 0 -12 M15 15 L20 20",
  plus: "M12 5.5 V18.5 M5.5 12 H18.5",
  folderPlus: "M3.5 18.5 V7.5 a1.5 1.5 0 0 1 1.5 -1.5 h4 l2 2.5 h7.5 a1.5 1.5 0 0 1 1.5 1.5 v8.5 a1.5 1.5 0 0 1 -1.5 1.5 H5 a1.5 1.5 0 0 1 -1.5 -1.5 Z M12 11.5 v5 M9.5 14 h5",
  ellipsis: "M6 12 h.01 M12 12 h.01 M18 12 h.01",
  sort: "M4 7.5 h9 M4 12 h6.5 M4 16.5 h4 M16.5 6 v12 M13.5 15 l3 3 l3 -3",
  grid: "M4.5 4.5 h6 v6 h-6 z M13.5 4.5 h6 v6 h-6 z M4.5 13.5 h6 v6 h-6 z M13.5 13.5 h6 v6 h-6 z",
  listView: "M4 6.5 h16 M4 12 h16 M4 17.5 h16",
  columns: "M4.5 4.5 h5 v15 h-5 z M10.5 4.5 h5 v15 h-5 z M16.5 4.5 h3.5 v15 h-3.5 z",
  gallery: "M3.5 6.5 h17 v11 h-17 z M9.5 17.5 v-11",
  sidebar: "M3.5 5.5 h17 v13 h-17 z M15.5 5.5 v13",
  share: "M12 15.5 V4.5 M8.5 8 L12 4.5 L15.5 8 M5.5 13.5 v5 a1.5 1.5 0 0 0 1.5 1.5 h10 a1.5 1.5 0 0 0 1.5 -1.5 v-5",
  gear: "M12 8.6 a3.4 3.4 0 1 0 0 6.8 a3.4 3.4 0 0 0 0 -6.8 M12 3.2 l1 2.2 2.3-.7 1.4 1.4 -.7 2.3 2.2 1 0 1.6 -2.2 1 .7 2.3 -1.4 1.4 -2.3-.7 -1 2.2 -1.6 0 -1-2.2 -2.3.7 -1.4-1.4 .7-2.3 -2.2-1 0-1.6 2.2-1 -.7-2.3 1.4-1.4 2.3.7 1-2.2 z",
  info: "M12 4.5 a7.5 7.5 0 1 0 0 15 a7.5 7.5 0 0 0 0 -15 M12 11 v5.5 M12 8 h.01",
  trash: "M4.5 7 h15 M9.5 7 V5 a1 1 0 0 1 1 -1 h3 a1 1 0 0 1 1 1 v2 M6.5 7 l.8 12 a1.6 1.6 0 0 0 1.6 1.5 h6.2 a1.6 1.6 0 0 0 1.6 -1.5 l.8 -12 M10 11 v6 M14 11 v6",
  copy: "M8.5 8.5 h10 v11 h-10 z M15.5 8.5 v-4 h-10 v11 h3",
  cut: "M6.5 5.5 L17.5 17 M17.5 5.5 L6.5 17 M6 19 a1.6 1.6 0 1 0 0 -3.2 a1.6 1.6 0 0 0 0 3.2 M18 19 a1.6 1.6 0 1 0 0 -3.2 a1.6 1.6 0 0 0 0 3.2",
  paste: "M8.5 6.5 h-2 a1 1 0 0 0 -1 1 v11 a1 1 0 0 0 1 1 h9 a1 1 0 0 0 1 -1 v-11 a1 1 0 0 0 -1 -1 h-2 M9 4.5 h4 v3 h-4 z",
  pencil: "M4.5 19.5 l1 -4 L16.2 4.8 a1.6 1.6 0 0 1 2.2 0 l.8 .8 a1.6 1.6 0 0 1 0 2.2 L8.5 18.5 z",
  duplicate: "M7.5 7.5 h9 v9 h-9 z M4.5 15.5 v-9 a2 2 0 0 1 2 -2 h9",
  tag: "M4.5 11.2 V5.5 a1 1 0 0 1 1 -1 h5.7 a1 1 0 0 1 .7 .3 l7 7 a1 1 0 0 1 0 1.4 l-5.2 5.2 a1 1 0 0 1 -1.4 0 l-7 -7 a1 1 0 0 1 -.3 -.7 Z M8.2 8.2 h.01",
  eye: "M2.5 12 s3.5 -6 9.5 -6 s9.5 6 9.5 6 s-3.5 6 -9.5 6 S2.5 12 2.5 12 Z M12 9 a3 3 0 1 0 0 6 a3 3 0 0 0 0 -6",
  clock: "M12 4.5 a7.5 7.5 0 1 0 0 15 a7.5 7.5 0 0 0 0 -15 M12 8 v4.4 l3 1.8",
  arrowUpFolder: "M12 19 V6.5 M7.5 11 L12 6.5 L16.5 11",
  check: "M5 12.5 L9.5 17 L19 7.5",
  x: "M6 6 L18 18 M18 6 L6 18",
  refresh: "M19 12 a7 7 0 1 1 -2.6 -5.4 M19 4.5 v4 h-4",
  // Sidebar items
  home: "M4 10.8 L12 4.5 L20 10.8 M6.2 9.6 V19 a.9 .9 0 0 0 .9 .9 h9.8 a.9 .9 0 0 0 .9 -.9 V9.6 M10 19.9 v-5.4 h4 v5.4",
  desktop: "M3.5 5.5 h17 v10.5 h-17 z M9 19.5 h6 M12 16 v3.5",
  document: "M6.5 4 h7 l4.5 4.5 V20 h-11.5 z M13.5 4 v4.5 h4.5",
  download: "M12 4 v10 M8 10.5 L12 14.5 L16 10.5 M5 16.5 v2.5 a1 1 0 0 0 1 1 h12 a1 1 0 0 0 1 -1 v-2.5",
  picture: "M3.5 5.5 h17 v13 h-17 z M8.5 10.5 a1.6 1.6 0 1 0 0 -3.2 a1.6 1.6 0 0 0 0 3.2 M4 17 l5.5 -5.5 3.5 3.5 3 -3 5 5",
  music: "M9.5 17.5 a2 2 0 1 0 0 -4 a2 2 0 0 0 0 4 M11.5 15.5 V5 l8 -1.5 v10.5 M19.5 14 a2 2 0 1 0 0 -4 a2 2 0 0 0 0 4",
  video: "M3.5 6.5 h11 v11 h-11 z M14.5 12 l6 -3.5 v7 z",
  apps: "M4.5 4.5 h5.2 v5.2 h-5.2 z M14.3 4.5 h5.2 v5.2 h-5.2 z M4.5 14.3 h5.2 v5.2 h-5.2 z M14.3 14.3 h5.2 v5.2 h-5.2 z",
  drive: "M3.5 14.5 h17 M3.5 9.5 l2 -4.5 h13 l2 4.5 v5.5 a1.5 1.5 0 0 1 -1.5 1.5 H5 a1.5 1.5 0 0 1 -1.5 -1.5 Z M7 12 h.01 M10 12 h.01",
  server: "M4 5.5 h16 v5 h-16 z M4 13.5 h16 v5 h-16 z M7 8 h.01 M7 16 h.01",
  folder: "M3.5 18.5 V7.5 a1.5 1.5 0 0 1 1.5 -1.5 h4 l2 2.5 h7.5 a1.5 1.5 0 0 1 1.5 1.5 v8.5 a1.5 1.5 0 0 1 -1.5 1.5 H5 a1.5 1.5 0 0 1 -1.5 -1.5 Z",
  eject: "M6 15.5 h12 L12 6.5 z M7 18.5 h10",
  usb: "M12 20.5 V5 M8.5 8.5 L12 5 L15.5 8.5 M9.2 15.5 a1.9 1.9 0 1 0 3.8 0 a1.9 1.9 0 0 0 -3.8 0",
  plug: "M9 3.5 v4 M15 3.5 v4 M6.5 7.5 h11 v3 a5.5 5.5 0 0 1 -11 0 z M12 16.5 v4",
  keyboard: "M3 7.5 h18 v9 h-18 z M6.5 10.5 h1 M10 10.5 h1 M13.5 10.5 h1 M17 10.5 h1 M7.5 13.5 h9",
  smartphone: "M8 3.5 h8 a1.5 1.5 0 0 1 1.5 1.5 v14 a1.5 1.5 0 0 1 -1.5 1.5 H8 a1.5 1.5 0 0 1 -1.5 -1.5 V5 A1.5 1.5 0 0 1 8 3.5 Z M10.5 18 h3",
  star: "M12 4.5 l2.3 4.8 5.2 .7 -3.8 3.7 .9 5.3 -4.6 -2.5 -4.6 2.5 .9 -5.3 -3.8 -3.7 5.2 -.7 z",
  // Compress / extract / undo
  archive: "M3.5 6.5 h17 v4 h-17 z M5 10.5 v8.5 a1 1 0 0 0 1 1 h12 a1 1 0 0 0 1 -1 v-8.5 M10.5 14 h3",
  undo: "M9 6.5 L4.5 11 L9 15.5 M4.5 11 h9.5 a5 5 0 0 1 5 5 v1.5",
  terminal:
    "M3.5 5.5 h17 a1.5 1.5 0 0 1 1.5 1.5 v10 a1.5 1.5 0 0 1 -1.5 1.5 h-17 a1.5 1.5 0 0 1 -1.5 -1.5 v-10 a1.5 1.5 0 0 1 1.5 -1.5 Z M7 10 l3 2.5 -3 2.5 M12.5 15 h5",
};

export type GlyphName = keyof typeof GLYPHS;

export function Icon({
  name,
  size = 16,
  className = "",
  strokeWidth = 1.6,
  filled = false,
  style,
}: {
  name: string;
  size?: number;
  className?: string;
  strokeWidth?: number;
  filled?: boolean;
  style?: React.CSSProperties;
}) {
  const d = GLYPHS[name] ?? GLYPHS.document;
  return (
    <svg
      className={`glyph ${className}`}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

/* ------------------------------------------------------- colour for a file */

const EXT_COLOR: Record<string, [string, string]> = {
  // [top, bottom] of the document body gradient
  code: ["#8e8e93", "#6c6c70"],
  img: ["#7fd0ff", "#2f9cf0"],
  pdf: ["#ff8a80", "#e8453c"],
  audio: ["#ff9f0a", "#e07b00"],
  video: ["#bf5af2", "#8e3ac4"],
  archive: ["#ffd60a", "#d9a800"],
  text: ["#8e8e93", "#6c6c70"],
  sheet: ["#32d74b", "#1fa838"],
  doc: ["#5aa9f0", "#2f7fd1"],
  font: ["#64d2ff", "#0aa2c9"],
  app: ["#5b6270", "#3a3f4a"],
};

export function extFamily(ext: string): keyof typeof EXT_COLOR {
  const e = ext.toLowerCase();
  if (["js", "ts", "tsx", "jsx", "rs", "py", "rb", "go", "c", "h", "cpp", "hpp", "java", "kt", "swift", "sh", "bash", "zsh", "lua", "php", "sql", "json", "yaml", "yml", "toml", "css", "scss", "html", "xml", "conf", "ini", "env", "lock", "md", "txt", "log", "csv", "rst"].includes(e))
    return "code";
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico", "heic", "heif", "tif", "tiff"].includes(e)) return "img";
  if (e === "pdf") return "pdf";
  if (["mp3", "wav", "flac", "m4a", "aac", "ogg", "oga", "opus"].includes(e)) return "audio";
  if (["mp4", "m4v", "mkv", "webm", "mov", "avi", "ogv"].includes(e)) return "video";
  if (["zip", "tar", "gz", "tgz", "xz", "bz2", "7z", "rar", "deb", "rpm", "iso", "dmg", "appimage"].includes(e)) return "archive";
  if (["doc", "docx", "odt", "rtf", "epub"].includes(e)) return "doc";
  if (["xls", "xlsx", "ods", "numbers"].includes(e)) return "sheet";
  if (["ttf", "otf", "woff", "woff2"].includes(e)) return "font";
  if (["desktop", "app", "exe", "bin"].includes(e)) return "app";
  return "text";
}

/* ------------------------------------------------------- large file/folder */

/** The classic blue macOS folder, tuned to look good from 16px to 128px. */
export function FolderGlyph({ size = 64, open = false }: { size?: number; open?: boolean }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size * (52 / 64)} viewBox="0 0 64 52" aria-hidden="true">
      <defs>
        <linearGradient id={`fb${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7cc0f8" />
          <stop offset="1" stopColor="#3f86e0" />
        </linearGradient>
        <linearGradient id={`ff${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a7d8fb" />
          <stop offset="1" stopColor="#66aef2" />
        </linearGradient>
      </defs>
      <path
        d="M3 13.5A5.5 5.5 0 0 1 8.5 8h12.2c1.6 0 3.1.7 4.1 1.9L27 12h28.5A5.5 5.5 0 0 1 61 17.5v25A5.5 5.5 0 0 1 55.5 48h-47A5.5 5.5 0 0 1 3 42.5z"
        fill={`url(#fb${id})`}
      />
      <path
        d={open
          ? "M5.5 20.5h53.2a3 3 0 0 1 2.9 3.8l-4.4 17.6A5.5 5.5 0 0 1 51.9 46H8.5A5.5 5.5 0 0 1 3 40.5V23a2.5 2.5 0 0 1 2.5-2.5z"
          : "M3 20.5h58v22A5.5 5.5 0 0 1 55.5 48h-47A5.5 5.5 0 0 1 3 42.5z"}
        fill={`url(#ff${id})`}
      />
      <path d="M3 21h58v2H3z" fill="#fff" opacity=".28" />
    </svg>
  );
}

/** A document page with a folded corner and a colour band for its type. */
export function FileGlyph({
  size = 64,
  ext = "",
  thumb,
  name,
}: {
  size?: number;
  ext?: string;
  thumb?: string | null;
  name?: string;
}) {
  const id = useId().replace(/:/g, "");
  const [c1, c2] = EXT_COLOR[extFamily(ext)];
  const label = (ext || "").toUpperCase().slice(0, 4);
  const w = size * (48 / 60);
  if (thumb) {
    return (
      <img
        className="thumb"
        src={thumb}
        alt={name ?? ""}
        style={{ width: size, height: size * (52 / 60), objectFit: "cover" }}
        draggable={false}
      />
    );
  }
  return (
    <svg width={size} height={size * (52 / 60)} viewBox="0 0 48 60" aria-hidden="true">
      <defs>
        <linearGradient id={`pg${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#e9e9ee" />
        </linearGradient>
        <linearGradient id={`bd${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c1} />
          <stop offset="1" stopColor={c2} />
        </linearGradient>
      </defs>
      <path
        d="M5 6.5A4.5 4.5 0 0 1 9.5 2h21.8L43 13.7V53.5A4.5 4.5 0 0 1 38.5 58h-29A4.5 4.5 0 0 1 5 53.5z"
        fill={`url(#pg${id})`}
        stroke="rgba(0,0,0,.14)"
        strokeWidth="1"
      />
      <path d="M31.3 2 43 13.7h-8.2a3.5 3.5 0 0 1-3.5-3.5z" fill="#cdcdd4" />
      <rect x="11" y="22" width={26} height="2.6" rx="1.3" fill="#d4d4dc" />
      <rect x="11" y="28.4" width={21} height="2.6" rx="1.3" fill="#dcdce3" />
      <rect x="11" y="34.8" width={24} height="2.6" rx="1.3" fill="#dcdce3" />
      <rect x="9" y="44" width={30} height={11} rx="2.6" fill={`url(#bd${id})`} />
      <text
        x={24}
        y={51.9}
        textAnchor="middle"
        fontSize={label.length > 3 ? 5.4 : 6.6}
        fontFamily="-apple-system, Inter, system-ui, sans-serif"
        fontWeight="700"
        fill="#fff"
        letterSpacing=".3"
      >
        {label}
      </text>
      {/* keep the width used in the viewBox above for scaled thumbs */}
      <rect x="0" y="0" width={w} height="0" fill="none" />
    </svg>
  );
}

/** Rounded-square app icon used for .desktop launchers. */
export function AppGlyph({ size = 64, letter = "A" }: { size?: number; letter?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true">
      <defs>
        <linearGradient id={`ag${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8fd4ff" />
          <stop offset="1" stopColor="#2c7de0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="56" height="56" rx="13" fill={`url(#ag${id})`} />
      <rect x="2" y="2" width="56" height="56" rx="13" fill="none" stroke="rgba(255,255,255,.5)" />
      <text
        x="30"
        y="40"
        textAnchor="middle"
        fontSize="26"
        fontWeight="600"
        fontFamily="-apple-system, Inter, system-ui, sans-serif"
        fill="#fff"
      >
        {letter}
      </text>
    </svg>
  );
}

/** Small coloured tag dot. */
export function TagDot({ color, size = 10 }: { color: string; size?: number }) {
  return <span className="tag-dot" style={{ background: color, width: size, height: size }} />;
}
