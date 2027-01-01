/** Fonts for the vouchers. Words are turned into outlines with these files, for the preview and the
 *  PDF alike, so a printer needs no fonts and the paper shows exactly what the screen did. */
import type { Font } from "fontkit";

export const PRINT_FONTS: { id: string; name: string; weights: number[] }[] = [
  { id: "inter", name: "Inter", weights: [400, 500, 600, 700] }, { id: "poppins", name: "Poppins", weights: [400, 500, 600, 700] },
  { id: "montserrat", name: "Montserrat", weights: [400, 500, 600, 700] }, { id: "outfit", name: "Outfit", weights: [400, 500, 600, 700] },
  { id: "sora", name: "Sora", weights: [400, 500, 600, 700] }, { id: "manrope", name: "Manrope", weights: [400, 500, 600, 700] },
  { id: "space-grotesk", name: "Space Grotesk", weights: [400, 500, 600, 700] }, { id: "josefin-sans", name: "Josefin Sans", weights: [400, 500, 600, 700] },
  { id: "noto-sans", name: "Noto Sans", weights: [400, 500, 600, 700] },
  { id: "playfair-display", name: "Playfair Display", weights: [400, 500, 600, 700] }, { id: "dm-serif-display", name: "DM Serif Display", weights: [400] },
  { id: "cormorant-garamond", name: "Cormorant Garamond", weights: [400, 500, 600, 700] }, { id: "lora", name: "Lora", weights: [400, 500, 600, 700] },
];

const FILES = {
  ...import.meta.glob<string>("/node_modules/@fontsource/{inter,poppins,montserrat,outfit,sora,manrope,space-grotesk,josefin-sans,noto-sans,playfair-display,dm-serif-display,cormorant-garamond,lora}/files/*-{latin,latin-ext}-{400,500,600,700}-normal.woff", { query: "?url", import: "default" }),
  ...import.meta.glob<string>("/node_modules/@fontsource/noto-sans/files/noto-sans-{cyrillic,cyrillic-ext,greek,vietnamese,devanagari}-{400,500,600,700}-normal.woff", { query: "?url", import: "default" }),
};
const EXTRA = ["cyrillic", "cyrillic-ext", "greek", "vietnamese", "devanagari"];
const loaded = new Map<string, Promise<Font | null>>();
const ready = new Map<string, Font | null>();

const keyOf = (font: string, subset: string, weight: number) => `/node_modules/@fontsource/${font}/files/${font}-${subset}-${weight}-normal.woff`;

function load(key: string) {
  let p = loaded.get(key);
  if (!p) {
    p = (async () => {
      const url = FILES[key];
      if (!url) return null;
      const [{ create }, bytes] = await Promise.all([import("fontkit"), url().then((u) => fetch(u)).then((r) => { if (!r.ok) throw new Error("font"); return r.arrayBuffer(); })]);
      return create(new Uint8Array(bytes)) as Font;
    })().then((f) => { ready.set(key, f); return f; }, (e) => { loaded.delete(key); throw e; });
    loaded.set(key, p);
  }
  return p;
}

const def = (id: string) => PRINT_FONTS.find((f) => f.id === id) ?? PRINT_FONTS[0]!;
/** The nearest weight the font has. */
export const weightOf = (id: string, want: number) => def(id).weights.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));

/** The files that may hold a letter, best first. */
function chain(id: string, weight: number) {
  const d = def(id), w = weightOf(d.id, weight);
  const own = [keyOf(d.id, "latin", w), keyOf(d.id, "latin-ext", w)];
  const noto = ["latin", "latin-ext", ...EXTRA].map((s) => keyOf("noto-sans", s, weight));
  return [...own, ...noto.filter((k) => !own.includes(k))];
}

const has = (f: Font | null | undefined, cp: number) => !!f && f.hasGlyphForCodePoint(cp);
const blank = (cp: number) => cp === 0x200b || cp === 0x200d || cp === 0xfe0f || cp === 0xad;

/** Loads what these words need: the font itself, and others only for letters it lacks. */
export async function needFont(id: string, weight: number, words: string) {
  const keys = chain(id, weight);
  await load(keys[0]!);
  const cps = new Set([...words].map((c) => c.codePointAt(0)!));
  for (const k of keys) {
    const left = [...cps].filter((cp) => cp > 32 && !blank(cp) && !keys.some((x) => has(ready.get(x), cp)));
    if (!left.length) return;
    if (!ready.has(k)) await load(k);
  }
}

export type Run = { font: Font; words: string };
/** The words cut where the font file changes, and the letters no file has. */
export function runsOf(id: string, weight: number, words: string): { runs: Run[]; missing: string[] } {
  const keys = chain(id, weight);
  const first = ready.get(keys[0]!);
  const runs: Run[] = [], missing: string[] = [];
  if (!first) return { runs, missing };
  for (const c of words) {
    const cp = c.codePointAt(0)!;
    if (blank(cp)) continue;
    let font = runs.length && has(runs[runs.length - 1]!.font, cp) && !has(first, cp) ? runs[runs.length - 1]!.font : undefined;
    font ??= keys.map((k) => ready.get(k)).find((f) => has(f, cp)) ?? undefined;
    if (!font) { if (cp > 32) missing.push(c); continue; }
    const last = runs[runs.length - 1];
    if (last && last.font === font) last.words += c; else runs.push({ font, words: c });
  }
  return { runs, missing };
}

export const mainFont = (id: string, weight: number) => ready.get(chain(id, weight)[0]!) ?? null;
