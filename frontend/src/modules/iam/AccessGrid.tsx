import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { keys } from "@/app/queries";
import { cx } from "@/ui";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";

export type AccessModule = Schemas["AccessModule"];
type Section = Schemas["AccessSection"];
type Right = Schemas["AccessRight"];
export type Level = "none" | "partial" | "full";

export function useAccessMap() {
  return useQuery({ queryKey: keys.accessMap, queryFn: () => call(api.GET("/api/v1/access-map")), staleTime: 300_000 });
}

/** Rights shown for a section: in the editor only the ones the user may hand out. */
const usable = (rights: Right[], readOnly: boolean) => (readOnly ? rights : rights.filter((r) => r.grantable));
const levelOf = (rights: Right[], has: Set<string>): Level => {
  const n = rights.filter((r) => has.has(r.key)).length;
  return n === 0 ? "none" : n === rights.length ? "full" : "partial";
};
const rightsOfModule = (m: AccessModule, readOnly: boolean) => m.sections.flatMap((s) => usable(s.rights, readOnly));

/** A module's access on a role (for the role list's summary chips). */
export function moduleLevel(m: AccessModule, perms: string[]): Level {
  return levelOf(rightsOfModule(m, true), new Set(perms));
}

const LEVEL_TONE: Record<Level, string> = {
  none: "bg-slate-100 text-slate-500",
  partial: "bg-amber-100 text-amber-800",
  full: "bg-emerald-100 text-emerald-800",
};

export function LevelChip({ level, children }: { level: Level; children?: React.ReactNode }) {
  const t = useT();
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", LEVEL_TONE[level])}>
      {children}{children != null ? " · " : ""}{t(`roles.access.${level}`)}
    </span>
  );
}

/** None / Partial / Full buttons. The current level is highlighted, also when it came from ticking rights. */
function LevelPicker({ value, onChange, partial, disabled, label }: {
  value: Level; onChange: (l: Level) => void; partial: boolean; disabled?: boolean; label: string;
}) {
  const t = useT();
  const options: Level[] = partial ? ["none", "partial", "full"] : ["none", "full"];
  const on: Record<Level, string> = { none: "bg-white text-slate-700 shadow-sm", partial: "bg-amber-400 text-amber-950 shadow-sm", full: "bg-emerald-600 text-white shadow-sm" };
  return (
    <div className="inline-flex shrink-0 rounded-xl bg-slate-100 p-0.5" role="radiogroup" aria-label={label}>
      {options.map((l) => (
        <button key={l} type="button" role="radio" aria-checked={value === l} disabled={disabled}
          title={t(`roles.access.${l}Hint`)}
          onClick={() => onChange(l)}
          className={cx("min-w-[4.5rem] rounded-[10px] px-2.5 py-1 text-xs font-semibold transition disabled:cursor-default",
            value === l ? on[l] : "text-slate-500 enabled:hover:text-slate-800")}>
          {t(`roles.access.${l}`)}
        </button>
      ))}
    </div>
  );
}

/**
 * The role editor's access grid: one row per module with None / Partial / Full, opening to its
 * sub-modules with the same choice, and under Partial the single rights to tick.
 * Partial starts from the view-only rights.
 */
export function AccessGrid({ map, selected, onChange, readOnly = false }: {
  map: AccessModule[]; selected: string[]; onChange?: (next: string[]) => void; readOnly?: boolean;
}) {
  const t = useT();
  const cat = useCatalog();
  const has = new Set(selected);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const apply = (rights: Right[], level: Level) => {
    const next = new Set(has);
    for (const r of rights) next.delete(r.key);
    const views = rights.filter((r) => r.view);
    const pick = level === "full" ? rights : level === "partial" ? (views.length ? views : rights.slice(0, 1)) : [];
    for (const r of pick) next.add(r.key);
    onChange?.([...next]);
  };
  const applyModule = (m: AccessModule, level: Level) => {
    // A module whose parts have no view-only rights (Control Center): Partial just opens it to pick parts.
    if (level === "partial" && !rightsOfModule(m, false).some((r) => r.view)) return;
    const next = new Set(has);
    for (const s of m.sections) {
      const rights = usable(s.rights, false);
      for (const r of rights) next.delete(r.key);
      // Partial on a whole module = every sub-module view only.
      const pick = level === "full" ? rights : level === "partial" ? rights.filter((r) => r.view) : [];
      for (const r of pick) next.add(r.key);
    }
    onChange?.([...next]);
  };
  const tick = (s: Section, r: Right, on: boolean) => {
    const next = new Set(has);
    if (on) {
      next.add(r.key);
      // Doing something in a part needs seeing it.
      for (const v of usable(s.rights, false)) if (v.view) next.add(v.key);
    } else next.delete(r.key);
    onChange?.([...next]);
  };
  const setAll = (level: Level) => {
    const next = new Set(has);
    for (const m of map) for (const s of m.sections) {
      const rights = usable(s.rights, false);
      for (const r of rights) next.delete(r.key);
      for (const r of level === "full" ? rights : level === "partial" ? rights.filter((x) => x.view) : []) next.add(r.key);
    }
    onChange?.([...next]);
  };

  const modules = map.filter((m) => rightsOfModule(m, readOnly).length > 0);
  const counts = { full: 0, partial: 0, none: 0 };
  for (const m of modules) counts[levelOf(rightsOfModule(m, readOnly), has)]++;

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
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {t("roles.access.setAll")}
            {(["none", "partial", "full"] as Level[]).map((l) => (
              <button key={l} type="button" onClick={() => setAll(l)} className="rounded-lg px-2 py-1 font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-white">
                {t(`roles.access.${l === "partial" ? "viewOnly" : l}`)}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-slate-500">{t("roles.access.legend")}</p>

      <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
        {modules.map((m) => {
          const rights = rightsOfModule(m, readOnly);
          const level = levelOf(rights, has);
          const isOpen = open.has(m.key);
          const sections = m.sections.filter((s) => usable(s.rights, readOnly).length > 0);
                    const on = rights.filter((r) => has.has(r.key)).length;
          return (
            <li key={m.key} className={cx(level !== "none" && "bg-white", level === "none" && "bg-slate-50/40")}>
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                <button type="button" onClick={() => toggle(m.key)} aria-expanded={isOpen}
                  className="flex w-full min-w-0 flex-1 items-center gap-3 text-left">
                  <span className={cx("text-slate-400 transition", isOpen && "rotate-90")} aria-hidden>▸</span>
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-800">{cat.module(m.key, m.name)}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {level === "partial"
                        ? sections.map((s) => `${cat.section(s.key, s.name)}: ${t(`roles.access.${levelOf(usable(s.rights, readOnly), has)}`)}`).join(" · ")
                        : t("roles.access.parts", { count: sections.length, on, total: rights.length })}
                    </span>
                  </span>
                </button>
                <LevelPicker value={level} partial={rights.length > 1} disabled={readOnly} label={cat.module(m.key, m.name)}
                  onChange={(l) => { applyModule(m, l); if (l === "partial") setOpen((o) => new Set(o).add(m.key)); }} />
              </div>
              {isOpen && (
                <ul className="space-y-1 border-t border-slate-100 bg-slate-50/60 px-4 py-2 sm:pl-11">
                  {sections.map((s) => {
                    const sr = usable(s.rights, readOnly);
                    const sl = levelOf(sr, has);
                    return (
                      <li key={s.key} className="rounded-lg py-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm text-slate-700">{cat.section(s.key, s.name)}</span>
                          <LevelPicker value={sl} partial={sr.length > 1} disabled={readOnly} label={cat.section(s.key, s.name)} onChange={(l) => apply(sr, l)} />
                        </div>
                        {(sl === "partial" || (sl === "full" && readOnly && sr.length > 1)) && (
                          <div className="mt-2 grid gap-1.5 rounded-lg bg-white p-3 ring-1 ring-slate-200/70 sm:grid-cols-2">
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
