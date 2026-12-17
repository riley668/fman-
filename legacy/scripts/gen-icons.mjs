// Generates the app icons (PNG) without any image library:
// a rounded blue tile with the white macOS-style folder on it.
// Run: node scripts/gen-icons.mjs
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const OUT = path.join(process.cwd(), "src-tauri", "icons");
fs.mkdirSync(OUT, { recursive: true });

const crcTable = [...Array(256)].map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[p++] = rgba[i];
      raw[p++] = rgba[i + 1];
      raw[p++] = rgba[i + 2];
      raw[p++] = rgba[i + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Coverage of a rounded rectangle (0..1), given the rect and corner radius. */
function roundedCoverage(x, y, x0, y0, x1, y1, r) {
  if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1) return 0;
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  const d = Math.hypot(x - cx, y - cy);
  return clamp01(r - d + 0.5);
}

const SS = 3; // supersampling factor

function drawIcon(size) {
  const S = size * SS;
  const buf = new Float64Array(S * S * 4);

  const pad = S * 0.06;
  const tileR = S * 0.23;
  // Tile gradient: light blue at the top, deeper blue at the bottom.
  const top = [110, 178, 250];
  const bottom = [26, 100, 208];

  // Folder geometry, in fractions of the tile.
  const bx0 = S * 0.17;
  const bx1 = S * 0.83;
  const bodyTop = S * 0.315;
  const bodyBottom = S * 0.755;
  const tabTop = S * 0.255;
  const tabRight = S * 0.485;
  const bodyR = S * 0.052;
  const tabR = S * 0.045;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const t = clamp01((y - pad) / (S - 2 * pad));
      let r = lerp(top[0], bottom[0], t);
      let g = lerp(top[1], bottom[1], t);
      let b = lerp(top[2], bottom[2], t);
      const tileA = roundedCoverage(x, y, pad, pad, S - pad, S - pad, tileR);

      // Folder body and tab, unioned so the join is seamless.
      const body = roundedCoverage(x, y, bx0, bodyTop, bx1, bodyBottom, bodyR);
      const tab = roundedCoverage(x, y, bx0 + S * 0.012, tabTop, tabRight, bodyTop + S * 0.02, tabR);
      const cover = Math.max(body, tab);

      if (cover > 0) {
        // White paper with a gentle downward shade.
        const shade = clamp01((y - bodyTop) / (bodyBottom - bodyTop));
        const fr = lerp(255, 232, shade);
        const fg = lerp(255, 240, shade);
        const fb = lerp(255, 252, shade);
        r = lerp(r, fr, cover);
        g = lerp(g, fg, cover);
        b = lerp(b, fb, cover);
      }

      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = tileA * 255;
    }
  }

  // Box-downsample to the final size.
  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * S + (x * SS + sx)) * 4;
          r += buf[i];
          g += buf[i + 1];
          b += buf[i + 2];
          a += buf[i + 3];
        }
      }
      const j = (y * size + x) * 4;
      out[j] = Math.round(r / n);
      out[j + 1] = Math.round(g / n);
      out[j + 2] = Math.round(b / n);
      out[j + 3] = Math.round(a / n);
    }
  }
  return out;
}

const targets = [
  ["32x32.png", 32],
  ["128x128.png", 128],
  ["128x128@2x.png", 256],
  ["icon.png", 512],
];

for (const [name, size] of targets) {
  const rgba = drawIcon(size);
  fs.writeFileSync(path.join(OUT, name), encodePng(size, size, rgba));
  console.log("wrote", path.join("src-tauri/icons", name), size + "px");
}

// Sanity check: report a few pixels so the palette can be verified without eyes.
const px = drawIcon(64);
const at = (x, y) => {
  const i = (y * 64 + x) * 4;
  return `rgba(${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]})`;
};
console.log("tile top:", at(32, 5), "tile bottom:", at(32, 60), "folder:", at(32, 30));
