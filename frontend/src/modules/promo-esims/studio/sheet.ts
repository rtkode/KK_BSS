import { PAPERS, type Layout } from "./model";

/** Where the vouchers go on the paper. Every voucher keeps its own bleed, so each can be cut on
 *  its own line; without bleed or gap, neighbours share the cut. */
export type Sheet = { w: number; h: number; cols: number; rows: number; per: number; at: { x: number; y: number }[]; marks: [number, number, number, number][] };

const MARK = 4, OFF = 1;

export function sheetOf(l: Layout): Sheet {
  const p = l.print, cw = l.width + 2 * l.bleed, ch = l.height + 2 * l.bleed;
  if (p.mode === "single") {
    const s = p.marks ? MARK + OFF + 1 : 0, w = cw + 2 * s, h = ch + 2 * s;
    return { w, h, cols: 1, rows: 1, per: 1, at: [{ x: s + l.bleed, y: s + l.bleed }], marks: p.marks ? marks([s + l.bleed], [s + l.bleed], l) : [] };
  }
  const [a, b] = p.paper === "custom" ? [p.paper_w, p.paper_h] : PAPERS[p.paper];
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const m = Math.max(p.margin, p.marks ? MARK + OFF + 1 : 0);
  const count = (w: number, h: number) => ({ w, h, cols: Math.max(0, Math.floor((w - 2 * m + p.gap + 0.001) / (cw + p.gap))), rows: Math.max(0, Math.floor((h - 2 * m + p.gap + 0.001) / (ch + p.gap))) });
  const up = count(lo, hi), side = count(hi, lo);
  const pick = p.turn === "portrait" ? up : p.turn === "landscape" ? side : side.cols * side.rows > up.cols * up.rows ? side : up;
  const { w, h, cols, rows } = pick;
  const x0 = (w - cols * cw - (cols - 1) * p.gap) / 2 + l.bleed, y0 = (h - rows * ch - (rows - 1) * p.gap) / 2 + l.bleed;
  const xs = Array.from({ length: cols }, (_, i) => x0 + i * (cw + p.gap)), ys = Array.from({ length: rows }, (_, i) => y0 + i * (ch + p.gap));
  const per = cols * rows;
  return { w, h, cols, rows, per, at: ys.flatMap((y) => xs.map((x) => ({ x, y }))), marks: p.marks && per ? marks(xs, ys, l) : [] };
}

/** Short lines outside the printed area, level with each cut. */
function marks(xs: number[], ys: number[], l: Layout): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const top = ys[0]! - l.bleed - OFF, bottom = ys[ys.length - 1]! + l.height + l.bleed + OFF;
  const left = xs[0]! - l.bleed - OFF, right = xs[xs.length - 1]! + l.width + l.bleed + OFF;
  const once = (v: number[]) => [...new Set(v.map((n) => Math.round(n * 1000) / 1000))];
  for (const x of once(xs.flatMap((x) => [x, x + l.width]))) out.push([x, top - MARK, x, top], [x, bottom, x, bottom + MARK]);
  for (const y of once(ys.flatMap((y) => [y, y + l.height]))) out.push([left - MARK, y, left, y], [right, y, right + MARK, y]);
  return out;
}
