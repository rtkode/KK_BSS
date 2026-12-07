/** The builder's blocks, theme and starter layouts (public/storefront.json, written from
 *  scripts/spec.mjs) and the layout the shop shows. */
import raw from "../public/storefront.json";
import { live, store } from "@kit/store";

export type Field = {
  key: string; label: string; type: string; default?: unknown; options?: string[];
  min?: number; max?: number; fields?: Field[];
};
export type BlockSpec = { type: string; label: string; group: string; core?: boolean; fields: Field[] };
export type Block = { id: string; type: string; props: Record<string, unknown>; style: Record<string, unknown>; hidden?: boolean };
export type Page = { key: string; slug?: string; title?: string; nav?: boolean; description?: string; blocks: Block[] };
export type Layout = { v?: number; theme: Record<string, unknown>; top: Block[]; bottom: Block[]; pages: Page[] };
export type Area = "top" | "page" | "bottom";

type Spec = {
  pages: { key: string; label: string; route: string; core?: string }[];
  theme: Field[]; style: Field[]; blocks: BlockSpec[];
  presets: { key: string; name: string; layout: Layout }[];
};

export const spec = (raw as unknown as { builder: Spec }).builder;
const blocks = new Map(spec.blocks.map((b) => [b.type, b]));
const defaults = (fields: Field[]) => Object.fromEntries(fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
const blockDefaults = new Map(spec.blocks.map((b) => [b.type, defaults(b.fields)]));
const styleDefaults = defaults(spec.style);
const themeDefaults = defaults(spec.theme);

export const blockSpec = (type: string) => blocks.get(type);

/** A block's field: its value, else the spec's default. An empty text the partner cleared
 *  is left out by the server, so the default shows; "" in a value means "none". */
export function prop<T = string>(b: Block, key: string): T {
  const v = b.props[key];
  return (v === undefined || v === null ? blockDefaults.get(b.type)?.[key] : v) as T;
}
export const str = (b: Block, key: string) => String(prop<unknown>(b, key) ?? "");
export const style = <T = string>(b: Block, key: string): T => (b.style[key] ?? styleDefaults[key]) as T;
export const themeValue = <T = string>(l: Layout, key: string): T => (l.theme[key] ?? themeDefaults[key]) as T;

/** The layout from KK BSS, else (the template opened on its own) the first starter. */
export function shopLayout(): Layout {
  const l = store.layout as Layout | null | undefined;
  if (l && Array.isArray(l.pages)) return l;
  if (live) return { theme: {}, top: [], bottom: [], pages: [] };
  const want = new URLSearchParams(window.location.search).get("preset");
  return (spec.presets.find((p) => p.key === want) ?? spec.presets[0]).layout;
}
