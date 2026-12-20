import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Badge, cx } from "@/ui";

export type PartnerScope = { all: boolean; partner_ids: string[] };
type Choice = Schemas["PartnerChoiceOut"];

/** Partners below an account that its users can be limited to (what the caller reaches). */
export function usePartnerChoices(tenantId?: string) {
  return useQuery({
    queryKey: ["partner-choices", tenantId ?? "own"],
    queryFn: () => call(api.GET("/api/v1/partner-access/choices", { params: { query: { tenant_id: tenantId } } })),
  });
}

export const scopeOf = (ids: string[] | null | undefined): PartnerScope =>
  ids == null ? { all: true, partner_ids: [] } : { all: false, partner_ids: ids };

export const sameScope = (a: PartnerScope, b: PartnerScope) =>
  a.all === b.all && (a.all || [...a.partner_ids].sort().join() === [...b.partner_ids].sort().join());

/** Each account followed by the ones below it; a pick whose parent isn't listed starts a branch. */
function treeOrder(choices: Choice[]): { c: Choice; level: number }[] {
  const ids = new Set(choices.map((c) => c.id));
  const kids = new Map<string | null, Choice[]>();
  for (const c of choices) {
    const p = c.parent_id && ids.has(c.parent_id) ? c.parent_id : null;
    kids.set(p, [...(kids.get(p) ?? []), c]);
  }
  const out: { c: Choice; level: number }[] = [];
  const walk = (pid: string | null, level: number) => {
    for (const c of (kids.get(pid) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      out.push({ c, level });
      walk(c.id, level + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Who-can-see-which-partners picker: all partners, or only the ticked ones (each with all below). */
export function PartnerAccess({ choices, value, onChange, allowAll = true }: {
  choices: Choice[]; value: PartnerScope; onChange: (v: PartnerScope) => void; allowAll?: boolean;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const rows = useMemo(() => treeOrder(choices), [choices]);
  const byId = useMemo(() => new Map(choices.map((c) => [c.id, c])), [choices]);
  const picked = new Set(value.partner_ids);
  /** The picked account above this one, if any (it's then included already). */
  const coveredBy = (c: Choice): Choice | undefined => {
    let p = c.parent_id ? byId.get(c.parent_id) : undefined;
    while (p) {
      if (picked.has(p.id)) return p;
      p = p.parent_id ? byId.get(p.parent_id) : undefined;
    }
    return undefined;
  };
  const needle = q.trim().toLowerCase();
  const shown = needle ? rows.filter((r) => r.c.name.toLowerCase().includes(needle)) : rows;
  const toggle = (id: string, on: boolean) =>
    onChange({ all: false, partner_ids: on ? [...value.partner_ids, id] : value.partner_ids.filter((x) => x !== id) });
  const some = !value.all || !allowAll;

  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-700">{t("users.partners.title")}</legend>
      <p className="text-xs text-slate-500">{t("users.partners.hint")}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {allowAll && (
          <ModeCard on={!some} title={t("users.partners.all")} hint={t("users.partners.allHint")}
            onClick={() => onChange({ all: true, partner_ids: value.partner_ids })} />
        )}
        <ModeCard on={some} title={t("users.partners.some")} hint={t("users.partners.someHint")}
          onClick={() => onChange({ all: false, partner_ids: value.partner_ids })} />
      </div>
      {some && (
        <div className="rounded-lg border border-slate-200">
          <div className="flex items-center gap-2 border-b border-slate-100 p-2">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("users.partners.search")}
              aria-label={t("users.partners.search")}
              className="min-w-0 flex-1 rounded-md border border-slate-200 px-2 py-1 text-sm" />
            <button type="button" className="text-xs text-[var(--brand-primary)] hover:underline"
              onClick={() => onChange({ all: false, partner_ids: [...new Set([...value.partner_ids, ...shown.filter((r) => !coveredBy(r.c)).map((r) => r.c.id)])] })}>
              {t("users.partners.selectAll")}
            </button>
            {value.partner_ids.length > 0 && (
              <button type="button" className="text-xs text-slate-500 hover:underline"
                onClick={() => onChange({ all: false, partner_ids: [] })}>{t("users.partners.clear")}</button>
            )}
          </div>
          <ul className="max-h-60 overflow-y-auto py-1" data-testid="partner-access-list">
            {shown.map(({ c, level }) => {
              const by = coveredBy(c);
              const on = picked.has(c.id) || !!by;
              return (
                <li key={c.id}>
                  <label className={cx("flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-slate-50", by && "cursor-default")}
                    style={{ paddingLeft: `${0.75 + (needle ? 0 : level) * 1.25}rem` }}>
                    <input type="checkbox" className="h-4 w-4 accent-[var(--brand-primary)]" checked={on} disabled={!!by}
                      onChange={(e) => toggle(c.id, e.target.checked)} />
                    <span className={cx("font-medium", by ? "text-slate-500" : "text-slate-800")}>{c.name}</span>
                    {c.type === "reseller" && <Badge>{t("users.partners.reseller")}</Badge>}
                    {by && <span className="text-xs text-slate-400">{t("users.partners.included", { name: by.name })}</span>}
                  </label>
                </li>
              );
            })}
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">{t("users.partners.noMatch")}</li>}
          </ul>
          <p className={cx("border-t border-slate-100 px-3 py-1.5 text-xs", value.partner_ids.length ? "text-slate-600" : "text-amber-700")}>
            {value.partner_ids.length ? t("users.partners.picked", { count: value.partner_ids.length }) : t("users.partners.noneChosen")}
          </p>
        </div>
      )}
    </fieldset>
  );
}

function ModeCard({ on, title, hint, onClick }: { on: boolean; title: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cx("rounded-lg border p-3 text-left transition",
        on ? "border-[var(--brand-primary)] ring-1 ring-[var(--brand-primary)]" : "border-slate-200 hover:border-slate-300")}>
      <span className="flex items-center gap-2 text-sm font-medium text-slate-800">
        <span className={cx("inline-block h-3.5 w-3.5 rounded-full border-2", on ? "border-[var(--brand-primary)] bg-[var(--brand-primary)]" : "border-slate-300")} />
        {title}
      </span>
      <span className="mt-0.5 block text-xs text-slate-500">{hint}</span>
    </button>
  );
}

/** One line for a users table: all partners, own account only, or the partners' names. */
export function PartnerScopeBadge({ ids, names }: { ids: string[] | null | undefined; names: string[] }) {
  const t = useT();
  if (ids == null) return <span className="text-xs text-slate-500">{t("users.partners.allShort")}</span>;
  if (ids.length === 0) return <Badge tone="amber">{t("users.partners.ownOnly")}</Badge>;
  const shown = names.slice(0, 2).join(", ");
  return (
    <span className="text-xs text-slate-700" title={names.join(", ")}>
      {shown}{names.length > 2 ? ` +${names.length - 2}` : ""}
    </span>
  );
}
