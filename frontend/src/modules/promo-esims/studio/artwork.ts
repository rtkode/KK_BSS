/** Reads a finished voucher picture: how large it is printed, whether it carries a bleed, and
 *  where it leaves room for the QR code. Nothing here changes the picture. */
import { SIZES, qr, round, type El, type Layout } from "./model";

/** Pixels per inch written in the file (PNG or JPG), if any. */
export function fileDpi(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x89 && b[1] === 0x50) {
    for (let p = 8; p + 12 <= b.length;) {
      const size = v.getUint32(p), kind = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
      if (kind === "pHYs" && p + 17 <= b.length) return b[p + 16] === 1 ? v.getUint32(p + 8) * 0.0254 : null;
      if (kind === "IDAT") return null;
      p += 12 + size;
    }
  } else if (b[0] === 0xff && b[1] === 0xd8 && b.length > 18 && v.getUint32(6) === 0x4a464946) {
    const n = v.getUint16(14);
    return b[13] === 1 ? n : b[13] === 2 ? n * 2.54 : null;
  }
  return null;
}

/** Finished sizes print shops use, beside the ones offered in the studio. */
const KNOWN = [...SIZES, { w: 88.9, h: 50.8 }, { w: 85, h: 55 }, { w: 85, h: 54 }, { w: 90, h: 55 }, { w: 91, h: 55 }, { w: 148, h: 210 }, { w: 210, h: 148 }, { w: 210, h: 297 }]
  .flatMap(({ w, h }) => [[w, h], [h, w]] as [number, number][]);
const BLEEDS = [3, 2, 5, 3.175, 0];

export type Fit = { w: number; h: number; bleed: number };
/** The finished size of a picture of this many pixels. A size print shops know wins, with or
 *  without a bleed around it; else the picture's own size, or its shape at the current width. */
export function fitSize(pw: number, ph: number, dpi: number | null, now: Fit): Fit {
  const w = dpi ? (pw / dpi) * 25.4 : 0, h = dpi ? (ph / dpi) * 25.4 : 0;
  // 72 and 96 are what programs write when nobody chose a print size.
  const real = !!dpi && dpi >= 145 && Math.min(w, h) >= 20 && Math.max(w, h) <= 450;
  let best: Fit | null = null, off = real ? 0.35 : 0.004;
  for (const bleed of BLEEDS) for (const [kw, kh] of KNOWN) {
    const d = real ? Math.max(Math.abs(w - 2 * bleed - kw), Math.abs(h - 2 * bleed - kh)) : Math.abs(pw / ph / ((kw + 2 * bleed) / (kh + 2 * bleed)) - 1);
    if (d < off - 1e-6) { off = d; best = { w: kw, h: kh, bleed }; }
  }
  if (best) return best;
  const b = now.bleed, full = real ? w : now.w + 2 * b, tall = real ? h : (full * ph) / pw;
  return { w: round(Math.min(450, Math.max(15, full - 2 * b)), 1), h: round(Math.min(450, Math.max(15, tall - 2 * b)), 1), bleed: b };
}

export type Box = { x: number; y: number; w: number; h: number };
/** The largest empty white square, in the middle of the white box it belongs to. */
export function whiteSpot(white: Uint8Array, w: number, h: number): Box | null {
  const side = new Uint16Array(w * h);
  let s = 0, ex = 0, ey = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!white[i]) continue;
    const n = x && y ? 1 + Math.min(side[i - 1]!, side[i - w]!, side[i - w - 1]!) : 1;
    side[i] = n;
    if (n > s) { s = n; ex = x; ey = y; }
  }
  if (!s) return null;
  const x0 = ex - s + 1, y0 = ey - s + 1;
  // How far the white goes on each side, looking at the middle part only: the box may have round
  // corners or touch a pattern.
  const from = Math.floor(s * 0.3), to = Math.ceil(s * 0.7);
  const col = (x: number) => { for (let k = from; k < to; k++) if (!white[(y0 + k) * w + x]) return false; return true; };
  const row = (y: number) => { for (let k = from; k < to; k++) if (!white[y * w + x0 + k]) return false; return true; };
  let l = x0, r = ex, t = y0, b = ey;
  while (l > 0 && col(l - 1)) l--;
  while (r < w - 1 && col(r + 1)) r++;
  while (t > 0 && row(t - 1)) t--;
  while (b < h - 1 && row(b + 1)) b++;
  const clear = (x: number, y: number) => x >= 0 && y >= 0 && x + s <= w && y + s <= h && side[(y + s - 1) * w + x + s - 1]! >= s;
  const cx = Math.round((l + r + 1 - s) / 2), cy = Math.round((t + b + 1 - s) / 2);
  const [x, y] = clear(cx, cy) ? [cx, cy] : clear(cx, y0) ? [cx, y0] : clear(x0, cy) ? [x0, cy] : [x0, y0];
  return { x, y, w: s, h: s };
}

const MOST = 480;
/** A voucher made from a picture: its size, its bleed, and the QR code where there is room. */
export async function fromArtwork(data: Blob, file: string, now: Layout): Promise<{ layout: Layout; spot: boolean }> {
  const bytes = new Uint8Array(await data.arrayBuffer());
  const im = await createImageBitmap(data);
  const size = fitSize(im.width, im.height, fileDpi(bytes), { w: now.width, h: now.height, bleed: now.bleed });
  const f = Math.min(1, MOST / Math.max(im.width, im.height)), w = Math.max(1, Math.round(im.width * f)), h = Math.max(1, Math.round(im.height * f));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(im, 0, 0, w, h);
  im.close();
  const px = g.getImageData(0, 0, w, h).data;
  // The picture covers the voucher and its bleed; what shape is left over is cut off evenly.
  const fw = size.w + 2 * size.bleed, fh = size.h + 2 * size.bleed, mm = Math.max(fw / w, fh / h);
  const left = (fw - w * mm) / 2 - size.bleed, top = (fh - h * mm) / 2 - size.bleed, edge = Math.min(now.safe, Math.min(size.w, size.h) * 0.06);
  const white = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = left + x * mm, Y = top + y * mm, i = y * w + x, p = i * 4;
    if (X < edge || Y < edge || X + mm > size.w - edge || Y + mm > size.h - edge) continue;
    white[i] = px[p + 3]! < 16 || (px[p + 3]! > 250 && px[p]! > 247 && px[p + 1]! > 247 && px[p + 2]! > 247) ? 1 : 0;
  }
  const at = whiteSpot(white, w, h), least = Math.min(size.w, size.h);
  const spot = !!at && at.w * mm >= Math.max(10, least * 0.2);
  let code: El;
  if (spot) {
    // A little inside the white, and not the whole of an empty picture.
    const room = at!.w * mm, q = Math.min(room - 2 * mm, least * 0.6);
    code = qr({ x: round(left + at!.x * mm + (room - q) / 2), y: round(top + at!.y * mm + (room - q) / 2), w: round(q), h: round(q) }, { quiet: 2 });
  } else {
    const q = least * 0.45;
    code = qr({ x: round(size.w - q - least * 0.1), y: round((size.h - q) / 2), w: round(q), h: round(q) }, { radius: round(q * 0.05) });
  }
  return {
    spot,
    layout: {
      ...now, width: size.w, height: size.h, bleed: size.bleed, corner: 0, safe: Math.min(now.safe, round(least * 0.1)), template: null, elements: [code],
      background: { color: edgeColour(px, w, h), color2: null, angle: 0, file, area: "bleed", fit: "cover" },
    },
  };
}

/** The colour most of the picture's edge has, to fill a bleed the picture does not reach. */
function edgeColour(px: Uint8ClampedArray, w: number, h: number) {
  const many = new Map<string, number>();
  const see = (x: number, y: number) => { const p = (y * w + x) * 4, k = px[p + 3]! < 128 ? "#FFFFFF" : hexOf(px[p]!, px[p + 1]!, px[p + 2]!); many.set(k, (many.get(k) ?? 0) + 1); };
  for (let x = 0; x < w; x++) { see(x, 0); see(x, h - 1); }
  for (let y = 0; y < h; y++) { see(0, y); see(w - 1, y); }
  return [...many].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "#FFFFFF";
}

const hexOf = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/** The main colours of a small copy of a picture, most used first. */
export function tonesOf(d: Uint8ClampedArray, most = 5): string[] {
  const groups = new Map<number, { n: number; exact: Map<string, number> }>();
  let all = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 200) continue;
    all++;
    const k = ((d[i]! >> 5) << 6) | ((d[i + 1]! >> 5) << 3) | (d[i + 2]! >> 5), hex = hexOf(d[i]!, d[i + 1]!, d[i + 2]!);
    const g = groups.get(k) ?? { n: 0, exact: new Map() };
    g.n++; g.exact.set(hex, (g.exact.get(hex) ?? 0) + 1);
    groups.set(k, g);
  }
  return [...groups.values()].filter((g) => g.n > all * 0.01).sort((a, b) => b.n - a.n).slice(0, most).map((g) => [...g.exact].sort((a, b) => b[1] - a[1])[0]![0]);
}

/** A design name from a file name: "Japan2GB (1).png" is "Japan2GB". */
export function nameOf(file: string, taken: string[]) {
  const base = file.replace(/\.[a-z0-9]+$/i, "").replace(/\s*\(\d+\)$/, "").replace(/[_\s]+/g, " ").trim().slice(0, 70) || "Artwork";
  const used = new Set(taken.map((x) => x.toLowerCase()));
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  return name;
}
