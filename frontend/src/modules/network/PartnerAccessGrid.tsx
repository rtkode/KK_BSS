import { useState } from "react";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { cx } from "@/ui";
import { LevelPicker, ScreenTicks, useAccessMap, type Level as GridLevel } from "@/modules/iam/AccessGrid";
import type { Level, Partner } from "./partners";

/** What the partner access editor edits: a level per module, on/off per part of a module, and
 *  the screens switched off for the partner (and everything below it). */
export type AccessValue = { modules: Record<string, Level>; parts: Record<string, boolean>; hidden_screens: string[] };

export const accessOf = (p: Partner): AccessValue => ({
  modules: Object.fromEntries(p.modules.map((m) => [m.key, m.level as Level])),
  parts: Object.fromEntries(p.modules.flatMap((m) => (m.parts ?? []).map((x) => [x.key, x.on]))),
  hidden_screens: [...(p.hidden_screens ?? [])],
});

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export const accessDirty = (p: Partner, v: AccessValue) =>
  !sameSet(v.hidden_screens, p.hidden_screens ?? []) ||
  p.modules.some((m) => (v.modules[m.key] ?? m.level) !== m.level || (m.parts ?? []).some((x) => (v.parts[x.key] ?? x.on) !== x.on));

// A partner module's level in the grid's words: off = None, view = Partial (view only), full = Full.
const toGrid: Record<Level, GridLevel> = { off: "none", view: "partial", full: "full" };
const fromGrid: Record<GridLevel, Level> = { none: "off", partial: "view", full: "full" };

type Screen = { route: string; name: string };

/**
 * A partner's access in the same shape as the role editor: one row per module with None /
 * Partial (view only) / Full, opening to its parts (None / Full) and its screens.
 * A module shows as Partial when it is on but a part or a screen of it is switched off.
 */
export function AccessEditor({ p, value, onChange, disabled }: { p: Partner; value: AccessValue; onChange: (v: AccessValue) => void; disabled?: boolean }) {
  const t = useT();
  const cat = useCatalog();
  const map = useAccessMap();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const hidden = new Set(value.hidden_screens);
  const above = new Set(p.hidden_above ?? []);
  const partnerSide = p.type !== "platform";
  // The screens of each module a partner can have (none of the platform's own).
  const screensOf = new Map<string, Screen[]>();
  for (const m of map.data ?? []) {
    const list = m.sections.flatMap((s) => s.screens).filter((x) => !(partnerSide && x.platform_only) && x.available);
    if (list.length) screensOf.set(m.key, list);
  }
  const setHidden = (route: string, show: boolean) => {
    const next = new Set(hidden);
    if (show) next.delete(route); else next.add(route);
    onChange({ ...value, hidden_screens: [...next] });
  };
  const setLevel = (key: string, l: Level) => {
    const parts = { ...value.parts };
    const next = new Set(hidden);
    if (l === "full") {
      // Full: every part the account above allows, every screen.
      for (const x of p.modules.find((m) => m.key === key)?.parts ?? []) if (x.allowed) parts[x.key] = true;
      for (const s of screensOf.get(key) ?? []) next.delete(s.route);
    }
    onChange({ modules: { ...value.modules, [key]: l }, parts, hidden_screens: [...next] });
  };
  const preset = (kind: "max" | "view" | "min") => {
    const out: Record<string, Level> = {};
    const parts: Record<string, boolean> = { ...value.parts };
    for (const m of p.modules) {
      if (!m.available) { out[m.key] = "off"; continue; }
      out[m.key] = kind === "max" ? m.ceiling : kind === "view" ? (m.ceiling === "off" ? "off" : "view") : m.is_core ? (m.ceiling === "off" ? "off" : "view") : "off";
      if (m.key === "iam" && m.ceiling === "full") out[m.key] = "full";
      if (kind === "max") for (const x of m.parts ?? []) parts[x.key] = x.allowed;
    }
    onChange({ modules: out, parts, hidden_screens: kind === "max" ? [] : value.hidden_screens });
  };

  const row = (key: string, name: string, note: string, level: GridLevel, max: GridLevel, onPick: ((l: GridLevel) => void) | null, body: React.ReactNode, dim = false) => {
    const isOpen = open.has(key);
    return (
      <li key={key} className={cx(level !== "none" ? "bg-white" : "bg-slate-50/40", dim && "opacity-60")}>
        <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
          <button type="button" onClick={() => toggle(key)} aria-expanded={isOpen} disabled={!body}
            className="flex w-full min-w-0 flex-1 items-center gap-3 text-left">
            <span className={cx("text-slate-400 transition", isOpen && "rotate-90", !body && "invisible")} aria-hidden>▸</span>
            <span className="min-w-0">
              <span className="block font-medium text-slate-800">{name}</span>
              <span className="block truncate text-xs text-slate-500">{note}</span>
            </span>
          </button>
          {onPick && <LevelPicker value={level} max={max} partial disabled={disabled} label={name} onChange={onPick} />}
        </div>
        {isOpen && body && <div className="space-y-2 border-t border-slate-100 bg-slate-50/60 px-4 py-3 sm:pl-11">{body}</div>}
      </li>
    );
  };

  const moduleRow = (m: Partner["modules"][number]) => {
    const level = value.modules[m.key] ?? m.level;
    const parts = m.parts ?? [];
    const scr = screensOf.get(m.key) ?? [];
    const partsOff = parts.filter((x) => !(value.parts[x.key] ?? x.on));
    const screensOff = scr.filter((x) => hidden.has(x.route) || above.has(x.route));
    const shown: GridLevel = level === "full" && (partsOff.length || screensOff.length) ? "partial" : toGrid[level];
    const note = !m.available ? t("partners.access.later") : m.ceiling === "off" ? t("partners.access.notAbove") : m.ceiling === "view" ? t("partners.access.viewAbove")
      : level === "off" ? cat.moduleText(m.key, m.description)
      : [level === "view" ? t("roles.access.viewOnly") : null,
        ...partsOff.map((x) => `${cat.part(x.key, x.name)}: ${t("roles.access.none")}`),
        screensOff.length ? t("roles.access.screensOff", { count: screensOff.length }) : null].filter(Boolean).join(" · ") || cat.moduleText(m.key, m.description);
    const body = level !== "off" && (parts.length > 0 || scr.length > 0) ? (
      <>
        {parts.map((x) => {
          const on = value.parts[x.key] ?? x.on;
          return (
            <div key={x.key} className="flex flex-wrap items-center justify-between gap-2 py-0.5">
              <div className="min-w-0">
                <p className="text-sm text-slate-700">{cat.part(x.key, x.name)}</p>
                <p className="text-xs text-slate-400">{x.allowed ? cat.partText(x.key, x.description) : t("partners.access.notAbove")}</p>
              </div>
              <LevelPicker value={on ? "full" : "none"} partial={false} max={x.allowed || on ? "full" : "none"} disabled={disabled}
                label={cat.part(x.key, x.name)} onChange={(l) => onChange({ ...value, parts: { ...value.parts, [x.key]: l === "full" } })} />
            </div>
          );
        })}
        {scr.length > 0 && (
          <div className="rounded-lg bg-white p-3 ring-1 ring-slate-200/70">
            <ScreenTicks screens={scr} hidden={hidden} onToggle={setHidden} readOnly={disabled} locked={above} />
          </div>
        )}
      </>
    ) : null;
    return row(m.key, cat.module(m.key, m.name), note, shown, toGrid[m.available ? m.ceiling : "off"],
      (l) => setLevel(m.key, fromGrid[l] ?? "full"), body, !m.available);
  };

  const group = (title: string, hint: string, list: Partner["modules"]) => (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
        <span className="text-xs text-slate-400">{hint}</span>
      </div>
      <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">{list.map(moduleRow)}</ul>
    </div>
  );
  const general = screensOf.get("general") ?? [];
  const generalOff = general.filter((x) => hidden.has(x.route) || above.has(x.route)).length;

  return (
    <div className="space-y-5">
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-500">{t("partners.access.presets")}</span>
          {(["max", "view", "min"] as const).map((k) => (
            <button key={k} type="button" onClick={() => preset(k)} className="rounded-full px-3 py-1 text-xs font-medium ring-1 ring-slate-200 hover:bg-slate-50">
              {t(`partners.access.preset.${k}`)}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-slate-500">{t("partners.access.gridLegend")}</p>
      {group(t("partners.access.core"), t("partners.access.coreHint"), p.modules.filter((m) => m.is_core))}
      {group(t("partners.access.business"), t("partners.access.businessHint"), p.modules.filter((m) => !m.is_core))}
      {general.length > 0 && (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
          {row("general", t("roles.access.general"), t("roles.access.generalHint", { count: general.length, off: generalOff }),
            generalOff === 0 ? "full" : generalOff === general.length ? "none" : "partial", "full", null,
            <div className="rounded-lg bg-white p-3 ring-1 ring-slate-200/70"><ScreenTicks screens={general} hidden={hidden} onToggle={setHidden} readOnly={disabled} locked={above} /></div>)}
        </ul>
      )}
    </div>
  );
}
