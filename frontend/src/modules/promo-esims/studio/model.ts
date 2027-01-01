import type { Schemas } from "@/api/client";

/** A voucher design. Every length is in millimetres from the top left corner of the finished
 *  (trimmed) voucher; letters are in points. Matches VoucherLayout in the backend. */
export type Layout = Schemas["VoucherLayout"];
export type El = Layout["elements"][number];
export type TextEl = Extract<El, { type: "text" }>;
export type ImageEl = Extract<El, { type: "image" }>;
export type QrEl = Extract<El, { type: "qr" }>;
export type ShapeEl = Extract<El, { type: "shape" }>;
export type Branding = Schemas["VoucherBranding"];
export type Design = Schemas["VoucherDesignOut"];
export type PrintSetup = Layout["print"];

export const MM_PER_PT = 25.4 / 72;

/** What can be filled into the words of a voucher. */
export const FIELDS = ["plan", "data", "days", "until", "brand", "partner", "promotion", "no", "total", "iccid", "issue"] as const;
export type Field = (typeof FIELDS)[number];
export type Values = Record<Field, string>;
/** Different on every voucher: drawn again for each one, the rest is drawn once. */
export const PER_VOUCHER: Field[] = ["no", "iccid"];

export const fill = (text: string, v: Values) => text.replace(/\{([a-z]+)\}/g, (all, k: string) => (v as Record<string, string>)[k] ?? all);

export const SIZES: { id: string; w: number; h: number }[] = [
  { id: "card", w: 85.6, h: 54 }, { id: "cardTall", w: 54, h: 85.6 }, { id: "business", w: 90, h: 50 }, { id: "ticket", w: 150, h: 60 },
  { id: "dl", w: 210, h: 99 }, { id: "a6", w: 148, h: 105 }, { id: "a6Tall", w: 105, h: 148 }, { id: "a5Tall", w: 148, h: 210 },
  { id: "square", w: 70, h: 70 }, { id: "sticker", w: 50, h: 50 }, { id: "hangTag", w: 55, h: 95 }, { id: "tent", w: 100, h: 150 },
];

export const PAPERS: Record<Exclude<PrintSetup["paper"], "custom">, [number, number]> = {
  A4: [210, 297], A3: [297, 420], SRA3: [320, 450], Letter: [215.9, 279.4], Tabloid: [279.4, 431.8],
};

export const round = (n: number, p = 2) => Math.round(n * 10 ** p) / 10 ** p;

let seq = 0;
export const newId = (kind: string) => `${kind}-${Date.now().toString(36)}${(seq++).toString(36)}`;

const base = { rotate: 0, opacity: 1, hidden: false, locked: false };
type Box = { x: number; y: number; w: number; h: number };
export const text = (b: Box, words: string, more: Partial<TextEl> = {}): TextEl => ({
  ...base, id: newId("t"), type: "text", ...b, text: words, font: "inter", weight: 400, size: 9, color: "#0F172A", align: "left", valign: "top", line: 1.25, spacing: 0, upper: false, fit: true, ...more,
});
export const image = (b: Box, source: ImageEl["source"], more: Partial<ImageEl> = {}): ImageEl => ({
  ...base, id: newId("i"), type: "image", ...b, source, file: null, fit: "contain", tint: null, align: "center", radius: 0, ...more,
});
export const qr = (b: Box, more: Partial<QrEl> = {}): QrEl => ({
  ...base, id: newId("q"), type: "qr", ...b, color: "#000000", eyes: null, back: "#FFFFFF", shape: "square", icon: false, quiet: 3, radius: 0, ...more,
});
export const shape = (b: Box, kind: ShapeEl["kind"], more: Partial<ShapeEl> = {}): ShapeEl => ({
  ...base, id: newId("s"), type: "shape", ...b, kind, fill: null, fill2: null, angle: 0, stroke: null, stroke_w: 0, dash: 0, radius: 0, ...more,
});

/** The same design on another size: places keep their proportion, and things keep their shape. */
export function resize(l: Layout, w: number, h: number): Layout {
  const fx = w / l.width, fy = h / l.height, f = Math.min(fx, fy);
  const elements = l.elements.map((e): El => {
    // Something over a whole side (a panel, a line) grows with that side; the rest grows evenly.
    const wide = e.type === "shape" && e.w >= l.width * 0.6, tall = e.type === "shape" && e.h >= l.height * 0.6;
    const words = e.type === "text";
    const nw = e.w * (wide || words ? fx : f), nh = e.h * (tall || words ? fy : f);
    const cx = (e.x + e.w / 2) * fx, cy = (e.y + e.h / 2) * fy;
    const box = { x: round(cx - nw / 2), y: round(cy - nh / 2), w: round(Math.max(0.1, nw)), h: round(Math.max(0.1, nh)) };
    return words ? { ...e, ...box, size: round(Math.min(400, Math.max(2, e.size * f)), 1) } : { ...e, ...box };
  });
  return { ...l, width: w, height: h, elements };
}

/** ------------------------------------------------------------- colours */

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const hex = (c: number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
export const mix = (a: string, b: string, amount: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i]! - v) * amount)); };
export function light(c: string) {
  const [r, g, b] = rgb(c).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a: string, b: string) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const inkOn = (c: string) => (contrast(c, "#FFFFFF") >= 3 ? "#FFFFFF" : "#0F172A");
/** A colour dark enough to be read on white. */
export function readable(c: string, on = "#FFFFFF", want = 4.5) {
  let out = c;
  for (let i = 0; i < 12 && contrast(out, on) < want; i++) out = mix(out, light(on) > 0.5 ? "#000000" : "#FFFFFF", 0.14);
  return out;
}
