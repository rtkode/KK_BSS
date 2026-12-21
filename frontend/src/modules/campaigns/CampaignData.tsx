import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CalendarClock, CheckCircle2, Clock, Hammer, Pencil, Plus, RefreshCw, Rocket, Sparkles, Tag, Ticket, Trash2, Users, Zap,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { CountUp } from "@/app/CountUp";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Modal, Spinner, cx, fmtDate } from "@/ui";
import { CustomerPill, EmailPill } from "./StatusPills";
import {
  CUSTOMER_STATES, STAGES, ckeys, useCampaignAccounts, useCampaignsChanged, useScenarios, useSegments, useTags,
  type CampaignAccount, type Rules, type Scenarios, type Segment,
} from "./campaigns";

const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

/** Last-activity windows from the brief, plus "any" and a custom range. */
const WINDOWS: { key: string; min: number | null; max: number | null }[] = [
  { key: "any", min: null, max: null },
  { key: "d60", min: null, max: 59 },
  { key: "d60_120", min: 60, max: 119 },
  { key: "d120", min: 120, max: null },
];
const STAGE_TONE: Record<string, string> = {
  lead: "bg-slate-100 text-slate-700 ring-slate-200",
  registered: "bg-sky-50 text-sky-800 ring-sky-200",
  not_installed: "bg-amber-50 text-amber-800 ring-amber-200",
  installed: "bg-orange-50 text-orange-800 ring-orange-200",
  used_once: "bg-violet-50 text-violet-800 ring-violet-200",
  repeat: "bg-emerald-50 text-emerald-800 ring-emerald-200",
};
const STAGE_BAR: Record<string, string> = {
  lead: "bg-slate-400", registered: "bg-sky-500", not_installed: "bg-amber-500", installed: "bg-orange-500", used_once: "bg-violet-500", repeat: "bg-emerald-500",
};

type Range = { min?: number | null; max?: number | null };
const emptyRules = (): Rules => ({
  stages: [], active_days: {}, joined_days: {}, bought_days: {}, plans_min: null, plans_max: null,
  customer: [], countries: [], sources: [], languages: [], tags: [], exclude_tags: [], gets_emails: false, tenant_ids: [],
});
const tagOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9 _.+-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);

function useRangeText() {
  const t = useT();
  return (r: Range | undefined) => {
    const lo = r?.min ?? null, hi = r?.max ?? null;
    if (lo == null && hi == null) return t("campaigns.data.anyTime");
    if (lo == null) return t("campaigns.data.lastDays", { count: (hi ?? 0) + 1 });
    if (hi == null) return t("campaigns.data.overDays", { count: lo });
    return t("campaigns.data.betweenDays", { from: lo, to: hi + 1 });
  };
}

/** Contacts > Campaign data: build data from rules, save it as a tag, plan campaigns from tags. */
export function CampaignData({ tenant, canEdit, canPlan, onShowTag }: { tenant: string; canEdit: boolean; canPlan: boolean; onShowTag: (tag: string) => void }) {
  const t = useT();
  const segments = useSegments();
  const accounts = useCampaignAccounts();
  const [builder, setBuilder] = useState<Segment | "new" | null>(null);
  const [plan, setPlan] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const changed = useCampaignsChanged();
  const rows = (segments.data ?? []).filter((s) => !tenant || s.tenant_id === tenant);
  const total = rows.reduce((n, s) => n + s.contacts, 0);

  const rebuild = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/campaigns/segments/{segment_id}/build", { params: { path: { segment_id: id } } })),
    onSuccess: (d) => { changed(); setNotice({ tone: "success", text: t("campaigns.data.rebuilt", { tag: d.segment.tag, count: d.segment.contacts, added: d.added, removed: d.removed }) }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/campaigns/segments/{segment_id}", { params: { path: { segment_id: id } } })),
    onSuccess: () => { changed(); setNotice({ tone: "success", text: t("campaigns.data.deleted") }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-900 p-5 text-white shadow-lg">
        <div className="flex-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-200"><Sparkles className="size-4" />{t("campaigns.data.title")}</div>
          <p className="mt-1 max-w-2xl text-sm text-indigo-100">{t("campaigns.data.intro")}</p>
        </div>
        <div className="text-right">
          <div className="font-display text-4xl tabular-nums"><CountUp value={rows.length} /></div>
          <div className="text-xs text-indigo-200">{t("campaigns.data.savedTags")}</div>
        </div>
        <div className="text-right">
          <div className="font-display text-4xl tabular-nums"><CountUp value={total} /></div>
          <div className="text-xs text-indigo-200">{t("campaigns.data.taggedContacts")}</div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {canEdit && <Button onClick={() => setBuilder("new")} data-tour="data-new"><Plus className="size-4" />{t("campaigns.data.new")}</Button>}
          {canPlan && rows.length > 0 && <Button variant="secondary" onClick={() => setPlan(true)} data-tour="data-plan"><CalendarClock className="size-4" />{t("campaigns.data.planCampaigns")}</Button>}
        </div>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <ScenarioPicker tenant={tenant} canEdit={canEdit} accounts={accounts.data ?? []} onDone={(m) => setNotice({ tone: "success", text: m })} />

      <section>
        <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-900"><Tag className="size-4 text-slate-400" />{t("campaigns.data.savedTitle")}</h2>
        {segments.isPending ? <Spinner /> : !rows.length ? (
          <div className="rounded-2xl border-2 border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">{t("campaigns.data.none")}</div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((s) => (
              <SegmentCard key={s.id} s={s} multi={(accounts.data?.length ?? 0) > 1}
                busy={(rebuild.isPending && rebuild.variables === s.id) || (remove.isPending && remove.variables === s.id)}
                onShow={() => onShowTag(s.tag)} onBuild={() => rebuild.mutate(s.id)} onEdit={() => setBuilder(s)}
                onDelete={() => { if (window.confirm(t("campaigns.data.confirmDelete", { tag: s.tag, count: s.contacts }))) remove.mutate(s.id); }} />
            ))}
          </div>
        )}
      </section>

      {builder && <Builder seg={builder === "new" ? null : builder} tenant={tenant} accounts={accounts.data ?? []} onClose={() => setBuilder(null)}
        onSaved={(s) => { setBuilder(null); changed(); setNotice({ tone: "success", text: t("campaigns.data.saved", { tag: s.tag, count: s.contacts }) }); }} />}
      {plan && <PlanModal segments={rows} tenant={tenant} onClose={() => setPlan(false)} />}
    </div>
  );
}

function SegmentCard({ s, multi, busy, onShow, onBuild, onEdit, onDelete }: { s: Segment; multi: boolean; busy: boolean; onShow: () => void; onBuild: () => void; onEdit: () => void; onDelete: () => void }) {
  const t = useT();
  const range = useRangeText();
  const rules = s.rules as Partial<Rules>;
  const stages = rules.stages ?? [];
  return (
    <article className={cx("flex flex-col rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80", s.contacts ? "border-l-4 border-l-emerald-500" : "border-l-4 border-l-slate-200")}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-slate-900">{s.name}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-1.5 py-0.5 font-medium text-white"><Tag className="size-3" />{s.tag}</span>
            {s.live ? <Badge tone="green"><Zap className="mr-0.5 inline size-3" />{t("campaigns.data.live")}</Badge> : <Badge>{t("campaigns.data.fixed")}</Badge>}
            {multi && <span className="text-slate-500">{s.tenant_name}</span>}
          </div>
        </div>
        <button type="button" onClick={onShow} className="text-right" title={t("campaigns.data.showContacts")}>
          <div className="font-display text-3xl tabular-nums text-slate-900 hover:text-brand"><CountUp value={s.contacts} /></div>
          <div className="text-[11px] text-slate-500">{t("campaigns.data.contacts")}</div>
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {stages.length ? stages.map((x) => <span key={x} className={cx("rounded-full px-2 py-0.5 text-xs font-medium ring-1", STAGE_TONE[x])}>{t(`campaigns.stage.${x}`)}</span>)
          : <span className="text-xs text-slate-500">{t("campaigns.data.allStages")}</span>}
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200"><Clock className="size-3" />{range(rules.active_days)}</span>
      </div>
      {(s.offer || s.offer_code || s.plan.subject) && (
        <div className="mt-3 rounded-xl bg-slate-50 p-2.5 text-xs text-slate-600">
          {(s.offer || s.offer_code) && <div className="mb-1 flex items-center gap-1.5 font-medium text-slate-800"><Ticket className="size-3.5 text-rose-500" />{s.offer}{s.offer_code && <code className="rounded bg-white px-1 ring-1 ring-slate-200">{s.offer_code}</code>}</div>}
          {s.plan.subject && <div className="truncate">“{s.plan.subject}”</div>}
          {s.plan.wave && <div className="mt-0.5 text-slate-500">{t("campaigns.data.waveDay", { wave: s.plan.wave, day: s.plan.day ?? 1 })}</div>}
        </div>
      )}
      <div className="mt-auto flex items-center gap-1 pt-3 text-xs text-slate-500">
        <span className="flex-1">{s.built_at ? t("campaigns.data.builtAt", { at: fmtDate(s.built_at) }) : ""}</span>
        {s.can_edit && <>
          <IconBtn title={t("campaigns.data.buildAgain")} onClick={onBuild} busy={busy}><RefreshCw className="size-4" /></IconBtn>
          <IconBtn title={t("common.edit")} onClick={onEdit}><Pencil className="size-4" /></IconBtn>
          <IconBtn title={t("common.delete")} onClick={onDelete} danger><Trash2 className="size-4" /></IconBtn>
        </>}
      </div>
    </article>
  );
}

function IconBtn({ title, onClick, children, busy, danger }: { title: string; onClick: () => void; children: ReactNode; busy?: boolean; danger?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={busy} onClick={onClick}
      className={cx("rounded-lg p-1.5 hover:bg-slate-100 disabled:opacity-40", danger ? "text-red-600" : "text-slate-600", busy && "animate-pulse")}>{children}</button>
  );
}

// ------------------------------------------------------------------ ready scenarios

function ScenarioPicker({ tenant, canEdit, accounts, onDone }: { tenant: string; canEdit: boolean; accounts: CampaignAccount[]; onDone: (m: string) => void }) {
  const t = useT();
  const sc = useScenarios(tenant);
  const changed = useCampaignsChanged();
  const [open, setOpen] = useState(true);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const data: Scenarios | undefined = sc.data;
  useEffect(() => { if (data) setPick(new Set(data.scenarios.filter((s) => !s.saved_id).map((s) => s.key))); }, [data]);
  const make = useMutation({
    mutationFn: (keys: string[]) => call(api.POST("/api/v1/campaigns/segments/from-scenarios", { body: { keys, tenant_id: tenant || null } })),
    onSuccess: (d) => { changed(); onDone(t("campaigns.data.scenariosMade", { count: d.length, contacts: d.reduce((n, s) => n + s.contacts, 0) })); },
  });
  if (!data) return null;
  const saved = data.scenarios.filter((s) => s.saved_id).length;
  const acct = tenant ? accounts.find((a) => a.id === tenant)?.name : null;
  return (
    <section className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80" data-tour="data-scenarios">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 p-4 text-left">
        <span className="inline-flex rounded-xl bg-gradient-to-br from-rose-500 to-amber-500 p-2 text-white shadow-sm"><Rocket className="size-5" /></span>
        <div className="flex-1">
          <div className="font-semibold text-slate-900">{t("campaigns.data.scenarioTitle", { name: data.title })}</div>
          <div className="text-xs text-slate-500">{data.goal}</div>
        </div>
        <Badge tone={saved === data.scenarios.length ? "green" : saved ? "amber" : "slate"}>{t("campaigns.data.scenarioSaved", { saved, count: data.scenarios.length })}</Badge>
      </button>
      {open && (
        <div className="border-t border-slate-100 p-4">
          <div className="grid gap-4 lg:grid-cols-3">
            {data.groups.map((g) => (
              <div key={g.key}>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t(`campaigns.data.group.${g.key}`)}</h3>
                <ul className="space-y-2">
                  {data.scenarios.filter((s) => s.group === g.key).map((s) => (
                    <li key={s.key}>
                      <label className={cx("flex cursor-pointer gap-2.5 rounded-xl p-2.5 ring-1 transition", s.saved_id ? "bg-emerald-50/50 ring-emerald-200" : pick.has(s.key) ? "bg-brand/5 ring-brand/40" : "ring-slate-200 hover:ring-slate-300")}>
                        {s.saved_id ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                          : <input type="checkbox" className="mt-0.5" disabled={!canEdit} checked={pick.has(s.key)} onChange={() => setPick((p) => { const n = new Set(p); if (n.has(s.key)) n.delete(s.key); else n.add(s.key); return n; })} />}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="flex-1 text-sm font-medium text-slate-900">{t(`campaigns.data.sc.${s.key}`)}</span>
                            <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-xs font-semibold text-rose-700">{s.offer}</span>
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-slate-500">{s.plan.subject}</span>
                          <span className="mt-0.5 flex gap-2 text-[11px] text-slate-400">
                            <span>{t("campaigns.data.waveDay", { wave: s.plan.wave ?? 1, day: s.plan.day ?? 1 })}</span>
                            {s.saved_id && <span className="font-medium text-emerald-700">{t("campaigns.data.contactsN", { count: s.contacts ?? 0 })}</span>}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {canEdit && (
            <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
              <p className="flex-1 text-xs text-slate-500">{t("campaigns.data.scenarioHint")}{acct ? ` ${t("campaigns.data.forAccount", { name: acct })}` : ""}</p>
              {make.error && <span className="text-xs text-red-600">{make.error.message}</span>}
              <Button disabled={!pick.size} busy={make.isPending} onClick={() => make.mutate([...pick])}><Hammer className="size-4" />{t("campaigns.data.makeScenarios", { count: pick.size })}</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ builder

function Builder({ seg, tenant, accounts, onClose, onSaved }: { seg: Segment | null; tenant: string; accounts: CampaignAccount[]; onClose: () => void; onSaved: (s: Segment) => void }) {
  const t = useT();
  const tags = useTags();
  const range = useRangeText();
  const [rules, setRules] = useState<Rules>(() => ({ ...emptyRules(), ...((seg?.rules ?? {}) as Partial<Rules>) }));
  const [owner, setOwner] = useState(seg?.tenant_id ?? tenant);
  const [name, setName] = useState(seg?.name ?? "");
  const [tag, setTag] = useState(seg?.tag ?? "");
  const [tagTouched, setTagTouched] = useState(!!seg);
  const [live, setLive] = useState(seg?.live ?? true);
  const [offer, setOffer] = useState(seg?.offer ?? "");
  const [code, setCode] = useState(seg?.offer_code ?? "");
  const [plan, setPlan] = useState({ subject: seg?.plan.subject ?? "", message: seg?.plan.message ?? "", cta: seg?.plan.cta ?? "", wave: seg?.plan.wave ?? 1, day: seg?.plan.day ?? 1 });
  const set = (p: Partial<Rules>) => setRules((r) => ({ ...r, ...p }));
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const [debounced, setDebounced] = useState(rules);
  useEffect(() => { const h = setTimeout(() => setDebounced(rules), 350); return () => clearTimeout(h); }, [rules]);
  const pv = useQuery({
    queryKey: [...ckeys.all, "segment-preview", owner, debounced],
    placeholderData: (p) => p,
    queryFn: () => call(api.POST("/api/v1/campaigns/segments/preview", { body: { rules: debounced, tenant_id: owner || null } })),
  });
  const win = WINDOWS.find((w) => (w.min ?? null) === (rules.active_days?.min ?? null) && (w.max ?? null) === (rules.active_days?.max ?? null))?.key ?? "custom";
  const save = useMutation({
    mutationFn: async () => {
      const common = { name: name.trim(), rules, live, offer: offer || null, offer_code: code || null, plan: { ...plan, subject: plan.subject || null, message: plan.message || null, cta: plan.cta || null } };
      if (seg) return call(api.PUT("/api/v1/campaigns/segments/{segment_id}", { params: { path: { segment_id: seg.id } }, body: common }));
      return call(api.POST("/api/v1/campaigns/segments", { params: { query: owner ? { tenant_id: owner } : {} }, body: { ...common, tag: tag.trim() } }));
    },
    onSuccess: onSaved,
  });
  const p = pv.data;
  const maxStage = Math.max(1, ...Object.values(p?.by_stage ?? {}));

  return (
    <Modal title={seg ? t("campaigns.data.editTitle", { tag: seg.tag }) : t("campaigns.data.newTitle")} onClose={onClose} wide="xl">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          {!seg && accounts.length > 1 && (
            <Field label={t("campaigns.data.owner")} hint={t("campaigns.data.ownerHint")}>
              <select value={owner} onChange={(e) => setOwner(e.target.value)} className={inputCls}>
                <option value="">{t("campaigns.data.myAccount")}</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
          )}
          <Field label={t("campaigns.data.stages")} hint={t("campaigns.data.stagesHint")}>
            <div className="grid gap-2 sm:grid-cols-2">
              {STAGES.map((s) => {
                const on = rules.stages?.includes(s) ?? false;
                return (
                  <button key={s} type="button" aria-pressed={on} onClick={() => set({ stages: toggle(rules.stages ?? [], s) })}
                    className={cx("rounded-xl p-2.5 text-left ring-1 transition", on ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
                    <span className="flex items-center gap-2 text-sm font-medium"><span className={cx("size-2 rounded-full", STAGE_BAR[s])} />{t(`campaigns.stage.${s}`)}</span>
                    <span className={cx("mt-0.5 block text-xs", on ? "text-slate-300" : "text-slate-500")}>{t(`campaigns.stageHint.${s}`)}</span>
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label={t("campaigns.data.window")} hint={t("campaigns.data.windowHint")}>
            <div className="flex flex-wrap gap-2">
              {WINDOWS.map((w) => <Pill key={w.key} on={win === w.key} onClick={() => set({ active_days: { min: w.min, max: w.max } })}>{t(`campaigns.data.win.${w.key}`)}</Pill>)}
              <Pill on={win === "custom"} onClick={() => set({ active_days: { min: rules.active_days?.min ?? 0, max: rules.active_days?.max ?? 30 } })}>{t("campaigns.data.win.custom")}</Pill>
            </div>
            {win === "custom" && <RangeInputs value={rules.active_days ?? {}} onChange={(v) => set({ active_days: v })} />}
          </Field>
          <details className="rounded-xl ring-1 ring-slate-200 open:pb-3">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-slate-700">{t("campaigns.data.more")}</summary>
            <div className="space-y-4 px-3 pt-2">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t("campaigns.data.joined")} hint={range(rules.joined_days)}><RangeInputs value={rules.joined_days ?? {}} onChange={(v) => set({ joined_days: v })} /></Field>
                <Field label={t("campaigns.data.bought")} hint={range(rules.bought_days)}><RangeInputs value={rules.bought_days ?? {}} onChange={(v) => set({ bought_days: v })} /></Field>
              </div>
              <Field label={t("campaigns.data.plans")}>
                <div className="flex items-center gap-2 text-sm">
                  <input type="number" min={0} value={rules.plans_min ?? ""} onChange={(e) => set({ plans_min: e.target.value === "" ? null : Number(e.target.value) })} className={cx(inputCls, "w-24")} placeholder={t("campaigns.data.min")} />
                  <span>–</span>
                  <input type="number" min={0} value={rules.plans_max ?? ""} onChange={(e) => set({ plans_max: e.target.value === "" ? null : Number(e.target.value) })} className={cx(inputCls, "w-24")} placeholder={t("campaigns.data.max")} />
                </div>
              </Field>
              <Field label={t("campaigns.aud.status")}>
                <div className="flex flex-wrap gap-2">{CUSTOMER_STATES.map((s) => <Pill key={s} on={rules.customer?.includes(s) ?? false} onClick={() => set({ customer: toggle(rules.customer ?? [], s) })}>{t(`campaigns.cstate.${s}`)}</Pill>)}</div>
              </Field>
              <Field label={t("campaigns.aud.sources")}>
                <div className="flex flex-wrap gap-2">{(["shop", "import", "manual", "external"] as const).map((s) => <Pill key={s} on={rules.sources?.includes(s) ?? false} onClick={() => set({ sources: toggle(rules.sources ?? [], s) })}>{t(`campaigns.source.${s}`)}</Pill>)}</div>
              </Field>
              <Field label={t("campaigns.aud.countries")} hint={t("campaigns.data.countriesHint")}>
                <input value={(rules.countries ?? []).join(", ")} onChange={(e) => set({ countries: e.target.value.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter((x) => x.length === 2) })} className={inputCls} placeholder="ES, GB, IN" />
              </Field>
              {(tags.data?.length ?? 0) > 0 && (
                <>
                  <Field label={t("campaigns.aud.tags")}><div className="flex flex-wrap gap-2">{tags.data!.filter((x) => x !== seg?.tag).map((x) => <Pill key={x} on={rules.tags?.includes(x) ?? false} onClick={() => set({ tags: toggle(rules.tags ?? [], x) })}>{x}</Pill>)}</div></Field>
                  <Field label={t("campaigns.aud.excludeTags")}><div className="flex flex-wrap gap-2">{tags.data!.filter((x) => x !== seg?.tag).map((x) => <Pill key={x} red on={rules.exclude_tags?.includes(x) ?? false} onClick={() => set({ exclude_tags: toggle(rules.exclude_tags ?? [], x) })}>{x}</Pill>)}</div></Field>
                </>
              )}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!rules.gets_emails} onChange={(e) => set({ gets_emails: e.target.checked })} />{t("campaigns.data.getsEmails")}</label>
            </div>
          </details>

          <div className="space-y-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Tag className="size-4" />{t("campaigns.data.saveAs")}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("campaigns.data.name")}><input value={name} onChange={(e) => { setName(e.target.value); if (!tagTouched) setTag(tagOf(e.target.value)); }} className={inputCls} placeholder={t("campaigns.data.namePh")} /></Field>
              <Field label={t("campaigns.data.tag")} hint={seg ? t("campaigns.data.tagFixed") : t("campaigns.data.tagHint")}>
                <input value={tag} disabled={!!seg} onChange={(e) => { setTagTouched(true); setTag(e.target.value.toLowerCase()); }} className={inputCls} maxLength={40} />
              </Field>
              <Field label={t("campaigns.data.offer")}><input value={offer} onChange={(e) => setOffer(e.target.value)} className={inputCls} placeholder="30% OFF" maxLength={60} /></Field>
              <Field label={t("campaigns.data.offerCode")} hint={t("campaigns.data.offerCodeHint")}><input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} className={inputCls} placeholder="EOY60-INSTALL30" maxLength={40} /></Field>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={live} onChange={(e) => setLive(e.target.checked)} />
              <span><b>{t("campaigns.data.liveLabel")}</b><span className="block text-xs text-slate-500">{t("campaigns.data.liveHint")}</span></span>
            </label>
            <details className="rounded-xl bg-white ring-1 ring-slate-200">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-slate-700">{t("campaigns.data.message")}</summary>
              <div className="grid gap-3 px-3 pb-3 sm:grid-cols-2">
                <div className="sm:col-span-2"><Field label={t("campaigns.data.subject")}><input value={plan.subject} onChange={(e) => setPlan({ ...plan, subject: e.target.value })} className={inputCls} maxLength={200} /></Field></div>
                <div className="sm:col-span-2"><Field label={t("campaigns.data.body")}><textarea value={plan.message} onChange={(e) => setPlan({ ...plan, message: e.target.value })} rows={3} className={inputCls} maxLength={2000} /></Field></div>
                <Field label={t("campaigns.data.cta")}><input value={plan.cta} onChange={(e) => setPlan({ ...plan, cta: e.target.value })} className={inputCls} maxLength={60} /></Field>
                <div className="grid grid-cols-2 gap-2">
                  <Field label={t("campaigns.data.wave")}><input type="number" min={1} max={20} value={plan.wave} onChange={(e) => setPlan({ ...plan, wave: Number(e.target.value) || 1 })} className={inputCls} /></Field>
                  <Field label={t("campaigns.data.day")}><input type="number" min={1} max={366} value={plan.day} onChange={(e) => setPlan({ ...plan, day: Number(e.target.value) || 1 })} className={inputCls} /></Field>
                </div>
              </div>
            </details>
          </div>
        </div>

        <aside className="h-fit space-y-3 lg:sticky lg:top-0">
          <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-900 p-5 text-white shadow-lg">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-200"><Users className="size-4" />{t("campaigns.data.matching")}{pv.isFetching && <Spinner />}</div>
            <div className="font-display text-5xl tabular-nums">{p ? <CountUp value={p.total} /> : "…"}</div>
            <div className="mt-1 text-sm text-indigo-200">{p ? t("campaigns.data.getEmailsN", { count: p.gets_emails }) : ""}</div>
            {p && p.total > 0 && (
              <ul className="mt-4 space-y-1.5 text-xs">
                {STAGES.filter((s) => p.by_stage[s]).map((s) => (
                  <li key={s}>
                    <div className="flex justify-between"><span>{t(`campaigns.stage.${s}`)}</span><b className="tabular-nums">{p.by_stage[s]}</b></div>
                    <div className="mt-0.5 h-1.5 rounded-full bg-white/10"><div className={cx("h-1.5 rounded-full", STAGE_BAR[s])} style={{ width: `${(100 * (p.by_stage[s] ?? 0)) / maxStage}%` }} /></div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {p && p.sample.length > 0 && (
            <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-200">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("campaigns.data.sample")}</div>
              <ul className="space-y-2">
                {p.sample.map((c) => (
                  <li key={c.id} className="text-xs">
                    <div className="truncate font-medium text-slate-800">{c.name || c.email}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1"><span className="truncate text-slate-500">{c.email}</span><CustomerPill state={c.customer_state} /><EmailPill on={c.subscribed} /></div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
      {save.error && <div className="mt-4"><Alert>{save.error.message}</Alert></div>}
      <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button disabled={!name.trim() || !tag.trim()} busy={save.isPending} onClick={() => save.mutate()}><Tag className="size-4" />{seg ? t("campaigns.data.saveRebuild") : t("campaigns.data.saveTag")}</Button>
      </div>
    </Modal>
  );
}

function RangeInputs({ value, onChange }: { value: Range; onChange: (v: Range) => void }) {
  const t = useT();
  const num = (v: string) => (v === "" ? null : Math.max(0, Number(v)));
  return (
    <div className="mt-2 flex items-center gap-2 text-sm">
      <input type="number" min={0} value={value.min ?? ""} onChange={(e) => onChange({ ...value, min: num(e.target.value) })} className={cx(inputCls, "w-24")} placeholder={t("campaigns.data.fromDays")} />
      <span>–</span>
      <input type="number" min={0} value={value.max ?? ""} onChange={(e) => onChange({ ...value, max: num(e.target.value) })} className={cx(inputCls, "w-24")} placeholder={t("campaigns.data.toDays")} />
      <span className="text-xs text-slate-500">{t("campaigns.data.daysAgo")}</span>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

function Pill({ on, onClick, children, red }: { on: boolean; onClick: () => void; children: ReactNode; red?: boolean }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cx("rounded-full px-3 py-1 text-sm font-medium ring-1 transition",
        on ? (red ? "bg-red-600 text-white ring-red-600" : "bg-slate-900 text-white ring-slate-900") : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>{children}</button>
  );
}

// ------------------------------------------------------------------ plan campaigns

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function PlanModal({ segments, tenant, onClose }: { segments: Segment[]; tenant: string; onClose: () => void }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const sc = useScenarios(tenant);
  const [pick, setPick] = useState<Set<string>>(() => new Set(segments.filter((s) => s.plan.subject).map((s) => s.id)));
  const [follow, setFollow] = useState<Set<string>>(new Set(["last_chance", "final_48h"]));
  const tomorrow = useMemo(() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; }, []);
  const endDefault = useMemo(() => { const d = new Date(new Date().getFullYear(), 11, 31, 23, 0); return d > tomorrow ? d : new Date(tomorrow.getTime() + 9 * 86400000); }, [tomorrow]);
  const [start, setStart] = useState(localInput(tomorrow));
  const [end, setEnd] = useState(localInput(endDefault));
  const [name, setName] = useState("End-of-year reactivation");
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/segments/plan", {
      body: { segment_ids: [...pick], follow_ups: [...follow], start_at: new Date(start).toISOString(), end_at: end ? new Date(end).toISOString() : null, timezone: tz, name: name.trim(), tenant_id: tenant || null },
    })),
    onSuccess: () => changed(),
  });
  const byWave = useMemo(() => {
    const m = new Map<number, Segment[]>();
    for (const s of segments.filter((x) => pick.has(x.id))) { const w = s.plan.wave ?? 1; m.set(w, [...(m.get(w) ?? []), s]); }
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [segments, pick]);
  const reach = segments.filter((s) => pick.has(s.id)).reduce((n, s) => n + s.contacts, 0);

  return (
    <Modal title={t("campaigns.data.planTitle")} onClose={onClose} wide="xl">
      {run.data ? (
        <div className="space-y-4">
          <Alert tone="success">{t("campaigns.data.planned", { count: run.data.length })}</Alert>
          <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
            {run.data.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">W{c.wave}</span>
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{c.name}</div><div className="truncate text-xs text-slate-500">{c.subject}</div></div>
                <span className="text-xs text-slate-500">{c.scheduled_at ? fmtDate(c.scheduled_at) : "—"}</span>
                <Link to={`/campaigns/${c.id}`} className="text-xs font-medium text-brand hover:underline">{t("campaigns.data.open")}</Link>
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-500">{t("campaigns.data.plannedHint")}</p>
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.close")}</Button></div>
        </div>
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-slate-600">{t("campaigns.data.planIntro")}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("campaigns.data.planName")}><input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={60} /></Field>
            <Field label={t("campaigns.data.day1")}><input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={inputCls} /></Field>
            <Field label={t("campaigns.data.offerEnds")} hint={tz}><input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={inputCls} /></Field>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="space-y-3">
              {byWave.length === 0 && <p className="text-sm text-slate-500">{t("campaigns.data.pickSome")}</p>}
              {segments.map((s) => (
                <label key={s.id} className={cx("flex cursor-pointer items-center gap-3 rounded-xl p-2.5 ring-1", pick.has(s.id) ? "bg-brand/5 ring-brand/40" : "ring-slate-200")}>
                  <input type="checkbox" checked={pick.has(s.id)} onChange={() => setPick((p) => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; })} />
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">W{s.plan.wave ?? 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{s.name}</span>
                    <span className="block truncate text-xs text-slate-500">{s.plan.subject || t("campaigns.data.noSubject")}</span>
                  </span>
                  <span className="text-right text-xs text-slate-500"><b className="block text-sm text-slate-900 tabular-nums">{s.contacts}</b>{t("campaigns.data.dayN", { day: s.plan.day ?? 1 })}</span>
                </label>
              ))}
            </div>
            <aside className="space-y-3">
              <div className="rounded-2xl bg-slate-900 p-4 text-white">
                <div className="text-xs uppercase tracking-wide text-slate-300">{t("campaigns.data.inPlan")}</div>
                <div className="font-display text-4xl tabular-nums"><CountUp value={reach} /></div>
                <div className="text-xs text-slate-300">{t("campaigns.data.inPlanSub", { count: pick.size + follow.size })}</div>
              </div>
              <div className="rounded-2xl p-3 ring-1 ring-slate-200">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("campaigns.data.followUps")}</div>
                {(sc.data?.follow_ups ?? []).map((f) => (
                  <label key={f.key} className="flex cursor-pointer items-start gap-2 py-1.5 text-sm">
                    <input type="checkbox" className="mt-0.5" checked={follow.has(f.key)} onChange={() => setFollow((p) => { const n = new Set(p); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); return n; })} />
                    <span><b>{t(`campaigns.data.fu.${f.key}`)}</b><span className="block text-xs text-slate-500">{f.subject}</span>
                      <span className="block text-[11px] text-slate-400">{f.day < 0 ? t("campaigns.data.beforeEnd", { count: -f.day }) : t("campaigns.data.dayN", { day: Math.max(1, f.day) })}</span></span>
                  </label>
                ))}
                <p className="mt-1 text-[11px] text-slate-500">{t("campaigns.data.followHint")}</p>
              </div>
            </aside>
          </div>
          {run.error && <Alert>{run.error.message}</Alert>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button disabled={!pick.size || !start} busy={run.isPending} onClick={() => run.mutate()}><CalendarClock className="size-4" />{t("campaigns.data.makeDrafts", { count: pick.size + follow.size })}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
