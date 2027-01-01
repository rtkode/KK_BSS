import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, CircleAlert, FileDown, FileText, Image as ImageIcon, Layers, LayoutTemplate, Lock, Minus, Plus, Printer, QrCode, Redo2, Ruler, Save, Scan, Shapes, Square, Trash2, TriangleAlert, Type, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useCan } from "@/app/access";
import { usePortalProps } from "@/app/drafts/context";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, Spinner, cx } from "@/ui";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { HelpButton } from "@/modules/help/HelpCenter";
import { lastDay, promoEsimKeys, usePromoEsimLinks, type PromoBatch } from "../promoEsims";
import { fromArtwork, nameOf } from "./artwork";
import { Canvas, SheetView, VoucherArt } from "./Canvas";
import { checkDesign, type Issue } from "./check";
import { Colour, Num, Pick, Section, Toggle } from "./controls";
import { Inspector, UploadButton } from "./Inspector";
import { PAPERS, SIZES, image, qr, resize, round, shape, text, type Design, type El, type Layout, type Values } from "./model";
import { picture, type Pic } from "./pictures";
import { mediaUrl, picKey, picsOf } from "./picSource";
import { needFont } from "./printFonts";
import { layText, moduleSize, qrModules, type Ctx } from "./scene";
import { sheetOf } from "./sheet";
import { TEMPLATES, template, type Look, type TemplateId } from "./templates";

type History = { past: Layout[]; now: Layout; next: Layout[]; tag: string | null };
type Act = { do: "set"; to: Layout; tag?: string } | { do: "undo" } | { do: "redo" } | { do: "open"; to: Layout };
/** Changes with the same tag (one drag, typing in one box) undo together. */
function history(h: History, a: Act): History {
  if (a.do === "open") return { past: [], now: a.to, next: [], tag: null };
  if (a.do === "undo") return h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, next: [h.now, ...h.next], tag: null } : h;
  if (a.do === "redo") return h.next.length ? { past: [...h.past, h.now], now: h.next[0]!, next: h.next.slice(1), tag: null } : h;
  if (a.tag && a.tag === h.tag) return { ...h, now: a.to, next: [] };
  return { past: [...h.past.slice(-99), h.now], now: a.to, next: [], tag: a.tag ?? null };
}

const PANELS = [["designs", LayoutTemplate], ["size", Ruler], ["background", ImageIcon], ["elements", Layers], ["print", Printer]] as const;
type Panel = (typeof PANELS)[number][0];

const designKey = (tenantId: string) => [...promoEsimKeys.list(tenantId), "designs"];

function saveFile(bytes: Uint8Array, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

/** The voucher studio: pick a design, adjust it on a true-to-size preview, and get the print file.
 *  With an issue it prints that issue's QR codes; without one it only keeps designs. */
export function StudioPage() {
  const { tenantId = "", batchId } = useParams();
  const links = usePromoEsimLinks();
  const designs = useQuery({ queryKey: designKey(tenantId), queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}/designs", { params: { path: { tenant_id: tenantId } } })) });
  const batch = useQuery({
    enabled: !!batchId, queryKey: [...promoEsimKeys.list(tenantId), batchId, "studio"],
    queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}/{batch_id}", { params: { path: { tenant_id: tenantId, batch_id: batchId! }, query: { page: 1, size: 1 } } })),
  });
  const brand = designs.data?.branding;
  // What the logo looks like decides how the ready-made designs show it.
  const logo = useQuery({
    enabled: !!brand, queryKey: ["voucher-logo", brand?.logo_url], staleTime: Infinity, retry: false,
    queryFn: async () => { const p = await picture({ source: "logo", brand: brand! })?.catch(() => null); return p ? { see: p.see, bright: p.bright, ratio: p.w / p.h } : null; },
  });
  const err = designs.error ?? batch.error;
  const portal = usePortalProps();
  const back = batchId ? links.issue(tenantId, batchId) : links.list(tenantId);
  if (err) return <Alert>{err.message}</Alert>;
  if (!designs.data || (batchId && !batch.data) || logo.isPending) return <Spinner />;
  const b = batch.data?.batch ?? null;
  // The whole window: the voucher is what matters here, not the menus around it.
  return createPortal(
    <div {...portal}><div data-tour="voucher-studio" className="fixed inset-0 z-40 flex flex-col bg-white text-slate-900">
      <Studio key={batchId ?? "designs"} back={back} tenantId={tenantId} data={designs.data} batch={b} iccid={batch.data?.items[0]?.iccid ?? "8900000000000000001"} logo={logo.data ?? null} />
    </div></div>, document.body);
}

function Studio({ back, tenantId, data, batch, iccid, logo }: {
  back: string; tenantId: string; data: { branding: Ctx["brand"]; sample_url: string; items: Design[] }; batch: PromoBatch | null; iccid: string; logo: Look["logo"];
}) {
  const t = useT(), s = useCallback((k: string, v?: Record<string, string | number>) => t(`promoEsims.studio.${k}`, v), [t]);
  const qc = useQueryClient();
  const manage = useCan("promo.manage");
  const brand = data.branding;
  const look: Look = useMemo(() => {
    const keep = { brand: "{brand}", until: "{until}", no: "{no}", data: "{data}", days: "{days}" };
    return { brand, logo, words: { gift: s("words_gift", keep), scan: s("words_scan"), until: s("words_until", keep), no: s("words_no", keep), headline: s("words_headline"), days: s("words_days"), plan: s("words_plan", keep) } };
  }, [brand, logo, s]);
  const values: Values = useMemo(() => batch ? {
    plan: batch.plan_name, data: batch.data_label ?? "", days: t("promoEsims.days", { count: batch.validity_days }), until: lastDay(batch.expires_at), brand: batch.brand_name, partner: brand.name, promotion: batch.name,
    no: "0001", total: String(batch.figures.issued), iccid, issue: batch.number,
  } : {
    plan: s("sample.plan"), data: "5 GB", days: t("promoEsims.days", { count: 30 }), until: lastDay(new Date(Date.now() + 60 * 86_400_000).toISOString()), brand: s("sample.brand"), partner: brand.name, promotion: s("sample.promotion"), no: "0001", total: "500", iccid, issue: "PROMO-0001",
  }, [batch, brand.name, iccid, s, t]);

  // Opens with the design this issue was printed with, else the last one saved, else a ready-made one.
  const [openId, setOpenId] = useState<string | null>(() => (data.items.find((d) => d.id === batch?.design_id) ?? data.items[0])?.id ?? null);
  const opened = data.items.find((d) => d.id === openId) ?? null;
  const [h, act] = useReducer(history, null, () => ({ past: [], now: opened?.layout ?? template("signature", look, 85.6, 54), next: [], tag: null }));
  const l = h.now;
  const [saved, setSaved] = useState<Layout | null>(opened?.layout ?? null);
  const dirty = l !== saved;
  const set = useCallback((to: Layout, tag?: string) => act({ do: "set", to, tag }), []);
  const [panel, setPanel] = useState<Panel>("designs");
  const [view, setView] = useState<"voucher" | "sheet">("voucher");
  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [guides, setGuides] = useState(true);
  const [dialog, setDialog] = useState<"save" | "print" | null>(null);
  const nav = useNavigate();
  const unsaved = dirty && manage && h.past.length > 0;
  const [leaving, setLeaving] = useState(false);
  const el = l.elements.find((e) => e.id === selected) ?? null;

  const ready = useReady(l, brand, values);
  const ctx: Ctx = useMemo(() => ({ brand, pics: ready.pics, values, link: data.sample_url }), [brand, ready.pics, ready.fonts, values, data.sample_url]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = useMemo(() => (ready.loading ? [] : checkDesign(l, values, data.sample_url, brand, ready.pics)), [l, values, data.sample_url, brand, ready]);
  const sheet = useMemo(() => sheetOf(l), [l]);
  const art = l.background.file ? ready.pics.get(picKey({ source: "file", file: l.background.file, brand }) ?? "") : undefined;
  const colours = useMemo(() => [...new Set([...(art?.tones ?? []), brand.primary, brand.accent, "#0F172A", "#64748B"])], [brand, art]);

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const edit = useCallback((id: string, patch: Partial<El>, tag?: string) => set({ ...l, elements: l.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as El) : e)) }, tag), [l, set]);
  const add = (e: El) => { set({ ...l, elements: [...l.elements, e] }); setSelected(e.id); setView("voucher"); };
  const remove = (id: string) => { set({ ...l, elements: l.elements.filter((e) => e.id !== id) }); setSelected(null); };
  const copy = (e: El) => add({ ...e, id: `${e.type[0]}-${Date.now().toString(36)}c`, x: round(e.x + 3), y: round(e.y + 3), locked: false });
  const order = (id: string, by: 1 | -1) => {
    const list = [...l.elements], at = list.findIndex((e) => e.id === id), to = at + by;
    if (to < 0 || to >= list.length) return;
    [list[at], list[to]] = [list[to]!, list[at]!];
    set({ ...l, elements: list });
  };
  const send = (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return call(api.POST("/api/v1/promo-esims/{tenant_id}/designs/pictures", { params: { path: { tenant_id: tenantId } }, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
  };
  const upload = useMutation({
    mutationFn: ({ file }: { file: File; into: "background" | "new" | string }) => send(file),
    onSuccess: (p, { into }) => {
      if (into === "background") set({ ...l, background: { ...l.background, file: p.file } });
      else if (into === "new") { const w = Math.min(l.width * 0.4, (l.height * 0.4 * p.width) / p.height); add(image({ x: round(l.width * 0.3), y: round(l.height * 0.3), w: round(w), h: round((w * p.height) / p.width) }, "file", { file: p.file })); }
      else edit(into, { source: "file", file: p.file } as Partial<El>);
    },
  });
  // Finished voucher pictures: one opens here, several are kept as a design each.
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [artName, setArtName] = useState("");
  const [step, setStep] = useState<[number, number] | null>(null);
  const told = (x: Layout, spot: boolean) => ({ ok: spot, text: s(spot ? "imported" : "importedNoSpot", { w: x.width, h: x.height, mm: x.bleed }) });
  const bring = useMutation({
    mutationFn: async (files: File[]) => {
      const made: Design[] = [], failed: string[] = [], unsure: string[] = [], names = data.items.map((d) => d.name);
      let why = "";
      for (const [i, f] of files.entries()) {
        setStep([i + 1, files.length]);
        try {
          const got = await fromArtwork(f, (await send(f)).file, l);
          if (files.length === 1) return { one: got, name: nameOf(f.name, names), made, failed, unsure, why };
          const name = nameOf(f.name, names);
          made.push(await call(api.POST("/api/v1/promo-esims/{tenant_id}/designs", { params: { path: { tenant_id: tenantId } }, body: { name, layout: got.layout } })));
          names.push(name);
          if (!got.spot) unsure.push(name);
        } catch (e) {
          failed.push(f.name);
          why ||= e instanceof Error ? e.message : "";
        }
      }
      if (!made.length) throw new Error(why || s("failed"));
      return { one: null, name: "", made, failed, unsure, why };
    },
    onMutate: () => setNote(null),
    onSuccess: (r) => {
      setSelected(null); setView("voucher");
      if (r.one) {
        setOpenId(null); setSaved(null); setArtName(r.name); set(r.one.layout); setPanel("background"); setNote(told(r.one.layout, r.one.spot));
        return;
      }
      void qc.invalidateQueries({ queryKey: designKey(tenantId) });
      setPanel("designs");
      // What is open and not saved stays open: the new designs are in the list.
      if (!unsaved) openDesign(r.made[0]!);
      setNote({ ok: !r.failed.length && !r.unsure.length, text: [s("importedMany", { count: r.made.length }), r.unsure.length ? s("importedUnsure", { names: r.unsure.join(", ") }) : "", r.failed.length ? `${s("importedFailed", { names: r.failed.join(", ") })} ${r.why}` : ""].filter(Boolean).join(" ") });
    },
    onSettled: () => setStep(null),
  });
  const refit = useMutation({
    mutationFn: async () => {
      const r = await fetch(mediaUrl({ source: "file", file: l.background.file, brand })!);
      if (!r.ok) throw new Error(s("failed"));
      return fromArtwork(await r.blob(), l.background.file!, l);
    },
    onSuccess: (r) => { set(r.layout); setSelected(null); setNote(told(r.layout, r.spot)); },
  });
  const drop = (e: DragEvent) => {
    const f = [...e.dataTransfer.files].filter((x) => x.type.startsWith("image/"));
    if (!f.length || !manage) return;
    e.preventDefault();
    if (!bring.isPending) bring.mutate(f);
  };
  const importer = <><UploadButton label={step ? s("importing", { n: step[0], of: step[1] }) : s("importArt")} busy={bring.isPending} onFiles={(f) => bring.mutate(f)} /><p className="text-xs text-slate-500">{s("importHint")}</p></>;

  const save = useMutation({
    mutationFn: ({ name, id }: { name: string; id: string | null }) => id
      ? call(api.PUT("/api/v1/promo-esims/{tenant_id}/designs/{design_id}", { params: { path: { tenant_id: tenantId, design_id: id } }, body: { name, layout: l } }))
      : call(api.POST("/api/v1/promo-esims/{tenant_id}/designs", { params: { path: { tenant_id: tenantId } }, body: { name, layout: l } })),
    onMutate: () => ({ sent: l }),
    onSuccess: (d, _, was) => { setOpenId(d.id); setSaved(was.sent); setDialog(null); void qc.invalidateQueries({ queryKey: designKey(tenantId) }); },
  });
  const drop1 = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/promo-esims/{tenant_id}/designs/{design_id}", { params: { path: { tenant_id: tenantId, design_id: id } } })),
    onSuccess: (_, id) => { if (id === openId) { setOpenId(null); setSaved(null); } void qc.invalidateQueries({ queryKey: designKey(tenantId) }); },
  });
  const openDesign = (d: Design) => { act({ do: "open", to: d.layout }); setSaved(d.layout); setOpenId(d.id); setSelected(null); };
  const startFrom = (id: TemplateId) => {
    // Your own artwork stays when you only try another arrangement of the words.
    const next = template(id, look, l.width, l.height, { bleed: l.bleed, safe: l.safe, print: l.print });
    set(id === "blank" ? { ...next, background: { ...next.background, file: l.background.file, area: l.background.area, fit: l.background.fit } } : next);
    setSelected(null);
  };
  const resized = (w: number, h2: number) => {
    // A design nobody changed is made again for the size; your own work is scaled.
    const plain = l.template && same(l, template(l.template as TemplateId, look, l.width, l.height, { bleed: l.bleed, safe: l.safe, corner: l.corner, print: l.print }));
    set(plain ? template(l.template as TemplateId, look, w, h2, { bleed: l.bleed, safe: l.safe, corner: l.corner, print: l.print }) : resize(l, w, h2), "size");
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const at = e.target as HTMLElement;
    if (at.closest("input, textarea, select, [role=dialog]") || !manage) return;
    const cmd = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (cmd && k === "z") { e.preventDefault(); act({ do: e.shiftKey ? "redo" : "undo" }); return; }
    if (cmd && k === "y") { e.preventDefault(); act({ do: "redo" }); return; }
    if (e.key === "Escape") setSelected(null);
    if (!el) return;
    if (cmd && k === "d") { e.preventDefault(); copy(el); return; }
    if (el.locked) return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(el.id); return; }
    const by = e.altKey ? 0.1 : e.shiftKey ? 5 : 0.5, way = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key];
    if (way) { e.preventDefault(); edit(el.id, { x: round(el.x + way[0]!), y: round(el.y + way[1]!) }, `${el.id}-nudge`); }
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, []);

  const errors = issues.filter((i) => i.level === "error").length;
  const facts = el?.type === "qr" ? s("qrFacts", { mm: moduleSize(data.sample_url, el).toFixed(2), n: qrModules(data.sample_url, el).size }) : null;
  const err = save.error ?? upload.error ?? drop1.error ?? bring.error ?? refit.error;
  const middle = (w: number, h2: number) => ({ x: round((l.width - w) / 2), y: round((l.height - h2) / 2), w: round(w), h: round(h2) });
  const unit = Math.min(l.width, l.height);

  const panels: Record<Panel, ReactNode> = {
    designs: <>
      {manage && <Section title={s("artwork")}>{importer}</Section>}
      {data.items.length > 0 && <Section title={s("mine")}>
        <ul className="grid grid-cols-2 gap-2">{data.items.map((d) => (
          <li key={d.id} className={cx("group relative rounded-xl bg-slate-50 p-2 ring-1 transition", d.id === openId ? "ring-2 ring-brand" : "ring-slate-200 hover:ring-slate-400")}>
            <button type="button" onClick={() => openDesign(d)} className="block w-full text-left"><Saved d={d} brand={brand} values={values} link={data.sample_url} />
              <span className="mt-1.5 block truncate text-xs font-medium text-slate-800">{d.name}</span><span className="block text-[11px] text-slate-500">{d.layout.width} × {d.layout.height} mm</span></button>
            {manage && <button type="button" aria-label={s("removeDesign", { name: d.name })} title={s("removeDesign", { name: d.name })} onClick={() => { if (!drop1.isPending) setAsk(d); }} className="absolute right-1 top-1 rounded-lg bg-white/90 p-1 text-slate-400 opacity-0 transition hover:text-red-600 focus:opacity-100 group-hover:opacity-100"><Trash2 className="size-3.5" /></button>}
          </li>))}</ul>
      </Section>}
      <Section title={s("ready")}>
        <p className="text-xs text-slate-500">{s("readyHint", { name: brand.name })}</p>
        <Gallery look={look} l={l} ctx={ctx} onPick={startFrom} disabled={!manage} />
      </Section>
    </>,
    size: <>
      <Section title={s("size2")}>
        <div className="grid grid-cols-2 gap-1.5">{SIZES.map((z) => { const on = z.w === l.width && z.h === l.height; return (
          <button key={z.id} type="button" disabled={!manage} aria-pressed={on} onClick={() => resized(z.w, z.h)} className={cx("flex items-center gap-2 rounded-xl px-2 py-1.5 text-left ring-1 transition", on ? "bg-brand/5 ring-brand" : "ring-slate-200 hover:ring-slate-400")}>
            <span className="flex size-7 shrink-0 items-center justify-center"><span className={cx("block rounded-[2px] border", on ? "border-brand bg-brand/15" : "border-slate-400 bg-white")} style={{ width: (z.w / Math.max(z.w, z.h)) * 26, height: (z.h / Math.max(z.w, z.h)) * 26 }} /></span>
            <span className="min-w-0"><span className="block truncate text-xs font-medium text-slate-800">{s(`sizes.${z.id}`)}</span><span className="block text-[11px] tabular-nums text-slate-500">{z.w} × {z.h}</span></span></button>); })}</div>
        <div className="grid grid-cols-2 gap-2"><Num label={s("width")} value={l.width} min={15} max={450} onChange={(v) => resized(v, l.height)} /><Num label={s("height")} value={l.height} min={15} max={450} onChange={(v) => resized(l.width, v)} /></div>
        <Button type="button" variant="secondary" className="w-full !py-1.5" onClick={() => resized(l.height, l.width)}>{s("swap")}</Button>
      </Section>
      <Section title={s("edges")}>
        <div className="grid grid-cols-3 gap-2"><Num label={s("bleed")} value={l.bleed} min={0} max={20} onChange={(v) => set(rebleed(l, v), "bleed")} /><Num label={s("safe")} value={l.safe} min={0} max={30} onChange={(v) => set({ ...l, safe: v }, "safe")} /><Num label={s("corners")} value={l.corner} min={0} max={50} onChange={(v) => set({ ...l, corner: v }, "corner")} /></div>
        <ul className="space-y-1.5 text-xs text-slate-500">
          <li className="flex gap-2"><span className="mt-1 h-2 w-3.5 shrink-0 border border-red-400 bg-red-50" />{s("bleedHint")}</li><li className="flex gap-2"><span className="mt-1 h-2 w-3.5 shrink-0 border border-slate-800" />{s("trimHint", { w: l.width, h: l.height })}</li><li className="flex gap-2"><span className="mt-1 h-2 w-3.5 shrink-0 border border-dashed border-cyan-500" />{s("safeHint")}</li></ul>
      </Section>
    </>,
    background: <>
      <Section title={s("artwork")}>
        {l.background.file && <img src={mediaUrl({ source: "file", file: l.background.file, brand })!} alt="" className="max-h-36 w-full rounded-xl bg-slate-100 object-contain ring-1 ring-slate-200" />}
        {!l.background.file && importer}
        <p className="text-xs text-slate-500">{s("artworkHint", { w: round(l.width + 2 * l.bleed), h: round(l.height + 2 * l.bleed), pw: Math.ceil(((l.width + 2 * l.bleed) / 25.4) * 300), ph: Math.ceil(((l.height + 2 * l.bleed) / 25.4) * 300) })}</p>
        <div className="flex flex-wrap gap-2"><UploadButton label={s(l.background.file ? "otherPicture" : "uploadArt")} busy={upload.isPending} onFile={(f) => upload.mutate({ file: f, into: "background" })} />
          {l.background.file && <Button type="button" variant="secondary" className="!px-3" onClick={() => set({ ...l, background: { ...l.background, file: null } })}>{s("remove")}</Button>}</div>
        {l.background.file && <>
          <Pick label={s("artArea")} value={l.background.area} options={[["bleed", s("areas.bleed")], ["trim", s("areas.trim")]]} onChange={(v) => set({ ...l, background: { ...l.background, area: v } })} />
          <Pick label={s("fill")} value={l.background.fit} options={[["cover", s("fits.cover")], ["contain", s("fits.contain")], ["stretch", s("fits.stretch")]]} onChange={(v) => set({ ...l, background: { ...l.background, fit: v } })} />
          <Button type="button" variant="secondary" className="w-full !py-1.5" busy={refit.isPending} onClick={() => refit.mutate()}>{s("onlyArt")}</Button>
          <p className="text-xs text-slate-500">{s("onlyArtHint")}</p></>}
      </Section>
      <Section title={s("backColour")}>
        <Colour label={s("colour")} value={l.background.color} brand={["#FFFFFF", ...colours]} onChange={(v) => v && set({ ...l, background: { ...l.background, color: v } }, "bg")} />
        <Colour label={s("fadeTo")} value={l.background.color2 ?? null} none={s("noFade")} brand={colours} onChange={(v) => set({ ...l, background: { ...l.background, color2: v } }, "bg2")} />
        {l.background.color2 && <Num label={s("fadeAngle")} unit="°" min={0} max={360} step={15} value={l.background.angle} onChange={(v) => set({ ...l, background: { ...l.background, angle: v } }, "bga")} />}
      </Section>
    </>,
    elements: <>
      <Section title={s("add")}>
        <div className="grid grid-cols-2 gap-1.5">
          {([
            ["qr", QrCode, () => add(qr(middle(unit * 0.5, unit * 0.5)))], ["logo", ImageIcon, () => add(image(middle(unit * 0.5, unit * 0.18), "logo", { align: "left" }))], ["icon", Square, () => add(image(middle(unit * 0.2, unit * 0.2), "icon"))],
            ["plan", Type, () => add(text(middle(l.width * 0.6, unit * 0.14), "{plan}", { size: round(unit * 0.22, 1), weight: 700, valign: "middle" }))], ["planLine", Type, () => add(text(middle(l.width * 0.6, unit * 0.1), look.words.plan, { size: round(unit * 0.15, 1), valign: "middle" }))],
            ["howTo", FileText, () => add(text(middle(l.width * 0.6, unit * 0.3), s("words_steps"), { size: round(Math.max(5.5, unit * 0.12), 1) }))], ["until", Type, () => add(text(middle(l.width * 0.6, unit * 0.1), look.words.until, { size: round(Math.max(5.5, unit * 0.12), 1), valign: "middle" }))],
            ["no", Type, () => add(text(middle(l.width * 0.4, unit * 0.1), look.words.no, { size: round(Math.max(5.5, unit * 0.12), 1), valign: "middle" }))], ["iccid", Type, () => add(text(middle(l.width * 0.6, unit * 0.09), "ICCID {iccid}", { size: 6, valign: "middle" }))],
            ["text", Type, () => add(text(middle(l.width * 0.5, unit * 0.14), s("yourText"), { size: round(unit * 0.17, 1), valign: "middle" }))],
            ["rect", Shapes, () => add(shape(middle(unit * 0.5, unit * 0.3), "rect", { fill: brand.primary }))], ["ellipse", Shapes, () => add(shape(middle(unit * 0.3, unit * 0.3), "ellipse", { fill: brand.primary }))], ["lineEl", Minus, () => add(shape(middle(l.width * 0.5, 1), "line", { stroke: "#94A3B8", stroke_w: 0.3 }))],
          ] as const).map(([k, I, go]) => <button key={k} type="button" disabled={!manage || l.elements.length >= 80} onClick={go} className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:ring-slate-400"><I className="size-4 shrink-0 text-slate-400" /><span className="truncate">{s(`adds.${k}`)}</span></button>)}
        </div>
        <UploadButton label={s("addPicture")} busy={upload.isPending} onFile={(f) => upload.mutate({ file: f, into: "new" })} />
      </Section>
      <Section title={s("layers")}>
        <ul className="space-y-0.5">{[...l.elements].reverse().map((e) => { const I = e.type === "qr" ? QrCode : e.type === "image" ? ImageIcon : e.type === "text" ? Type : Shapes; return (
          <li key={e.id}><button type="button" onClick={() => setSelected(e.id)} className={cx("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs", e.id === selected ? "bg-brand/10 text-brand" : "text-slate-700 hover:bg-slate-50", e.hidden && "opacity-45")}>
            <I className="size-3.5 shrink-0 opacity-60" /><span className="min-w-0 flex-1 truncate">{e.type === "text" ? layText(e, values).words.replace(/\s+/g, " ") || s("kind.text") : e.type === "image" ? s(`sources.${e.source}`) : e.type === "shape" ? s(`adds.${e.kind === "line" ? "lineEl" : e.kind}`) : s("kind.qr")}</span>{e.locked && <Lock className="size-3" />}</button></li>); })}</ul>
      </Section>
    </>,
    print: <>
      <Section title={s("output")}>
        <div className="grid grid-cols-2 gap-2">{(["sheet", "single"] as const).map((m) => <button key={m} type="button" aria-pressed={l.print.mode === m} onClick={() => { set({ ...l, print: { ...l.print, mode: m } }); setView("sheet"); }} className={cx("rounded-xl p-3 text-left ring-1 transition", l.print.mode === m ? "bg-brand/5 ring-brand" : "ring-slate-200 hover:ring-slate-400")}><span className="block text-sm font-semibold text-slate-900">{s(`modes.${m}`)}</span><span className="mt-0.5 block text-xs text-slate-500">{s(`modes.${m}Hint`)}</span></button>)}</div>
        {l.print.mode === "sheet" && <>
          <Pick label={s("paper")} value={l.print.paper} options={[...(Object.keys(PAPERS) as (keyof typeof PAPERS)[]).map((p): [Layout["print"]["paper"], string] => [p, `${p} (${PAPERS[p][0]} × ${PAPERS[p][1]} mm)`]), ["custom", s("customPaper")]]} onChange={(v) => { set({ ...l, print: { ...l.print, paper: v } }); setView("sheet"); }} />
          <div className="grid grid-cols-2 gap-2">
            {l.print.paper === "custom" && <><Num label={s("width")} value={l.print.paper_w} min={50} max={1500} onChange={(v) => set({ ...l, print: { ...l.print, paper_w: v } }, "pw")} /><Num label={s("height")} value={l.print.paper_h} min={50} max={1500} onChange={(v) => set({ ...l, print: { ...l.print, paper_h: v } }, "ph")} /></>}
            <Num label={s("margin")} value={l.print.margin} min={0} max={100} onChange={(v) => set({ ...l, print: { ...l.print, margin: v } }, "margin")} /><Num label={s("gap")} value={l.print.gap} min={0} max={100} onChange={(v) => set({ ...l, print: { ...l.print, gap: v } }, "gap")} />
          </div>
          <Pick label={s("direction")} value={l.print.turn} options={[["auto", s("turns.auto")], ["portrait", s("turns.portrait")], ["landscape", s("turns.landscape")]]} onChange={(v) => set({ ...l, print: { ...l.print, turn: v } })} />
        </>}
        <Toggle label={s("marks")} hint={s("marksHint")} checked={l.print.marks} onChange={(v) => set({ ...l, print: { ...l.print, marks: v } })} />
        {sheet.per > 0 && <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">{l.print.mode === "sheet" ? s("perSheet", { n: sheet.per, cols: sheet.cols, rows: sheet.rows, w: round(sheet.w, 1), h: round(sheet.h, 1) }) : s("perPage", { w: round(sheet.w, 1), h: round(sheet.h, 1) })}</p>}
      </Section>
    </>,
  };
  const [ask, setAsk] = useState<Design | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col max-lg:overflow-y-auto">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
        <button type="button" aria-label={s("goBack")} title={s("goBack")} onClick={() => (unsaved ? setLeaving(true) : nav(back))} className="flex size-9 shrink-0 items-center justify-center rounded-full text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50"><ArrowLeft className="size-4" /></button>
        <div className="min-w-0 flex-1 basis-52"><h1 className="truncate text-sm font-semibold text-slate-900">{s("title")}<span className="font-normal text-slate-500"> · {batch ? `${batch.brand_name} · ${batch.number}` : brand.name}</span></h1>
          <p className="truncate text-xs text-slate-500">{opened?.name ?? (l.template ? s(`templates.${l.template}`) : s("unsaved"))} · {l.width} × {l.height} mm · {s("bleedOf", { mm: l.bleed })}{unsaved && <span className="text-amber-700"> · {s("notSaved")}</span>}</p></div>
        <Segmented size="sm" value={view} onChange={setView} options={[["voucher", s("viewVoucher")], ["sheet", s("viewSheet")]]} />
        {manage && <div className="flex"><Tool label={s("undo")} disabled={!h.past.length} onClick={() => act({ do: "undo" })}><Undo2 className="size-4" /></Tool><Tool label={s("redo")} disabled={!h.next.length} onClick={() => act({ do: "redo" })}><Redo2 className="size-4" /></Tool></div>}
        {manage && <Button variant="secondary" busy={save.isPending} disabled={!!opened && !dirty} onClick={() => (opened ? save.mutate({ name: opened.name, id: opened.id }) : setDialog("save"))}><Save className="size-4" />{s("save")}</Button>}
        {manage && opened && dirty && <Button variant="secondary" onClick={() => setDialog("save")}>{s("saveAs")}</Button>}
        <Button disabled={ready.loading} onClick={() => setDialog("print")}><FileDown className="size-4" />{s(batch && manage ? "pdf" : "testPdf")}</Button>
        <HelpButton />
      </div>
      {err && <div className="px-3 pt-3"><Alert>{err.message}</Alert></div>}
      {note && <div className={cx("flex items-start gap-2 border-b px-4 py-2 text-sm", note.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-900")} role="status">{note.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0" />}<span className="min-w-0 flex-1">{note.text}</span><button type="button" aria-label={t("common.close")} onClick={() => setNote(null)} className="shrink-0 opacity-60 hover:opacity-100"><X className="size-4" /></button></div>}
      <div className="grid grid-cols-1 max-lg:flex-none lg:min-h-0 lg:flex-1 lg:grid-cols-[19rem_minmax(0,1fr)] lg:max-xl:grid-rows-[minmax(0,1fr)_16rem] xl:grid-cols-[19rem_minmax(0,1fr)_18rem]">
        <div className="order-2 flex min-h-0 flex-col border-slate-200 max-lg:border-t lg:order-1 lg:border-r">
          <div role="tablist" data-tour="voucher-panels" className="flex shrink-0 border-b border-slate-200">{PANELS.map(([p, I], i) => (
            <button key={p} type="button" role="tab" aria-selected={panel === p} onClick={() => { setPanel(p); if (p === "print") setView("sheet"); else setView("voucher"); }} className={cx("flex min-w-0 flex-1 flex-col items-center gap-1 border-b-2 px-1 py-2 text-[11px] font-medium transition", panel === p ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-900")}>
              <I className="size-4" /><span className="truncate">{i + 1}. {s(`panels.${p}`)}</span></button>))}</div>
          <div className="min-h-0 flex-1 overflow-y-auto">{panels[panel]}</div>
        </div>
        <div className="relative order-1 h-[24rem] min-h-0 bg-slate-100 lg:order-2 lg:h-auto" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={drop}>
          {ready.loading && <div className="absolute left-3 top-3 z-10 flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs text-slate-600 shadow ring-1 ring-slate-200"><Spinner className="size-3.5" />{s("loading")}</div>}
          {ready.failed && <div className="absolute inset-x-3 top-3 z-10"><Alert>{s("failed")}</Alert></div>}
          {view === "voucher" ? <Canvas layout={l} ctx={ctx} selected={selected} onSelect={setSelected} onEdit={(e, tag) => edit(e.id, e, tag)} zoom={zoom} guides={guides} edit={manage} /> : sheet.per ? <SheetView layout={l} ctx={ctx} sheet={sheet} count={batch ? Math.max(1, batch.figures.waiting + batch.figures.opened) : sheet.per} /> : <p className="p-10 text-center text-sm text-slate-500">{s("issues.paper")}</p>}
          {view === "voucher" && <div className="absolute bottom-3 right-3 flex items-center rounded-xl bg-white shadow ring-1 ring-slate-200">
            <Tool label={s("guides")} on={guides} onClick={() => setGuides(!guides)}><Scan className="size-4" /></Tool><Tool label={s("zoomOut")} disabled={zoom <= 0.5} onClick={() => setZoom(Math.max(0.5, zoom / 1.25))}><Minus className="size-4" /></Tool>
            <button type="button" className="w-12 text-center text-xs tabular-nums text-slate-600" title={s("zoomFit")} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button><Tool label={s("zoomIn")} disabled={zoom >= 6} onClick={() => setZoom(Math.min(6, zoom * 1.25))}><Plus className="size-4" /></Tool></div>}
        </div>
        <div className="order-3 min-h-0 overflow-y-auto border-slate-200 max-xl:border-t lg:max-xl:col-span-2 xl:border-l">
          {el && manage && view === "voucher" ? <Inspector key={el.id} el={el} layout={l} colours={colours} facts={facts} onEdit={(p, tag) => edit(el.id, p, tag)} onCopy={() => copy(el)} onRemove={() => remove(el.id)} onOrder={(by) => order(el.id, by)} onUpload={(f) => upload.mutate({ file: f, into: el.id })} uploading={upload.isPending} />
            : <><Section title={s("check")}><Issues issues={issues} onPick={(i) => { if (i.el) { setSelected(i.el); setView("voucher"); } }} /></Section>{manage && <Section title={s("how")}><ul className="space-y-1.5 text-xs text-slate-500">{(["pick", "keys", "fine", "snap", "drop"] as const).map((k) => <li key={k}>{s(`tips.${k}`)}</li>)}</ul></Section>}</>}
        </div>
      </div>
      {dialog === "save" && <SaveDialog start={opened ? "" : l.template ? s(`templates.${l.template}`) : l.background.file ? artName : ""} busy={save.isPending} error={save.error?.message} onSave={(name) => save.mutate({ name, id: null })} onClose={() => setDialog(null)} />}
      {dialog === "print" && <PrintDialog l={l} ctx={ctx} batch={manage ? batch : null} tenantId={tenantId} designId={openId} issues={issues} errors={errors} onClose={() => setDialog(null)} />}
      {leaving && <Modal title={s("leaveTitle")} onClose={() => setLeaving(false)}><p className="text-sm text-slate-600">{s("leaveText")}</p><div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setLeaving(false)}>{s("stay")}</Button><Button variant="danger" onClick={() => nav(back)}>{s("leave")}</Button></div></Modal>}
      {ask && <Modal title={s("removeDesign", { name: ask.name })} onClose={() => setAsk(null)}><p className="text-sm text-slate-600">{s("removeText")}</p><div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setAsk(null)}>{t("common.cancel")}</Button><Button variant="danger" onClick={() => { drop1.mutate(ask.id); setAsk(null); }}>{s("remove")}</Button></div></Modal>}
    </div>
  );
}

const Tool = ({ label, children, onClick, disabled, on }: { label: string; children: ReactNode; onClick: () => void; disabled?: boolean; on?: boolean }) =>
  <button type="button" title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick} className={cx("flex size-9 items-center justify-center rounded-lg transition disabled:opacity-30", on ? "text-brand" : "text-slate-500 hover:text-slate-900")}>{children}</button>;

const plainOf = (l: Layout) => JSON.stringify([l.background, l.elements.map((e) => ({ ...e, id: "" }))]);
const same = (a: Layout, b: Layout) => plainOf(a) === plainOf(b);

/** Shapes that run into the bleed follow it when it changes. */
function rebleed(l: Layout, b: number): Layout {
  const was = l.bleed, d = b - was, near = (v: number, at: number) => Math.abs(v - at) < 0.02;
  return { ...l, bleed: b, elements: l.elements.map((e) => {
    if (e.type !== "shape" || e.rotate) return e;
    const a = { ...e };
    if (near(e.x, -was)) { a.x = round(e.x - d); a.w = round(Math.max(0.1, a.w + d)); }
    if (near(e.y, -was)) { a.y = round(e.y - d); a.h = round(Math.max(0.1, a.h + d)); }
    if (near(e.x + e.w, l.width + was)) a.w = round(Math.max(0.1, a.w + d));
    if (near(e.y + e.h, l.height + was)) a.h = round(Math.max(0.1, a.h + d));
    return a;
  }) };
}

const noPics = new Map<string, Pic>();
/** Fonts and pictures a design needs, loaded. */
function useReady(l: Layout, brand: Ctx["brand"], values: Values) {
  const [state, setState] = useState<{ pics: Map<string, Pic>; fonts: string; loading: boolean; failed: boolean }>({ pics: noPics, fonts: "", loading: true, failed: false });
  const pics = picsOf(l, brand), picKeys = pics.map(picKey).join("\n");
  const fonts = l.elements.filter((e) => e.type === "text").map((e) => [e.font, e.weight, layText(e, values).words.replace(/\s+/g, " ")] as const), fontKeys = JSON.stringify(fonts);
  useEffect(() => {
    let on = true;
    const wait = setTimeout(() => on && setState((x) => ({ ...x, loading: true })), 150);
    void (async () => {
      let failed = false;
      const got = new Map<string, Pic>();
      await Promise.all([
        ...pics.map(async (p) => { const x = await picture(p)?.catch(() => null); if (x) got.set(x.key, x); else if (mediaUrl(p)) failed = true; }),
        ...fonts.map(([f, w, words]) => needFont(f, w, words).catch(() => { failed = true; })),
      ]);
      clearTimeout(wait);
      if (on) setState({ pics: got, fonts: fontKeys, loading: false, failed });
    })();
    return () => { on = false; clearTimeout(wait); };
  }, [picKeys, fontKeys]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function Thumb({ l, brand, values, link }: { l: Layout; brand: Ctx["brand"]; values: Values; link: string }) {
  const r = useReady(l, brand, values);
  const ctx = useMemo(() => ({ brand, pics: r.pics, values, link }), [brand, r, values, link]);
  return <span className="flex h-20 items-center justify-center">{r.fonts === "" && r.loading ? <Spinner className="size-4 text-slate-300" /> : <VoucherArt layout={l} ctx={ctx} className="max-h-full max-w-full rounded-[3px] shadow-sm ring-1 ring-slate-900/10" />}</span>;
}
const Saved = ({ d, ...rest }: { d: Design; brand: Ctx["brand"]; values: Values; link: string }) => <Thumb l={d.layout} {...rest} />;

function Gallery({ look, l, ctx, onPick, disabled }: { look: Look; l: Layout; ctx: Ctx; onPick: (id: TemplateId) => void; disabled: boolean }) {
  const t = useT();
  const made = useMemo(() => TEMPLATES.map((id) => [id, template(id, look, l.width, l.height)] as const), [look, l.width, l.height]);
  return (
    <div className="grid grid-cols-2 gap-2">{made.map(([id, x]) => (
      <button key={id} type="button" disabled={disabled} aria-pressed={l.template === id} onClick={() => onPick(id)} className={cx("rounded-xl bg-slate-50 p-2 text-left ring-1 transition", l.template === id ? "ring-2 ring-brand" : "ring-slate-200 hover:ring-slate-400")}>
        <Thumb l={x} brand={ctx.brand} values={ctx.values} link={ctx.link} /><span className="mt-1.5 block truncate text-xs font-medium text-slate-800">{t(`promoEsims.studio.templates.${id}`)}</span></button>))}</div>
  );
}

function Issues({ issues, onPick }: { issues: Issue[]; onPick: (i: Issue) => void }) {
  const t = useT();
  if (!issues.length) return <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4 shrink-0" />{t("promoEsims.studio.allGood")}</p>;
  return (
    <ul className="space-y-1.5">{issues.map((i, n) => (
      <li key={n}><button type="button" onClick={() => onPick(i)} className={cx("flex w-full gap-2 rounded-xl px-2.5 py-2 text-left text-xs ring-1", i.level === "error" ? "bg-red-50 text-red-800 ring-red-200" : "bg-amber-50 text-amber-900 ring-amber-200")}>
        {i.level === "error" ? <CircleAlert className="mt-px size-3.5 shrink-0" /> : <TriangleAlert className="mt-px size-3.5 shrink-0" />}<span>{t(`promoEsims.studio.issues.${i.key}`, i.vars)}</span></button></li>))}</ul>
  );
}

function SaveDialog({ start, busy, error, onSave, onClose }: { start: string; busy: boolean; error?: string; onSave: (name: string) => void; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState(start);
  return (
    <Modal title={t("promoEsims.studio.saveTitle")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
        <Field label={t("promoEsims.studio.name")} required maxLength={80} autoFocus value={name} onChange={(e) => setName(e.target.value)} hint={t("promoEsims.studio.nameHint")} />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={busy}>{t("promoEsims.studio.save")}</Button></div>
      </form>
    </Modal>
  );
}

/** The print file. Real QR codes are only fetched here, and each time is kept in the audit log. */
function PrintDialog({ l, ctx, batch, tenantId, designId, issues, errors, onClose }: { l: Layout; ctx: Ctx; batch: PromoBatch | null; tenantId: string; designId: string | null; issues: Issue[]; errors: number; onClose: () => void }) {
  const t = useT(), s = (k: string, v?: Record<string, string | number>) => t(`promoEsims.studio.${k}`, v);
  const qc = useQueryClient();
  const sheet = sheetOf(l);
  const open = batch ? batch.figures.waiting + batch.figures.opened : 0, last = batch?.figures.issued ?? 0;
  const [from, setFrom] = useState(1), [to, setTo] = useState(last);
  const [done, setDone] = useState<[number, number] | null>(null);
  const pad = Math.max(4, String(last).length);
  const make = useMutation({
    mutationFn: async (test: boolean) => {
      const { makePdf } = await import("./pdf");
      const base = `${batch?.number ?? "voucher"}-${(batch?.brand_name ?? ctx.brand.name).normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "design"}`;
      if (test) {
        const n = l.print.mode === "sheet" ? sheet.per : 1;
        const list = Array.from({ length: n }, (_, i) => ({ link: ctx.link, values: { ...ctx.values, no: String(i + 1).padStart(pad, "0") } }));
        saveFile(await makePdf(l, list, ctx.brand, ctx.pics, `${base} test`), `${base}-test.pdf`);
        return null;
      }
      const got = await call(api.POST("/api/v1/promo-esims/{tenant_id}/{batch_id}/codes", { params: { path: { tenant_id: tenantId, batch_id: batch!.id } }, body: { design_id: designId } }));
      const list = got.codes.filter((c) => c.no >= from && c.no <= to).map((c) => ({ link: c.url, values: { ...ctx.values, no: String(c.no).padStart(pad, "0"), iccid: c.iccid } }));
      if (!list.length) throw new Error(s("noneInRange"));
      setDone([0, list.length]);
      saveFile(await makePdf(l, list, ctx.brand, ctx.pics, base, (n) => setDone([n, list.length])), `${base}-vouchers.pdf`);
      void qc.invalidateQueries({ queryKey: promoEsimKeys.list(tenantId) });
      return { vouchers: list.length, pages: Math.ceil(list.length / sheet.per) };
    },
    onSettled: () => setDone(null),
  });
  const warn = issues.filter((i) => i.level === "warn").length;
  return (
    <Modal title={s(batch ? "pdf" : "testPdf")} onClose={onClose}>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-4 text-sm">
          {([["size2", `${l.width} × ${l.height} mm`], ["bleed", `${l.bleed} mm`], [l.print.mode === "sheet" ? "paper" : "page", `${round(sheet.w, 1)} × ${round(sheet.h, 1)} mm`], ["onEach", String(sheet.per)]] as const).map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{s(k)}</dt><dd className="font-semibold tabular-nums text-slate-900">{v}</dd></div>)}
        </dl>
        {errors > 0 ? <Alert>{s("fixFirst", { count: errors })}</Alert> : warn > 0 ? <p className="flex items-center gap-2 text-sm text-amber-800"><TriangleAlert className="size-4 shrink-0" />{s("warned", { count: warn })}</p> : <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4 shrink-0" />{s("allGood")}</p>}
        {batch && open > 0 && last > 1 && <div className="grid grid-cols-2 gap-3"><Num label={s("from")} unit="" min={1} max={last} step={1} value={from} onChange={(v) => setFrom(Math.round(v))} /><Num label={s("to")} unit="" min={1} max={last} step={1} value={to} onChange={(v) => setTo(Math.round(v))} /></div>}
        {batch && <p className="text-xs text-slate-500">{open > 0 ? s("liveHint", { count: open }) : s("noneOpen")}</p>}
        {!batch && <p className="text-xs text-slate-500">{s("testHint")}</p>}
        {batch && l.background.file && !l.elements.some((e) => e.type === "text" && !e.hidden && /\{(plan|data)\}/.test(e.text)) && <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200"><TriangleAlert className="mt-0.5 size-4 shrink-0" />{s("artPlan", { plan: batch.plan_name })}</p>}
        {done && <div><div className="h-1.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full bg-brand transition-all" style={{ width: `${(100 * done[0]) / done[1]}%` }} /></div><p className="mt-1 text-xs tabular-nums text-slate-500">{done[0]} / {done[1]}</p></div>}
        {make.data && <Alert tone="success">{s("made", { vouchers: make.data.vouchers, pages: make.data.pages })}</Alert>}
        {make.error && <Alert>{make.error.message}</Alert>}
        {make.isSuccess && <p className="text-xs text-slate-600">{s("actualSize")}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant={batch ? "secondary" : "primary"} disabled={!sheet.per || (make.isPending && !make.variables)} busy={make.isPending && make.variables} onClick={() => make.mutate(true)}>{s("testPdf")}</Button>
          {batch && <Button disabled={errors > 0 || open === 0 || from > to || (make.isPending && make.variables)} busy={make.isPending && !make.variables} onClick={() => make.mutate(false)}><FileDown className="size-4" />{s("download")}</Button>}
        </div>
      </div>
    </Modal>
  );
}
