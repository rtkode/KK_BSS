/**
 * /storefronts/:tenantId/builder: the drag-and-drop storefront builder.
 *
 * The left side holds the blocks to add, the page's layers, the shop's pages and its theme; the
 * middle is the shop itself (a preview link in a frame, see studio/src/builder.ts in the
 * templates) drawing the layout being edited; the right side edits the selected block. Blocks
 * are dragged from the left onto the page or within the layers list, moved with their handle on
 * the page, or added with a click. Changes save as a draft by themselves; Publish puts them live.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ClipboardPaste, Copy, ExternalLink, Eye, EyeOff, History as HistoryIcon, LayoutTemplate, Monitor, Plus, Redo2, Rocket,
  RotateCcw, Smartphone, Tablet, Trash2, Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { HelpButton } from "@/modules/help/HelpCenter";
import { useT } from "@/i18n";
import { Alert, Badge, Button, FullPageSpinner, Modal, cx, fmtDate } from "@/ui";
import { shopKeys } from "../storefronts";
import { FieldInput, INPUT, PickersCtx, useLabels, type Asset, type Pickers } from "./fields";
import { BlockIcon } from "./icons";
import {
  allowed, commit, duplicate, find, fresh, insert, listOf, makeBlock, move, nudge, pageRoute, redo, remove, setValue, slugify,
  startHistory, undo, update, valueOf, type Area, type Block, type BlockSpec, type Field, type History, type Layout, type Page, type Spec,
} from "./model";

type BuilderData = Schemas["BuilderOut"];
type Device = "desktop" | "tablet" | "phone";
const WIDTH: Record<Device, number> = { desktop: 1280, tablet: 820, phone: 390 };
type Rect = { id: string; area: Area; type: string; top: number; bottom: number };
type Payload = { kind: "new"; type: string } | { kind: "move"; id: string };
type Target = { area: Area; page: number; index: number; via: "canvas" | "layers"; y?: number };
type Drag = { payload: Payload; x: number; y: number; target: Target | null; fromFrame?: boolean };
const CLIP = "kk.builder.clipboard";

/** Back from the builder: the shop page it was opened from (inside the partner, when it was). */
const shopHome = (tenantId: string, fromPartner: boolean) => fromPartner ? `/network/${tenantId}?tab=storefront` : `/storefronts/${tenantId}`;

export function BuilderPage() {
  const { tenantId = "" } = useParams();
  const fromPartner = useSearchParams()[0].get("from") === "partner";
  const q = useQuery({
    queryKey: ["storefront-builder", tenantId],
    queryFn: () => call(api.GET("/api/v1/storefronts/{tenant_id}/builder", { params: { path: { tenant_id: tenantId } } })),
    refetchOnWindowFocus: false, staleTime: Infinity,
  });
  const t = useT();
  if (q.isPending) return <FullPageSpinner />;
  if (q.error) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-10">
        <Alert>{q.error.message}</Alert>
        <Link to={shopHome(tenantId, fromPartner)} className="text-sm font-semibold text-brand">← {t("builder.backToShop")}</Link>
      </div>
    );
  }
  return <Editor key={q.data.tenant_id} data={q.data} />;
}

function Editor({ data: initial }: { data: BuilderData }) {
  const fromPartner = useSearchParams()[0].get("from") === "partner";
  const t = useT();
  const { tx } = useLabels();
  const qc = useQueryClient();
  const spec = initial.spec as unknown as Spec;
  const tenantId = initial.tenant_id;
  const [data, setData] = useState(initial);
  const [hist, setHist] = useState<History>(() => startHistory(initial.draft as unknown as Layout));
  const layout = hist.now;
  const [pageIdx, setPageIdx] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [device, setDevice] = useState<Device>("desktop");
  const [tab, setTab] = useState<"add" | "layers" | "pages" | "theme">("add");
  const [save, setSave] = useState<{ state: "saved" | "dirty" | "saving" | "error"; error?: string }>({ state: "saved" });
  const [changed, setChanged] = useState(initial.changed);
  const [modal, setModal] = useState<null | "starters" | "history" | "publish" | "page">(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [clip, setClip] = useState<Block | null>(() => { try { return JSON.parse(localStorage.getItem(CLIP) ?? "null") as Block | null; } catch { return null; } });
  const edit = data.can_manage;
  const page: Page = layout.pages[pageIdx] ?? layout.pages[0] ?? { key: "home", blocks: [] };
  const route = pageRoute(spec, page);
  const sel = selected ? find(layout, selected) : null;

  const change = useCallback((f: (l: Layout) => Layout, tag: string | null = null) => {
    if (!edit) return;
    setHist((h) => commit(h, f(h.now), tag));
  }, [edit]);

  /* ---------------------------------------------------------------- saving */
  const first = useRef(true);
  const saveDraft = useMutation({
    mutationFn: (l: Layout) => call(api.PUT("/api/v1/storefronts/{tenant_id}/builder/draft", { params: { path: { tenant_id: tenantId } }, body: { layout: l } })),
  });
  const pending = useRef<Layout | null>(null);
  const flush = useCallback(async () => {
    const l = pending.current;
    if (!l) return true;
    pending.current = null;
    setSave({ state: "saving" });
    try {
      const r = await saveDraft.mutateAsync(l);
      setChanged(r.changed);
      setSave(pending.current ? { state: "dirty" } : { state: "saved" });
      void qc.invalidateQueries({ queryKey: shopKeys.one(tenantId) });
      return true;
    } catch (e) {
      setSave({ state: "error", error: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }, [saveDraft, qc, tenantId]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!edit) return;
    pending.current = layout;
    setSave({ state: "dirty" });
    const timer = window.setTimeout(() => void flush(), 1200);
    return () => window.clearTimeout(timer);
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (pending.current) { e.preventDefault(); } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const reload = (d: BuilderData) => {
    setData(d);
    setChanged(d.changed);
    setHist((h) => commit(h, d.draft as unknown as Layout));
    first.current = true; // the server's copy: no need to save it back
    pending.current = null;
    setSave({ state: "saved" });
    void qc.invalidateQueries({ queryKey: shopKeys.all });
  };
  const path = { params: { path: { tenant_id: tenantId } } };
  const publish = useMutation({
    mutationFn: async (note: string) => {
      if (!(await flush())) throw new Error(t("builder.fixFirst"));
      return call(api.POST("/api/v1/storefronts/{tenant_id}/builder/publish", { ...path, body: { note: note || null } }));
    },
    onSuccess: (d) => { reload(d); setModal(null); },
  });
  const discard = useMutation({
    mutationFn: () => call(api.POST("/api/v1/storefronts/{tenant_id}/builder/discard", path)),
    onSuccess: reload,
  });
  const restore = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/storefronts/{tenant_id}/builder/history/{layout_id}/restore", { params: { path: { tenant_id: tenantId, layout_id: id } } })),
    onSuccess: (d) => { reload(d); setModal(null); },
  });

  /* ---------------------------------------------------------------- shop data for pickers */
  const shopData = useQuery({
    queryKey: ["storefront-builder-shelf", tenantId],
    queryFn: async () => {
      const get = async (p: string) => {
        const r = await fetch(`${data.store_api}${p}?preview=${encodeURIComponent(data.preview_token)}`, { credentials: "omit" });
        return r.ok ? r.json() : [];
      };
      const [dests, cats] = await Promise.all([get("/destinations"), get("/catalogues")]);
      return {
        countries: (dests as { code: string; name: string }[]).map((d) => ({ code: d.code, name: d.name })),
        catalogues: (cats as { id: string; name: string; kind: string }[]).map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      };
    },
    staleTime: 5 * 60_000, retry: false,
  });
  const [assets, setAssets] = useState<Asset[]>(initial.assets);
  const pickers: Pickers = useMemo(() => ({
    assets,
    disabled: !edit,
    countries: shopData.data?.countries ?? null,
    catalogues: shopData.data?.catalogues ?? null,
    upload: async (f: File) => {
      const body = new FormData();
      body.append("file", f);
      const a = await call(api.POST("/api/v1/storefronts/{tenant_id}/builder/assets", { ...path, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
      setAssets((xs) => [a, ...xs]);
      return a;
    },
  }), [assets, edit, shopData.data]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------------------------------------------------------- the frame */
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const rects = useRef<Rect[]>([]);
  const [ready, setReady] = useState(false);
  const [stageW, setStageW] = useState(1000);
  // The stage appears only once the builder has loaded, so watch it through a callback ref.
  const observer = useRef<ResizeObserver | null>(null);
  const stageRef = useCallback((el: HTMLDivElement | null) => {
    stage.current = el;
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    setStageW(el.clientWidth);
    const ro = new ResizeObserver(() => setStageW(el.clientWidth));
    ro.observe(el);
    observer.current = ro;
  }, []);
  const scale = Math.min(1, (stageW - 32) / WIDTH[device]);
  const src = useMemo(() => {
    const u = new URL(data.preview_url, window.location.origin);
    u.searchParams.set("embed", "1");
    u.searchParams.set("builder", "1");
    u.hash = "#/";
    return u.toString();
  }, [data.preview_url]);
  const send = useCallback((m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(m, "*"), []);
  useEffect(() => {
    if (ready) send({ type: "kk-builder-layout", layout, route, selected: selected ?? "", device });
  }, [ready, layout, route, selected, device, send]);

  const doAction = useCallback((id: string, action: string) => {
    if (action === "up" || action === "down") change((l) => nudge(l, id, action === "up" ? -1 : 1));
    else if (action === "delete") { change((l) => remove(l, id)); setSelected(null); }
    else if (action === "hide") change((l) => update(l, id, (b) => ({ ...b, hidden: !b.hidden || undefined })));
    else if (action === "duplicate") {
      let made: string | null = null;
      change((l) => { const [n, nid] = duplicate(l, id); made = nid; return n; });
      if (made) setSelected(made);
    }
  }, [change]);

  /* ---------------------------------------------------------------- dragging */
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const typeOf = (p: Payload) => (p.kind === "new" ? p.type : find(layout, p.id)?.block.type ?? "");
  const canvasTarget = (x: number, y: number, p: Payload): Target | null => {
    const fr = frame.current?.getBoundingClientRect();
    if (!fr || x < fr.left || x > fr.right || y < fr.top - 40 || y > fr.bottom + 40) return null;
    const iy = (y - fr.top) / scale;
    const kind = typeOf(p);
    const gaps: { area: Area; index: number; y: number }[] = [];
    const byArea = new Map<Area, Rect[]>();
    for (const r of rects.current) byArea.set(r.area, [...(byArea.get(r.area) ?? []), r]);
    for (const [area, list] of byArea) {
      const only = list.length === 1 ? list[0]! : null;
      if (only?.id.startsWith("__empty")) { gaps.push({ area, index: 0, y: (only.top + only.bottom) / 2 }); continue; }
      list.forEach((r, i) => gaps.push({ area, index: i, y: r.top }));
      const last = list[list.length - 1];
      if (last) gaps.push({ area, index: list.length, y: last.bottom });
    }
    const ok = gaps.filter((g) => allowed(spec, layout, kind, { area: g.area, page: pageIdx }, p.kind === "move" ? p.id : undefined));
    if (!ok.length) return null;
    const best = ok.reduce((a, b) => (Math.abs(b.y - iy) < Math.abs(a.y - iy) ? b : a));
    return { area: best.area, page: best.area === "page" ? pageIdx : -1, index: best.index, via: "canvas", y: fr.top + best.y * scale };
  };
  const layersTarget = (x: number, y: number, p: Payload): Target | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const row = el?.closest<HTMLElement>("[data-layer-index]");
    const box = el?.closest<HTMLElement>("[data-layer-area]");
    if (!box) return null;
    const area = box.dataset.layerArea as Area;
    let index = listOf(layout, area, pageIdx).length;
    if (row) {
      const r = row.getBoundingClientRect();
      index = Number(row.dataset.layerIndex) + (y > r.top + r.height / 2 ? 1 : 0);
    }
    if (!allowed(spec, layout, typeOf(p), { area, page: pageIdx }, p.kind === "move" ? p.id : undefined)) return null;
    return { area, page: area === "page" ? pageIdx : -1, index, via: "layers" };
  };
  const targetAt = (x: number, y: number, p: Payload) => layersTarget(x, y, p) ?? canvasTarget(x, y, p);
  const drop = (d: Drag) => {
    const tg = d.target;
    if (!tg) return;
    const spot = { area: tg.area, page: tg.area === "page" ? pageIdx : -1, index: tg.index };
    if (d.payload.kind === "new") {
      const b = makeBlock(d.payload.type);
      change((l) => insert(l, b, spot));
      setSelected(b.id);
    } else {
      const id = d.payload.id;
      change((l) => move(l, id, spot));
      setSelected(id);
    }
  };
  // Scrolls the page while a block is held near the frame's top or bottom edge.
  useEffect(() => {
    if (!drag) return;
    const tick = window.setInterval(() => {
      const d = dragRef.current;
      const st = stage.current?.getBoundingClientRect();
      if (!d || !st || d.target?.via === "layers") return;
      if (d.x < st.left || d.x > st.right) return;
      if (d.y < st.top + 70) send({ type: "kk-builder-scroll", dy: -24 });
      else if (d.y > st.bottom - 70) send({ type: "kk-builder-scroll", dy: 24 });
    }, 30);
    return () => window.clearInterval(tick);
  }, [!!drag, send]); // eslint-disable-line react-hooks/exhaustive-deps

  const startPointerDrag = (payload: Payload, e: React.PointerEvent, onClick?: () => void) => {
    if (!edit || e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    let started = false;
    const moveH = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      send({ type: "kk-builder-measure" });
      setDrag({ payload, x: ev.clientX, y: ev.clientY, target: targetAt(ev.clientX, ev.clientY, payload) });
    };
    const up = () => {
      window.removeEventListener("pointermove", moveH);
      window.removeEventListener("pointerup", up);
      const d = dragRef.current;
      if (started && d) drop(d);
      else if (!started) onClick?.();
      setDrag(null);
    };
    window.addEventListener("pointermove", moveH);
    window.addEventListener("pointerup", up);
  };

  /* ---------------------------------------------------------------- messages from the shop */
  const handlers = useRef<(d: Record<string, unknown>) => void>(() => {});
  handlers.current = (d) => {
    if (d.type === "kk-builder-ready") setReady(true);
    else if (d.type === "kk-builder-rects") rects.current = (d.blocks as Rect[]) ?? [];
    else if (d.type === "kk-builder-select") { setSelected((d.id as string) || null); }
    else if (d.type === "kk-builder-action") doAction(String(d.id), String(d.action));
    else if (d.type === "kk-builder-edit") change((l) => setValue(l, String(d.id), "props", String(d.key), d.value), `edit:${d.id}:${d.key}`);
    else if (d.type === "kk-builder-drag" && edit) {
      const fr = frame.current?.getBoundingClientRect();
      if (!fr) return;
      const x = fr.left + Number(d.x) * scale, y = fr.top + Number(d.y) * scale;
      const payload: Payload = { kind: "move", id: String(d.id) };
      if (d.phase === "start") setDrag({ payload, x, y, target: null, fromFrame: true });
      else if (d.phase === "move") setDrag({ payload, x, y, target: targetAt(x, y, payload), fromFrame: true });
      else {
        const cur = dragRef.current;
        if (cur && d.phase === "end") drop({ ...cur, target: targetAt(x, y, payload) ?? cur.target });
        setDrag(null);
      }
    }
  };
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data || typeof e.data.type !== "string") return;
      handlers.current(e.data as Record<string, unknown>);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  useEffect(() => { if (selected && ready) send({ type: "kk-builder-scroll-to", id: selected }); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------------------------------------------------------- adding with a click */
  const addBlock = (type: string) => {
    const at = sel && sel.area === "page" ? sel : null;
    const bs = spec.blocks.find((b) => b.type === type);
    const spots: { area: Area; page: number; index: number }[] = [];
    if (at && at.page === pageIdx) spots.push({ area: "page", page: pageIdx, index: at.index + 1 });
    if (bs?.places.includes("page")) spots.push({ area: "page", page: pageIdx, index: page.blocks.length });
    if (bs?.places.includes("top")) spots.push({ area: "top", page: -1, index: type === "announcement" ? 0 : layout.top.length });
    if (bs?.places.includes("bottom")) spots.push({ area: "bottom", page: -1, index: layout.bottom.length });
    const spot = spots.find((s) => allowed(spec, layout, type, s));
    if (!spot) return false;
    const b = makeBlock(type);
    change((l) => insert(l, b, spot));
    setSelected(b.id);
    return true;
  };
  const paste = () => {
    if (!clip) return;
    const b = fresh(clip);
    const spot = sel ? { area: sel.area, page: sel.page, index: sel.index + 1 } : { area: "page" as Area, page: pageIdx, index: page.blocks.length };
    if (!allowed(spec, layout, b.type, spot)) return;
    change((l) => insert(l, b, spot));
    setSelected(b.id);
  };
  const copy = (b: Block) => { setClip(b); try { localStorage.setItem(CLIP, JSON.stringify(b)); } catch { /* full */ } };

  /* ---------------------------------------------------------------- keys */
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || modal) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); setHist((h) => (e.shiftKey ? redo(h) : undo(h))); }
      else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); setHist(redo); }
      else if (mod && e.key.toLowerCase() === "d" && selected) { e.preventDefault(); doAction(selected, "duplicate"); }
      else if (mod && e.key.toLowerCase() === "c" && sel) copy(sel.block);
      else if (mod && e.key.toLowerCase() === "v") paste();
      else if ((e.key === "Delete" || e.key === "Backspace") && sel && !spec.blocks.find((b) => b.type === sel.block.type)?.core) { e.preventDefault(); doAction(sel.block.id, "delete"); }
      else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && selected) { e.preventDefault(); doAction(selected, e.key === "ArrowUp" ? "up" : "down"); }
      else if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  /* ---------------------------------------------------------------- the screen */
  const selSpec = sel ? spec.blocks.find((b) => b.type === sel.block.type) : undefined;
  const label = (b: BlockSpec) => tx(b.label);
  const pageLabel = (p: Page) => (p.key === "custom" ? p.title ?? p.slug ?? "" : tx(spec.pages.find((x) => x.key === p.key)?.label ?? p.key));

  return (
    <PickersCtx.Provider value={pickers}>
      <div className="fixed inset-0 z-40 flex flex-col bg-slate-100 text-slate-900" style={drag ? { cursor: "grabbing", userSelect: "none" } : undefined}>
        {/* top bar */}
        <header data-tour="builder-bar" className="flex h-14 flex-none items-center gap-2 border-b border-slate-200 bg-white px-3">
          <Link to={shopHome(tenantId, fromPartner)} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100" title={t("builder.backToShop")}>
            <ArrowLeft className="size-4" /><span className="hidden max-w-[160px] truncate sm:inline">{data.shop_name}</span>
          </Link>
          <span className="mx-1 h-6 w-px bg-slate-200" />
          <select data-tour="builder-page" className={cx(INPUT, "w-auto max-w-[220px] py-1 font-medium")} value={pageIdx} onChange={(e) => { setPageIdx(Number(e.target.value)); setSelected(null); }} aria-label={t("builder.page")}>
            {layout.pages.map((p, i) => <option key={i} value={i}>{pageLabel(p)}</option>)}
          </select>
          <div data-tour="builder-device" className="mx-auto flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
            {([["desktop", Monitor], ["tablet", Tablet], ["phone", Smartphone]] as const).map(([d, I]) => (
              <button key={d} type="button" title={t(`builder.device.${d}`)} onClick={() => setDevice(d)}
                className={cx("rounded-md p-1.5 transition", device === d ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}><I className="size-4" /></button>
            ))}
          </div>
          <IconBtn title={`${t("builder.undo")} (Ctrl+Z)`} disabled={!hist.past.length || !edit} onClick={() => setHist(undo)}><Undo2 className="size-4" /></IconBtn>
          <IconBtn title={`${t("builder.redo")} (Ctrl+Shift+Z)`} disabled={!hist.future.length || !edit} onClick={() => setHist(redo)}><Redo2 className="size-4" /></IconBtn>
          <span className="mx-1 h-6 w-px bg-slate-200" />
          <SaveState s={save} />
          {edit && <IconBtn title={t("builder.starters")} onClick={() => setModal("starters")}><LayoutTemplate className="size-4" /></IconBtn>}
          <IconBtn title={t("builder.history")} onClick={() => setModal("history")}><HistoryIcon className="size-4" /></IconBtn>
          <a className="rounded-lg p-2 text-slate-600 hover:bg-slate-100" title={t("builder.previewTab")} target="_blank" rel="noreferrer"
            href={`${data.preview_url}&draft=1${route}`} onClick={() => void flush()}><ExternalLink className="size-4" /></a>
          <HelpButton className="ml-1" />
          {edit && (
            <Button data-tour="builder-publish" className="ml-1" busy={publish.isPending} disabled={!changed && save.state === "saved"} onClick={() => setModal("publish")}>
              <Rocket className="size-4" />{t("builder.publish")}
            </Button>
          )}
        </header>
        {save.state === "error" && <div className="flex-none bg-red-50 px-4 py-2 text-sm text-red-700">{t("builder.saveFailed")}: {save.error}</div>}
        {!edit && <div className="flex-none bg-amber-50 px-4 py-2 text-sm text-amber-800">{t("builder.readOnly")}</div>}

        <div className="flex min-h-0 flex-1">
          {/* left: add, layers, pages, theme */}
          <aside data-tour="builder-left" className="flex w-72 flex-none flex-col border-r border-slate-200 bg-white">
            <div className="grid flex-none grid-cols-4 gap-0.5 border-b border-slate-200 p-1.5">
              {(["add", "layers", "pages", "theme"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setTab(k)}
                  className={cx("rounded-md py-1.5 text-xs font-semibold transition", tab === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>{t(`builder.tab.${k}`)}</button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {tab === "add" && <Palette spec={spec} layout={layout} pageIdx={pageIdx} label={label} edit={edit}
                onPointerDown={(type, e) => startPointerDrag({ kind: "new", type }, e, () => addBlock(type))} />}
              {tab === "layers" && <Layers spec={spec} layout={layout} pageIdx={pageIdx} selected={selected} drag={drag} label={label}
                onSelect={setSelected} onAction={doAction}
                onPointerDown={(id, e) => startPointerDrag({ kind: "move", id }, e, () => setSelected(id))} />}
              {tab === "pages" && <Pages spec={spec} layout={layout} pageIdx={pageIdx} edit={edit} pageLabel={pageLabel}
                onOpen={(i) => { setPageIdx(i); setSelected(null); }} onAdd={() => setModal("page")}
                onChange={(f, tag) => change(f, tag)} onRemoved={(i) => { if (i <= pageIdx) setPageIdx(0); }} />}
              {tab === "theme" && <Theme spec={spec} layout={layout} onChange={(k, v) => change((l) => ({ ...l, theme: setTheme(l.theme, k, v) }), `theme:${k}`)} />}
            </div>
            {clip && edit && (
              <button type="button" onClick={paste} className="flex flex-none items-center gap-2 border-t border-slate-200 px-3 py-2 text-left text-xs text-slate-600 hover:bg-slate-50">
                <ClipboardPaste className="size-3.5" />{t("builder.paste", { name: tx(spec.blocks.find((b) => b.type === clip.type)?.label ?? clip.type) })}
              </button>
            )}
          </aside>

          {/* the shop */}
          {/* not <main>: the admin animates "main > div > *", which would undo the scale */}
          <section ref={stageRef} data-tour="builder-canvas" className="relative min-w-0 flex-1 overflow-hidden" onPointerDown={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
            <div className="absolute inset-0 flex justify-center overflow-hidden p-4">
              <div className={cx("relative flex-none origin-top overflow-hidden bg-white shadow-xl ring-1 ring-slate-900/10 transition-[width]", device === "phone" ? "rounded-[28px]" : "rounded-xl")}
                style={{ width: WIDTH[device], height: `calc((100% ) / ${scale})`, transform: `scale(${scale})` }}>
                <iframe ref={frame} src={src} title={t("builder.canvas")} className="block size-full" sandbox="allow-scripts allow-popups" />
                {drag && !drag.fromFrame && <div className="absolute inset-0" />}
                {!ready && <div className="absolute inset-0 grid place-items-center bg-white/70 text-sm text-slate-500">{t("builder.loading")}</div>}
              </div>
            </div>
            {drag?.target?.via === "canvas" && drag.target.y != null && (() => {
              const fr = frame.current?.getBoundingClientRect();
              const st = stage.current?.getBoundingClientRect();
              if (!fr || !st) return null;
              return <div className="pointer-events-none absolute z-10 h-1 rounded-full bg-blue-600 shadow-[0_0_0_3px_rgba(37,99,235,.25)]"
                style={{ left: fr.left - st.left + 8, width: fr.width - 16, top: drag.target.y - st.top - 2 }} />;
            })()}
          </section>

          {/* right: the selected block */}
          <aside data-tour="builder-right" className="flex w-80 flex-none flex-col border-l border-slate-200 bg-white">
            {sel && selSpec ? (
              <Inspector key={sel.block.id} spec={spec} bs={selSpec} block={sel.block} edit={edit} label={label(selSpec)}
                description={selSpec.description ? tx(selSpec.description) : null}
                onValue={(part, k, v) => change((l) => setValue(l, sel.block.id, part, k, v), `${part}:${sel.block.id}:${k}`)}
                onAction={(a) => doAction(sel.block.id, a)} onCopy={() => copy(sel.block)} onClose={() => setSelected(null)} />
            ) : (
              <PageInfo spec={spec} page={page} edit={edit} pageLabel={pageLabel(page)} published={data.published_at} by={data.published_by} changed={changed}
                onDiscard={() => { if (window.confirm(t("builder.discardConfirm"))) discard.mutate(); }}
                onChange={(f, tag) => change((l) => ({ ...l, pages: l.pages.map((p, i) => (i === pageIdx ? f(p) : p)) }), tag)} />
            )}
          </aside>
        </div>

        {drag && (
          <div className="pointer-events-none fixed z-50 flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-2xl"
            style={{ left: drag.x + 12, top: drag.y + 12, opacity: drag.target ? 1 : 0.6 }}>
            <BlockIcon name={spec.blocks.find((b) => b.type === typeOf(drag.payload))?.icon} className="size-4" />
            {(() => { const bs = spec.blocks.find((b) => b.type === typeOf(drag.payload)); return bs ? label(bs) : ""; })()}
            {!drag.target && <span className="font-normal text-slate-400">· {t("builder.cantGoHere")}</span>}
          </div>
        )}

        {modal === "starters" && <Starters spec={spec} onClose={() => setModal(null)} onPick={(l) => { change(() => l); setSelected(null); setPageIdx(0); setModal(null); }} />}
        {modal === "history" && <HistoryModal data={data} busy={restore.isPending} error={restore.error?.message} onRestore={(id) => restore.mutate(id)} onClose={() => setModal(null)} />}
        {modal === "publish" && <PublishModal open={data.open} address={data.address} busy={publish.isPending} error={publish.error?.message} onPublish={(n) => publish.mutate(n)} onClose={() => setModal(null)} />}
        {modal === "page" && <NewPage layout={layout} spec={spec} onClose={() => setModal(null)}
          onAdd={(p) => { change((l) => ({ ...l, pages: [...l.pages, p] })); setPageIdx(layout.pages.length); setModal(null); }} />}
      </div>
    </PickersCtx.Provider>
  );
}

function setTheme(theme: Record<string, unknown>, k: string, v: unknown) {
  const next = { ...theme };
  if (v === "" || v === undefined || v === null) delete next[k]; else next[k] = v;
  return next;
}

function IconBtn({ title, disabled, onClick, children }: { title: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick} className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30">{children}</button>;
}

function SaveState({ s }: { s: { state: string } }) {
  const t = useT();
  const tone = s.state === "error" ? "text-red-600" : s.state === "saved" ? "text-slate-400" : "text-amber-600";
  return <span className={cx("hidden whitespace-nowrap px-1 text-xs font-medium md:inline", tone)}>{t(`builder.save.${s.state}`)}</span>;
}

/* ------------------------------------------------------------------ left panels */

function Palette({ spec, layout, pageIdx, label, edit, onPointerDown }: {
  spec: Spec; layout: Layout; pageIdx: number; label: (b: BlockSpec) => string; edit: boolean;
  onPointerDown: (type: string, e: React.PointerEvent) => void;
}) {
  const t = useT();
  const L = useLabels();
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const m = new Map<string, BlockSpec[]>();
    const n = q.trim().toLowerCase();
    for (const b of spec.blocks) {
      if (b.core) continue;
      if (n && !label(b).toLowerCase().includes(n) && !(b.description ?? "").toLowerCase().includes(n)) continue;
      m.set(b.group, [...(m.get(b.group) ?? []), b]);
    }
    return [...m.entries()];
  }, [spec, q, label]);
  const usable = (b: BlockSpec) => (["page", "top", "bottom"] as Area[]).some((area) => allowed(spec, layout, b.type, { area, page: pageIdx }));
  return (
    <div className="space-y-4">
      <input className={INPUT} placeholder={t("builder.searchBlocks")} value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="text-[11px] leading-snug text-slate-500">{t("builder.addHint")}</p>
      {groups.map(([g, list]) => (
        <div key={g}>
          <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">{L.group(g)}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {list.map((b) => {
              const ok = edit && usable(b);
              return (
                <button key={b.type} type="button" disabled={!ok} title={b.description ? L.tx(b.description) : undefined}
                  onPointerDown={(e) => ok && onPointerDown(b.type, e)}
                  className="group flex touch-none flex-col items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-1.5 py-2.5 text-center text-[11px] font-medium leading-tight text-slate-700 transition hover:border-brand hover:text-brand hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-40">
                  <BlockIcon name={b.icon} className="size-5 text-slate-500 group-hover:text-brand" />{label(b)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function Layers({ spec, layout, pageIdx, selected, drag, label, onSelect, onAction, onPointerDown }: {
  spec: Spec; layout: Layout; pageIdx: number; selected: string | null; drag: Drag | null; label: (b: BlockSpec) => string;
  onSelect: (id: string) => void; onAction: (id: string, a: string) => void; onPointerDown: (id: string, e: React.PointerEvent) => void;
}) {
  const t = useT();
  const areas: [Area, string][] = [["top", t("builder.area.top")], ["page", t("builder.area.page")], ["bottom", t("builder.area.bottom")]];
  const tg = drag?.target?.via === "layers" ? drag.target : null;
  return (
    <div className="space-y-4">
      {areas.map(([area, title]) => {
        const list = listOf(layout, area, pageIdx);
        return (
          <div key={area} data-layer-area={area} className={cx("rounded-lg", tg?.area === area && "bg-blue-50/60")}>
            <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">{title}</p>
            {list.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-xs text-slate-400">{t("builder.emptyArea")}</p>}
            <ul className="space-y-0.5">
              {list.map((b, i) => {
                const bs = spec.blocks.find((x) => x.type === b.type);
                return (
                  <li key={b.id} data-layer-index={i} className="relative">
                    {tg?.area === area && tg.index === i && <span className="absolute -top-0.5 left-0 right-0 h-0.5 rounded bg-blue-600" />}
                    <div onPointerDown={(e) => onPointerDown(b.id, e)}
                      className={cx("group flex cursor-grab touch-none items-center gap-2 rounded-md px-2 py-1.5 text-sm", selected === b.id ? "bg-brand/10 text-brand" : "hover:bg-slate-100", b.hidden && "opacity-50")}>
                      <BlockIcon name={bs?.icon} className="size-4 flex-none" />
                      <span className="min-w-0 flex-1 truncate" onClick={() => onSelect(b.id)}>{bs ? label(bs) : b.type}</span>
                      {bs?.core ? <Badge tone="blue">{t("builder.main")}</Badge> : (
                        <button type="button" title={b.hidden ? t("builder.show") : t("builder.hide")} className="invisible rounded p-0.5 text-slate-400 hover:text-slate-700 group-hover:visible"
                          onPointerDown={(e) => e.stopPropagation()} onClick={() => onAction(b.id, "hide")}>
                          {b.hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
              {tg?.area === area && tg.index === list.length && list.length > 0 && <li className="h-0.5 rounded bg-blue-600" />}
            </ul>
          </div>
        );
      })}
      <p className="text-[11px] text-slate-500">{t("builder.layersHint")}</p>
    </div>
  );
}

function Pages({ spec, layout, pageIdx, edit, pageLabel, onOpen, onAdd, onChange, onRemoved }: {
  spec: Spec; layout: Layout; pageIdx: number; edit: boolean; pageLabel: (p: Page) => string;
  onOpen: (i: number) => void; onAdd: () => void; onChange: (f: (l: Layout) => Layout, tag?: string | null) => void; onRemoved: (i: number) => void;
}) {
  const t = useT();
  const own = layout.pages.filter((p) => p.key === "custom").length;
  return (
    <div className="space-y-3">
      <ul className="space-y-1">
        {layout.pages.map((p, i) => (
          <li key={i} className={cx("flex items-center gap-2 rounded-lg border px-2.5 py-2", i === pageIdx ? "border-brand bg-brand/5" : "border-slate-200")}>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen(i)}>
              <span className="block truncate text-sm font-medium">{pageLabel(p)}</span>
              <span className="block truncate font-mono text-[11px] text-slate-400">{pageRoute(spec, p).replace("/_", "/…")}</span>
            </button>
            {p.key === "custom" && p.nav && <Badge tone="green">{t("builder.inMenu")}</Badge>}
            {p.key === "custom" && edit && (
              <button type="button" title={t("builder.deletePage")} className="rounded p-1 text-slate-400 hover:text-red-600"
                onClick={() => { if (window.confirm(t("builder.deletePageConfirm", { name: p.title ?? "" }))) { onChange((l) => ({ ...l, pages: l.pages.filter((_, j) => j !== i) })); onRemoved(i); } }}>
                <Trash2 className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {edit && own < spec.custom_pages && (
        <button type="button" onClick={onAdd} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 py-2 text-sm font-semibold text-slate-600 hover:border-brand hover:text-brand">
          <Plus className="size-4" />{t("builder.addPage")}
        </button>
      )}
      <p className="text-[11px] leading-snug text-slate-500">{t("builder.pagesHint")}</p>
    </div>
  );
}

const PALETTES: [string, Record<string, string>][] = [
  ["Ocean", { color_primary: "#0EA5E9", color_accent: "#F97316", color_surface: "#F0F7FC", color_dark: "#0B2540", color_bg: "#FFFFFF", color_text: "#0F172A" }],
  ["Violet", { color_primary: "#6D28D9", color_accent: "#F43F5E", color_surface: "#F5F3FF", color_dark: "#140A33", color_bg: "#FFFFFF", color_text: "#111827" }],
  ["Forest", { color_primary: "#15803D", color_accent: "#EAB308", color_surface: "#F0FDF4", color_dark: "#052E16", color_bg: "#FFFFFF", color_text: "#0F172A" }],
  ["Sand", { color_primary: "#111827", color_accent: "#B45309", color_surface: "#FAF7F2", color_dark: "#1C1917", color_bg: "#FFFFFF", color_text: "#1C1917" }],
  ["Night", { color_primary: "#22D3EE", color_accent: "#A3E635", color_surface: "#111827", color_dark: "#030712", color_bg: "#0B1120", color_text: "#F1F5F9", color_muted: "#94A3B8" }],
  ["Coral", { color_primary: "#E11D48", color_accent: "#0EA5E9", color_surface: "#FFF1F2", color_dark: "#3F0D1C", color_bg: "#FFFFFF", color_text: "#1F2937" }],
];

function Theme({ spec, layout, onChange }: { spec: Spec; layout: Layout; onChange: (k: string, v: unknown) => void }) {
  const t = useT();
  const L = useLabels();
  const groups = useMemo(() => {
    const m = new Map<string, Field[]>();
    for (const f of spec.theme) m.set(f.group ?? "", [...(m.get(f.group ?? "") ?? []), f]);
    return [...m.entries()];
  }, [spec]);
  return (
    <div className="space-y-5">
      <div>
        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">{t("builder.palettes")}</p>
        <p className="mb-2 text-[11px] leading-snug text-slate-500">{t("builder.paletteHint")}</p>
        <div className="grid grid-cols-3 gap-1.5">
          {PALETTES.map(([name, p]) => (
            <button key={name} type="button" onClick={() => Object.entries(p).forEach(([k, v]) => onChange(k, v))}
              className="overflow-hidden rounded-lg border border-slate-200 text-[11px] font-medium hover:border-brand">
              <span className="flex h-6">{[p.color_primary, p.color_accent, p.color_surface, p.color_dark].map((c) => <i key={c} className="flex-1" style={{ background: c }} />)}</span>
              <span className="block py-1">{name}</span>
            </button>
          ))}
        </div>
      </div>
      {groups.map(([g, fields]) => (
        <div key={g} className="space-y-2.5">
          {g && <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{L.group(g)}</p>}
          {fields.map((f) => <FieldInput key={f.key} f={f} value={valueOf(f, layout.theme)} onChange={(v) => onChange(f.key, v)} />)}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ right panel */

const STYLE_SHOWN: Record<string, (s: Record<string, unknown>) => boolean> = {
  bg_color: (s) => s.bg === "color" || s.bg === "gradient",
  bg_image: (s) => s.bg === "image",
  overlay: (s) => s.bg === "image",
};

function Inspector({ spec, bs, block, edit, label, description, onValue, onAction, onCopy, onClose }: {
  spec: Spec; bs: BlockSpec; block: Block; edit: boolean; label: string; description: string | null;
  onValue: (part: "props" | "style", k: string, v: unknown) => void; onAction: (a: string) => void; onCopy: () => void; onClose: () => void;
}) {
  const t = useT();
  const [part, setPart] = useState<"content" | "style">("content");
  return (
    <>
      <div className="flex flex-none items-start gap-2.5 border-b border-slate-200 p-3">
        <span className="grid size-9 flex-none place-items-center rounded-lg bg-brand/10 text-brand"><BlockIcon name={bs.icon} className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-tight">{label}</p>
          {description && <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{description}</p>}
        </div>
        <button type="button" className="rounded p-1 text-slate-400 hover:text-slate-700" onClick={onClose} aria-label={t("builder.deselect")}>✕</button>
      </div>
      <div className="grid flex-none grid-cols-2 gap-0.5 border-b border-slate-200 p-1.5">
        {(["content", "style"] as const).map((k) => (
          <button key={k} type="button" onClick={() => setPart(k)}
            className={cx("rounded-md py-1.5 text-xs font-semibold", part === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>{t(`builder.part.${k}`)}</button>
        ))}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {part === "content" ? (
          bs.fields.length ? bs.fields.map((f) => <FieldInput key={f.key} f={f} value={valueOf(f, block.props)} onChange={(v) => onValue("props", f.key, v)} />)
            : <p className="text-sm text-slate-500">{t("builder.noFields")}</p>
        ) : (
          spec.style.filter((f) => STYLE_SHOWN[f.key]?.(block.style) ?? true).map((f) => (
            <FieldInput key={f.key} f={f} value={valueOf(f, block.style)} onChange={(v) => onValue("style", f.key, v)} />
          ))
        )}
        {part === "content" && <p className="pt-2 text-[11px] text-slate-400">{t("builder.inlineHint")}</p>}
      </div>
      {edit && (
        <div className="flex flex-none items-center gap-1 border-t border-slate-200 p-2">
          <IconBtn title={t("builder.copy")} onClick={onCopy}><Copy className="size-4" /></IconBtn>
          {!bs.core && <IconBtn title={`${t("builder.duplicate")} (Ctrl+D)`} onClick={() => onAction("duplicate")}><Plus className="size-4" /></IconBtn>}
          {!bs.core && <IconBtn title={block.hidden ? t("builder.show") : t("builder.hide")} onClick={() => onAction("hide")}>{block.hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</IconBtn>}
          <span className="flex-1" />
          {!bs.core && (
            <button type="button" onClick={() => onAction("delete")} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">
              <Trash2 className="size-3.5" />{t("builder.delete")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function PageInfo({ spec, page, edit, pageLabel, published, by, changed, onChange, onDiscard }: {
  spec: Spec; page: Page; edit: boolean; pageLabel: string; published: string | null | undefined; by: string | null | undefined; changed: boolean;
  onChange: (f: (p: Page) => Page, tag: string) => void; onDiscard: () => void;
}) {
  const t = useT();
  const set = (k: keyof Page, v: unknown) => onChange((p) => {
    const next = { ...p } as Record<string, unknown>;
    if (v === "" || v === undefined) delete next[k]; else next[k] = v;
    return next as Page;
  }, `page:${k}`);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{t("builder.page")}</p>
          <p className="text-lg font-semibold">{pageLabel}</p>
          <p className="font-mono text-xs text-slate-400">{pageRoute(spec, page).replace("/_", "/…")}</p>
        </div>
        {page.key === "custom" ? (
          <>
            <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageName")}</span>
              <input className={INPUT} value={page.title ?? ""} maxLength={80} disabled={!edit} onChange={(e) => set("title", e.target.value)} /></label>
            <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageAddress")}</span>
              <input className={cx(INPUT, "font-mono")} value={page.slug ?? ""} maxLength={40} disabled={!edit} onChange={(e) => set("slug", slugify(e.target.value) || page.slug)} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!page.nav} disabled={!edit} onChange={(e) => set("nav", e.target.checked)} />{t("builder.showInMenu")}</label>
          </>
        ) : (
          <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageTitle")}</span>
            <input className={INPUT} value={page.title ?? ""} maxLength={80} disabled={!edit} placeholder={t("builder.pageTitleHint")} onChange={(e) => set("title", e.target.value)} /></label>
        )}
        <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageDescription")}</span>
          <textarea className={INPUT} rows={3} value={page.description ?? ""} maxLength={300} disabled={!edit} onChange={(e) => set("description", e.target.value)} /></label>
        <div className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
          <p className="mb-1 font-semibold text-slate-800">{t("builder.howTo")}</p>
          <p>{t("builder.howTo1")}</p><p>{t("builder.howTo2")}</p><p>{t("builder.howTo3")}</p>
          <p className="mt-2 text-slate-500">{t("builder.keys")}</p>
        </div>
      </div>
      <div className="flex-none space-y-2 border-t border-slate-200 p-3 text-xs text-slate-500">
        <p>{published ? t("builder.publishedAt", { when: fmtDate(published), who: by ?? "" }) : t("builder.neverPublished")}</p>
        {changed && published && edit && (
          <button type="button" className="flex items-center gap-1.5 font-semibold text-slate-600 hover:text-red-600" onClick={onDiscard}>
            <RotateCcw className="size-3.5" />{t("builder.discard")}
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ dialogs */

function Starters({ spec, onPick, onClose }: { spec: Spec; onPick: (l: Layout) => void; onClose: () => void }) {
  const t = useT();
  const { tx } = useLabels();
  return (
    <Modal title={t("builder.starters")} onClose={onClose} wide="xl">
      <p className="mb-4 text-sm text-slate-600">{t("builder.startersHint")}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {spec.presets.map((p) => (
          <button key={p.key} type="button" onClick={() => { if (window.confirm(t("builder.starterConfirm", { name: p.name }))) onPick(JSON.parse(JSON.stringify(p.layout)) as Layout); }}
            className="rounded-xl border border-slate-200 p-4 text-left transition hover:border-brand hover:shadow-md">
            <span className="mb-3 flex h-16 overflow-hidden rounded-lg">
              {["color_primary", "color_accent", "color_surface", "color_dark"].map((k) => <i key={k} className="flex-1" style={{ background: String(p.layout.theme[k] ?? "#e2e8f0") }} />)}
            </span>
            <p className="font-semibold">{tx(p.name)}</p>
            <p className="mt-1 text-xs text-slate-500">{tx(p.description ?? "")}</p>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function HistoryModal({ data, busy, error, onRestore, onClose }: { data: BuilderData; busy: boolean; error?: string; onRestore: (id: string) => void; onClose: () => void }) {
  const t = useT();
  return (
    <Modal title={t("builder.history")} onClose={onClose} wide>
      <p className="mb-3 text-sm text-slate-600">{t("builder.historyHint")}</p>
      {error && <Alert>{error}</Alert>}
      {data.history.length === 0 ? <p className="text-sm text-slate-500">{t("builder.noHistory")}</p> : (
        <ul className="divide-y divide-slate-100">
          {data.history.map((h, i) => (
            <li key={h.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{fmtDate(h.created_at)} {i === 0 && <Badge tone="green">{t("builder.live")}</Badge>}</p>
                <p className="truncate text-xs text-slate-500">{[h.note, t("builder.blocksCount", { count: h.blocks }), h.created_by].filter(Boolean).join(" · ")}</p>
              </div>
              {data.can_manage && <Button variant="secondary" busy={busy} onClick={() => onRestore(h.id)}>{t("builder.restore")}</Button>}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function PublishModal({ open, address, busy, error, onPublish, onClose }: { open: boolean; address: string; busy: boolean; error?: string; onPublish: (note: string) => void; onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  return (
    <Modal title={t("builder.publishTitle")} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{open ? t("builder.publishOpen", { address }) : t("builder.publishClosed")}</p>
        <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.publishNote")}</span>
          <input className={INPUT} value={note} maxLength={200} placeholder={t("builder.publishNoteHint")} onChange={(e) => setNote(e.target.value)} /></label>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={busy} onClick={() => onPublish(note.trim())}><Rocket className="size-4" />{t("builder.publish")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function NewPage({ layout, spec, onAdd, onClose }: { layout: Layout; spec: Spec; onAdd: (p: Page) => void; onClose: () => void }) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [nav, setNav] = useState(true);
  const [copyHome, setCopyHome] = useState(false);
  const s = slug || slugify(title);
  const taken = layout.pages.some((p) => p.key === "custom" && p.slug === s) || ["d", "checkout", "order", "account", "destinations", "p", "offers-look"].includes(s);
  const ok = title.trim() && s && !taken;
  return (
    <Modal title={t("builder.addPage")} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        const home = layout.pages.find((p) => p.key === "home");
        const blocks = copyHome && home
          ? home.blocks.filter((b) => !spec.blocks.find((x) => x.type === b.type)?.core && !(spec.blocks.find((x) => x.type === b.type)?.pages.length)).map(fresh)
          : [{ ...makeBlock("heading"), props: { title: title.trim() }, style: { align: "center" } }];
        onAdd({ key: "custom", slug: s, title: title.trim(), nav, blocks });
      }}>
        <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageName")}</span>
          <input className={INPUT} autoFocus value={title} maxLength={80} placeholder={t("builder.pageNameHint")} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="block space-y-1"><span className="text-xs font-semibold text-slate-600">{t("builder.pageAddress")}</span>
          <div className="flex items-center gap-1 font-mono text-sm text-slate-500">#/p/<input className={cx(INPUT, "font-mono")} value={s} maxLength={40} onChange={(e) => setSlug(slugify(e.target.value))} /></div></label>
        {taken && <p className="text-xs text-red-600">{t("builder.addressTaken")}</p>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={nav} onChange={(e) => setNav(e.target.checked)} />{t("builder.showInMenu")}</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={copyHome} onChange={(e) => setCopyHome(e.target.checked)} />{t("builder.copyHome")}</label>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!ok}><Plus className="size-4" />{t("builder.addPage")}</Button>
        </div>
      </form>
    </Modal>
  );
}
