import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { keys } from "@/app/queries";
import { cx } from "@/ui";
import { useI18n, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";

export type AccessModule = Schemas["AccessModule"];
type Section = Schemas["AccessSection"];
type Right = Schemas["AccessRight"];
export type Level = "none" | "partial" | "full";
/** What a role gives: its rights, and the screens it switches off. */
export type RoleAccess = { rights: string[]; hidden: string[] };

export function useAccessMap() {
  return useQuery({ queryKey: keys.accessMap, queryFn: () => call(api.GET("/api/v1/access-map")), staleTime: 300_000 });
}

/** In the editor only what the user may hand out; read-only shows everything. */
const rightsOf = (s: Section, readOnly: boolean) => (readOnly ? s.rights : s.rights.filter((r) => r.grantable));
const screensOf = (s: Section, readOnly: boolean) => (readOnly ? s.screens : s.screens.filter((x) => x.available));

/**
 * A sub-module's level. With rights: none while none is given, full when all are given and no
 * screen is switched off, else partial. Screens only (General): how many are left on.
 */
function sectionLevel(s: Section, readOnly: boolean, has: Set<string>, hidden: Set<string>): Level {
  const rights = rightsOf(s, readOnly);
  const scr = screensOf(s, readOnly);
  const shown = scr.filter((x) => !hidden.has(x.route)).length;
  if (rights.length === 0) return shown === 0 ? "none" : shown === scr.length ? "full" : "partial";
  const n = rights.filter((r) => has.has(r.key)).length;
  return n === 0 ? "none" : n === rights.length && shown === scr.length ? "full" : "partial";
}
const usableSections = (m: AccessModule, readOnly: boolean) =>
  m.sections.filter((s) => rightsOf(s, readOnly).length + screensOf(s, readOnly).length > 0);
function moduleLevelOf(m: AccessModule, readOnly: boolean, has: Set<string>, hidden: Set<string>): Level {
  const levels = usableSections(m, readOnly).map((s) => sectionLevel(s, readOnly, has, hidden));
  return levels.every((l) => l === "none") ? "none" : levels.every((l) => l === "full") ? "full" : "partial";
}

/** A module's access on a role (for the role list's summary chips). */
export function moduleLevel(m: AccessModule, perms: string[], hidden: string[] = []): Level {
  if (m.key === "general") return hidden.length ? "partial" : "none";
  return moduleLevelOf(m, true, new Set(perms), new Set(hidden));
}

const LEVEL_TONE: Record<Level, string> = {
  none: "bg-slate-100 text-slate-500",
  partial: "bg-amber-100 text-amber-800",
  full: "bg-emerald-100 text-emerald-800",
};

export function LevelChip({ level, children }: { level: Level; children?: ReactNode }) {
  const t = useT();
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", LEVEL_TONE[level])}>
      {children}{children != null ? " · " : ""}{t(`roles.access.${level}`)}
    </span>
  );
}

/** None / Partial / Full buttons. The current level is highlighted, also when it came from ticking rights. */
export function LevelPicker({ value, onChange, partial, disabled, label, max = "full" }: {
  value: Level; onChange: (l: Level) => void; partial: boolean; disabled?: boolean; label: string;
  /** Highest level that can be picked (what the account above allows). */
  max?: Level;
}) {
  const t = useT();
  const rank: Record<Level, number> = { none: 0, partial: 1, full: 2 };
  const options: Level[] = partial ? ["none", "partial", "full"] : ["none", "full"];
  const on: Record<Level, string> = { none: "bg-white text-slate-700 shadow-sm", partial: "bg-amber-400 text-amber-950 shadow-sm", full: "bg-emerald-600 text-white shadow-sm" };
  return (
    <div className="inline-flex shrink-0 rounded-xl bg-slate-100 p-0.5" role="radiogroup" aria-label={label}>
      {options.map((l) => (
        <button key={l} type="button" role="radio" aria-checked={value === l} disabled={disabled || rank[l] > rank[max]}
          title={t(`roles.access.${l}Hint`)}
          onClick={() => onChange(l)}
          className={cx("min-w-[4.5rem] rounded-[10px] px-2.5 py-1 text-xs font-semibold transition disabled:cursor-default",
            value === l ? on[l] : "text-slate-500 enabled:hover:text-slate-800", rank[l] > rank[max] && value !== l && "opacity-40")}>
          {t(`roles.access.${l}`)}
        </button>
      ))}
    </div>
  );
}

/** Tick boxes for screens: ticked = the screen opens. */
export function ScreenTicks({ screens, hidden, onToggle, readOnly, locked }: {
  screens: { route: string; name: string }[]; hidden: Set<string>; onToggle: (route: string, show: boolean) => void;
  readOnly?: boolean; locked?: Set<string>;
}) {
  const t = useT();
  const { tMenu } = useTMenu();
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{t("roles.access.screens")}</p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {screens.map((x) => {
          const off = locked?.has(x.route);
          return (
            <label key={x.route} className={cx("flex items-center gap-2 text-xs text-slate-600", !readOnly && !off && "cursor-pointer", off && "opacity-50")}>
              <input type="checkbox" className="rounded border-slate-300 text-brand focus:ring-brand"
                checked={!off && !hidden.has(x.route)} disabled={readOnly || off} onChange={(e) => onToggle(x.route, e.target.checked)} />
              <span>{tMenu(x.name)}{off && <span className="ml-1 text-slate-400">({t("roles.access.offAbove")})</span>}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** Menu labels translate like the menu does; the personal screens have their own words. */
function useTMenu() {
  const t = useT();
  const { tMenu } = useI18n();
  return { tMenu: (name: string) => (name === "My appearance" ? t("roles.access.myAppearance") : name === "Language" ? t("language.label") : tMenu(name)) };
}

/**
 * The role editor's access grid: one row per module with None / Partial / Full, opening to its
 * sub-modules with the same choice, then the single rights (under Partial) and the screens.
 * Partial starts from the view-only rights. Switching a screen off makes a part Partial.
 */
export function AccessGrid({ map, value, onChange, readOnly = false }: {
  map: AccessModule[]; value: RoleAccess; onChange?: (next: RoleAccess) => void; readOnly?: boolean;
}) {
  const t = useT();
  const cat = useCatalog();
  const has = new Set(value.rights);
  const hidden = new Set(value.hidden);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const emit = (r: Set<string>, h: Set<string>) => onChange?.({ rights: [...r], hidden: [...h] });

  /** Set one sub-module to a level, on the given working sets. */
  const setSection = (s: Section, level: Level, r: Set<string>, h: Set<string>, whole = false) => {
    const rights = rightsOf(s, false);
    const scr = screensOf(s, false);
    if (rights.length === 0) {
      // Screens only: Full shows them all, None hides them all, Partial leaves them to tick.
      if (level !== "partial") for (const x of scr) { if (level === "full") h.delete(x.route); else h.add(x.route); }
      return;
    }
    for (const x of rights) r.delete(x.key);
    const views = rights.filter((x) => x.view);
    const pick = level === "full" ? rights : level === "partial" ? (views.length || whole ? views : rights.slice(0, 1)) : [];
    for (const x of pick) r.add(x.key);
    if (level === "full") for (const x of scr) h.delete(x.route);
  };
  const apply = (sections: Section[], level: Level, whole = false) => {
    const r = new Set(has), h = new Set(hidden);
    for (const s of sections) setSection(s, level, r, h, whole);
    emit(r, h);
  };
  const tick = (s: Section, right: Right, on: boolean) => {
    const r = new Set(has);
    if (on) {
      r.add(right.key);
      // Doing something in a part needs seeing it.
      for (const v of rightsOf(s, false)) if (v.view) r.add(v.key);
    } else r.delete(right.key);
    emit(r, hidden);
  };
  const showScreen = (route: string, show: boolean) => {
    const h = new Set(hidden);
    if (show) h.delete(route); else h.add(route);
    emit(has, h);
  };

  const modules = map.filter((m) => usableSections(m, readOnly).length > 0);
  const counts = { full: 0, partial: 0, none: 0 };
  for (const m of modules) if (m.key !== "general") counts[moduleLevelOf(m, readOnly, has, hidden)]++;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200/70">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span className="font-medium text-slate-800">{t("roles.access.summary")}</span>
          <LevelChip level="full">{counts.full}</LevelChip>
          <LevelChip level="partial">{counts.partial}</LevelChip>
          <LevelChip level="none">{counts.none}</LevelChip>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {t("roles.access.setAll")}
            {(["none", "partial", "full"] as Level[]).map((l) => (
              <button key={l} type="button" onClick={() => apply(modules.filter((m) => m.key !== "general").flatMap((m) => m.sections), l, true)}
                className="rounded-lg px-2 py-1 font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-white">
                {t(`roles.access.${l === "partial" ? "viewOnly" : l}`)}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-slate-500">{t("roles.access.legend")}</p>

      <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
        {modules.map((m) => {
          const sections = usableSections(m, readOnly);
          const level = moduleLevelOf(m, readOnly, has, hidden);
          const isOpen = open.has(m.key);
          const rights = sections.flatMap((s) => rightsOf(s, readOnly));
          const scr = sections.flatMap((s) => screensOf(s, readOnly));
          const on = rights.filter((r) => has.has(r.key)).length;
          const off = scr.filter((x) => hidden.has(x.route)).length;
          const general = m.key === "general";
          const name = general ? t("roles.access.general") : cat.module(m.key, m.name);
          return (
            <li key={m.key} className={cx(level !== "none" ? "bg-white" : "bg-slate-50/40")}>
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                <button type="button" onClick={() => toggle(m.key)} aria-expanded={isOpen}
                  className="flex w-full min-w-0 flex-1 items-center gap-3 text-left">
                  <span className={cx("text-slate-400 transition", isOpen && "rotate-90")} aria-hidden>▸</span>
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-800">{name}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {general
                        ? t("roles.access.generalHint", { count: scr.length, off })
                        : level === "partial"
                          ? sections.map((s) => `${cat.section(s.key, s.name)}: ${t(`roles.access.${sectionLevel(s, readOnly, has, hidden)}`)}`).join(" · ")
                          : t("roles.access.parts", { count: sections.length, on, total: rights.length })}
                      {!general && off > 0 && ` · ${t("roles.access.screensOff", { count: off })}`}
                    </span>
                  </span>
                </button>
                <LevelPicker value={level} partial={rights.length + scr.length > 1} disabled={readOnly} label={name}
                  onChange={(l) => { apply(sections, l, true); if (l === "partial") setOpen((o) => new Set(o).add(m.key)); }} />
              </div>
              {isOpen && (
                <ul className="space-y-1 border-t border-slate-100 bg-slate-50/60 px-4 py-2 sm:pl-11">
                  {sections.map((s) => {
                    const sr = rightsOf(s, readOnly);
                    const ss = screensOf(s, readOnly);
                    const sl = sectionLevel(s, readOnly, has, hidden);
                    const showRights = sr.length > 1 && (sl === "partial" || (readOnly && sl === "full"));
                    const showScreens = ss.length > 0 && (sl !== "none" || sr.length === 0);
                    return (
                      <li key={s.key} className="rounded-lg py-1.5">
                        {!general && (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm text-slate-700">{cat.section(s.key, s.name)}</span>
                            <LevelPicker value={sl} partial={sr.length + ss.length > 1} disabled={readOnly} label={cat.section(s.key, s.name)} onChange={(l) => apply([s], l)} />
                          </div>
                        )}
                        {(showRights || showScreens) && (
                          <div className={cx("space-y-3 rounded-lg bg-white p-3 ring-1 ring-slate-200/70", !general && "mt-2")}>
                            {showRights && (
                              <div className="grid gap-1.5 sm:grid-cols-2">
                                {sr.map((r) => (
                                  <label key={r.key} className={cx("flex items-start gap-2 text-xs text-slate-600", !readOnly && "cursor-pointer")}>
                                    <input type="checkbox" className="mt-0.5 rounded border-slate-300 text-brand focus:ring-brand"
                                      checked={has.has(r.key)} disabled={readOnly || (r.view && sr.some((x) => !x.view && has.has(x.key)))}
                                      onChange={(e) => tick(s, r, e.target.checked)} />
                                    <span>{cat.permission(r.key, r.description)}{r.view && <span className="ml-1 text-slate-400">({t("roles.access.viewTag")})</span>}</span>
                                  </label>
                                ))}
                              </div>
                            )}
                            {showScreens && <ScreenTicks screens={ss} hidden={hidden} onToggle={showScreen} readOnly={readOnly} />}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
