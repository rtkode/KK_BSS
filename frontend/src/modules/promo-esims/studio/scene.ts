/** What a voucher is made of, in millimetres. The preview (SVG) and the PDF both draw exactly this
 *  list, so the paper matches the screen. Words are outlines and the QR code is vector. */
import QRCode from "qrcode";
import { MM_PER_PT, PER_VOUCHER, fill, type Branding, type El, type ImageEl, type Layout, type QrEl, type ShapeEl, type TextEl, type Values } from "./model";
import { picKey } from "./picSource";
import type { Pic } from "./pictures";
import { mainFont, runsOf } from "./printFonts";

export type Seg = [op: "M" | "L" | "C" | "Z", ...at: number[]];
export type Path = Seg[];
export type Fade = { from: string; to: string; x1: number; y1: number; x2: number; y2: number };
export type Item =
  | { kind: "path"; path: Path; fill?: string | Fade; even?: boolean; stroke?: string; width?: number; dash?: number }
  | { kind: "image"; pic: Pic; x: number; y: number; w: number; h: number; clip?: Path };
export type Group = { id: string; rotate: { deg: number; x: number; y: number } | null; opacity: number; per: boolean; items: Item[] };
export type Ctx = { brand: Branding; pics: Map<string, Pic>; values: Values; link: string };

const K = 0.5522847498;

export function rectPath(x: number, y: number, w: number, h: number, r: number | [number, number, number, number] = 0): Path {
  const cap = Math.min(w, h) / 2;
  const [a, b, c, d] = (Array.isArray(r) ? r : [r, r, r, r]).map((v) => Math.min(v, cap)) as [number, number, number, number];
  const p: Path = [["M", x + a, y], ["L", x + w - b, y]];
  if (b) p.push(["C", x + w - b + b * K, y, x + w, y + b - b * K, x + w, y + b]);
  p.push(["L", x + w, y + h - c]);
  if (c) p.push(["C", x + w, y + h - c + c * K, x + w - c + c * K, y + h, x + w - c, y + h]);
  p.push(["L", x + d, y + h]);
  if (d) p.push(["C", x + d - d * K, y + h, x, y + h - d + d * K, x, y + h - d]);
  p.push(["L", x, y + a]);
  if (a) p.push(["C", x, y + a - a * K, x + a - a * K, y, x + a, y]);
  p.push(["Z"]);
  return p;
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): Path {
  return [["M", cx + rx, cy], ["C", cx + rx, cy + ry * K, cx + rx * K, cy + ry, cx, cy + ry], ["C", cx - rx * K, cy + ry, cx - rx, cy + ry * K, cx - rx, cy],
    ["C", cx - rx, cy - ry * K, cx - rx * K, cy - ry, cx, cy - ry], ["C", cx + rx * K, cy - ry, cx + rx, cy - ry * K, cx + rx, cy], ["Z"]];
}

/** 0 degrees fades left to right, 90 top to bottom. */
function fade(from: string, to: string, deg: number, x: number, y: number, w: number, h: number): Fade {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), half = (Math.abs(w * c) + Math.abs(h * s)) / 2;
  const cx = x + w / 2, cy = y + h / 2;
  return { from, to, x1: cx - c * half, y1: cy - s * half, x2: cx + c * half, y2: cy + s * half };
}

/** ------------------------------------------------------------- words */

const widths = new Map<string, number>();

function wide(el: TextEl, words: string, size: number) {
  const key = `${el.font}|${el.weight}|${words}`;
  let em = widths.get(key);
  if (em === undefined) {
    const { runs } = runsOf(el.font, el.weight, words);
    if (!runs.length && words) return 0; // the font is still loading
    em = runs.reduce((n, r) => n + r.font.layout(r.words).advanceWidth / r.font.unitsPerEm, 0);
    if (widths.size > 20_000) widths.clear();
    widths.set(key, em);
  }
  return (em + el.spacing * Math.max(0, [...words].length - 1)) * size * MM_PER_PT;
}

function wrap(el: TextEl, words: string, size: number) {
  const lines: string[] = [];
  let over = false;
  for (const para of words.split("\n")) {
    let line = "";
    for (const w of para.split(/ (?![KMGT]B\b)/)) {
      const next = line ? `${line} ${w}` : w;
      if (line && wide(el, next, size) > el.w + 0.01) { lines.push(line); line = w; } else line = next;
      if (wide(el, line, size) > el.w + 0.01) over = true;
    }
    lines.push(line);
  }
  return { lines, over };
}

export function layText(el: TextEl, values: Values) {
  let words = fill(el.text, values).replace(/\t/g, " ");
  if (el.upper) words = words.toLocaleUpperCase();
  let size = el.size;
  let got = wrap(el, words, size);
  const tall = (n: number, s: number) => n * s * el.line * MM_PER_PT;
  const fits = () => !got.over && tall(got.lines.length, size) <= el.h + 0.05;
  while (el.fit && !fits() && size > Math.max(2, el.size * 0.35)) { size *= 0.96; got = wrap(el, words, size); }
  return { lines: got.lines, size, over: !fits(), words };
}

/** Where the letters really are inside their box. */
export function wordsBox(el: TextEl, values: Values): TextEl {
  const { lines, size } = layText(el, values), h = Math.min(el.h, lines.length * size * el.line * MM_PER_PT), w = Math.min(el.w, Math.max(0, ...lines.map((l) => wide(el, l, size))));
  // Turned text turns around the middle of its box, so that stays as it is.
  if (el.rotate) return el;
  return { ...el, w, h, x: el.x + (el.align === "center" ? (el.w - w) / 2 : el.align === "right" ? el.w - w : 0), y: el.y + (el.valign === "middle" ? (el.h - h) / 2 : el.valign === "bottom" ? el.h - h : 0) };
}

function textItems(el: TextEl, values: Values): Item[] {
  const main = mainFont(el.font, el.weight);
  if (!main) return [];
  const { lines, size } = layText(el, values);
  const mm = size * MM_PER_PT, lh = mm * el.line, all = lh * lines.length;
  const asc = (main.ascent / main.unitsPerEm) * mm, desc = (-main.descent / main.unitsPerEm) * mm;
  const top = el.y + (el.valign === "middle" ? (el.h - all) / 2 : el.valign === "bottom" ? el.h - all : 0);
  const path: Path = [];
  lines.forEach((line, i) => {
    const w = wide(el, line, size);
    let x = el.x + (el.align === "center" ? (el.w - w) / 2 : el.align === "right" ? el.w - w : 0);
    const y = top + i * lh + (lh - asc - desc) / 2 + asc;
    for (const run of runsOf(el.font, el.weight, line).runs) {
      const k = mm / run.font.unitsPerEm;
      const got = run.font.layout(run.words);
      got.glyphs.forEach((g, j) => {
        const at = got.positions[j]!;
        let px = 0, py = 0;
        const X = (v: number) => x + (v + at.xOffset) * k, Y = (v: number) => y - (v + at.yOffset) * k;
        for (const { command: c, args: a } of g.path.commands) {
          if (c === "moveTo") path.push(["M", X(a[0]!), Y(a[1]!)]);
          else if (c === "lineTo") path.push(["L", X(a[0]!), Y(a[1]!)]);
          else if (c === "quadraticCurveTo") {
            const [qx, qy, ex, ey] = a as [number, number, number, number];
            path.push(["C", X(px + (2 / 3) * (qx - px)), Y(py + (2 / 3) * (qy - py)), X(ex + (2 / 3) * (qx - ex)), Y(ey + (2 / 3) * (qy - ey)), X(ex), Y(ey)]);
          } else if (c === "bezierCurveTo") path.push(["C", X(a[0]!), Y(a[1]!), X(a[2]!), Y(a[3]!), X(a[4]!), Y(a[5]!)]);
          else path.push(["Z"]);
          if (a.length) { px = a[a.length - 2]!; py = a[a.length - 1]!; }
        }
        x += at.xAdvance * k + el.spacing * mm;
      });
    }
  });
  return path.length ? [{ kind: "path", path, fill: el.color }] : [];
}

/** ------------------------------------------------------------- QR code */

export const qrModules = (link: string, el: Pick<QrEl, "icon" | "shape">) => QRCode.create(link, { errorCorrectionLevel: el.icon ? "H" : el.shape === "dots" ? "Q" : "M" }).modules;

/** The printed width of one little square of the code. */
export const moduleSize = (link: string, el: QrEl) => Math.min(el.w, el.h) / (qrModules(link, el).size + el.quiet * 2);

function qrItems(el: QrEl, link: string, icon: Pic | null): Item[] {
  const { size: n, data } = qrModules(link, el);
  const side = Math.min(el.w, el.h), m = side / (n + el.quiet * 2);
  const ox = el.x + (el.w - side) / 2, oy = el.y + (el.h - side) / 2, qx = ox + el.quiet * m, qy = oy + el.quiet * m;
  const items: Item[] = [];
  if (el.back) items.push({ kind: "path", path: rectPath(ox, oy, side, side, el.radius), fill: el.back });
  const eye = (r: number, c: number) => (r < 7 && (c < 7 || c >= n - 7)) || (r >= n - 7 && c < 7);
  // The icon covers a fifth of the width at most; the code repairs up to 30%.
  const hole = icon ? Math.floor(n * 0.2) | 1 : 0, from = (n - hole) / 2;
  const on = (r: number, c: number) => r >= 0 && c >= 0 && r < n && c < n && !!data[r * n + c] && !eye(r, c) && !(hole && r >= from && r < from + hole && c >= from && c < from + hole);
  const body: Path = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!on(r, c)) continue;
      const x = qx + c * m, y = qy + r * m;
      if (el.shape === "dots") body.push(...ellipsePath(x + m / 2, y + m / 2, m * 0.46, m * 0.46));
      else if (el.shape === "rounded") {
        const u = on(r - 1, c), d = on(r + 1, c), l = on(r, c - 1), t = on(r, c + 1), R = m * 0.5, o = m * 0.01;
        body.push(...rectPath(x - (l ? o : 0), y - (u ? o : 0), m + (l ? o : 0) + (t ? o : 0), m + (u ? o : 0) + (d ? o : 0), [u || l ? 0 : R, u || t ? 0 : R, d || t ? 0 : R, d || l ? 0 : R]));
      } else {
        let e = c;
        while (on(r, e + 1)) e++;
        body.push(...rectPath(x, y, (e - c + 1) * m, m * (r < n - 1 && on(r + 1, c) ? 1.01 : 1)));
        c = e;
      }
    }
  }
  items.push({ kind: "path", path: body, fill: el.color });
  const rings: Path = [], dots: Path = [], round = el.shape === "square" ? 0 : 1;
  for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
    const x = qx + c * m, y = qy + r * m;
    rings.push(...rectPath(x, y, 7 * m, 7 * m, round * 2.2 * m), ...rectPath(x + m, y + m, 5 * m, 5 * m, round * 1.3 * m));
    dots.push(...rectPath(x + 2 * m, y + 2 * m, 3 * m, 3 * m, round * (el.shape === "dots" ? 1.5 : 0.9) * m));
  }
  items.push({ kind: "path", path: rings, fill: el.eyes ?? el.color, even: true }, { kind: "path", path: dots, fill: el.eyes ?? el.color });
  if (icon) {
    const s = (hole - 0.8) * m, x = qx + (from + 0.4) * m, y = qy + (from + 0.4) * m, k = Math.min(s / icon.w, s / icon.h);
    items.push({ kind: "image", pic: icon, x: x + (s - icon.w * k) / 2, y: y + (s - icon.h * k) / 2, w: icon.w * k, h: icon.h * k });
  }
  return items;
}

/** ------------------------------------------------------------- pictures and shapes */

function placed(pic: Pic, x: number, y: number, w: number, h: number, fit: "contain" | "cover" | "stretch", align: ImageEl["align"] = "center") {
  if (fit === "stretch") return { x, y, w, h };
  const k = fit === "cover" ? Math.max(w / pic.w, h / pic.h) : Math.min(w / pic.w, h / pic.h);
  const iw = pic.w * k, ih = pic.h * k;
  return { x: x + (align === "left" ? 0 : align === "right" ? w - iw : (w - iw) / 2), y: y + (h - ih) / 2, w: iw, h: ih };
}

function imageItems(el: ImageEl, ctx: Ctx): Item[] {
  const pic = ctx.pics.get(picKey({ ...el, brand: ctx.brand }) ?? "");
  if (!pic) return [];
  const at = placed(pic, el.x, el.y, el.w, el.h, el.fit, el.align);
  const clip = el.fit === "cover" ? rectPath(el.x, el.y, el.w, el.h, el.radius) : el.radius ? rectPath(at.x, at.y, at.w, at.h, el.radius) : undefined;
  return [{ kind: "image", pic, ...at, clip }];
}

function shapeItems(el: ShapeEl): Item[] {
  const line = el.stroke && el.stroke_w > 0 ? { stroke: el.stroke, width: el.stroke_w, dash: el.dash || undefined } : {};
  if (el.kind === "line") {
    // Along the longer side of its box.
    const flat = el.w >= el.h, mx = el.x + el.w / 2, my = el.y + el.h / 2;
    return [{ kind: "path", path: flat ? [["M", el.x, my], ["L", el.x + el.w, my]] : [["M", mx, el.y], ["L", mx, el.y + el.h]], stroke: el.stroke ?? el.fill ?? "#0F172A", width: el.stroke_w || 0.3, dash: el.dash || undefined }];
  }
  const path = el.kind === "ellipse" ? ellipsePath(el.x + el.w / 2, el.y + el.h / 2, el.w / 2, el.h / 2) : rectPath(el.x, el.y, el.w, el.h, el.radius);
  return [{ kind: "path", path, fill: el.fill ? (el.fill2 ? fade(el.fill, el.fill2, el.angle, el.x, el.y, el.w, el.h) : el.fill) : undefined, ...line }];
}

export const isPer = (e: El) => e.type === "qr" || (e.type === "text" && PER_VOUCHER.some((f) => e.text.includes(`{${f}}`)));

/** The page under everything: colour or fade to the edge of the bleed, then the artwork. */
export function backdrop(l: Layout, ctx: Ctx): Group {
  const b = l.background, s = l.bleed, W = l.width + 2 * s, H = l.height + 2 * s;
  const items: Item[] = [{ kind: "path", path: rectPath(-s, -s, W, H), fill: b.color2 ? fade(b.color, b.color2, b.angle, -s, -s, W, H) : b.color }];
  const pic = b.file ? ctx.pics.get(picKey({ source: "file", file: b.file, brand: ctx.brand }) ?? "") : undefined;
  if (pic) {
    const [x, y, w, h] = b.area === "trim" ? [0, 0, l.width, l.height] : [-s, -s, W, H];
    items.push({ kind: "image", pic, ...placed(pic, x!, y!, w!, h!, b.fit), clip: rectPath(x!, y!, w!, h!) });
  }
  return { id: "background", rotate: null, opacity: 1, per: false, items };
}

export function drawEl(e: El, ctx: Ctx): Group {
  const items = e.type === "text" ? textItems(e, ctx.values) : e.type === "image" ? imageItems(e, ctx) : e.type === "shape" ? shapeItems(e)
    : qrItems(e, ctx.link, e.icon ? ctx.pics.get(picKey({ source: "icon", brand: ctx.brand }) ?? "") ?? null : null);
  return { id: e.id, rotate: e.rotate ? { deg: e.rotate, x: e.x + e.w / 2, y: e.y + e.h / 2 } : null, opacity: e.opacity, per: isPer(e), items };
}

export const visible = (l: Layout) => l.elements.filter((e) => !e.hidden);

const n3 = (v: number) => String(Math.round(v * 1000) / 1000);
export const svgPath = (p: Path) => p.map(([op, ...at]) => op + at.map(n3).join(" ")).join("");
