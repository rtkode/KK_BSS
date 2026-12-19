import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { createRoutesFromChildren, matchRoutes, Routes, useLocation, useNavigate, type Location } from "react-router-dom";
import { useT } from "@/i18n";
import { adminRoutes } from "../adminRoutes";
import { useNav } from "../nav";
import { useMe } from "../queries";
import { ScreenGate } from "../Need";
import { PageContext, type PageCtx } from "./context";
import { capture, hasContent, headline, isLookup, replay, type Field } from "./snapshot";
import { lastWriteAt } from "./writes";
import { DraftTray, DuplicatePrompt, DraftToast, type Draft, type Toast } from "./DraftTray";

/**
 * Minimised work. Every admin page is rendered here instead of a plain <Outlet>, as an
 * "instance". When someone leaves a page with unsaved typing (a menu click, quick search, the
 * back button), the instance is not thrown away: it stays mounted but hidden, frozen at its own
 * address, and a chip appears in the tray at the bottom. A click on the chip brings the very
 * same page back: every value, the wizard step, open dialogs and scroll position.
 *
 * A copy of what was typed is also kept in the browser, so after a reload the chips come back;
 * opening one then types the copy back into a fresh page.
 *
 * Nothing here knows about any one form: it watches typing inside the page and successful saves
 * (api/client.ts), so every create and edit screen gets it.
 */

type Inst = {
  id: string;
  /** Where the page is frozen while minimised. */
  loc: Location;
  /** Its dialog was minimised; the page itself is still open. */
  parked?: boolean;
  /** A saved copy to type back in once the page has loaded (draft opened after a reload). */
  replay?: Field[];
  /** The button that opens the dialog the copy was typed in. */
  opener?: string | null;
};
type State = { seen: Location; insts: Inst[]; active: string; drafts: Draft[]; prompt: string | null; toast: Toast | null };

const MAX_ALIVE = 6;
/** Page ids must not repeat after a reload (the first address's key is always "default"). */
const SESSION = `p${Date.now().toString(36)}`;
const KEEP_DAYS = 14;
const CANCEL = /^\s*(cancel|discard|close|cancelar|descartar|cerrar)\b/i;
const routes = createRoutesFromChildren(adminRoutes);

/** Pages made for creating or changing one thing: a new record, a record's page, a set-up, a
 * settings form. Typing elsewhere only counts inside a form or a dialog. */
function isWorkPage(loc: Location): boolean {
  const leaf = matchRoutes(routes, loc)?.at(-1)?.route.path ?? "";
  return leaf.includes(":") || /(^|\/)(new|setup)$/.test(leaf) || leaf.startsWith("settings") || leaf.startsWith("me/");
}

/** "2. Contacts" from a wizard's current step (number and title, without its hint). */
function stepOf(el: Element | null | undefined): string | null {
  if (!el) return null;
  const words: string[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const w = n.textContent?.trim(); if (w) words.push(w); }
  const num = words.find((w) => /^\d+$/.test(w));
  const title = words.find((w) => !/^\d+$/.test(w));
  return title ? `${num ? `${num}. ` : ""}${title}`.slice(0, 40) : null;
}

const storeKey = (user: string) => `kkbss.drafts.${user}`;
function loadDrafts(user: string): Draft[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(user)) ?? "[]") as Draft[];
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    return Array.isArray(raw) ? raw.filter((d) => d && d.id && d.updated > cutoff).map((d) => ({ ...d, alive: false })) : [];
  } catch { return []; }
}
function saveDrafts(user: string, drafts: Draft[]) {
  try { localStorage.setItem(storeKey(user), JSON.stringify(drafts)); } catch { /* full or private window */ }
}

const pathOf = (l: Location) => `${l.pathname}${l.search}${l.hash}`;

export function DraftStage() {
  const { data: me } = useMe();
  // Drafts belong to one person (and to who they are viewing as): wait to know who that is.
  if (!me) return null;
  const user = `${me.id}${me.view_as ? `.as.${me.tenant_id}` : ""}`;
  return <Stage key={user} user={user} />;
}

function Stage({ user }: { user: string }) {
  const t = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const nav = useNav();

  // Live page elements, typing times and the last click inside the page, kept outside state
  // so typing never re-renders the app.
  const els = useRef(new Map<string, HTMLElement>());
  const edits = useRef(new Map<string, number>());
  const lastInside = useRef<{ at: number; cancel: boolean }>({ at: 0, cancel: false });
  const openers = useRef(new Map<string, string>());
  const fly = useRef<{ id: string; rect: DOMRect; title: string } | null>(null);
  const findRef = useRef(nav.find);
  findRef.current = nav.find;

  const [s, setS] = useState<State>(() => {
    const first = `${SESSION}-${location.key}`;
    const saved = loadDrafts(user);
    // Reloaded in the middle of a form: bring that work straight back.
    const here = saved.find((d) => d.reopen && d.path === pathOf(location));
    const drafts = saved.filter((d) => d !== here).map((d) => ({ ...d, reopen: false }));
    return {
      seen: location,
      insts: [{ id: first, loc: location, replay: here?.fields, opener: here?.opener }],
      active: first,
      drafts,
      // Opened by its address (a bookmark, a new tab) while a draft of it is waiting.
      prompt: here ? null : drafts.find((d) => d.pathname === location.pathname)?.id ?? null,
      toast: here ? { kind: "reopened", at: Date.now() } : null,
    };
  });

  const rootsOf = useCallback((id: string): Element[] => {
    const el = els.current.get(id);
    return [...(el ? [el] : []), ...Array.from(document.querySelectorAll(`[data-draft-owner="${id}"]`))];
  }, []);
  const dirty = (id: string) => (edits.current.get(id) ?? 0) > lastWriteAt();

  /** Turn a page instance into a draft chip, from what is on screen right now. */
  const toDraft = (inst: Inst, at: Location): Draft | null => {
    const roots = rootsOf(inst.id);
    const fields = capture(roots);
    if (!inst.parked && !hasContent(fields)) return null;
    const el = els.current.get(inst.id);
    const dialog = roots.slice(1).map((r) => r.querySelector("[role=dialog]")).find(Boolean)?.getAttribute("aria-label");
    const h1 = el?.querySelector("h1")?.textContent?.trim();
    const step = stepOf(el?.querySelector('[aria-current="step"]'));
    const here = findRef.current(at.pathname);
    const now = Date.now();
    if (el) fly.current = { id: inst.id, rect: el.getBoundingClientRect(), title: dialog || h1 || here?.item.label || "" };
    return {
      id: inst.id, path: pathOf(at), pathname: at.pathname,
      title: dialog || h1 || here?.item.label || at.pathname,
      name: headline(fields), area: [here?.group?.label, here?.item.label].filter(Boolean).join(" · ") || null,
      navTo: here?.item.to ?? null, step, created: edits.current.get(`${inst.id}:first`) ?? now, updated: now,
      fields, alive: true, opener: dialog ? openers.current.get(inst.id) ?? null : null,
    };
  };

  // A new address: decide, before the page re-renders, whether the page being left becomes a
  // draft. Done while rendering so the old page never sees the new address.
  if (s.seen !== location) {
    setS((st) => {
      if (st.seen === location) return st;
      const prev = st.seen;
      const restoreId = (location.state as { kkDraft?: string } | null)?.kkDraft;
      const target = restoreId ? st.drafts.find((d) => d.id === restoreId) : undefined;
      const moved = prev.pathname !== location.pathname || !!target;
      if (!moved) return { ...st, seen: location };

      let insts = st.insts;
      let drafts = st.drafts;
      let active = st.active;
      const cur = insts.find((i) => i.id === active)!;
      const recent = Date.now() - lastInside.current.at < 1500;
      const keep = cur.parked || (dirty(cur.id) && !(recent && lastInside.current.cancel));
      const made = keep ? toDraft(cur, prev) : null;
      const fresh = `${SESSION}-${location.key}`;

      if (made) {
        insts = insts.map((i) => (i.id === cur.id ? { ...i, loc: prev } : i));
        drafts = [made, ...drafts.filter((d) => d.id !== made.id)];
        active = fresh;
      } else if (target) {
        insts = insts.filter((i) => i.id !== cur.id);
      }

      if (target) {
        drafts = drafts.filter((d) => d.id !== target.id);
        if (target.alive && insts.some((i) => i.id === target.id)) {
          insts = insts.map((i) => (i.id === target.id ? { ...i, parked: false } : i));
          active = target.id;
        } else {
          insts = [...insts.filter((i) => i.id !== fresh), { id: fresh, loc: location, replay: target.fields, opener: target.opener }];
          active = fresh;
          edits.current.set(fresh, Date.now());
        }
      } else if (made) {
        insts = [...insts, { id: fresh, loc: location }];
      }

      // Only a few pages stay alive at once; older drafts keep their copy and close.
      const alive = drafts.filter((d) => d.alive);
      if (alive.length > MAX_ALIVE) {
        const close = new Set(alive.slice(MAX_ALIVE).map((d) => d.id));
        drafts = drafts.map((d) => (close.has(d.id) ? { ...d, alive: false } : d));
        insts = insts.filter((i) => !close.has(i.id));
      }

      const twin = target ? null : drafts.find((d) => d.pathname === location.pathname)?.id ?? null;
      return { ...st, seen: location, insts, drafts, active, prompt: twin, toast: made ? { kind: "kept", title: made.title, at: Date.now() } : st.toast };
    });
  }

  // Remember the drafts in the browser.
  useEffect(() => saveDrafts(user, s.drafts), [user, s.drafts]);
  // Before the tab closes or reloads: refresh the copies of live drafts, and keep the open page
  // too if it has unsaved typing, so it comes back on its own.
  const latest = useRef(s);
  latest.current = s;
  useEffect(() => {
    const save = () => {
      const st = latest.current;
      const drafts = st.drafts.map((d) => {
        if (!d.alive) return d;
        const fields = capture(rootsOf(d.id));
        return fields.length ? { ...d, fields } : d;
      });
      const cur = st.insts.find((i) => i.id === st.active);
      const open = cur && dirty(cur.id) ? toDraft(cur, st.seen) : null;
      saveDrafts(user, open ? [{ ...open, reopen: true }, ...drafts] : drafts);
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, rootsOf]);

  // Fly a ghost of the page into its chip, so it is clear where the work went.
  useLayoutEffect(() => {
    const f = fly.current;
    fly.current = null;
    if (!f || !s.drafts.some((d) => d.id === f.id) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const chip = document.querySelector(`[data-draft-chip="${f.id}"]`) ?? document.querySelector("[data-draft-dock]");
    const to = chip?.getBoundingClientRect();
    if (!to || !to.width) return;
    const ghost = document.createElement("div");
    ghost.className = "draft-ghost";
    ghost.textContent = f.title;
    const from = { left: Math.max(f.rect.left, 8), top: Math.max(f.rect.top, 72), width: Math.min(f.rect.width, window.innerWidth - 16), height: Math.min(f.rect.height, window.innerHeight - 96) };
    Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    document.body.appendChild(ghost);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const sc = Math.max(to.width / from.width, 0.04);
    const anim = ghost.animate(
      [{ transform: "none", opacity: 0.95 }, { transform: `translate(${dx}px, ${dy}px) scale(${sc}, ${Math.max(to.height / from.height, 0.03)})`, opacity: 0.2 }],
      { duration: 420, easing: "cubic-bezier(0.5, 0, 0.2, 1)" },
    );
    anim.onfinish = () => {
      ghost.remove();
      chip?.animate([{ transform: "scale(1)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }], { duration: 260 });
    };
  }, [s.drafts]);

  const onEdit = useCallback((id: string, at: Location, target: EventTarget | null, click: boolean) => {
    const el = target instanceof Element ? target : null;
    if (!el) return;
    if (click) {
      const toggle = el.closest('[role=switch],[role=checkbox],[role=radio],[role=option],[aria-pressed]');
      if (!toggle || !(toggle.closest("form,[role=dialog]") || isWorkPage(at))) return;
    } else {
      if (!el.matches("input, select, textarea, [contenteditable]") || isLookup(el)) return;
      if (!(el.closest("form,[role=dialog]") || isWorkPage(at))) return;
    }
    const now = Date.now();
    if (!edits.current.has(`${id}:first`)) edits.current.set(`${id}:first`, now);
    edits.current.set(id, now);
  }, []);
  const onInside = useCallback((id: string, target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest("a, button, [role=button]") : null;
    const text = el ? (el.getAttribute("aria-label") || el.textContent || "") : "";
    // Remember which button opened a dialog, to open it again for a copy kept over a reload.
    if (el?.tagName === "BUTTON" && !el.closest("[role=dialog]") && text.trim()) openers.current.set(id, text.trim());
    lastInside.current = { at: Date.now(), cancel: CANCEL.test(text) };
  }, []);
  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (el) els.current.set(id, el); else els.current.delete(id);
  }, []);
  const park = useCallback((id: string) => setS((st) => ({ ...st, insts: st.insts.map((i) => (i.id === id ? { ...i, parked: true } : i)) })), []);
  const replayed = useCallback((id: string, r: { done: number; total: number }) => {
    edits.current.set(id, Date.now());
    setS((st) => ({
      ...st,
      insts: st.insts.map((i) => (i.id === id ? { ...i, replay: undefined } : i)),
      toast: st.toast?.kind === "reopened" ? { ...st.toast, done: r.done } : { kind: "restored", done: r.done, total: r.total, at: Date.now() },
    }));
  }, []);

  const open = (d: Draft) => {
    const cur = s.insts.find((i) => i.id === s.active);
    if (d.id === s.active && cur?.parked) {
      setS((st) => ({ ...st, insts: st.insts.map((i) => (i.id === d.id ? { ...i, parked: false } : i)) }));
      return;
    }
    navigate(d.path, { state: { kkDraft: d.id }, replace: s.prompt === d.id });
  };
  const discard = (id: string) => {
    edits.current.delete(id);
    edits.current.delete(`${id}:first`);
    setS((st) => {
      if (id === st.active) {
        // Dismissing a minimised dialog: the page stays, the dialog's typing is dropped from the chip.
        return { ...st, insts: st.insts.map((i) => (i.id === id ? { ...i, parked: false } : i)) };
      }
      return { ...st, drafts: st.drafts.filter((d) => d.id !== id), insts: st.insts.filter((i) => i.id !== id || i.id === st.active), prompt: st.prompt === id ? null : st.prompt };
    });
  };

  // The tray: minimised pages, plus the open page's dialog when that was minimised.
  const cur = s.insts.find((i) => i.id === s.active);
  const parkedChip = useMemo<Draft | null>(() => {
    if (!cur?.parked) return null;
    const dlg = rootsOf(cur.id).slice(1).map((r) => r.querySelector("[role=dialog]")).find(Boolean);
    const here = nav.find(location.pathname);
    return {
      id: cur.id, path: pathOf(location), pathname: location.pathname, title: dlg?.getAttribute("aria-label") || t("drafts.dialog"),
      name: null, area: [here?.group?.label, here?.item.label].filter(Boolean).join(" · ") || null, navTo: here?.item.to ?? null,
      step: null, created: Date.now(), updated: Date.now(), fields: [], alive: true, here: true,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.parked, cur?.id, location]);
  const chips = parkedChip ? [parkedChip, ...s.drafts] : s.drafts;
  const twin = s.prompt ? s.drafts.find((d) => d.id === s.prompt) : undefined;

  return (
    <>
      {s.insts.map((i) => (
        <Instance key={i.id} inst={i} active={i.id === s.active} location={i.id === s.active ? location : i.loc}
          onEdit={onEdit} onInside={onInside} register={register} park={park} rootsOf={rootsOf} onReplayed={replayed} />
      ))}
      {/* Outside the page column: its entrance animation would carry fixed elements with it. */}
      {createPortal(<>
      <DraftTray drafts={chips} onOpen={open} onDiscard={discard} />
      {twin && (
        <DuplicatePrompt draft={twin} isNew={/\/new$/.test(twin.pathname)}
          onResume={() => open(twin)}
          onFresh={() => discard(twin.id)}
          onAnother={() => setS((st) => ({ ...st, prompt: null }))} />
      )}
      {s.toast && <DraftToast toast={s.toast} onDone={() => setS((st) => ({ ...st, toast: null }))} />}
      </>, document.body)}
    </>
  );
}

type InstanceProps = {
  inst: Inst; active: boolean; location: Location;
  onEdit: (id: string, at: Location, target: EventTarget | null, click: boolean) => void;
  onInside: (id: string, target: EventTarget | null) => void;
  register: (id: string, el: HTMLElement | null) => void;
  park: (id: string) => void;
  rootsOf: (id: string) => Element[];
  onReplayed: (id: string, r: { done: number; total: number }) => void;
};

/** One page. Hidden pages keep their state and their own (frozen) address. */
const Instance = memo(function Instance({ inst, active, location, onEdit, onInside, register, park, rootsOf, onReplayed }: InstanceProps) {
  const { id } = inst;
  const ctx = useMemo<PageCtx>(() => ({ id, active, parked: !!inst.parked, park: () => park(id) }), [id, active, inst.parked, park]);
  const ref = useCallback((el: HTMLDivElement | null) => register(id, el), [id, register]);
  const edit = (click: boolean) => (e: SyntheticEvent) => { if (active) onEdit(id, location, e.target, click); };
  const inside = (e: SyntheticEvent) => { if (active) onInside(id, e.target); };

  // A copy saved before a reload: wait until the page has loaded its data and settled, then type
  // it back in (twice, in case the page filled its own values in after the first pass).
  const pending = inst.replay;
  const opener = inst.opener;
  useEffect(() => {
    if (!pending) return;
    let opened = !opener;
    let quietSince = Date.now();
    let passes = 0;
    let best = { done: 0, total: pending.length };
    const mo = new MutationObserver(() => { quietSince = Date.now(); });
    const el = rootsOf(id)[0];
    if (el) mo.observe(el, { subtree: true, childList: true, attributes: true });
    const started = Date.now();
    const timer = window.setInterval(() => {
      const roots = rootsOf(id);
      if (!opened && Date.now() - quietSince > 450) {
        // The copy was typed in a dialog: open it the way the person did.
        const btn = Array.from(roots[0]?.querySelectorAll("button") ?? []).find((b) => (b.getAttribute("aria-label") || b.textContent || "").trim() === opener);
        opened = true;
        if (btn) { btn.click(); quietSince = Date.now(); return; }
      }
      const ready = opened && capture(roots).length > 0 && Date.now() - quietSince > 450;
      if (ready) {
        const r = replay(roots, pending);
        if (r.done >= best.done) best = r;
        passes++;
        quietSince = Date.now();
      }
      if (passes >= 2 || Date.now() - started > 10000) {
        window.clearInterval(timer);
        mo.disconnect();
        onReplayed(id, best);
      }
    }, 200);
    return () => { window.clearInterval(timer); mo.disconnect(); };
  }, [pending, opener, id, rootsOf, onReplayed]);

  const hide = active ? {} : { hidden: true, inert: "" };
  return (
    <div ref={ref} data-draft-page={id} {...(hide as object)}
      onInputCapture={edit(false)} onChangeCapture={edit(false)} onClickCapture={edit(true)}
      onPointerDownCapture={inside} onKeyDownCapture={(e) => { if (e.key === "Enter" || e.key === " ") inside(e); }}>
      <PageContext.Provider value={ctx}>
        <ScreenGate pathname={location.pathname}><Routes location={location}>{adminRoutes}</Routes></ScreenGate>
      </PageContext.Provider>
    </div>
  );
});
