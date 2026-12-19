import { ChevronDown, ChevronUp, FileClock, Layers, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { getLanguage, useT } from "@/i18n";
import { Button, cx, Modal } from "@/ui";
import { useNav } from "../nav";
import type { Field } from "./snapshot";

/** A minimised piece of work, as the tray shows it and the browser keeps it. */
export type Draft = {
  id: string;
  path: string;
  pathname: string;
  /** The page or dialog title ("New supplier", "Edit country"). */
  title: string;
  /** The first name typed in, if any ("Airalo"). */
  name: string | null;
  /** Module and page ("Suppliers and inventory · Suppliers"). */
  area: string | null;
  navTo: string | null;
  /** The wizard step it was on, when the page shows steps. */
  step: string | null;
  created: number;
  updated: number;
  fields: Field[];
  /** The page is still open (hidden); otherwise only the copy is kept. */
  alive: boolean;
  /** Was the open page when the tab closed: opened again on its own. */
  reopen?: boolean;
  /** The button that opened the dialog it was typed in. */
  opener?: string | null;
  /** The open page's minimised dialog. */
  here?: boolean;
};

export type Toast =
  | { kind: "kept"; title: string; at: number }
  | { kind: "restored"; done: number; total: number; at: number }
  | { kind: "reopened"; done?: number; at: number };

const COLLAPSE = "kkbss.drafts.folded";

/** "2 minutes ago" in the reader's language. */
function useAgo() {
  const [, tick] = useState(0);
  useEffect(() => { const h = window.setInterval(() => tick((n) => n + 1), 30000); return () => window.clearInterval(h); }, []);
  return (ts: number) => {
    const fmt = new Intl.RelativeTimeFormat(getLanguage(), { numeric: "auto", style: "short" });
    const s = Math.round((ts - Date.now()) / 1000);
    if (s > -45) return fmt.format(0, "second");
    if (s > -3600) return fmt.format(Math.round(s / 60), "minute");
    if (s > -86400) return fmt.format(Math.round(s / 3600), "hour");
    return fmt.format(Math.round(s / 86400), "day");
  };
}

function useIcon() {
  const nav = useNav();
  return (d: Draft) => (d.navTo ? nav.find(d.navTo)?.item.icon : undefined) ?? FileClock;
}

/** The dock at the bottom of the screen: one chip per minimised piece of work. */
export function DraftTray({ drafts, onOpen, onDiscard }: { drafts: Draft[]; onOpen: (d: Draft) => void; onDiscard: (id: string) => void }) {
  const t = useT();
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(COLLAPSE) === "1"; } catch { return false; } });
  const [sheet, setSheet] = useState(false);
  const [more, setMore] = useState(false);
  const fold = (v: boolean) => { setFolded(v); try { localStorage.setItem(COLLAPSE, v ? "1" : "0"); } catch { /* private window */ } };
  useEffect(() => { if (!drafts.length) { setSheet(false); setMore(false); } }, [drafts.length]);
  if (!drafts.length) return null;
  const shown = drafts.slice(0, 4);
  const rest = drafts.slice(4);

  return (
    <div data-draft-tray>
      {/* Wide screens: a dock of chips */}
      <div data-draft-dock aria-label={t("drafts.tray")} role="region"
        className="draft-dock fixed bottom-4 right-4 z-40 hidden max-w-[calc(100vw-2rem)] items-center gap-1 rounded-2xl bg-white/90 p-1.5 shadow-[0_18px_50px_-14px_rgba(15,20,35,0.35)] ring-1 ring-slate-900/10 backdrop-blur-xl sm:flex">
        <button type="button" onClick={() => fold(!folded)} title={folded ? t("drafts.show") : t("drafts.hide")} aria-expanded={!folded}
          className="flex h-11 shrink-0 items-center gap-2 rounded-xl px-2.5 text-slate-500 transition hover:bg-slate-900/[0.05] hover:text-slate-800">
          <span className="relative">
            <Layers className="h-[18px] w-[18px]" />
            <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[0.6rem] font-bold text-white">{drafts.length}</span>
          </span>
          {!folded && <span className="hidden text-[0.72rem] font-semibold uppercase tracking-[0.12em] lg:inline">{t("drafts.inProgress")}</span>}
          {folded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        {!folded && (
          <>
            <span aria-hidden className="mx-0.5 h-7 w-px bg-slate-200" />
            {shown.map((d) => <Chip key={d.id} d={d} onOpen={onOpen} onDiscard={onDiscard} />)}
            {rest.length > 0 && (
              <div className="relative">
                <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more}
                  className="flex h-11 items-center rounded-xl px-3 text-sm font-medium text-slate-600 hover:bg-slate-900/[0.05]">
                  {t("drafts.more", { count: rest.length })}
                </button>
                {more && (
                  <div className="pop-in absolute bottom-full right-0 mb-2 w-80 rounded-2xl bg-white p-1.5 shadow-[0_18px_48px_-12px_rgba(15,20,35,0.3)] ring-1 ring-slate-900/10">
                    {rest.map((d) => <Row key={d.id} d={d} onOpen={(x) => { setMore(false); onOpen(x); }} onDiscard={onDiscard} />)}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Phones: one button with a count, opening a sheet */}
      <button type="button" data-draft-dock-phone onClick={() => setSheet(true)} aria-label={t("drafts.tray")}
        className="draft-fab fixed bottom-4 right-4 z-40 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/90 text-slate-700 shadow-[0_14px_36px_-10px_rgba(15,20,35,0.45)] ring-1 ring-slate-900/10 backdrop-blur-xl sm:hidden">
        <Layers className="h-6 w-6" />
        <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-[0.7rem] font-bold text-white ring-2 ring-white">{drafts.length}</span>
      </button>
      {sheet && (
        <div className="fixed inset-0 z-50 sm:hidden">
          <div className="fade-in absolute inset-0 bg-slate-950/40 backdrop-blur-sm" onClick={() => setSheet(false)} />
          <div data-nav-chrome role="dialog" aria-label={t("drafts.tray")} className="draft-sheet absolute inset-x-0 bottom-0 max-h-[75dvh] overflow-y-auto rounded-t-3xl bg-white px-3 pb-6 pt-2 shadow-2xl">
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-slate-200" />
            <div className="flex items-center justify-between px-2 pb-2">
              <div>
                <p className="text-base font-semibold text-slate-900">{t("drafts.inProgress")}</p>
                <p className="text-xs text-slate-500">{t("drafts.sheetHint")}</p>
              </div>
              <button type="button" onClick={() => setSheet(false)} aria-label={t("common.closeDialog")} className="rounded-full p-2 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            {drafts.map((d) => <Row key={d.id} d={d} onOpen={(x) => { setSheet(false); onOpen(x); }} onDiscard={onDiscard} big />)}
          </div>
        </div>
      )}
    </div>
  );
}

function Sub({ d }: { d: Draft }) {
  const t = useT();
  const ago = useAgo();
  return (
    <>
      {d.here ? t("drafts.onThisPage") : d.step ? d.step : d.area?.split(" · ").at(-1)}
      {" · "}
      {ago(d.updated)}
    </>
  );
}

function Chip({ d, onOpen, onDiscard }: { d: Draft; onOpen: (d: Draft) => void; onDiscard: (id: string) => void }) {
  const t = useT();
  const ago = useAgo();
  const Icon = useIcon()(d);
  const [ask, setAsk] = useState(false);
  if (ask) {
    return (
      <div data-draft-chip={d.id} className="pop-in flex h-11 items-center gap-1.5 rounded-xl bg-red-50 pl-3 pr-1 ring-1 ring-red-100">
        <span className="whitespace-nowrap text-[0.8rem] font-medium text-red-700">{t("drafts.discardAsk")}</span>
        <button type="button" onClick={() => onDiscard(d.id)} className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:brightness-110">{t("drafts.discard")}</button>
        <button type="button" onClick={() => setAsk(false)} className="rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-white">{t("drafts.keep")}</button>
      </div>
    );
  }
  return (
    <div data-draft-chip={d.id} className="group/chip relative">
      <button type="button" onClick={() => onOpen(d)} aria-label={t("drafts.openNamed", { title: d.title })}
        className={cx("flex h-11 max-w-[15rem] items-center gap-2.5 rounded-xl pl-1.5 pr-8 text-left transition hover:bg-slate-900/[0.05]", d.here && "bg-brand/5 ring-1 ring-brand/20")}>
        <span className="brand-tile-soft relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
          <Icon className="h-4 w-4" />
          <span title={d.alive ? t("drafts.live") : t("drafts.copy")}
            className={cx("absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white", d.alive ? "bg-emerald-500" : "bg-amber-400")} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[0.8rem] font-semibold leading-tight text-slate-900">{d.name ? `${d.title} · ${d.name}` : d.title}</span>
          <span className="block truncate text-[0.7rem] leading-tight text-slate-500"><Sub d={d} /></span>
        </span>
      </button>
      <button type="button" onClick={() => setAsk(true)} aria-label={t("drafts.discardNamed", { title: d.title })} title={t("drafts.discard")}
        className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 opacity-60 transition hover:bg-slate-900/[0.07] hover:text-slate-700 group-hover/chip:opacity-100">
        <X className="h-3.5 w-3.5" />
      </button>
      {/* A closer look on hover */}
      <div role="tooltip" className="pointer-events-none absolute bottom-full right-0 mb-3 w-72 translate-y-1 rounded-2xl bg-white p-3.5 opacity-0 shadow-[0_20px_50px_-15px_rgba(15,20,35,0.35)] ring-1 ring-slate-900/10 transition duration-150 group-hover/chip:translate-y-0 group-hover/chip:opacity-100">
        <p className="text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{d.area ?? t("drafts.draft")}</p>
        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{d.title}</p>
        {d.name && <p className="truncate text-sm text-slate-600">{d.name}</p>}
        <dl className="mt-2.5 space-y-1 text-xs text-slate-500">
          {d.step && <div className="flex justify-between gap-3"><dt>{t("drafts.step")}</dt><dd className="truncate font-medium text-slate-700">{d.step}</dd></div>}
          {!d.here && <div className="flex justify-between gap-3"><dt>{t("drafts.filled")}</dt><dd className="font-medium text-slate-700">{d.fields.filter((f) => (typeof f.v === "string" ? f.v.trim() : f.v)).length}</dd></div>}
          <div className="flex justify-between gap-3"><dt>{t("drafts.lastEdit")}</dt><dd className="font-medium text-slate-700">{ago(d.updated)}</dd></div>
        </dl>
        <p className={cx("mt-2.5 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[0.7rem] font-medium", d.alive ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700")}>
          <span className={cx("h-1.5 w-1.5 rounded-full", d.alive ? "bg-emerald-500" : "bg-amber-400")} />
          {d.alive ? t("drafts.liveHint") : t("drafts.copyHint")}
        </p>
      </div>
    </div>
  );
}

/** A draft as a list row (the overflow list and the phone sheet). */
function Row({ d, onOpen, onDiscard, big }: { d: Draft; onOpen: (d: Draft) => void; onDiscard: (id: string) => void; big?: boolean }) {
  const t = useT();
  const Icon = useIcon()(d);
  const [ask, setAsk] = useState(false);
  return (
    <div data-draft-chip={d.id} className={cx("flex items-center gap-2 rounded-xl", big ? "p-1" : "")}>
      {ask ? (
        <div className="flex flex-1 items-center justify-between gap-2 rounded-xl bg-red-50 px-3 py-2.5">
          <span className="text-sm font-medium text-red-700">{t("drafts.discardAsk")}</span>
          <span className="flex gap-1">
            <button type="button" onClick={() => onDiscard(d.id)} className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">{t("drafts.discard")}</button>
            <button type="button" onClick={() => setAsk(false)} className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600">{t("drafts.keep")}</button>
          </span>
        </div>
      ) : (
        <>
          <button type="button" onClick={() => onOpen(d)} className={cx("flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 text-left hover:bg-slate-50", big ? "py-2.5" : "py-2")}>
            <span className="brand-tile-soft relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
              <Icon className="h-[18px] w-[18px]" />
              <span className={cx("absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white", d.alive ? "bg-emerald-500" : "bg-amber-400")} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-slate-900">{d.name ? `${d.title} · ${d.name}` : d.title}</span>
              <span className="block truncate text-xs text-slate-500"><Sub d={d} /></span>
            </span>
          </button>
          <button type="button" onClick={() => setAsk(true)} aria-label={t("drafts.discardNamed", { title: d.title })}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <Trash2 className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );
}

/** Opening something that already has unfinished work minimised. */
export function DuplicatePrompt({ draft, isNew, onResume, onFresh, onAnother }: { draft: Draft; isNew: boolean; onResume: () => void; onFresh: () => void; onAnother: () => void }) {
  const t = useT();
  const ago = useAgo();
  const Icon = useIcon()(draft);
  return (
    <Modal title={t("drafts.twinTitle")} onClose={onAnother}>
      <p className="text-sm text-slate-600">{isNew ? t("drafts.twinNew") : t("drafts.twinRecord")}</p>
      <div className="mt-4 flex items-center gap-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
        <span className="brand-tile-soft flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"><Icon className="h-[18px] w-[18px]" /></span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-slate-900">{draft.name ? `${draft.title} · ${draft.name}` : draft.title}</span>
          <span className="block truncate text-xs text-slate-500">{draft.step ? `${draft.step} · ` : ""}{t("drafts.editedAgo", { ago: ago(draft.updated) })}</span>
        </span>
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        {isNew
          ? <Button variant="secondary" onClick={onAnother}>{t("drafts.startAnother")}</Button>
          : <Button variant="secondary" onClick={onFresh}><Trash2 className="h-4 w-4" />{t("drafts.discardFresh")}</Button>}
        <Button onClick={onResume}><RotateCcw className="h-4 w-4" />{t("drafts.resume")}</Button>
      </div>
    </Modal>
  );
}

export function DraftToast({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  const t = useT();
  useEffect(() => { const h = window.setTimeout(onDone, 4200); return () => window.clearTimeout(h); }, [toast.at, onDone]);
  const text = toast.kind === "kept" ? t("drafts.kept", { title: toast.title })
    : toast.kind === "restored" ? t("drafts.restored", { done: toast.done, total: toast.total })
    : t("drafts.reopened");
  return (
    <div role="status" className="draft-toast fixed bottom-20 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-full py-2 pl-3 pr-4 text-sm text-white shadow-xl sm:bottom-24">
      <Layers className="h-4 w-4 shrink-0 text-white/70" />
      <span className="truncate">{text}</span>
    </div>
  );
}
