/** Ready-made voucher designs. Each one is worked out for the size and the partner's own logo,
 *  icon and colours, so it looks made for that partner from the first click. */
import { contrast, image, inkOn, light, mix, qr, readable, shape, text, type Branding, type El, type Layout, type TextEl } from "./model";

export type Look = { brand: Branding; /** What the logo is like (null: no logo). */ logo: { see: boolean; bright: number; ratio: number } | null; words: Record<"gift" | "scan" | "until" | "no" | "headline" | "days" | "plan", string> };
export const TEMPLATES = ["signature", "clean", "midnight", "ticket", "poster", "elegant", "bold", "soft", "frame", "label", "blank"] as const;
export type TemplateId = (typeof TEMPLATES)[number];

type Box = { x: number; y: number; w: number; h: number };
type Kit = {
  w: number; h: number; b: number; u: number; pad: number; tall: boolean;
  p: string; deep: string; a: string; look: Look;
  logo: (box: Box, on: string, align?: "left" | "center" | "right", font?: string) => El[];
};

const PRINT: Layout["print"] = { mode: "sheet", paper: "A4", paper_w: 210, paper_h: 297, turn: "auto", margin: 8, gap: 0, marks: true };

export function template(id: TemplateId, look: Look, w: number, h: number, keep?: Partial<Pick<Layout, "bleed" | "safe" | "corner" | "print">>): Layout {
  const l: Layout = { width: w, height: h, bleed: 3, safe: 3, corner: 0, print: PRINT, ...keep, template: id, background: { color: "#FFFFFF", color2: null, angle: 0, file: null, area: "bleed", fit: "cover" }, elements: [] };
  const p = look.brand.primary, u = Math.sqrt((w * h) / (85.6 * 54));
  // A sticker has no room for instructions: the plan and a code that scans come first.
  if (h > w * 0.95 && h < 64) look = { ...look, words: { ...look.words, gift: "", scan: "" } };
  const kit: Kit = {
    w, h, b: l.bleed, u, pad: Math.max(3.5, 5 * Math.min(u, 2)), tall: h > w * 0.95, p, deep: mix(p, "#000000", light(p) > 0.4 ? 0.55 : 0.42), a: look.brand.accent, look,
    logo: (box, on, align = "left", font = "inter") => logo(look, box, on, align, font),
  };
  const made = MAKE[id](kit);
  // Words and the logo keep to the safe area at any size.
  const inside = (e: El): El => {
    if (e.type === "qr" || e.type === "shape") return e;
    const x = Math.max(e.x, l.safe), y = Math.max(e.y, l.safe);
    return { ...e, x, y, w: Math.max(1, Math.min(e.x + e.w, w - l.safe) - x), h: Math.max(1, Math.min(e.y + e.h, h - l.safe) - y) };
  };
  return { ...l, ...(made.corner != null && keep?.corner == null ? { corner: made.corner } : {}), background: { ...l.background, ...made.background }, elements: made.elements.map(inside) };
}

/** The logo so it can be seen on this colour: the light version on dark, white when it has none,
 *  on its own white card when the picture has a solid background. */
function logo(look: Look, box: Box, on: string, align: "left" | "center" | "right", font: string): El[] {
  const dark = light(on) < 0.4, l = look.logo;
  if (!l) return [text(box, "{partner}", { font, weight: 700, size: box.h * 2, color: dark ? "#FFFFFF" : light(on) > 0.85 ? readable(look.brand.primary) : "#0F172A", align, valign: "middle", line: 1.1 })];
  if (dark && look.brand.logo_dark_url) return [image(box, "logo-dark", { align })];
  if (dark && l.see) return [image(box, "logo", { align, tint: l.bright > 0.75 ? null : "#FFFFFF" })];
  if (dark) {
    const g = box.h * 0.18, lw = Math.min(box.w - 2 * g, (box.h - 2 * g) * l.ratio) + 2 * g;
    const x = align === "left" ? box.x : align === "right" ? box.x + box.w - lw : box.x + (box.w - lw) / 2;
    return [shape({ ...box, x, w: lw }, "rect", { fill: "#FFFFFF", radius: box.h * 0.2 }), image({ x: x + g, y: box.y + g, w: lw - 2 * g, h: box.h - 2 * g }, "logo")];
  }
  return [image(box, "logo", { align, tint: l.see && l.bright > 0.8 ? readable(look.brand.primary) : null })];
}

type Made = { background?: Partial<Layout["background"]>; elements: El[]; corner?: number };

/** Words one under another, each with its share of the height. */
function stack(box: Box, rows: [share: number, words: string, more: Partial<TextEl>][], more: Partial<TextEl> = {}): El[] {
  rows = rows.filter(([, words]) => words);
  const sum = rows.reduce((n, [s]) => n + s, 0);
  let y = box.y;
  return rows.map(([s, words, own]) => {
    const h = (box.h * s) / sum, lines = own.line ?? 1.18;
    const el = text({ x: box.x, y, w: box.w, h }, words, { valign: "middle", line: lines, ...more, ...own });
    y += h;
    return el;
  });
}

const MAKE: Record<TemplateId, (k: Kit) => Made> = {
  // The partner's colour as a panel behind the code, calm words beside it.
  signature: (k) => {
    const { w, h, b, u, pad, tall, p, deep, look } = k, t = look.words, ink = readable(p);
    if (tall) {
      const ph = h * (t.scan ? 0.52 : 0.72), q = Math.min(w - 2 * pad, ph - pad * 2 - 8 * u), qy = pad + 9 * u;
      return { elements: [
        shape({ x: -b, y: -b, w: w + 2 * b, h: ph + b }, "rect", { fill: p, fill2: deep, angle: 60 }),
        ...k.logo({ x: pad, y: pad, w: w - 2 * pad, h: 6.5 * u }, p, "center"),
        qr({ x: (w - q) / 2, y: qy, w: q, h: q }, { radius: 2.2 * u, icon: !!look.brand.icon_url, shape: "rounded" }),
        ...stack({ x: pad, y: Math.max(ph, qy + q) + 2.5 * u, w: w - 2 * pad, h: h - Math.max(ph, qy + q) - 2.5 * u - pad }, [
          [1.1, t.gift, { size: 8 * u, color: ink, weight: 600 }], [2.4, "{plan}", { size: 14 * u, weight: 700 }], [1.1, t.plan, { size: 8.5 * u, color: "#475569" }],
          [1.8, t.scan, { size: 7 * u, color: "#64748B" }], [1, t.until, { size: 7 * u, weight: 600 }],
        ], { align: "center" }),
      ] };
    }
    const q = Math.min(h - 2 * pad, w * 0.44), pw = q + 2 * pad, x = pw + pad;
    return { elements: [
      shape({ x: -b, y: -b, w: pw + b, h: h + 2 * b }, "rect", { fill: p, fill2: deep, angle: 60 }),
      qr({ x: pad, y: (h - q) / 2, w: q, h: q }, { radius: 2.2 * u, icon: !!look.brand.icon_url, shape: "rounded" }),
      ...k.logo({ x, y: pad, w: w - x - pad, h: 7 * u }, "#FFFFFF"),
      ...stack({ x, y: pad + 9 * u, w: w - x - pad, h: h - 2 * pad - 9 * u }, [
        [1.1, t.gift, { size: 7.5 * u, color: ink, weight: 600 }], [2.6, "{plan}", { size: 13 * u, weight: 700 }], [1.1, t.plan, { size: 8 * u, color: "#475569" }],
        [2, t.scan, { size: 6.5 * u, color: "#64748B", valign: "bottom" }], [1.1, t.until, { size: 6.5 * u, weight: 600, valign: "bottom" }],
      ]),
    ] };
  },

  // White, a thin line of colour, everything lined up.
  clean: (k) => {
    const { w, h, b, u, pad, tall, p, look } = k, t = look.words, ink = readable(p);
    const bar = shape({ x: -b, y: h - 1.6 * u, w: w + 2 * b, h: 1.6 * u + b }, "rect", { fill: p });
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.44), y = pad + 9 * u;
      return { elements: [bar, ...k.logo({ x: pad, y: pad, w: w - 2 * pad, h: 6.5 * u }, "#FFFFFF"),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { quiet: 1, eyes: ink }),
        ...stack({ x: pad, y: y + q + 2 * u, w: w - 2 * pad, h: h - y - q - 5.5 * u }, [
          [2.2, "{plan}", { size: 14 * u, weight: 700 }], [1.2, t.plan, { size: 8.5 * u, color: "#475569" }], [1.8, t.scan, { size: 7 * u, color: "#64748B" }], [1, t.until, { size: 7 * u, weight: 600, color: ink }]]),
      ] };
    }
    const q = Math.min(h - 2 * pad - 1.6 * u, w * 0.42), tw = w - q - 3 * pad;
    return { elements: [bar, ...k.logo({ x: pad, y: pad, w: tw, h: 7 * u }, "#FFFFFF"),
      ...stack({ x: pad, y: pad + 10 * u, w: tw, h: h - pad - 13.5 * u }, [
        [1, t.gift, { size: 7 * u, color: ink, weight: 600 }], [2.6, "{plan}", { size: 14 * u, weight: 700 }], [1.1, t.plan, { size: 8 * u, color: "#475569" }],
        [1.9, t.scan, { size: 6.5 * u, color: "#64748B" }], [1, t.until, { size: 6.5 * u, weight: 600 }]]),
      qr({ x: w - pad - q, y: (h - 1.6 * u - q) / 2, w: q, h: q }, { quiet: 1, eyes: ink }),
    ] };
  },

  // Near black with a glow of the partner's colour.
  midnight: (k) => {
    const { w, h, b, u, pad, tall, p, look } = k, t = look.words, night = "#0B1020", glow = light(p) < 0.12 ? mix(p, "#FFFFFF", 0.35) : p;
    const big = Math.max(w, h);
    const back: El[] = [
      shape({ x: w - big * 0.42, y: -big * 0.38, w: big * 0.8, h: big * 0.8 }, "ellipse", { fill: glow, opacity: 0.16 }),
      shape({ x: w - big * 0.28, y: -big * 0.28, w: big * 0.52, h: big * 0.52 }, "ellipse", { fill: glow, opacity: 0.2 }),
      shape({ x: -b, y: h - 0.9 * u, w: w + 2 * b, h: 0.9 * u + b }, "rect", { fill: glow, fill2: mix(night, glow, 0.2), angle: 0 }),
    ];
    const bg = { color: night, color2: mix(night, glow, 0.14), angle: 35 };
    const words = (align: "left" | "center"): [number, string, Partial<TextEl>][] => [
      [1, t.gift, { size: 7 * u, color: readable(glow, night), weight: 600, upper: align === "left", spacing: align === "left" ? 0.06 : 0 }], [2.6, "{plan}", { size: 14 * u, weight: 600, color: "#FFFFFF" }],
      [1.1, t.plan, { size: 8.5 * u, color: "#CBD5E1" }], [1.8, t.scan, { size: 6.5 * u, color: "#94A3B8" }], [1, t.until, { size: 6.5 * u, weight: 600, color: "#E2E8F0" }]];
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.42), y = pad + 9.5 * u;
      return { background: bg, elements: [...back, ...k.logo({ x: pad, y: pad, w: w - 2 * pad, h: 6.5 * u }, night, "center", "space-grotesk"),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { radius: 2.5 * u, shape: "dots" }),
        ...stack({ x: pad, y: y + q + 2.5 * u, w: w - 2 * pad, h: h - y - q - 2.5 * u - pad }, words("center"), { align: "center", font: "space-grotesk" })] };
    }
    const q = Math.min(h - 2 * pad, w * 0.42), tw = w - q - 3 * pad;
    return { background: bg, elements: [...back, ...k.logo({ x: pad, y: pad, w: tw, h: 7 * u }, night, "left", "space-grotesk"),
      ...stack({ x: pad, y: pad + 10 * u, w: tw, h: h - 2 * pad - 10 * u }, words("left"), { font: "space-grotesk" }),
      qr({ x: w - pad - q, y: (h - q) / 2, w: q, h: q }, { radius: 2.5 * u, shape: "dots" })] };
  },

  // A boarding pass with a stub.
  ticket: (k) => {
    const { w, h, b, u, pad, tall, p, look } = k, t = look.words, ink = readable(p), head = 11 * u, hole = 6 * u;
    const facts = (x: number, y: number, fw: number, fh: number): El[] => ([["plan", "{data}"], ["days", "{days}"], ["until", "{until}"]] as const).flatMap(([label, v], i) => [
      text({ x: x + (i * fw) / 3, y, w: fw / 3 - 1, h: fh * 0.4 }, label === "until" ? t.until.replace("{until}", "").trim() : label === "days" ? look.words.days : "eSIM", { size: 5.5 * u, color: "#94A3B8", upper: true, spacing: 0.05, font: "manrope", valign: "bottom" }),
      text({ x: x + (i * fw) / 3, y: y + fh * 0.42, w: fw / 3 - 1, h: fh * 0.58 }, v, { size: 7.6 * u, weight: 700, font: "manrope" })]);
    const top: El[] = [shape({ x: -b, y: -b, w: w + 2 * b, h: head + b }, "rect", { fill: p })];
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.4), cut = h - q - 2 * pad;
      return { elements: [...top, ...k.logo({ x: pad, y: 2.2 * u, w: w - 2 * pad, h: head - 4.4 * u }, p, "center", "manrope"),
        ...stack({ x: pad, y: head + 2.5 * u, w: w - 2 * pad, h: cut - head - 15 * u }, [[1, t.gift, { size: 7.5 * u, color: ink, weight: 600 }], [2, "{plan}", { size: 13 * u, weight: 700 }], [1.6, t.scan, { size: 6.5 * u, color: "#64748B" }]], { font: "manrope" }),
        ...facts(pad, cut - 11.5 * u, w - 2 * pad, 9 * u),
        shape({ x: pad, y: cut - 0.25, w: w - 2 * pad, h: 0.5 }, "line", { stroke: "#94A3B8", stroke_w: 0.35, dash: 1.6 }),
        shape({ x: -hole / 2, y: cut - hole / 2, w: hole, h: hole }, "ellipse", { fill: p }), shape({ x: w - hole / 2, y: cut - hole / 2, w: hole, h: hole }, "ellipse", { fill: p }),
        qr({ x: (w - q) / 2, y: cut + pad, w: q, h: q }, { quiet: 1 })] };
    }
    const q = Math.min(h - head - 2 * pad - 4 * u, w * 0.36), cut = w - q - 2 * pad;
    return { elements: [...top, ...k.logo({ x: pad, y: 2.2 * u, w: cut - 2 * pad, h: head - 4.4 * u }, p, "left", "manrope"),
      text({ x: cut + 1, y: 2.2 * u, w: w - cut - pad, h: head - 4.4 * u }, t.no, { size: 8 * u, weight: 700, color: inkOn(p), align: "right", valign: "middle", font: "manrope" }),
      ...stack({ x: pad, y: head + 2.5 * u, w: cut - 2 * pad, h: h - head - pad - 13.5 * u }, [[1, t.gift, { size: 7 * u, color: ink, weight: 600 }], [2, "{plan}", { size: 13 * u, weight: 700 }], [1.6, t.scan, { size: 6.2 * u, color: "#64748B" }]], { font: "manrope" }),
      ...facts(pad, h - pad - 9 * u, cut - 2 * pad, 9 * u),
      shape({ x: cut - 0.25, y: head + 1.5 * u, w: 0.5, h: h - head - 3 * u }, "line", { stroke: "#94A3B8", stroke_w: 0.35, dash: 1.6 }),
      shape({ x: cut - hole / 2, y: h - hole / 2, w: hole, h: hole }, "ellipse", { fill: p }),
      qr({ x: cut + pad, y: head + (h - head - q) / 2, w: q, h: q }, { quiet: 1 })] };
  },

  // Full colour, one big code, made to be seen from across a counter.
  poster: (k) => {
    const { w, h, u, pad, tall, p, deep, look } = k, t = look.words, on = contrast("#FFFFFF", p) >= 2.6 ? "#FFFFFF" : "#0F172A", soft = mix(p, on, 0.82);
    const back: El[] = [shape({ x: -w * 0.35, y: h * 0.55, w: w * 0.9, h: w * 0.9 }, "ellipse", { fill: on, opacity: 0.08 }), shape({ x: w * 0.55, y: -w * 0.35, w: w * 0.75, h: w * 0.75 }, "ellipse", { fill: on, opacity: 0.08 })];
    const bg = { color: p, color2: on === "#FFFFFF" ? deep : mix(p, "#FFFFFF", 0.3), angle: 70 };
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.46), y = h * 0.3;
      return { background: bg, elements: [...back, ...k.logo({ x: pad, y: pad, w: w - 2 * pad, h: 7 * u }, p, "center", "poppins"),
        text({ x: pad, y: pad + 8 * u, w: w - 2 * pad, h: y - pad - 10 * u }, t.headline, { font: "poppins", weight: 700, size: 15 * u, color: on, align: "center", valign: "middle", line: 1.1 }),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { radius: 3 * u, shape: "rounded", icon: !!look.brand.icon_url }),
        ...stack({ x: pad, y: y + q + 2 * u, w: w - 2 * pad, h: h - y - q - 2 * u - pad }, [[1.6, "{plan}", { size: 11 * u, weight: 600 }], [1, t.plan, { size: 8 * u, color: soft }], [1, t.until, { size: 7 * u, color: soft }]], { font: "poppins", color: on, align: "center" })] };
    }
    const q = Math.min(h - 2 * pad, w * 0.44), tw = w - q - 3 * pad;
    return { background: bg, elements: [...back, ...k.logo({ x: pad, y: pad, w: tw, h: 7 * u }, p, "left", "poppins"),
      ...stack({ x: pad, y: pad + 9 * u, w: tw, h: h - 2 * pad - 9 * u }, [[3, t.headline, { size: 15 * u, weight: 700, line: 1.08 }], [1.5, "{plan}", { size: 9 * u, weight: 600 }], [1, t.plan, { size: 7.5 * u, color: soft }], [1, t.until, { size: 6.5 * u, color: soft }]], { font: "poppins", color: on }),
      qr({ x: w - pad - q, y: (h - q) / 2, w: q, h: q }, { radius: 3 * u, shape: "rounded", icon: !!look.brand.icon_url })] };
  },

  // Ivory, a serif and a fine double line, like an invitation.
  elegant: (k) => {
    const { w, h, u, pad, tall, look } = k, t = look.words, gold = "#A98545", ink = "#2A2520", ivory = "#FBF7EE";
    const m = Math.max(2.4, 2.6 * u), frame: El[] = [shape({ x: m, y: m, w: w - 2 * m, h: h - 2 * m }, "rect", { stroke: gold, stroke_w: 0.3 * Math.min(u, 2) }), shape({ x: m + 0.9 * u, y: m + 0.9 * u, w: w - 2 * m - 1.8 * u, h: h - 2 * m - 1.8 * u }, "rect", { stroke: gold, stroke_w: 0.12 * Math.min(u, 2) })];
    const e = m + 3.2 * u, font = "cormorant-garamond";
    if (tall) {
      const q = Math.min(w - 2 * e - 4 * u, h * 0.38), y = h - e - q;
      return { background: { color: ivory }, elements: [...frame, ...k.logo({ x: e, y: e, w: w - 2 * e, h: 6.5 * u }, ivory, "center", font),
        ...stack({ x: e, y: e + 7.5 * u, w: w - 2 * e, h: y - e - 9 * u }, [[1, t.gift, { size: 9.5 * u, color: gold, weight: 600 }], [2, "{plan}", { size: 17 * u, weight: 600 }], [0.9, t.plan, { size: 9.5 * u }], [1.5, t.scan, { size: 8 * u, color: "#6B6258" }], [0.9, t.until, { size: 8 * u, color: gold, weight: 600 }]], { font, color: ink, align: "center", line: 1.05 }),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { back: null, color: ink, quiet: 1 })] };
    }
    const q = Math.min(h - 2 * e - 2 * u, w * 0.36), tw = w - q - 2 * e - pad;
    return { background: { color: ivory }, elements: [...frame, ...k.logo({ x: e, y: e, w: tw, h: 6.5 * u }, ivory, "left", font),
      ...stack({ x: e, y: e + 8 * u, w: tw, h: h - 2 * e - 8 * u }, [[1, t.gift, { size: 9 * u, color: gold, weight: 600 }], [2.3, "{plan}", { size: 17 * u, weight: 600 }], [1, t.plan, { size: 9.5 * u }], [1.7, t.scan, { size: 7.5 * u, color: "#6B6258" }], [0.9, t.until, { size: 7.5 * u, color: gold, weight: 600 }]], { font, color: ink, line: 1.05 }),
      qr({ x: w - e - q, y: (h - q) / 2, w: q, h: q }, { back: null, color: ink, quiet: 1 })] };
  },

  // The allowance as the picture.
  bold: (k) => {
    const { w, h, b, u, pad, tall, p, look } = k, t = look.words, ink = readable(p), font = "outfit";
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.4), y = h - pad - q;
      return { elements: [shape({ x: -b, y: -b, w: w + 2 * b, h: 3 * u + b }, "rect", { fill: p }), ...k.logo({ x: pad, y: pad + 3 * u, w: w - 2 * pad, h: 6.5 * u }, "#FFFFFF", "left", font),
        ...stack({ x: pad, y: pad + 11 * u, w: w - 2 * pad, h: y - pad - 13 * u }, [[3.4, "{data}", { size: 34 * u, weight: 700, color: ink, line: 1 }], [1.1, "{days}", { size: 12 * u, weight: 600 }], [1.2, "{plan}", { size: 8.5 * u, color: "#475569" }], [1.3, t.scan, { size: 6.8 * u, color: "#64748B" }], [0.8, t.until, { size: 6.8 * u, weight: 600 }]], { font }),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { quiet: 1, eyes: ink, shape: "rounded" })] };
    }
    const q = Math.min(h - 2 * pad, w * 0.4), tw = w - q - 3 * pad;
    return { elements: [shape({ x: -b, y: -b, w: 2.4 * u + b, h: h + 2 * b }, "rect", { fill: p }), ...k.logo({ x: pad + 1.5 * u, y: pad, w: tw - 1.5 * u, h: 6.5 * u }, "#FFFFFF", "left", font),
      ...stack({ x: pad + 1.5 * u, y: pad + 8 * u, w: tw - 1.5 * u, h: h - 2 * pad - 8 * u }, [[3.2, "{data}", { size: 32 * u, weight: 700, color: ink, line: 1 }], [1.1, "{days}", { size: 11 * u, weight: 600 }], [1.1, "{plan}", { size: 7.5 * u, color: "#475569" }], [1.6, t.scan, { size: 6.2 * u, color: "#64748B" }], [0.9, t.until, { size: 6.2 * u, weight: 600 }]], { font }),
      qr({ x: w - pad - q, y: (h - q) / 2, w: q, h: q }, { quiet: 1, eyes: ink, shape: "rounded" })] };
  },

  // Light tints of the partner's colour in big round shapes.
  soft: (k) => {
    const { w, h, u, pad, tall, p, look } = k, t = look.words, ink = readable(p, mix("#FFFFFF", p, 0.1)), pale = mix("#FFFFFF", p, 0.1), font = "sora", big = Math.max(w, h);
    const back: El[] = [shape({ x: -big * 0.22, y: -big * 0.3, w: big * 0.62, h: big * 0.62 }, "ellipse", { fill: mix("#FFFFFF", p, 0.2) }), shape({ x: w - big * 0.34, y: h - big * 0.3, w: big * 0.58, h: big * 0.58 }, "ellipse", { fill: mix("#FFFFFF", p, 0.28) })];
    if (tall) {
      const q = Math.min(w - 2 * pad, h * 0.42), y = h - pad - q;
      return { background: { color: pale }, corner: 4, elements: [...back, ...k.logo({ x: pad, y: pad, w: w - 2 * pad, h: 6.5 * u }, pale, "center", font),
        ...stack({ x: pad, y: pad + 8.5 * u, w: w - 2 * pad, h: y - pad - 10.5 * u }, [[1, t.gift, { size: 7.5 * u, color: ink, weight: 600 }], [2.3, "{plan}", { size: 12.5 * u, weight: 700 }], [1, t.plan, { size: 8 * u, color: "#475569" }], [1.6, t.scan, { size: 6.5 * u, color: "#475569" }], [0.9, t.until, { size: 6.5 * u, weight: 600 }]], { font, align: "center" }),
        qr({ x: (w - q) / 2, y, w: q, h: q }, { radius: 4 * u, shape: "dots" })] };
    }
    const q = Math.min(h - 2 * pad, w * 0.42), tw = w - q - 3 * pad;
    return { background: { color: pale }, corner: 4, elements: [...back, qr({ x: pad, y: (h - q) / 2, w: q, h: q }, { radius: 4 * u, shape: "dots" }),
      ...k.logo({ x: 2 * pad + q, y: pad, w: tw, h: 6.5 * u }, pale, "left", font),
      ...stack({ x: 2 * pad + q, y: pad + 9 * u, w: tw, h: h - 2 * pad - 9 * u }, [[1, t.gift, { size: 6.8 * u, color: ink, weight: 600 }], [2.6, "{plan}", { size: 12 * u, weight: 700 }], [1, t.plan, { size: 7.5 * u, color: "#475569" }], [1.8, t.scan, { size: 6 * u, color: "#475569" }], [0.9, t.until, { size: 6 * u, weight: 600 }]], { font })] };
  },

  // A wide border in the partner's colour around a white card.
  frame: (k) => {
    const { w, h, u, tall, p, look } = k, t = look.words, ink = readable(p), m = Math.max(3, 3.4 * u), e = m + 3 * u, font = "montserrat";
    const card = shape({ x: m, y: m, w: w - 2 * m, h: h - 2 * m }, "rect", { fill: "#FFFFFF", radius: 2.5 * u });
    if (tall) {
      const q = Math.min(w - 2 * e, h * 0.4), y = e + 8 * u;
      return { background: { color: p }, elements: [card, ...k.logo({ x: e, y: e, w: w - 2 * e, h: 6.2 * u }, "#FFFFFF", "center", font), qr({ x: (w - q) / 2, y, w: q, h: q }, { quiet: 1, color: readable(p, "#FFFFFF", 7) }),
        ...stack({ x: e, y: y + q + 1.5 * u, w: w - 2 * e, h: h - y - q - 1.5 * u - e }, [[2, "{plan}", { size: 12 * u, weight: 700 }], [1, t.plan, { size: 8 * u, color: "#475569" }], [1.6, t.scan, { size: 6.5 * u, color: "#64748B" }], [0.9, t.until, { size: 6.5 * u, weight: 600, color: ink }]], { font, align: "center" })] };
    }
    const q = Math.min(h - 2 * e, w * 0.4), tw = w - q - 2 * e - 3 * u;
    return { background: { color: p }, elements: [card, qr({ x: e, y: (h - q) / 2, w: q, h: q }, { quiet: 1, color: readable(p, "#FFFFFF", 7) }), ...k.logo({ x: e + q + 3 * u, y: e, w: tw, h: 6.5 * u }, "#FFFFFF", "left", font),
      ...stack({ x: e + q + 3 * u, y: e + 8 * u, w: tw, h: h - 2 * e - 8 * u }, [[1, t.gift, { size: 6.8 * u, color: ink, weight: 600 }], [2.4, "{plan}", { size: 12 * u, weight: 700 }], [1, t.plan, { size: 7.5 * u, color: "#475569" }], [1.8, t.scan, { size: 6 * u, color: "#64748B" }], [0.9, t.until, { size: 6 * u, weight: 600 }]], { font })] };
  },

  // Just the code and two lines: for stickers and packaging.
  label: (k) => {
    const { w, h, u, look } = k, t = look.words, m = Math.max(2.5, 3 * Math.min(u, 1.5)), q = Math.min(w - 2 * m, (h - 2 * m) * 0.72), rest = h - 2 * m - q;
    return { elements: [qr({ x: (w - q) / 2, y: m, w: q, h: q }, { quiet: 1, icon: !!look.brand.icon_url, shape: "rounded" }),
      ...stack({ x: m, y: m + q + rest * 0.08, w: w - 2 * m, h: rest * 0.92 }, [[1.3, "{plan}", { size: Math.max(6, rest * 1.05), weight: 700 }], [1, t.until, { size: Math.max(5, rest * 0.75), color: "#475569" }]], { align: "center" })] };
  },

  // For the partner's own artwork: only the code and the plan, ready to be moved into place.
  blank: (k) => {
    const { w, h, u, pad } = k, q = Math.min(w, h) * 0.5;
    return { elements: [qr({ x: w - pad - q, y: h - pad - q, w: q, h: q }, { radius: 1.5 * u }), text({ x: pad, y: pad, w: w - 2 * pad, h: 8 * u }, "{plan}", { size: 13 * u, weight: 700, valign: "middle" })] };
  },
};
