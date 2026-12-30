import { usePageActiveRef } from "@/app/drafts/context";
import { useMutation } from "@tanstack/react-query";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowLeft, ArrowUp, Braces, CheckCircle2, ChevronDown, Code2, Columns3, Copy, Eye, EyeOff,
  GalleryHorizontalEnd, GripVertical, Heading, History, Image as ImageIcon, Images, Layers, LayoutTemplate, Minus, MonitorSmartphone, MoveVertical,
  Palette, PanelTop, PanelBottom, Plus, Redo2, Save, Send, Share2, Smartphone, Monitor, Sparkles, Tag, Trash2, Type, Undo2, Upload, Users2,
  Video, XCircle, MousePointerClick, Clapperboard, ReceiptText, Grip, MessagesSquare, Hash, Tags, type LucideIcon,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { FONTS as APP_FONTS, loadFont } from "@/app/fonts";
import { getLanguage, useT } from "@/i18n";
import { translateText } from "@/i18n/core";
import { Alert, Badge, Button, Modal, Spinner, cx, fmtDate } from "@/ui";
import {
  BLOCK_GROUPS, CATEGORIES, THEMES, block, newId, statusTone, useAssets, useCampaignsChanged, useTemplate, type TemplateOut,
} from "./campaigns";
import {
  ANIM_CSS, BADGE_THEMES, BRAND_FONTS, DEFAULT_SETTINGS, DOT_PALETTES, DOT_SHAPES, FONTS, WEB_FONTS, fontStack, loadBrandFont, MERGE_TAGS, MOTION_EFFECTS, MOTION_FONTS, MOTION_TEXT, BUTTON_STYLES, LOGO_THEMES, SAMPLE_VALUES, SOCIAL_NETWORKS, blockHtml, safeUrl,
  type Block, type BlockType, type Design,
  type DesignSettings, type Props,
  BOX_ROUNDS, keepsColors, phoneCss,
} from "./render";
import { BRAND_PRESETS, TELE, TELE_COLOURS, TELE_SWATCHES, brandBlocks, rebrand, teleKitOf, type TeleColour } from "./teleStarters";

export const BLOCK_ICONS: Record<BlockType, LucideIcon> = {
  header: PanelTop, hero: Sparkles, heading: Heading, text: Type, image: ImageIcon, button: MousePointerClick, columns: Columns3,
  offer: Tag, divider: Minus, spacer: MoveVertical, social: Users2, video: Video, html: Code2, footer: PanelBottom, motion: Clapperboard, summary: ReceiptText,
  dots: Grip, chat: MessagesSquare, apps: Smartphone, stats: Hash, tags: Tags,
};

type Panel = "blocks" | "layers" | "style" | "images";
type Device = "desktop" | "mobile";
type Drop = { index: number } | null;

/** /campaigns/templates/:templateId — the drag-and-drop email designer. */
export function TemplateDesigner() {
  const { templateId = "" } = useParams();
  const q = useTemplate(templateId);
  if (q.isPending) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return <Designer key={`${q.data.id}`} tpl={q.data} />;
}

function Designer({ tpl }: { tpl: TemplateOut }) {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const changed = useCampaignsChanged();
  const canEdit = tpl.can_edit;
  const [name, setName] = useState(tpl.name);
  const [subject, setSubject] = useState(tpl.subject);
  const [preheader, setPreheader] = useState(tpl.preheader ?? "");
  const [category, setCategory] = useState(tpl.category);
  const [design, setDesign] = useState<Design>(() => normalize(tpl.design));
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>("blocks");
  const [device, setDevice] = useState<Device>("desktop");
  const [past, setPast] = useState<Design[]>([]);
  const [future, setFuture] = useState<Design[]>([]);
  const lastPush = useRef(0);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState<TemplateOut>(tpl);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const [modal, setModal] = useState<"preview" | "test" | "history" | "reject" | null>(null);

  const update = useCallback((next: Design, coalesce = false) => {
    setDesign((prev) => {
      const now = Date.now();
      if (!coalesce || now - lastPush.current > 700) setPast((p) => [...p.slice(-60), prev]);
      lastPush.current = now;
      return next;
    });
    setFuture([]);
    setDirty(true);
  }, []);
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [design, ...f]);
    setDesign(past[past.length - 1] ?? design);
    setPast((p) => p.slice(0, -1));
    setDirty(true);
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, design]);
    setDesign(future[0] ?? design);
    setFuture((f) => f.slice(1));
    setDirty(true);
  };

  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/campaigns/templates/{template_id}", {
      params: { path: { template_id: tpl.id } },
      body: { name, subject, preheader: preheader || null, category: category as never, design: design as never },
    })),
    onSuccess: (d) => { setSaved(d); setDirty(false); changed(); setNotice({ tone: "success", text: t("campaigns.designer.saved") }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const act = useMutation({
    mutationFn: async (a: { kind: "submit" | "approve" | "reject" | "share" | "unshare"; note?: string }) => {
      const path = { params: { path: { template_id: tpl.id } } };
      if (dirty && a.kind === "submit") await save.mutateAsync();
      if (a.kind === "submit") return call(api.POST("/api/v1/campaigns/templates/{template_id}/submit", path));
      if (a.kind === "share" || a.kind === "unshare") return call(api.POST("/api/v1/campaigns/templates/{template_id}/share", { ...path, body: { shared: a.kind === "share" } }));
      return call(api.POST("/api/v1/campaigns/templates/{template_id}/review", { ...path, body: { decision: a.kind, note: a.note ?? null } }));
    },
    onSuccess: (d, a) => { setSaved(d); changed(); setModal(null); setNotice({ tone: "success", text: t(`campaigns.designer.done.${a.kind}`) }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const copy = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/templates", { body: { name: t("campaigns.templates.copyName", { name: tpl.name }), category: tpl.category as never, subject: tpl.subject, copy_from: tpl.id } })),
    onSuccess: (d) => { changed(); nav(`/campaigns/templates/${d.id}`); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });

  // Keyboard: save, undo, redo, delete the selected block.
  const onScreen = usePageActiveRef();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!onScreen.current) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); if (canEdit) save.mutate(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && !typing && selected && canEdit) { e.preventDefault(); remove(selected); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const blocks = design.blocks;
  const sel = blocks.find((b) => b.id === selected) ?? null;
  const insert = (b: Block, index?: number) => {
    const at = index ?? (sel ? blocks.indexOf(sel) + 1 : blocks.length);
    update({ ...design, blocks: [...blocks.slice(0, at), b, ...blocks.slice(at)] });
    setSelected(b.id);
  };
  const insertMany = (list: Block[], index?: number) => {
    if (!list.length) return;
    const at = index ?? (sel ? blocks.indexOf(sel) + 1 : blocks.length);
    update({ ...design, blocks: [...blocks.slice(0, at), ...list, ...blocks.slice(at)] });
    setSelected(list[0]!.id);
  };
  const move = (id: string, to: number) => {
    const from = blocks.findIndex((b) => b.id === id);
    if (from < 0) return;
    const next = [...blocks];
    const [b] = next.splice(from, 1);
    if (!b) return;
    next.splice(to > from ? to - 1 : to, 0, b);
    update({ ...design, blocks: next });
  };
  const remove = (id: string) => { update({ ...design, blocks: blocks.filter((b) => b.id !== id) }); setSelected(null); };
  const dup = (id: string) => {
    const i = blocks.findIndex((b) => b.id === id);
    const orig = blocks[i];
    if (!orig) return;
    const copyB: Block = { ...structuredClone(orig), id: newId() };
    update({ ...design, blocks: [...blocks.slice(0, i + 1), copyB, ...blocks.slice(i + 1)] });
    setSelected(copyB.id);
  };
  const setProps = (id: string, props: Props) =>
    update({ ...design, blocks: blocks.map((b) => (b.id === id ? { ...b, props: { ...b.props, ...props } } : b)) }, true);
  const setSettings = (s: Partial<DesignSettings>) => update({ ...design, settings: { ...design.settings, ...s } }, true);

  const swatches = useMemo(() => swatchGroups(design), [design]);
  const status = saved.status;
  const willReset = canEdit && ["approved", "pending"].includes(status) && dirty;
  return (
    <Swatches.Provider value={swatches}>
    <StoreLinks.Provider value={{ ...tpl.store_urls, ...tpl.social_urls }}>
    <div className="-mt-2 space-y-3">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200/80" data-tour="designer-bar">
        <Link to="/campaigns/templates" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label={t("campaigns.designer.back")}><ArrowLeft className="size-5" /></Link>
        <input data-tour="page-title" value={name} disabled={!canEdit} onChange={(e) => { setName(e.target.value); setDirty(true); }}
          className="min-w-0 flex-1 rounded-lg border border-transparent px-2 py-1 text-lg font-semibold text-slate-900 outline-none hover:border-slate-200 focus:border-brand" />
        <Badge tone={statusTone(status)}>{t(`campaigns.tstatus.${status}`)}</Badge>
        {saved.shared && <Badge tone="blue">{t("campaigns.templates.shared")}</Badge>}
        <span className="text-xs text-slate-400">v{saved.version}</span>
        <div className="flex items-center gap-1">
          <IconBtn label={t("campaigns.designer.undo")} onClick={undo} disabled={!past.length || !canEdit}><Undo2 className="size-4" /></IconBtn>
          <IconBtn label={t("campaigns.designer.redo")} onClick={redo} disabled={!future.length || !canEdit}><Redo2 className="size-4" /></IconBtn>
          <div className="mx-1 flex rounded-lg bg-slate-100 p-0.5" data-tour="designer-device">
            <IconBtn label={t("campaigns.designer.desktop")} active={device === "desktop"} onClick={() => setDevice("desktop")}><Monitor className="size-4" /></IconBtn>
            <IconBtn label={t("campaigns.designer.mobile")} active={device === "mobile"} onClick={() => setDevice("mobile")}><Smartphone className="size-4" /></IconBtn>
          </div>
          <IconBtn label={t("campaigns.designer.history")} onClick={() => setModal("history")}><History className="size-4" /></IconBtn>
        </div>
        <Button variant="secondary" onClick={() => setModal("preview")}><Eye className="size-4" />{t("campaigns.designer.preview")}</Button>
        <Button variant="secondary" onClick={() => setModal("test")}><Send className="size-4" />{t("campaigns.designer.test")}</Button>
        {canEdit ? (
          <>
            <Button variant="secondary" busy={save.isPending} onClick={() => save.mutate()} disabled={!dirty}><Save className="size-4" />{dirty ? t("common.save") : t("campaigns.designer.savedShort")}</Button>
            {(status === "draft" || status === "rejected") && (
              <Button busy={act.isPending} onClick={() => act.mutate({ kind: "submit" })} data-tour="designer-submit"><CheckCircle2 className="size-4" />{t("campaigns.designer.submit")}</Button>
            )}
          </>
        ) : (
          <Button busy={copy.isPending} onClick={() => copy.mutate()}><Copy className="size-4" />{t("campaigns.templates.copy")}</Button>
        )}
        {saved.can_approve && status === "pending" && !dirty && (
          <>
            <Button variant="danger" onClick={() => setModal("reject")}><XCircle className="size-4" />{t("campaigns.designer.reject")}</Button>
            <Button busy={act.isPending} onClick={() => act.mutate({ kind: "approve" })}><CheckCircle2 className="size-4" />{t("campaigns.designer.approve")}</Button>
          </>
        )}
        {saved.can_approve && status === "approved" && me && (
          <Button variant="secondary" onClick={() => act.mutate({ kind: saved.shared ? "unshare" : "share" })}><Share2 className="size-4" />{saved.shared ? t("campaigns.designer.unshare") : t("campaigns.designer.share")}</Button>
        )}
      </div>

      {/* Subject line */}
      <div className="grid gap-3 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200/80 md:grid-cols-[1fr_1fr_12rem]" data-tour="designer-subject">
        <TagInput label={t("campaigns.designer.subject")} value={subject} disabled={!canEdit} placeholder={t("campaigns.designer.subjectHint")}
          onChange={(v) => { setSubject(v); setDirty(true); }} />
        <TagInput label={t("campaigns.designer.preheader")} value={preheader} disabled={!canEdit} placeholder={t("campaigns.designer.preheaderHint")}
          onChange={(v) => { setPreheader(v); setDirty(true); }} />
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500">{t("campaigns.templates.category")}</span>
          <select value={category} disabled={!canEdit} onChange={(e) => { setCategory(e.target.value); setDirty(true); }}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm">
            {CATEGORIES.map((c) => <option key={c} value={c}>{t(`campaigns.category.${c}`)}</option>)}
          </select>
        </label>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {willReset && <Alert tone="info">{t("campaigns.designer.resetWarning")}</Alert>}
      {status === "rejected" && saved.review_note && <Alert>{t("campaigns.designer.rejectedNote", { by: saved.reviewed_by ?? "", note: saved.review_note })}</Alert>}
      {status === "pending" && !saved.can_approve && <Alert tone="info">{t("campaigns.designer.waiting")}</Alert>}
      {!canEdit && <Alert tone="info">{t("campaigns.designer.readOnly")}</Alert>}

      <div className="grid gap-3 lg:grid-cols-[17rem_minmax(0,1fr)_19rem]">
        {/* Left: blocks, layers, style, images */}
        <aside className="h-fit rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80 lg:sticky lg:top-4" data-tour="designer-palette">
          <div className="grid grid-cols-4 gap-1 border-b border-slate-100 p-1.5">
            {([["blocks", LayoutTemplate], ["layers", Layers], ["style", Palette], ["images", Images]] as [Panel, LucideIcon][]).map(([k, Icon]) => (
              <button key={k} onClick={() => setPanel(k)} className={cx("flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium",
                panel === k ? "bg-slate-900 text-white" : "text-slate-500 hover:bg-slate-100")}>
                <Icon className="size-4" />{t(`campaigns.designer.panel.${k}`)}
              </button>
            ))}
          </div>
          <div className="max-h-[calc(100vh-14rem)] overflow-y-auto p-3">
            {panel === "blocks" && <Palette_ disabled={!canEdit} onAdd={(type) => insert(block(type))} onPreset={(key) => insertMany(brandBlocks(key, design))} />}
            {panel === "layers" && <LayersPanel blocks={blocks} selected={selected} onSelect={setSelected} onMove={move} disabled={!canEdit} />}
            {panel === "style" && <StylePanel s={design.settings} keeps={keepsColors(design)} onChange={setSettings} disabled={!canEdit}
              brand={teleKitOf(design)} onBrand={(c, m) => update(rebrand(design, c, m))}
              onTheme={(th) => update({ settings: { ...design.settings, ...th.settings }, blocks: blocks.map((b) => (b.type === "hero" && !b.props.image_url ? { ...b, props: { ...b.props, background: th.hero[0], gradient: th.hero[1] } } : b)) })} />}
            {panel === "images" && <ImageLibrary disabled={!canEdit} onPick={(url) => {
              if (sel && ["image", "hero", "video"].includes(sel.type)) setProps(sel.id, { image_url: url });
              else insert(block("image", { image_url: url }));
            }} />}
          </div>
        </aside>

        {/* Canvas */}
        <Canvas design={design} device={device} selected={selected} onSelect={setSelected} canEdit={canEdit}
          onDropNew={(type, i) => insert(block(type), i)} onDropPreset={(key, i) => insertMany(brandBlocks(key, design), i)} onMove={move} onRemove={remove} onDup={dup}
          brandName={tpl.tenant_name} logoUrl={tpl.logo_url ? absolute(tpl.logo_url) : null} logoDarkUrl={tpl.logo_dark_url ? absolute(tpl.logo_dark_url) : null} storeUrls={tpl.store_urls ?? {}} socialUrls={tpl.social_urls ?? {}} />

        {/* Right: the selected block's settings */}
        <aside className="h-fit rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80 lg:sticky lg:top-4" data-tour="designer-inspector">
          {sel ? (
            <Inspector key={sel.id} b={sel} disabled={!canEdit} onChange={(p) => setProps(sel.id, p)}
              onRemove={() => remove(sel.id)} onDup={() => dup(sel.id)}
              onUp={() => move(sel.id, Math.max(0, blocks.indexOf(sel) - 1))} onDown={() => move(sel.id, blocks.indexOf(sel) + 2)} />
          ) : (
            <div className="space-y-3 p-4 text-sm text-slate-500">
              <p className="font-medium text-slate-800">{t("campaigns.designer.nothingSelected")}</p>
              <p>{t("campaigns.designer.nothingSelectedHint")}</p>
              <Checklist tpl={saved} subject={subject} design={design} />
            </div>
          )}
        </aside>
      </div>

      {modal === "preview" && <PreviewModal design={design} subject={subject} preheader={preheader} tenant={tpl.tenant_id} onClose={() => setModal(null)} />}
      {modal === "test" && <TestModal id={tpl.id} dirty={dirty} onSave={() => save.mutateAsync()} email={me?.email ?? ""} onClose={() => setModal(null)} />}
      {modal === "history" && (
        <Modal title={t("campaigns.designer.history")} onClose={() => setModal(null)}>
          <ol className="space-y-3">
            {[...saved.history].reverse().map((h, i) => (
              <li key={i} className="flex gap-3 text-sm">
                <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" />
                <div>
                  <div className="font-medium text-slate-800">{t(`campaigns.history.${h.action}`)}</div>
                  <div className="text-xs text-slate-500">{h.by} · {fmtDate(h.at)}</div>
                  {h.note && <div className="mt-1 rounded-lg bg-slate-50 px-2 py-1 text-slate-600">{h.note}</div>}
                </div>
              </li>
            ))}
          </ol>
        </Modal>
      )}
      {modal === "reject" && <RejectModal busy={act.isPending} onClose={() => setModal(null)} onReject={(note) => act.mutate({ kind: "reject", note })} />}
    </div>
    </StoreLinks.Provider>
    </Swatches.Provider>
  );
}

function normalize(raw: unknown): Design {
  const d = (raw ?? {}) as Partial<Design>;
  return { settings: { ...DEFAULT_SETTINGS, ...(d.settings ?? {}) }, blocks: (d.blocks ?? []).map((b) => ({ ...b, props: b.props ?? {} })) };
}

function IconBtn({ label, onClick, disabled, active, children }: { label: string; onClick: () => void; disabled?: boolean; active?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} disabled={disabled}
      className={cx("rounded-md p-1.5 transition disabled:opacity-30", active ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:bg-slate-100 hover:text-slate-800")}>
      {children}
    </button>
  );
}

/* ── Left panels ── */

function Palette_({ onAdd, onPreset, disabled }: { onAdd: (t: BlockType) => void; onPreset: (key: string) => void; disabled: boolean }) {
  const t = useT();
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">{t("campaigns.designer.dragHint")}</p>
      {BLOCK_GROUPS.map((g) => (
        <div key={g.key}>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t(`campaigns.designer.group.${g.key}`)}</div>
          <div className="grid grid-cols-2 gap-1.5">
            {g.types.map((type) => {
              const Icon = BLOCK_ICONS[type];
              return (
                <button key={type} type="button" disabled={disabled} draggable={!disabled} onClick={() => onAdd(type)}
                  onDragStart={(e) => { e.dataTransfer.setData("text/kk-new", type); e.dataTransfer.effectAllowed = "copy"; }}
                  className="group flex cursor-grab flex-col items-center gap-1 rounded-xl border border-slate-200 bg-slate-50/60 px-2 py-2.5 text-xs font-medium text-slate-700 transition hover:-translate-y-0.5 hover:border-brand/40 hover:bg-white hover:shadow-md active:cursor-grabbing disabled:opacity-40">
                  <Icon className="size-5 text-slate-500 group-hover:text-brand" />
                  {t(`campaigns.block.${type}`)}
                </button>
              );
            })}
            {g.key === "brand" && BRAND_PRESETS.map(({ key }) => (
              <button key={key} type="button" disabled={disabled} draggable={!disabled} onClick={() => onPreset(key)}
                onDragStart={(e) => { e.dataTransfer.setData("text/kk-preset", key); e.dataTransfer.effectAllowed = "copy"; }}
                className="group flex cursor-grab flex-col items-center gap-1 rounded-xl border border-slate-200 bg-slate-50/60 px-2 py-2.5 text-center text-xs font-medium text-slate-700 transition hover:-translate-y-0.5 hover:border-brand/40 hover:bg-white hover:shadow-md active:cursor-grabbing disabled:opacity-40">
                <Sparkles className="size-5 text-slate-500 group-hover:text-brand" />
                {t(`campaigns.brandPreset.${key}`)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function LayersPanel({ blocks, selected, onSelect, onMove, disabled }: { blocks: Block[]; selected: string | null; onSelect: (id: string) => void; onMove: (id: string, to: number) => void; disabled: boolean }) {
  const t = useT();
  const [over, setOver] = useState<number | null>(null);
  if (!blocks.length) return <p className="text-sm text-slate-500">{t("campaigns.designer.empty")}</p>;
  return (
    <ol className="space-y-1">
      {blocks.map((b, i) => {
        const Icon = BLOCK_ICONS[b.type];
        return (
          <li key={b.id} draggable={!disabled}
            onDragStart={(e) => e.dataTransfer.setData("text/kk-move", b.id)}
            onDragOver={(e) => { e.preventDefault(); setOver(i); }} onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/kk-move"); if (id) onMove(id, i); setOver(null); }}
            onClick={() => onSelect(b.id)}
            className={cx("flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm", selected === b.id ? "bg-brand/10 text-slate-900" : "hover:bg-slate-50",
              over === i && "ring-2 ring-brand/50")}>
            <GripVertical className="size-3.5 text-slate-300" />
            <Icon className="size-4 text-slate-500" />
            <span className="min-w-0 flex-1 truncate">{label(b) || t(`campaigns.block.${b.type}`)}</span>
            {b.props.hide_mobile && <Smartphone className="size-3 text-amber-500" />}
            {b.props.hide_desktop && <Monitor className="size-3 text-amber-500" />}
          </li>
        );
      })}
    </ol>
  );
}

const label = (b: Block) => (String(b.props.title ?? b.props.text ?? b.props.label ?? "").split("\n")[0] ?? "").replace(/[*[\]]/g, "").slice(0, 40);

function StylePanel({ s, keeps, onChange, onTheme, brand, onBrand, disabled }: {
  s: DesignSettings; keeps: boolean; onChange: (s: Partial<DesignSettings>) => void; onTheme: (th: (typeof THEMES)[number]) => void;
  brand: { colour: TeleColour; mode: "light" | "dark" }; onBrand: (c: TeleColour, m: "light" | "dark") => void; disabled: boolean;
}) {
  const t = useT();
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <div data-tour="designer-brand-colours">
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.designer.brandColours")}</div>
        <div className="grid grid-cols-5 gap-1.5">
          {TELE_COLOURS.map((c) => (
            <button key={c} type="button" title={t(`campaigns.teleColour.${c}`)} onClick={() => onBrand(c, brand.mode)}
              className={cx("h-10 rounded-lg ring-1 ring-slate-200 transition hover:scale-105", brand.colour === c && "ring-2 ring-slate-900 ring-offset-2")}
              style={{ background: `linear-gradient(135deg, ${TELE[c].light}, ${TELE[c].base} 55%, ${TELE[c].dark})` }} />
          ))}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-0.5">
          {(["light", "dark"] as const).map((m) => (
            <button key={m} type="button" onClick={() => onBrand(brand.colour, m)}
              className={cx("rounded-md py-1.5 text-xs font-medium", brand.mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>
              {t(`campaigns.designer.mode_${m}`)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[11px] leading-snug text-slate-500">{t("campaigns.designer.brandColoursHint")}</p>
      </div>
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.designer.themes")}</div>
        <div className="grid grid-cols-4 gap-1.5">
          {THEMES.map((th) => (
            <button key={th.key} type="button" title={t(`campaigns.theme.${th.key}`)} onClick={() => onTheme(th)}
              className="h-10 rounded-lg ring-1 ring-slate-200 transition hover:scale-105" style={{ background: `linear-gradient(135deg, ${th.hero[0]}, ${th.hero[1]})` }} />
          ))}
        </div>
      </div>
      <ColorF label={t("campaigns.style.background")} value={s.background} onChange={(v) => onChange({ background: v })} />
      <ColorF label={t("campaigns.style.contentBackground")} value={s.content_background} onChange={(v) => onChange({ content_background: v })} />
      <ColorF label={t("campaigns.style.headingColor")} value={s.heading_color} onChange={(v) => onChange({ heading_color: v })} />
      <ColorF label={t("campaigns.style.textColor")} value={s.text_color} onChange={(v) => onChange({ text_color: v })} />
      <ColorF label={t("campaigns.style.linkColor")} value={s.link_color} onChange={(v) => onChange({ link_color: v })} />
      <ColorF label={t("campaigns.style.buttonColor")} value={s.button_color} onChange={(v) => onChange({ button_color: v })} />
      <ColorF label={t("campaigns.style.buttonText")} value={s.button_text_color} onChange={(v) => onChange({ button_text_color: v })} />
      <FontF label={t("campaigns.style.font")} value={s.font} onChange={(v) => onChange({ font: v || "system" })} />
      <FontF label={t("campaigns.style.headingFont")} value={s.heading_font ?? ""} onChange={(v) => onChange({ heading_font: v || null })} same={t("campaigns.style.sameFont")} />
      <RangeF label={t("campaigns.style.headingWeight")} value={s.heading_weight ?? 800} min={300} max={900} step={100} onChange={(v) => onChange({ heading_weight: v })} />
      <RangeF label={t("campaigns.style.headingSpacing")} value={s.heading_spacing ?? 0} min={-2} max={8} step={0.5} unit="px" onChange={(v) => onChange({ heading_spacing: v })} />
      <ToggleF label={t("campaigns.style.buttonCaps")} value={!!s.button_caps} onChange={(v) => onChange({ button_caps: v })} />
      <div>
        <ToggleF label={t("campaigns.style.keepColors")} value={keeps} onChange={(v) => onChange({ keep_colors: v })} />
        <p className="mt-1.5 text-[11px] leading-snug text-slate-500">{t("campaigns.style.keepColorsHint")}</p>
      </div>
      <RangeF label={t("campaigns.style.width")} value={s.content_width} min={480} max={760} step={10} unit="px" onChange={(v) => onChange({ content_width: v })} />
      <RangeF label={t("campaigns.style.radius")} value={s.radius} min={0} max={32} unit="px" onChange={(v) => onChange({ radius: v })} />
      <RangeF label={t("campaigns.style.fontSize")} value={s.font_size} min={12} max={20} unit="px" onChange={(v) => onChange({ font_size: v })} />
      <RangeF label={t("campaigns.style.lineHeight")} value={s.line_height} min={1.2} max={2} step={0.1} onChange={(v) => onChange({ line_height: v })} />
      <RangeF label={t("campaigns.style.padding")} value={s.padding} min={0} max={60} unit="px" onChange={(v) => onChange({ padding: v })} />
    </fieldset>
  );
}

/** Font picker: the fonts of My appearance (web fonts) and the classic email-safe ones. */
function FontF({ label, value, onChange, same }: { label: string; value: string; onChange: (v: string) => void; same?: string }) {
  const t = useT();
  const groups: [string, [string, string][]][] = [
    [t("campaigns.style.fontsSerif"), APP_FONTS.filter((f) => f.category === "serif").map((f) => [f.id, f.name])],
    [t("campaigns.style.fontsSans"), APP_FONTS.filter((f) => f.category === "sans").map((f) => [f.id, f.name])],
    [t("campaigns.style.fontsSafe"), Object.entries(FONTS).map(([k, [n]]) => [k, n])],
    [t("campaigns.style.fontsBrand"), [...Object.entries(BRAND_FONTS).map(([k, [n]]) => [k, n] as [string, string]), ["funnel-sans", "Funnel Sans"]]],
  ];
  useEffect(() => { void loadFont(value); loadBrandFont(value); }, [value]);
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} style={{ fontFamily: fontStack(value) ?? undefined }}>
        {same && <option value="">{same}</option>}
        {groups.map(([g, opts]) => <optgroup key={g} label={g}>{opts.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</optgroup>)}
      </select>
      {value in WEB_FONTS && <span className="mt-1 block text-[11px] leading-snug text-slate-500">{t("campaigns.style.webFontHint")}</span>}
    </label>
  );
}

function ImageLibrary({ onPick, disabled }: { onPick: (url: string) => void; disabled: boolean }) {
  const t = useT();
  const assets = useAssets();
  const changed = useCampaignsChanged();
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => {
    const all = assets.data ?? [];
    const out: [string, typeof all][] = [];
    const own = all.filter((a) => !a.group);
    if (own.length) out.push([t("campaigns.designer.yourImages"), own]);
    for (const g of [...new Set(all.map((a) => a.group).filter(Boolean))] as string[]) out.push([g, all.filter((a) => a.group === g)]);
    return out;
  }, [assets.data, t]);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return call(api.POST("/api/v1/campaigns/assets", { body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: (a) => { changed(); onPick(absolute(a.url)); },
    onError: (e) => setErr(e.message),
  });
  return (
    <div className="space-y-3">
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
      <Button variant="secondary" className="w-full" busy={upload.isPending} disabled={disabled} onClick={() => input.current?.click()}><Upload className="size-4" />{t("campaigns.designer.upload")}</Button>
      <p className="text-xs text-slate-500">{t("campaigns.designer.imagesHint")}</p>
      {err && <Alert>{err}</Alert>}
      {groups.map(([label, list]) => (
        <div key={label} className="space-y-1.5">
          <p className="text-xs font-semibold text-slate-600">{label}</p>
          <div className="grid grid-cols-2 gap-2">
            {list.map((a) => (
              <button key={a.id} type="button" disabled={disabled} onClick={() => onPick(absolute(a.url))} title={a.name}
                className={`aspect-square overflow-hidden rounded-lg ring-1 ring-slate-200 hover:ring-2 hover:ring-brand ${a.group ? "bg-[conic-gradient(#e2e8f0_25%,#f8fafc_0_50%,#e2e8f0_0_75%,#f8fafc_0)] bg-[length:16px_16px] p-2" : "bg-slate-100"}`}>
                <img src={a.url} alt={a.name} className={`size-full ${a.group ? "object-contain" : "object-cover"}`} />
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Mail apps need full addresses for pictures. */
const absolute = (url: string) => (url.startsWith("/") ? `${window.location.origin}${url}` : url);

/* ── Canvas ── */

function Canvas({ design, device, selected, onSelect, canEdit, onDropNew, onDropPreset, onMove, onRemove, onDup, brandName, logoUrl, logoDarkUrl, storeUrls, socialUrls }: {
  design: Design; device: Device; selected: string | null; onSelect: (id: string | null) => void; canEdit: boolean;
  onDropNew: (t: BlockType, index: number) => void; onDropPreset: (key: string, index: number) => void; onMove: (id: string, to: number) => void; onRemove: (id: string) => void; onDup: (id: string) => void;
  brandName: string; logoUrl: string | null; logoDarkUrl: string | null; storeUrls: Record<string, string>; socialUrls: Record<string, string>;
}) {
  const t = useT();
  const [drop, setDrop] = useState<Drop>(null);
  const st = design.settings;
  const width = device === "mobile" ? 375 : st.content_width;
  const values = useMemo(() => ({ ...SAMPLE_VALUES, account_name: brandName, platform_name: brandName }), [brandName]);
  useEffect(() => { void loadFont(st.font); void loadFont(st.heading_font); loadBrandFont(st.font); loadBrandFont(st.heading_font); }, [st.font, st.heading_font]);
  const over = (e: DragEvent, i: number) => {
    if (!canEdit) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDrop({ index: e.clientY < r.top + r.height / 2 ? i : i + 1 });
  };
  const dropped = (e: DragEvent) => {
    e.preventDefault();
    if (!drop || !canEdit) return;
    const type = e.dataTransfer.getData("text/kk-new") as BlockType;
    const id = e.dataTransfer.getData("text/kk-move");
    const preset = e.dataTransfer.getData("text/kk-preset");
    if (type) onDropNew(type, drop.index);
    else if (preset) onDropPreset(preset, drop.index);
    else if (id) onMove(id, drop.index);
    setDrop(null);
  };
  const line = (i: number) => drop?.index === i && <div className="pointer-events-none relative z-10 -my-[3px] h-[6px] rounded-full bg-brand shadow-[0_0_0_3px_rgba(255,255,255,.8)]" />;
  return (
    <div className="min-h-[70vh] overflow-x-auto rounded-2xl p-4 shadow-inner ring-1 ring-slate-200/80 sm:p-8" style={{ background: st.background }}
      onClick={() => onSelect(null)} data-tour="designer-canvas">
      <style>{`${phoneCss(".kk-mobile ")}.kk-canvas a{pointer-events:none}${ANIM_CSS}`}</style>
      <div className={cx("kk-canvas mx-auto transition-[width] duration-300", device === "mobile" && "kk-mobile")} style={{ width }}
        onDragOver={(e) => { if (!design.blocks.length) { e.preventDefault(); setDrop({ index: 0 }); } }} onDrop={dropped} onDragLeave={(e) => { if (e.currentTarget === e.target) setDrop(null); }}>
        {device === "mobile" && <div className="mx-auto mb-3 h-1.5 w-16 rounded-full bg-slate-900/20" />}
        <div className="overflow-hidden shadow-[0_24px_60px_-28px_rgba(15,23,42,.45)]" style={{ background: st.content_background, borderRadius: st.radius }}>
          {!design.blocks.length && (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-sm text-slate-400">
              <Plus className="size-8" />{t("campaigns.designer.emptyCanvas")}
            </div>
          )}
          {design.blocks.map((b, i) => {
            const hidden = (device === "mobile" && b.props.hide_mobile) || (device === "desktop" && b.props.hide_desktop);
            return (
              <div key={b.id}>
                {line(i)}
                <div draggable={canEdit} onDragStart={(e) => { e.dataTransfer.setData("text/kk-move", b.id); e.dataTransfer.effectAllowed = "move"; }}
                  onDragOver={(e) => over(e, i)} onDrop={dropped}
                  onClick={(e) => { e.stopPropagation(); onSelect(b.id); }}
                  className={cx("group relative cursor-pointer outline-offset-[-2px] transition", selected === b.id ? "outline outline-2 outline-brand" : "hover:outline hover:outline-2 hover:outline-brand/40", hidden && "opacity-35")}>
                  {b.type === "html" ? <HtmlFrame html={String(b.props.html ?? "")} /> : b.type === "motion" ? <MotionRow b={b} st={st} /> : (
                    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0}>
                      <tbody dangerouslySetInnerHTML={{ __html: blockHtml(b, st, { brandName, values, logoUrl, logoDarkUrl, storeUrls, socialUrls }) }} />
                    </table>
                  )}
                  <span className={cx("absolute left-2 top-2 rounded-md bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-medium text-white", selected === b.id ? "block" : "hidden group-hover:block")}>
                    {t(`campaigns.block.${b.type}`)}{hidden ? ` · ${t(device === "mobile" ? "campaigns.designer.hiddenMobile" : "campaigns.designer.hiddenDesktop")}` : ""}
                  </span>
                  {selected === b.id && canEdit && (
                    <div className="absolute -right-2 top-2 z-10 flex translate-x-full flex-col gap-1 max-lg:right-2 max-lg:translate-x-0">
                      <CanvasBtn label={t("campaigns.designer.moveUp")} onClick={() => onMove(b.id, Math.max(0, i - 1))}><ArrowUp className="size-3.5" /></CanvasBtn>
                      <CanvasBtn label={t("campaigns.designer.moveDown")} onClick={() => onMove(b.id, i + 2)}><ArrowDown className="size-3.5" /></CanvasBtn>
                      <CanvasBtn label={t("campaigns.designer.duplicate")} onClick={() => onDup(b.id)}><Copy className="size-3.5" /></CanvasBtn>
                      <CanvasBtn label={t("common.delete")} danger onClick={() => onRemove(b.id)}><Trash2 className="size-3.5" /></CanvasBtn>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {line(design.blocks.length)}
        </div>
        <div className="py-4 text-center text-xs" style={{ color: "#94A3B8" }}>{t("campaigns.designer.footerNote")}</div>
      </div>
    </div>
  );
}

function CanvasBtn({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={cx("rounded-lg bg-white p-1.5 shadow-md ring-1 ring-slate-200 hover:scale-110", danger ? "text-red-600" : "text-slate-700")}>{children}</button>
  );
}

/** A motion banner on the canvas. The picture is made by the server, so it waits for typing to
 *  pause before asking for a new one. */
function MotionRow({ b, st }: { b: Block; st: DesignSettings }) {
  const [props, setProps] = useState(b.props);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const id = window.setTimeout(() => setProps(b.props), 600);
    return () => window.clearTimeout(id);
  }, [b.props]);
  const html = useMemo(() => blockHtml({ ...b, props }, st), [b, props, st]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setLoading(true);
    const el = box.current;
    if (!el) return;
    // Load events don't bubble, but they pass the parent on the way down (capture).
    const done = () => setLoading(false);
    el.addEventListener("load", done, true);
    el.addEventListener("error", done, true);
    if (el.querySelector("img")?.complete) done();
    return () => { el.removeEventListener("load", done, true); el.removeEventListener("error", done, true); };
  }, [html]);
  return (
    <div ref={box} className="relative">
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0}><tbody dangerouslySetInnerHTML={{ __html: html }} /></table>
      {(loading || props !== b.props) && <span className="absolute right-2 top-2 rounded-full bg-white/90 p-1 shadow"><Spinner className="size-4" /></span>}
    </div>
  );
}

function HtmlFrame({ html }: { html: string }) {
  const [h, setH] = useState(80);
  return (
    <iframe title="html" sandbox="allow-same-origin" srcDoc={`<!doctype html><body style="margin:0;padding:8px 28px;font-family:sans-serif">${html}</body>`}
      className="pointer-events-none block w-full border-0" style={{ height: h }}
      onLoad={(e) => setH(Math.min(800, (e.currentTarget.contentDocument?.body.scrollHeight ?? 60) + 16))} />
  );
}

/* ── Inspector: the selected block's settings ── */

function Inspector({ b, onChange, onRemove, onDup, onUp, onDown, disabled }: {
  b: Block; onChange: (p: Props) => void; onRemove: () => void; onDup: () => void; onUp: () => void; onDown: () => void; disabled: boolean;
}) {
  const t = useT();
  const p = b.props;
  const Icon = BLOCK_ICONS[b.type];
  const set = (k: string) => (v: unknown) => onChange({ [k]: v });
  const f = (key: string, el: ReactNode) => <div key={key}>{el}</div>;
  const L = (k: string) => t(`campaigns.prop.${k}`);
  const fields: ReactNode[] = [];
  const text = (k: string, multiline = false) => fields.push(f(k, <TagInput label={L(k)} value={p[k] ?? ""} onChange={set(k)} multiline={multiline} />));
  const url = (k: string) => fields.push(f(k, <UrlF label={L(k)} value={p[k] ?? ""} onChange={set(k)} />));
  const color = (k: string) => fields.push(f(k, <ColorF label={L(k)} value={p[k] ?? ""} onChange={set(k)} clearable />));
  const range = (k: string, d: number, min: number, max: number, unit = "px", step = 1) => fields.push(f(k, <RangeF label={L(k)} value={Number(p[k] ?? d)} min={min} max={max} step={step} unit={unit} onChange={set(k)} />));
  const alignF = (d = "left") => fields.push(f("align", <AlignF value={p.align ?? d} onChange={set("align")} />));
  const toggle = (k: string, d = false) => fields.push(f(k, <ToggleF label={L(k)} value={p[k] ?? d} onChange={set(k)} />));
  const image = (k = "image_url") => fields.push(f(k, <ImageF label={L(k)} value={p[k] ?? ""} onChange={set(k)} />));
  const select = (k: string, opts: [string, string][], d: string) => fields.push(f(k, <SelectF label={L(k)} value={String(p[k] ?? d)} options={opts} onChange={set(k)} />));
  /** An extra line of words inside a box, with its own link, font, size, weight and colour. */
  const noteFields = () => {
    text("note", true);
    if (!p.note) return;
    url("note_link"); select("note_font", [["body", L("font_body")], ["heading", L("font_heading")]], "body"); range("note_size", 14, 10, 28);
    select("note_weight", [["normal", L("weight_normal")], ["bold", L("weight_bold")]], "normal"); color("note_color");
  };
  const anims = (keys: string[]): [string, string][] => keys.map((k) => [k, t(`campaigns.anim.${k}`)]);
  const plain = (k: string, max: number, multiline = false) => fields.push(f(k, <label className="block"><span className="mb-1 block text-xs font-medium text-slate-500">{L(k)}</span>
    {multiline
      ? <textarea value={p[k] ?? ""} maxLength={max} rows={k === "rows" || k === "messages" ? 5 : 2} onChange={(e) => onChange({ [k]: e.target.value })} className={inputCls} />
      : <input value={p[k] ?? ""} maxLength={max} onChange={(e) => onChange({ [k]: e.target.value })} className={inputCls} />}</label>));

  switch (b.type) {
    case "header": toggle("use_logo", true); if (p.use_logo !== false) select("logo_theme", LOGO_THEMES.map((k) => [k, L(`logo_${k}`)]), "auto"); image(); range("width", 150, 40, 400); text("text"); alignF("center"); color("color"); break;
    case "hero":
      text("eyebrow"); text("title", true); text("subtitle", true); range("title_size", 34, 18, 64);
      select("animate", anims(["none", "rise", "pop", "glow"]), "none");
      text("button_label"); url("button_url"); select("button_style", BUTTON_STYLES.map((k) => [k, L(`style_${k}`)]), "solid"); select("button_animate", anims(["none", "pulse", "wiggle"]), "none");
      noteFields(); if (p.note) range("note_space", 16, 0, 60);
      color("background"); color("gradient"); color("text_color"); color("button_color"); color("button_text_color");
      image(); select("layout", [["overlay", L("layout_overlay")], ["image_top", L("layout_image_top")]], "overlay"); toggle("overlay", true);
      range("min_height", 280, 120, 600); range("radius", 0, 0, 40); range("inset", 0, 0, 40); alignF("center"); break;
    case "heading": text("eyebrow"); color("eyebrow_color"); text("text"); select("level", [["1", "H1"], ["2", "H2"], ["3", "H3"]], "2"); range("size", 24, 14, 60); color("color"); alignF(); break;
    case "text": text("text", true); range("size", 15, 11, 24); color("color"); alignF(); break;
    case "image": image(); text("alt"); url("link"); text("caption"); range("width", 100, 10, 100, "%"); range("radius", 0, 0, 40); toggle("full_bleed"); alignF("center"); break;
    case "button": text("label"); url("url"); select("style", BUTTON_STYLES.map((k) => [k, L(`style_${k}`)]), "solid"); color("color"); color("text_color"); range("radius", 10, 0, 40);
      select("size", [["sm", L("size_sm")], ["md", L("size_md")], ["lg", L("size_lg")]], "md"); toggle("full_width");
      select("animate", anims(["none", "pulse", "wiggle"]), "none"); alignF("center"); break;
    case "columns": color("card_background"); color("card_border"); range("radius", 12, 0, 40); range("button_radius", 8, 0, 40);
      color("title_color"); color("text_color"); range("text_size", 14, 11, 22); color("button_color"); color("button_text_color"); range("image_pad", 0, 0, 40);
      select("valign", [["top", L("valign_top")], ["middle", L("valign_middle")], ["bottom", L("valign_bottom")]], "top"); fields.push(f("items", <ItemsF items={p.items ?? []} onChange={set("items")} />)); break;
    case "offer": text("eyebrow"); text("title"); text("text", true); text("code"); select("code_style", [["dashed", L("code_dashed")], ["line", L("code_line")], ["soft", L("code_soft")]], "dashed"); if (p.code) toggle("copy_icon", true);
      select("animate", anims(["none", "pulse", "wiggle", "glow"]), "none");
      text("expires");
      if (p.expires) { select("expires_font", [["body", L("font_body")], ["heading", L("font_heading")]], "body"); range("expires_size", 12, 10, 24); select("expires_weight", [["normal", L("weight_normal")], ["bold", L("weight_bold")]], "normal"); color("expires_color"); }
      noteFields();
      text("button_label"); url("button_url"); color("background"); color("accent"); color("border"); range("radius", 16, 0, 40); range("button_radius", 40, 0, 40);
      range("code_space", 0, 0, 60); range("expires_space", 10, 0, 60); range("note_space", 14, 0, 60); range("button_space", 14, 0, 60); break;
    case "summary": text("title"); plain("rows", 2000, true); plain("total", 200);
      fields.push(f("rowsHint", <p className="text-xs text-slate-500">{t("campaigns.designer.summaryHint")}</p>));
      color("box_background"); color("line_color"); range("radius", 8, 0, 40); break;
    case "motion":
      fields.push(f("motionHint", <p className="rounded-lg bg-violet-50 px-2.5 py-2 text-xs text-violet-800">{t("campaigns.designer.motionHint")}</p>));
      select("effect", MOTION_EFFECTS.map((k) => [k, t(`campaigns.motion.fx.${k}`)]), "confetti");
      select("text_animation", MOTION_TEXT.map((k) => [k, t(`campaigns.motion.ta.${k}`)]), "pop");
      plain("badge", 30); plain("title", 60, true); plain("subtitle", 90);
      select("font", MOTION_FONTS.map((k) => [k, t(`campaigns.motion.font.${k}`)]), "bold");
      select("background_style", [["linear", L("bg_linear")], ["mesh", L("bg_mesh")]], "linear");
      color("color1"); color("color2"); color("text_color"); color("accent");
      range("height", 240, 140, 360);
      fields.push(f("until", <label className="block"><span className="mb-1 block text-xs font-medium text-slate-500">{L("until")}</span>
        <input type="datetime-local" value={p.until ?? ""} onChange={(e) => onChange({ until: e.target.value.slice(0, 16) })} className={inputCls} />
        <span className="mt-1 block text-xs text-slate-500">{t("campaigns.designer.untilHint")}</span></label>));
      url("link"); plain("alt", 200); range("radius", 0, 0, 40); range("inset", 0, 0, 40); break;
    case "dots":
      select("shape", DOT_SHAPES.map((k) => [k, t(`campaigns.dots.shape.${k}`)]), "globe");
      select("palette", DOT_PALETTES.map((k) => [k, t(`campaigns.dots.palette.${k}`)]), "mixed");
      range("variation", 1, 1, 20, ""); range("width", 160, 40, 560); plain("alt", 200); url("link"); color("background"); alignF("center"); break;
    case "chat": plain("messages", 2000, true);
      fields.push(f("chatHint", <p className="text-xs text-slate-500">{t("campaigns.designer.chatHint")}</p>));
      color("left_color"); color("left_text_color"); color("right_color"); color("right_text_color"); range("size", 22, 14, 36); range("radius", 22, 0, 40); color("background"); break;
    case "stats": plain("stats", 600, true);
      fields.push(f("statsHint", <p className="text-xs text-slate-500">{t("campaigns.designer.statsHint")}</p>));
      range("size", 44, 20, 80); color("number_color"); color("label_color"); color("box_background"); range("radius", 20, 0, 40); color("background"); alignF("left"); break;
    case "tags": plain("tags", 600, true);
      fields.push(f("tagsHint", <p className="text-xs text-slate-500">{t("campaigns.designer.tagsHint")}</p>));
      color("pill_color"); color("pill_text_color"); color("pill_border"); range("size", 14, 11, 22); color("background"); alignF("left"); break;
    case "apps":
      toggle("show_app_store", true); if (p.show_app_store !== false) url("app_store_url");
      toggle("show_play_store", true); if (p.show_play_store !== false) url("play_store_url");
      fields.push(f("storeHint", <StoreHint p={p} />));
      select("theme", BADGE_THEMES.map((k) => [k, L(`badge_${k}`)]), "auto"); range("height", 40, 28, 64); color("background"); alignF("center"); break;
    case "divider": color("color"); range("thickness", 1, 1, 8); range("width", 100, 10, 100, "%"); select("style", [["solid", L("style_solid")], ["dashed", L("style_dashed")], ["dotted", L("style_dotted")]], "solid"); break;
    case "spacer": range("height", 24, 4, 160); break;
    case "social": fields.push(f("links", <SocialF links={p.links ?? []} onChange={set("links")} />)); select("style", [["color", L("social_color")], ["mono", L("social_mono")]], "color"); alignF("center"); break;
    case "video": image(); url("url"); text("caption"); range("height", 300, 120, 500); range("radius", 12, 0, 40); break;
    case "html": fields.push(f("html", <label className="block"><span className="mb-1 block text-xs font-medium text-slate-500">{L("html")}</span>
      <textarea value={p.html ?? ""} onChange={(e) => onChange({ html: e.target.value })} rows={10} spellCheck={false} className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs" />
      <span className="mt-1 block text-xs text-slate-500">{t("campaigns.designer.htmlHint")}</span></label>)); break;
    case "footer": text("text", true); color("color"); alignF("center"); break;
  }
  return (
    <div>
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <span className="rounded-lg bg-brand/10 p-1.5 text-brand"><Icon className="size-4" /></span>
        <span className="flex-1 text-sm font-semibold text-slate-900">{t(`campaigns.block.${b.type}`)}</span>
        <IconBtn label={t("campaigns.designer.moveUp")} onClick={onUp} disabled={disabled}><ArrowUp className="size-4" /></IconBtn>
        <IconBtn label={t("campaigns.designer.moveDown")} onClick={onDown} disabled={disabled}><ArrowDown className="size-4" /></IconBtn>
        <IconBtn label={t("campaigns.designer.duplicate")} onClick={onDup} disabled={disabled}><Copy className="size-4" /></IconBtn>
        <IconBtn label={t("common.delete")} onClick={onRemove} disabled={disabled}><Trash2 className="size-4 text-red-600" /></IconBtn>
      </div>
      <fieldset disabled={disabled} className="max-h-[calc(100vh-12rem)] space-y-3 overflow-y-auto p-4">
        {fields}
        <details className="group rounded-xl bg-slate-50 p-3" open={!!p.box_color}>
          <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
            {L("box")}<ChevronDown className="size-4 transition group-open:rotate-180" />
          </summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs text-slate-500">{L("box_hint")}</p>
            <ColorF label={L("box_color")} value={p.box_color ?? ""} onChange={set("box_color")} clearable />
            {p.box_color && <>
              <SelectF label={L("box_round")} value={String(p.box_round ?? "all")} options={BOX_ROUNDS.map((k): [string, string] => [k, L(`round_${k}`)])} onChange={set("box_round")} />
              <RangeF label={L("box_radius")} value={Number(p.box_radius ?? 28)} min={0} max={48} unit="px" onChange={set("box_radius")} />
              <RangeF label={L("box_padding")} value={Number(p.box_padding ?? 24)} min={0} max={120} unit="px" onChange={set("box_padding")} />
              <RangeF label={L("box_inset")} value={Number(p.box_inset ?? 16)} min={0} max={60} unit="px" onChange={set("box_inset")} />
            </>}
          </div>
        </details>
        <details className="group rounded-xl bg-slate-50 p-3" open={!!(p.background || p.hide_mobile || p.hide_desktop)}>
          <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
            {t("campaigns.designer.spacing")}<ChevronDown className="size-4 transition group-open:rotate-180" />
          </summary>
          <div className="mt-3 space-y-3">
            {!["hero", "offer", "motion"].includes(b.type) && <ColorF label={L("row_background")} value={p.background ?? ""} onChange={set("background")} clearable />}
            <RangeF label={L("padding_top")} value={Number(p.padding_top ?? (b.type === "hero" ? 0 : 12))} min={0} max={120} unit="px" onChange={set("padding_top")} />
            <RangeF label={L("padding_bottom")} value={Number(p.padding_bottom ?? (b.type === "hero" ? 0 : 12))} min={0} max={120} unit="px" onChange={set("padding_bottom")} />
            <ToggleF label={<span className="flex items-center gap-1.5"><EyeOff className="size-3.5" />{L("hide_mobile")}</span>} value={!!p.hide_mobile} onChange={set("hide_mobile")} />
            <ToggleF label={<span className="flex items-center gap-1.5"><MonitorSmartphone className="size-3.5" />{L("hide_desktop")}</span>} value={!!p.hide_desktop} onChange={set("hide_desktop")} />
          </div>
        </details>
      </fieldset>
    </div>
  );
}

/* ── Fields ── */

const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50";

/** A text field with a merge-tag menu ({{first_name}} ...). */
export function TagInput({ label, value, onChange, multiline, placeholder, disabled }: { label: string; value: string; onChange: (v: string) => void; multiline?: boolean; placeholder?: string; disabled?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const add = (tag: string) => {
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    const ins = `{{${tag}}}`;
    onChange(value.slice(0, at) + ins + value.slice(el?.selectionEnd ?? at));
    setOpen(false);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + ins.length, at + ins.length); });
  };
  const Tag_ = multiline ? "textarea" : "input";
  return (
    <div className="relative block">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {!disabled && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-0.5 rounded px-1 text-[11px] font-medium text-brand hover:bg-brand/10" title={t("campaigns.designer.mergeTags")}>
            <Braces className="size-3" />{t("campaigns.designer.personalize")}
          </button>
        )}
      </div>
      <Tag_ ref={ref} value={value} disabled={disabled} placeholder={placeholder} rows={multiline ? 4 : undefined}
        onChange={(e: { target: { value: string } }) => onChange(e.target.value)} className={inputCls} />
      {open && (
        <div className="absolute right-0 top-6 z-30 w-56 rounded-xl bg-white p-1 shadow-xl ring-1 ring-slate-200">
          {MERGE_TAGS.map((tag) => (
            <button key={tag} type="button" onClick={() => add(tag)} className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-50">
              <span>{t(`campaigns.tags.${tag}`)}</span><code className="text-[10px] text-slate-400">{tag}</code>
            </button>
          ))}
          <p className="px-2 pb-1 pt-2 text-[11px] leading-snug text-slate-500">{t("campaigns.designer.fallbackHint")}</p>
        </div>
      )}
    </div>
  );
}

function UrlF({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const empty = value.trim() === "https://";
  const bad = value.trim() !== "" && !empty && !safeUrl(value);
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://" className={cx(inputCls, bad && "border-red-400")} />
      {bad && <span className="mt-1 block text-xs text-red-600">{t("campaigns.designer.badUrl")}</span>}
      {empty && <span className="mt-1 block text-xs text-amber-600">{t("campaigns.designer.emptyUrl")}</span>}
    </label>
  );
}

/** Colour groups offered under every colour picker: the email's own colours, then the brand's. */
type SwatchGroup = { key: string; colours: string[] };
const Swatches = createContext<SwatchGroup[]>([]);
/** The account's own links: App Store / Google Play (Marketing > Mail settings) and social pages (Settings > Social accounts). */
const StoreLinks = createContext<Record<string, string>>({});
const HEX6 = /^#[0-9A-Fa-f]{6}$/;

function swatchGroups(design: Design): SwatchGroup[] {
  const seen = new Set<string>();
  const add = (v: unknown) => { if (typeof v === "string" && HEX6.test(v)) seen.add(v.toUpperCase()); };
  const s = design.settings;
  [s.button_color, s.heading_color, s.text_color, s.link_color, s.content_background, s.background, s.button_text_color].forEach(add);
  const walk = (v: unknown) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); else add(v); };
  design.blocks.forEach((b) => walk(b.props));
  return [{ key: "email", colours: [...seen].slice(0, 16) }, { key: "tele", colours: TELE_SWATCHES }];
}

/** Under the store badges: which links come from Marketing > Mail settings when left empty. */
function StoreHint({ p }: { p: Record<string, unknown> }) {
  const t = useT();
  const urls = useContext(StoreLinks);
  const missing = (["app_store", "play_store"] as const).filter((k) => p[`show_${k}`] !== false && !safeUrl(String(p[`${k}_url`] ?? "")));
  if (!missing.length) return null;
  const unset = missing.filter((k) => !urls[k]);
  return (
    <p className={cx("rounded-lg px-2.5 py-2 text-xs", unset.length ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600")}>
      {t(unset.length ? "campaigns.designer.storeLinksUnset" : "campaigns.designer.storeLinksFromSettings")}{" "}
      <Link to="/campaigns/mail-settings" className="font-medium underline">{t("campaigns.designer.storeLinksOpen")}</Link>
    </p>
  );
}

export function ColorF({ label, value, onChange, clearable }: { label: string; value: string; onChange: (v: string) => void; clearable?: boolean }) {
  const t = useT();
  const groups = useContext(Swatches).filter((g) => g.colours.length);
  const [open, setOpen] = useState(false);
  const ok = HEX6.test(value);
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs font-medium text-slate-500">{label}</span>
        {groups.length > 0 && (
          <button type="button" title={t("campaigns.designer.swatches")} onClick={() => setOpen((o) => !o)}
            className={cx("grid size-7 grid-cols-2 overflow-hidden rounded border p-0.5", open ? "border-slate-900" : "border-slate-200")}>
            {(groups.at(-1)?.colours ?? []).filter((_, i) => [10, 13, 16, 19].includes(i)).map((c) => <span key={c} style={{ background: c }} />)}
          </button>
        )}
        <input type="color" value={ok ? value : "#ffffff"} onChange={(e) => onChange(e.target.value.toUpperCase())} className="h-7 w-8 cursor-pointer rounded border border-slate-200 bg-white p-0.5" />
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="auto" className="w-20 rounded-md border border-slate-300 px-1.5 py-1 font-mono text-xs" />
        {clearable && value && <button type="button" onClick={() => onChange("")} className="text-xs text-slate-400 hover:text-slate-700">✕</button>}
      </div>
      {open && (
        <div className="mt-1.5 space-y-1.5 rounded-lg bg-slate-50 p-2 ring-1 ring-slate-200">
          {groups.map((g) => (
            <div key={g.key}>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t(`campaigns.designer.swatchGroup.${g.key}`)}</div>
              <div className="flex flex-wrap gap-1">
                {g.colours.map((c) => (
                  <button key={c} type="button" title={c} onClick={() => { onChange(c); setOpen(false); }}
                    className={cx("size-5 rounded ring-1 ring-slate-300 transition hover:scale-110", value.toUpperCase() === c && "ring-2 ring-slate-900 ring-offset-1")}
                    style={{ background: c }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RangeF({ label, value, min, max, step = 1, unit = "", onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="mb-0.5 flex justify-between text-xs font-medium text-slate-500"><span>{label}</span><span className="tabular-nums text-slate-700">{value}{unit}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--brand-primary)]" />
    </label>
  );
}

function SelectF({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </label>
  );
}

function ToggleF({ label, value, onChange }: { label: ReactNode; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-slate-600">
      {label}
      <button type="button" role="switch" aria-checked={value} onClick={() => onChange(!value)}
        className={cx("relative h-5 w-9 rounded-full transition", value ? "bg-brand" : "bg-slate-300")}>
        <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition", value ? "left-[18px]" : "left-0.5")} />
      </button>
    </label>
  );
}

function AlignF({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs font-medium text-slate-500">{t("campaigns.prop.align")}</span>
      <div className="flex rounded-lg bg-slate-100 p-0.5">
        {([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as [string, LucideIcon][]).map(([k, I]) => (
          <IconBtn key={k} label={k} active={value === k} onClick={() => onChange(k)}><I className="size-4" /></IconBtn>
        ))}
      </div>
    </div>
  );
}

function ImageF({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const [pick, setPick] = useState(false);
  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-slate-500">{label}</span>
      {value && safeUrl(value) && <img src={value} alt="" className="mb-1.5 h-20 w-full rounded-lg object-cover ring-1 ring-slate-200" />}
      <div className="flex gap-1.5">
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://…" className={inputCls} />
        <button type="button" onClick={() => setPick(true)} title={t("campaigns.designer.chooseImage")} className="rounded-lg border border-slate-300 px-2 text-slate-600 hover:bg-slate-50"><GalleryHorizontalEnd className="size-4" /></button>
      </div>
      {pick && <Modal title={t("campaigns.designer.chooseImage")} onClose={() => setPick(false)}><ImageLibrary disabled={false} onPick={(u) => { onChange(u); setPick(false); }} /></Modal>}
    </div>
  );
}

function ItemsF({ items, onChange }: { items: Props[]; onChange: (v: Props[]) => void }) {
  const t = useT();
  const upd = (i: number, k: string, v: string) => onChange(items.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <details key={i} className="rounded-xl border border-slate-200 p-2.5" open={i === 0}>
          <summary className="flex cursor-pointer items-center justify-between text-sm font-medium">
            {it.title || t("campaigns.prop.card", { n: i + 1 })}
            <button type="button" onClick={(e) => { e.preventDefault(); onChange(items.filter((_, j) => j !== i)); }} className="text-slate-400 hover:text-red-600"><Trash2 className="size-3.5" /></button>
          </summary>
          <div className="mt-2 space-y-2">
            <ImageF label={t("campaigns.prop.image_url")} value={it.image_url || (it.asset ? `/api/v1/c/b/${it.asset}` : "")} onChange={(v) => onChange(items.map((x, j) => (j === i ? { ...x, image_url: v, asset: v ? x.asset : "" } : x)))} />
            {(["badge", "title", "price", "old_price", "text", "button_label"] as const).map((k) => (
              <TagInput key={k} label={t(`campaigns.prop.${k}`)} value={it[k] ?? ""} multiline={k === "text"} onChange={(v) => upd(i, k, v)} />
            ))}
            <UrlF label={t("campaigns.prop.button_url")} value={it.button_url ?? ""} onChange={(v) => upd(i, "button_url", v)} />
          </div>
        </details>
      ))}
      {items.length < 3 && <Button variant="secondary" className="w-full" onClick={() => onChange([...items, { title: "New card", text: "", button_label: "", button_url: "" }])}><Plus className="size-4" />{t("campaigns.prop.addCard")}</Button>}
    </div>
  );
}

function SocialF({ links, onChange }: { links: Props[]; onChange: (v: Props[]) => void }) {
  const t = useT();
  const own = useContext(StoreLinks);
  const blank = links.filter((l) => !safeUrl(String(l.url ?? "")));
  return (
    <div className="space-y-2">
      <span className="block text-xs font-medium text-slate-500">{t("campaigns.prop.links")}</span>
      {links.map((l, i) => (
        <div key={i} className="flex gap-1.5">
          <select value={l.network} onChange={(e) => onChange(links.map((x, j) => (j === i ? { ...x, network: e.target.value } : x)))} className="rounded-lg border border-slate-300 px-1.5 text-xs">
            {SOCIAL_NETWORKS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <input value={l.url ?? ""} onChange={(e) => onChange(links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} placeholder={own[l.network]?.replace("https://www.", "") ?? "https://"} className={inputCls} />
          <button type="button" onClick={() => onChange(links.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600"><Trash2 className="size-3.5" /></button>
        </div>
      ))}
      {blank.length > 0 && (
        <p className={cx("rounded-lg px-2.5 py-2 text-xs", blank.some((l) => !own[l.network]) ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600")}>
          {t(blank.some((l) => !own[l.network]) ? "campaigns.designer.socialUnset" : "campaigns.designer.socialFromSettings")}{" "}
          <Link to="/settings/social" className="font-medium underline">{t("campaigns.designer.socialOpen")}</Link>
        </p>
      )}
      {links.length < 9 && <Button variant="secondary" className="w-full" onClick={() => onChange([...links, { network: "website", url: "https://" }])}><Plus className="size-4" />{t("campaigns.prop.addLink")}</Button>}
    </div>
  );
}

/* ── Side bits ── */

function Checklist({ tpl, subject, design }: { tpl: TemplateOut; subject: string; design: Design }) {
  const t = useT();
  const items = [
    { ok: !!subject.trim(), text: t("campaigns.check.subject") },
    { ok: design.blocks.length > 0, text: t("campaigns.check.blocks") },
    { ok: design.blocks.some((b) => ["button", "hero", "offer", "columns"].includes(b.type)), text: t("campaigns.check.cta") },
    { ok: /\{\{\s*first_name/.test(subject + JSON.stringify(design)), text: t("campaigns.check.personal") },
    { ok: tpl.status === "approved", text: t("campaigns.check.approved") },
  ];
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.check.title")}</div>
      <ul className="space-y-1.5">
        {items.map((i) => (
          <li key={i.text} className="flex items-center gap-2 text-sm">
            <span className={cx("flex size-4 items-center justify-center rounded-full text-[10px] text-white", i.ok ? "bg-emerald-500" : "bg-slate-300")}>{i.ok ? "✓" : ""}</span>
            <span className={i.ok ? "text-slate-700" : "text-slate-500"}>{i.text}</span>
          </li>
        ))}
      </ul>
      {tpl.problems.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-amber-700">{tpl.problems.map((p: string) => <li key={p}>{translateText(getLanguage(), "server", p)}</li>)}</ul>}
    </div>
  );
}

export function PreviewModal({ design, subject, preheader, tenant, onClose, campaignId }: { design?: Design; subject?: string; preheader?: string; tenant?: string; campaignId?: string; onClose: () => void }) {
  const t = useT();
  const [device, setDevice] = useState<Device | "text">("desktop");
  const q = useMutation({
    mutationFn: () => campaignId
      ? call(api.GET("/api/v1/campaigns/{campaign_id}/preview", { params: { path: { campaign_id: campaignId } } }))
      : call(api.POST("/api/v1/campaigns/templates/preview", { body: { design: design as never, subject: subject ?? "", preheader: preheader || null, tenant_id: tenant } })),
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { q.mutate(); }, []);
  return (
    <Modal title={t("campaigns.designer.preview")} onClose={onClose} wide="xl">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-sm">
          {(["desktop", "mobile", "text"] as const).map((d) => (
            <button key={d} onClick={() => setDevice(d)} className={cx("rounded-md px-3 py-1 font-medium", device === d ? "bg-white shadow-sm" : "text-slate-500")}>{t(`campaigns.designer.view.${d}`)}</button>
          ))}
        </div>
        {subject !== undefined && <div className="min-w-0 flex-1 truncate text-sm"><span className="text-slate-500">{t("campaigns.designer.subject")}: </span><b>{subject}</b></div>}
      </div>
      {q.isPending ? <div className="flex justify-center py-20"><Spinner /></div> : q.error ? <Alert>{q.error.message}</Alert> : q.data && (
        <>
          {q.data.problems.length > 0 && <div className="mb-3"><Alert tone="info">{q.data.problems.join(" ")}</Alert></div>}
          {device === "text" ? <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-sm">{q.data.text}</pre> : (
            <div className="flex justify-center rounded-xl bg-slate-100 p-3">
              <iframe title="preview" sandbox="" srcDoc={q.data.html} className="h-[70vh] rounded-lg border-0 bg-white shadow-lg transition-[width]" style={{ width: device === "mobile" ? 390 : "100%" }} />
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function TestModal({ id, email, dirty, onSave, onClose }: { id: string; email: string; dirty: boolean; onSave: () => Promise<unknown>; onClose: () => void }) {
  const t = useT();
  const [to, setTo] = useState(email);
  const send = useMutation({
    mutationFn: async () => {
      if (dirty) await onSave();
      return call(api.POST("/api/v1/campaigns/templates/{template_id}/test", { params: { path: { template_id: id } }, body: { emails: to.split(/[,;\s]+/).filter(Boolean) } }));
    },
  });
  return (
    <Modal title={t("campaigns.designer.test")} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">{t("campaigns.designer.testHint")}</p>
        <input value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} placeholder="you@example.com" />
        {send.error && <Alert>{send.error.message}</Alert>}
        {send.data && send.data.sent.length > 0 && <Alert tone="success">{t("campaigns.designer.testSent", { to: send.data.sent.join(", ") })}</Alert>}
        {send.data && send.data.failed.length > 0 && <Alert>{send.data.failed.join(" ")}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
          <Button busy={send.isPending} onClick={() => send.mutate()}><Send className="size-4" />{t("campaigns.designer.sendTest")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function RejectModal({ onReject, onClose, busy }: { onReject: (note: string) => void; onClose: () => void; busy: boolean }) {
  const t = useT();
  const [note, setNote] = useState("");
  return (
    <Modal title={t("campaigns.designer.reject")} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">{t("campaigns.designer.rejectHint")}</p>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} className={inputCls} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="danger" busy={busy} disabled={!note.trim()} onClick={() => onReject(note.trim())}><XCircle className="size-4" />{t("campaigns.designer.reject")}</Button>
        </div>
      </div>
    </Modal>
  );
}
