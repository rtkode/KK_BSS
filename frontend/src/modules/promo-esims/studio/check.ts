/** Looks a design over before it goes to paper. */
import { contrast, type Branding, type El, type Layout, type Values } from "./model";
import type { Pic } from "./pictures";
import { picKey } from "./picSource";
import { runsOf } from "./printFonts";
import { layText, moduleSize, visible, wordsBox } from "./scene";
import { sheetOf } from "./sheet";

export type Issue = { level: "error" | "warn"; key: string; vars?: Record<string, string | number>; el?: string };

const around = (e: El) => {
  const a = (e.rotate * Math.PI) / 180, w = Math.abs(e.w * Math.cos(a)) + Math.abs(e.h * Math.sin(a)), h = Math.abs(e.w * Math.sin(a)) + Math.abs(e.h * Math.cos(a));
  return { x1: e.x + e.w / 2 - w / 2, y1: e.y + e.h / 2 - h / 2, x2: e.x + e.w / 2 + w / 2, y2: e.y + e.h / 2 + h / 2 };
};

/** Dots per inch of a picture at the size it is printed. */
export const dpi = (pic: Pic, w: number, h: number, cover: boolean) => Math.round((cover ? Math.min(pic.w / w, pic.h / h) : Math.max(pic.w / w, pic.h / h)) * 25.4);

export function checkDesign(l: Layout, values: Values, link: string, brand: Branding, pics: Map<string, Pic>): Issue[] {
  const out: Issue[] = [];
  const els = visible(l), codes = els.filter((e) => e.type === "qr");
  if (!codes.length) out.push({ level: "error", key: "noQr" });
  if (!sheetOf(l).per) out.push({ level: "error", key: "paper" });
  for (const q of codes) {
    const b = around(q), mm = moduleSize(link, q);
    if (b.x1 < -0.01 || b.y1 < -0.01 || b.x2 > l.width + 0.01 || b.y2 > l.height + 0.01) out.push({ level: "error", key: "qrCut", el: q.id });
    if (mm < 0.25) out.push({ level: "error", key: "qrTiny", vars: { mm: mm.toFixed(2) }, el: q.id });
    else if (mm < 0.35) out.push({ level: "warn", key: "qrSmall", vars: { mm: mm.toFixed(2) }, el: q.id });
    if (q.back || !l.background.file) {
      const back = q.back ?? l.background.color, least = Math.min(...[q.color, q.eyes ?? q.color].map((c) => contrast(c, back)));
      if (least < 3) out.push({ level: "error", key: "qrPale", el: q.id });
      else if (least < 4.5) out.push({ level: "warn", key: "qrWeak", el: q.id });
    }
    if (!q.back && l.background.file) out.push({ level: "warn", key: "qrSee", el: q.id });
    if (q.quiet < 1) out.push({ level: "warn", key: "qrQuiet", el: q.id });
    if (q.opacity < 0.9) out.push({ level: "warn", key: "qrWeak", el: q.id });
    const over = els.slice(els.indexOf(q) + 1).find((e) => { const a = around(e.type === "text" ? wordsBox(e, values) : e); return a.x1 < b.x2 - 0.5 && a.x2 > b.x1 + 0.5 && a.y1 < b.y2 - 0.5 && a.y2 > b.y1 + 0.5; });
    if (over) out.push({ level: "warn", key: "qrCovered", el: over.id });
  }
  for (const e of els) {
    if (e.type === "text") {
      const t = layText(e, values);
      if (t.over) out.push({ level: "warn", key: "textCut", vars: { text: short(t.words) }, el: e.id });
      const { missing } = runsOf(e.font, e.weight, t.words.replace(/\n/g, " "));
      if (missing.length) out.push({ level: "warn", key: "letters", vars: { letters: [...new Set(missing)].slice(0, 8).join(" ") }, el: e.id });
      if (t.size < 4.5) out.push({ level: "warn", key: "textTiny", vars: { text: short(t.words), pt: t.size.toFixed(1) }, el: e.id });
    }
    if (e.type === "text" || (e.type === "image" && e.fit === "contain")) {
      const b = around(e.type === "text" ? wordsBox(e, values) : e), s = l.safe - 0.05;
      if (b.x1 < s || b.y1 < s || b.x2 > l.width - s || b.y2 > l.height - s) out.push({ level: "warn", key: e.type === "text" ? "textEdge" : "imageEdge", vars: { text: e.type === "text" ? short(layText(e, values).words) : "" }, el: e.id });
    }
    if (e.type === "image") {
      if (e.source === "file" && !e.file) out.push({ level: "error", key: "empty", el: e.id });
      const pic = pics.get(picKey({ ...e, brand }) ?? "");
      if (pic && dpi(pic, e.w, e.h, e.fit === "cover") < 150) out.push({ level: "warn", key: "imageSoft", vars: { dpi: dpi(pic, e.w, e.h, e.fit === "cover") }, el: e.id });
    }
  }
  const b = l.background, art = b.file ? pics.get(picKey({ source: "file", file: b.file, brand }) ?? "") : undefined;
  if (art) {
    const s = b.area === "bleed" ? l.bleed : 0, d = dpi(art, l.width + 2 * s, l.height + 2 * s, b.fit !== "contain");
    if (d < 200) out.push({ level: "warn", key: "artSoft", vars: { dpi: d, w: Math.ceil(((l.width + 2 * s) / 25.4) * 300), h: Math.ceil(((l.height + 2 * s) / 25.4) * 300) } });
    if (b.area === "trim" && l.bleed > 0) out.push({ level: "warn", key: "artTrim" });
  }
  return out;
}

const short = (s: string) => { const one = s.replace(/\s+/g, " ").trim(); return one.length > 28 ? `${one.slice(0, 27)}…` : one; };
