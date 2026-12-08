// Generates the app icons (SVG + PNGs) with no dependencies: a tiny
// supersampled rasteriser and a hand-rolled PNG encoder.
//   node tools/make-icons.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../public/icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const BG = '#F26B1D', FACE = '#FFF4E8', PINK = '#FF9DB0', INK = '#2A2320', BLUSH = '#FFB8C6';

// Shapes in a 120×120 design space (same as the in-app SVG).
const shapes = [
  { t: 'tri', a: [22, 52], b: [26, 12], c: [54, 34], fill: FACE },
  { t: 'tri', a: [98, 52], b: [94, 12], c: [66, 34], fill: FACE },
  { t: 'tri', a: [29, 40], b: [31, 21], c: [45, 33], fill: PINK },
  { t: 'tri', a: [91, 40], b: [89, 21], c: [75, 33], fill: PINK },
  { t: 'ell', cx: 60, cy: 68, rx: 46, ry: 40, fill: FACE },
  { t: 'ell', cx: 34, cy: 76, rx: 7, ry: 5, fill: BLUSH },
  { t: 'ell', cx: 86, cy: 76, rx: 7, ry: 5, fill: BLUSH },
  { t: 'ell', cx: 45, cy: 62, rx: 6, ry: 8, fill: INK },
  { t: 'ell', cx: 75, cy: 62, rx: 6, ry: 8, fill: INK },
  { t: 'ell', cx: 47, cy: 59, rx: 2.2, ry: 2.2, fill: '#FFFFFF' },
  { t: 'ell', cx: 77, cy: 59, rx: 2.2, ry: 2.2, fill: '#FFFFFF' },
  { t: 'tri', a: [55, 72], b: [65, 72], c: [60, 78], fill: PINK },
  { t: 'arc', cx: 56.5, cy: 79, r: 3.8, from: 0, to: Math.PI, w: 2.6, fill: INK },
  { t: 'arc', cx: 63.5, cy: 79, r: 3.8, from: 0, to: Math.PI, w: 2.6, fill: INK },
];

const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function inside(s, x, y) {
  if (s.t === 'ell') return ((x - s.cx) / s.rx) ** 2 + ((y - s.cy) / s.ry) ** 2 <= 1;
  if (s.t === 'tri') {
    const [ax, ay] = s.a, [bx, by] = s.b, [cx, cy] = s.c;
    const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
    const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
    const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  }
  if (s.t === 'arc') {
    const d = Math.hypot(x - s.cx, y - s.cy);
    if (Math.abs(d - s.r) > s.w / 2) return false;
    const a = Math.atan2(y - s.cy, x - s.cx);
    return a >= s.from && a <= s.to;
  }
  return false;
}

function inRoundRect(x, y, size, radius) {
  const r = radius;
  const cx = Math.min(Math.max(x, r), size - r), cy = Math.min(Math.max(y, r), size - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** Render to RGBA. `scale` shrinks the cat toward the centre (maskable safe zone). */
function render(size, { radius = 0.22, scale = 0.78, ss = 4 } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const bg = hex(BG);
  const fills = shapes.map(s => hex(s.fill));
  const k = 120 / (size * scale), off = (120 - 120 / scale) / 2;
  for (let py = 0; py < size; py++) {
    for (let pxX = 0; pxX < size; pxX++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const X = pxX + (sx + 0.5) / ss, Y = py + (sy + 0.5) / ss;
        if (radius && !inRoundRect(X, Y, size, radius * size)) continue;
        let c = bg;
        const dx = X * k + off * (1 / scale) * scale, dy = Y * k + off * (1 / scale) * scale + 2;
        for (let i = 0; i < shapes.length; i++) if (inside(shapes[i], dx, dy)) c = fills[i];
        r += c[0]; g += c[1]; b += c[2]; a += 255;
      }
      const n = ss * ss, o = (py * size + pxX) * 4;
      if (a) { const cov = a / 255; px[o] = r / cov; px[o + 1] = g / cov; px[o + 2] = b / cov; }
      px[o + 3] = a / n;
    }
  }
  return px;
}

// --- PNG encoder --------------------------------------------------------------
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = (name, buf) => { writeFileSync(new URL(name, OUT), buf); console.log('wrote', name, buf.length, 'bytes'); };
out('icon-192.png', png(192, render(192)));
out('icon-512.png', png(512, render(512)));
out('icon-maskable-512.png', png(512, render(512, { radius: 0, scale: 0.62 })));
// iOS masks the corners itself and dislikes transparency.
out('apple-touch-icon.png', png(180, render(180, { radius: 0, scale: 0.74 })));

// --- SVG (favicon + manifest "any") -------------------------------------------
const svgShape = s => {
  if (s.t === 'ell') return `<ellipse cx="${s.cx}" cy="${s.cy + 2}" rx="${s.rx}" ry="${s.ry}" fill="${s.fill}"/>`;
  if (s.t === 'tri') return `<path d="M${s.a[0]} ${s.a[1] + 2}L${s.b[0]} ${s.b[1] + 2}L${s.c[0]} ${s.c[1] + 2}Z" fill="${s.fill}"/>`;
  const x1 = s.cx + s.r, x2 = s.cx - s.r, y = s.cy + 2;
  return `<path d="M${x1} ${y}A${s.r} ${s.r} 0 0 1 ${x2} ${y}" stroke="${s.fill}" stroke-width="${s.w}" fill="none" stroke-linecap="round"/>`;
};
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="26" fill="${BG}"/><g transform="translate(13.2 13.2) scale(.78)">${shapes.map(svgShape).join('')}</g></svg>\n`;
out('icon.svg', Buffer.from(svg));
