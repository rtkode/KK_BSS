/** The builder's layout and the changes made to it (pure functions, easy to undo). */

export type Field = {
  key: string; label: string; type: string; default?: unknown; help?: string | null; group?: string | null;
  options?: string[]; max_length?: number | null; min?: number | null; max?: number | null; step?: number | null;
  unit?: string | null; fields?: Field[]; max_items?: number;
};
export type BlockSpec = {
  type: string; label: string; group: string; icon?: string | null; description?: string | null;
  places: Area[]; pages: string[]; max?: number | null; core?: boolean; fields: Field[];
};
export type PageSpec = { key: string; label: string; route: string; core?: string | null };
export type Preset = { key: string; name: string; description?: string | null; layout: Layout };
export type Spec = { pages: PageSpec[]; custom_pages: number; theme: Field[]; style: Field[]; blocks: BlockSpec[]; presets: Preset[] };

export type Area = "top" | "page" | "bottom";
export type Block = { id: string; type: string; props: Record<string, unknown>; style: Record<string, unknown>; hidden?: boolean };
export type Page = { key: string; slug?: string; title?: string; nav?: boolean; description?: string; blocks: Block[] };
export type Layout = { v?: number; theme: Record<string, unknown>; top: Block[]; bottom: Block[]; pages: Page[] };

/** Where a block goes: an area, and for "page" which page (its index in layout.pages). */
export type Spot = { area: Area; page: number; index: number };

export const newId = () => "b" + Math.random().toString(16).slice(2, 10);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

export function listOf(l: Layout, area: Area, page: number): Block[] {
  return area === "top" ? l.top : area === "bottom" ? l.bottom : l.pages[page]?.blocks ?? [];
}

export function find(l: Layout, id: string): (Spot & { block: Block }) | null {
  for (const area of ["top", "bottom"] as const) {
    const i = l[area].findIndex((b) => b.id === id);
    if (i >= 0) return { area, page: -1, index: i, block: l[area][i]! };
  }
  for (let p = 0; p < l.pages.length; p++) {
    const blocks = l.pages[p]!.blocks;
    const i = blocks.findIndex((b) => b.id === id);
    if (i >= 0) return { area: "page", page: p, index: i, block: blocks[i]! };
  }
  return null;
}

function withList(l: Layout, area: Area, page: number, f: (list: Block[]) => Block[]): Layout {
  if (area === "top") return { ...l, top: f([...l.top]) };
  if (area === "bottom") return { ...l, bottom: f([...l.bottom]) };
  return { ...l, pages: l.pages.map((p, i) => (i === page ? { ...p, blocks: f([...p.blocks]) } : p)) };
}

/** Whether a block of this kind may go to that spot (its places, its pages, its limit). */
export function allowed(spec: Spec, l: Layout, type: string, spot: { area: Area; page: number }, moving?: string): boolean {
  const bs = spec.blocks.find((b) => b.type === type);
  if (!bs || !bs.places.includes(spot.area)) return false;
  if (bs.core) return false;
  if (spot.area === "page") {
    const pg = l.pages[spot.page];
    if (!pg) return false;
    if (bs.pages.length && !bs.pages.includes(pg.key)) return false;
  }
  if (bs.max) {
    const n = listOf(l, spot.area, spot.page).filter((b) => b.type === type && b.id !== moving).length;
    if (n >= bs.max) return false;
  }
  return true;
}

/** A new block's look, for blocks that read best with one (a dark announcement bar ...). */
const STARTING_STYLE: Record<string, Record<string, unknown>> = {
  announcement: { bg: "dark", pad_top: "none", pad_bottom: "none" },
  footer: { bg: "dark" },
  stats: { bg: "primary", align: "center" },
  countdown: { bg: "accent", align: "center" },
};

export function makeBlock(type: string): Block {
  return { id: newId(), type, props: {}, style: { ...(STARTING_STYLE[type] ?? {}) } };
}

export function insert(l: Layout, block: Block, spot: Spot): Layout {
  return withList(l, spot.area, spot.page, (list) => { list.splice(Math.min(spot.index, list.length), 0, block); return list; });
}

export function remove(l: Layout, id: string): Layout {
  const at = find(l, id);
  return at ? withList(l, at.area, at.page, (list) => list.filter((b) => b.id !== id)) : l;
}

export function move(l: Layout, id: string, spot: Spot): Layout {
  const at = find(l, id);
  if (!at) return l;
  let index = spot.index;
  if (at.area === spot.area && at.page === (spot.area === "page" ? spot.page : -1) && at.index < index) index -= 1;
  return insert(remove(l, id), at.block, { ...spot, index });
}

export function nudge(l: Layout, id: string, by: -1 | 1): Layout {
  const at = find(l, id);
  if (!at) return l;
  const list = listOf(l, at.area, at.page);
  const to = at.index + by;
  if (to < 0 || to >= list.length) return l;
  return withList(l, at.area, at.page, (xs) => { [xs[at.index], xs[to]] = [xs[to]!, xs[at.index]!]; return xs; });
}

export function duplicate(l: Layout, id: string): [Layout, string | null] {
  const at = find(l, id);
  if (!at) return [l, null];
  const copy = { ...clone(at.block), id: newId() };
  return [insert(l, copy, { area: at.area, page: at.page, index: at.index + 1 }), copy.id];
}

export function update(l: Layout, id: string, f: (b: Block) => Block): Layout {
  const at = find(l, id);
  return at ? withList(l, at.area, at.page, (list) => list.map((b) => (b.id === id ? f(b) : b))) : l;
}

export function setValue(l: Layout, id: string, part: "props" | "style", key: string, value: unknown): Layout {
  return update(l, id, (b) => {
    const next = { ...b[part] };
    if (value === undefined || value === "" || value === null) delete next[key];
    else next[key] = value;
    return { ...b, [part]: next };
  });
}

/** A copied block, pasted with fresh ids. */
export const fresh = (b: Block): Block => ({ ...clone(b), id: newId() });

export function slugify(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

export function pageRoute(spec: Spec, p: Page | undefined): string {
  if (!p) return "#/";
  if (p.key === "custom") return `#/p/${p.slug}`;
  const ps = spec.pages.find((x) => x.key === p.key);
  return (ps?.route ?? "#/").replace("{country}", "_");
}

/** A field's value as the form shows it: what the block holds, else the default. */
export function valueOf(f: Field, values: Record<string, unknown>): unknown {
  const v = values[f.key];
  if (v !== undefined && v !== null) return v;
  if (f.default !== undefined && f.default !== null) return f.default;
  if (f.type === "boolean") return false;
  if (f.type === "list") return [];
  return "";
}

/* ---------------------------------------------------------------- undo and redo */

export type History = { past: Layout[]; now: Layout; future: Layout[]; tag: string | null; at: number };

export const startHistory = (l: Layout): History => ({ past: [], now: l, future: [], tag: null, at: 0 });

/** A change; changes with the same tag within a second (typing in one field) undo together. */
export function commit(h: History, next: Layout, tag: string | null = null): History {
  if (next === h.now) return h;
  const now = Date.now();
  if (tag && tag === h.tag && now - h.at < 1000) return { ...h, now: next, future: [], at: now };
  return { past: [...h.past.slice(-99), h.now], now: next, future: [], tag, at: now };
}
export const undo = (h: History): History =>
  h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, future: [h.now, ...h.future], tag: null, at: 0 } : h;
export const redo = (h: History): History =>
  h.future.length ? { past: [...h.past, h.now], now: h.future[0]!, future: h.future.slice(1), tag: null, at: 0 } : h;
