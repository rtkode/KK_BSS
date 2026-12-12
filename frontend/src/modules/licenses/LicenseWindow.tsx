import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity, Ban, CalendarPlus, CheckCircle2, Copy, KeyRound, Mail, Pause, Pencil, Play, RefreshCw, Search,
  Settings2, ShieldCheck, ShieldOff, Sparkles, Users, X, XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe, useCurrentBranding } from "@/app/queries";
import { useApplyBranding } from "@/app/BrandingProvider";
import { personalLook } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Check, Field, FullPageSpinner, Modal, Spinner, cx } from "@/ui";

type Overview = Schemas["LicenseOverview"];
type Row = Schemas["LicensePartnerRow"];
type Detail = Schemas["LicensePartnerDetail"];
type Lic = Schemas["LicenseOut"];
type Ev = Schemas["LicenseEventOut"];
type TermsIn = Schemas["TermsIn"];
type Plan = TermsIn["plan"];

const KEY = ["licenses"] as const;
const STATES = ["active", "pending", "expiring", "expired", "suspended", "revoked", "covered"] as const;
const PLANS: Plan[] = ["starter", "growth", "enterprise", "custom"];
const TONE: Record<string, "green" | "amber" | "red" | "blue" | "slate"> = {
  active: "green", covered: "blue", pending: "amber", expiring: "amber", expired: "red", suspended: "red",
  revoked: "slate", issued: "amber", replaced: "slate",
};
const KPI_HUE: Record<string, string> = {
  total: "text-slate-900", active: "text-emerald-600", pending: "text-amber-600", expiring: "text-amber-600",
  expired: "text-red-600", suspended: "text-red-600", revoked: "text-slate-500", covered: "text-blue-600",
};

const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const when = (s: string) => new Date(s).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const addDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/**
 * License Management: the Super Admin's own window (opened from the account menu in a separate
 * browser window). Issue encrypted one-time activation keys to partners, email them, activate
 * straight away, and suspend, extend, change or revoke licenses, with the full history.
 */
export function LicenseWindow() {
  const t = useT();
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  useApplyBranding(branding, personalLook(branding, me));
  useEffect(() => { document.title = t("licenses.title"); }, [t]);
  const superAdmin = !!me?.roles.includes("super_admin") && !me.view_as;
  const [tab, setTab] = useState<"partners" | "activity" | "settings">("partners");
  const data = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/licenses")), enabled: superAdmin });
  const qc = useQueryClient();

  if (!me) return <FullPageSpinner />;
  if (!superAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-sm text-center">
          <ShieldOff className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-3 font-semibold text-slate-900">{t("licenses.onlySuperAdmin")}</p>
        </div>
      </div>
    );
  }
  const ov = data.data;
  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900">
      <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <span className="brand-avatar flex h-9 w-9 items-center justify-center rounded-xl text-white"><KeyRound className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h1 className="text-base font-semibold leading-tight">{t("licenses.title")}</h1>
          <p className="text-xs text-slate-500">{t("licenses.subtitle")}</p>
        </div>
        <nav className="ml-6 flex gap-1 rounded-xl bg-slate-100 p-1 text-sm" data-testid="license-tabs">
          {(["partners", "activity", "settings"] as const).map((k) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={cx("rounded-lg px-3 py-1.5 font-medium transition", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`licenses.tabs.${k}`)}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {ov && (
            <button type="button" onClick={() => setTab("settings")}
              className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1",
                ov.enforced ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-amber-50 text-amber-800 ring-amber-200")}>
              {ov.enforced ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldOff className="h-3.5 w-3.5" />}
              {t(ov.enforced ? "licenses.enforcedOn" : "licenses.enforcedOff")}
            </button>
          )}
          <button type="button" title={t("licenses.refresh")} aria-label={t("licenses.refresh")} onClick={() => void qc.invalidateQueries({ queryKey: KEY })}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
            <RefreshCw className={cx("h-4 w-4", data.isFetching && "animate-spin")} />
          </button>
          <button type="button" title={t("licenses.closeWindow")} aria-label={t("licenses.closeWindow")} onClick={() => window.close()}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>
      {data.error && <div className="p-4"><Alert>{data.error.message}</Alert></div>}
      {!ov ? <div className="flex flex-1 items-center justify-center"><Spinner /></div> : (
        tab === "partners" ? <PartnersTab ov={ov} /> : tab === "activity" ? <ActivityTab /> : <SettingsTab ov={ov} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- partners

function PartnersTab({ ov }: { ov: Overview }) {
  const t = useT();
  const [state, setState] = useState<string | null>(null);
  const [level, setLevel] = useState<"all" | "partner" | "sub_partner">("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const n = q.trim().toLowerCase();
  const rows = ov.items.filter((r) =>
    (!state || r.state === state) && (level === "all" || r.level === level)
    && (!n || `${r.name} ${r.code ?? ""} ${r.parent_name ?? ""} ${r.email ?? ""} ${r.license?.number ?? ""}`.toLowerCase().includes(n)));
  const tiles: [string, number][] = [["total", ov.kpis.total], ...STATES.map((s) => [s, ov.kpis[s]] as [string, number])];

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto p-5">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2.5" data-testid="license-kpis">
          {tiles.map(([k, v]) => {
            const on = k === "total" ? state === null : state === k;
            return (
              <button key={k} type="button" onClick={() => setState(k === "total" || state === k ? null : k)}
                className={cx("rounded-xl border bg-white px-3 py-2.5 text-left transition hover:border-slate-300",
                  on ? "border-slate-900/30 ring-2 ring-slate-900/10" : "border-slate-200")}>
                <span className={cx("block text-xl font-semibold tabular-nums", KPI_HUE[k])}>{v}</span>
                <span className="block truncate text-xs text-slate-500">{t(`licenses.kpi.${k}`)}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[16rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("licenses.search")}
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <div className="flex gap-1 rounded-lg bg-white p-1 text-xs ring-1 ring-slate-200">
            {(["all", "partner", "sub_partner"] as const).map((l) => (
              <button key={l} type="button" onClick={() => setLevel(l)}
                className={cx("rounded-md px-2.5 py-1 font-medium", level === l ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>
                {t(`licenses.level.${l}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-sm" data-testid="license-table">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">{t("licenses.col.partner")}</th>
                <th className="px-3 py-2.5 font-medium">{t("licenses.col.state")}</th>
                <th className="px-3 py-2.5 font-medium">{t("licenses.col.plan")}</th>
                <th className="px-3 py-2.5 font-medium">{t("licenses.col.ends")}</th>
                <th className="px-3 py-2.5 font-medium">{t("licenses.col.usage")}</th>
                <th className="px-3 py-2.5 font-medium">{t("licenses.col.key")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-slate-500">{t("licenses.none")}</td></tr>}
              {rows.map((r) => (
                <tr key={r.tenant_id} onClick={() => setOpen(r.tenant_id)}
                  className={cx("cursor-pointer transition hover:bg-slate-50", open === r.tenant_id && "bg-slate-50")}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className={cx("h-2 w-2 shrink-0 rounded-full", r.works ? "bg-emerald-500" : "bg-red-400")} title={t(r.works ? "licenses.works" : "licenses.blocked")} />
                      <span className="font-medium text-slate-900">{r.name}</span>
                      {r.code && <span className="font-mono text-xs text-slate-400">{r.code}</span>}
                    </div>
                    {r.level === "sub_partner" && <p className="ml-4 text-xs text-slate-500">{t("licenses.under", { name: r.parent_name ?? "" })}</p>}
                  </td>
                  <td className="px-3 py-2.5"><StateBadge state={r.state} /></td>
                  <td className="px-3 py-2.5 text-slate-700">{r.license ? t(`licenses.plan.${r.license.plan}`) : r.covered_by ? t("licenses.viaParent") : "—"}</td>
                  <td className="px-3 py-2.5 text-slate-700">
                    {r.license?.expires_at ? <>{day(r.license.expires_at)}<DaysLeft d={r.license.days_left} /></> : r.license ? t("licenses.noEnd") : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">
                    <span className="tabular-nums">{t("licenses.usageSubs", { n: r.usage.sub_partners, max: limit(r.license?.max_sub_partners) })}</span>
                    <span className="mx-1 text-slate-300">·</span>
                    <span className="tabular-nums">{t("licenses.usageUsers", { n: r.usage.users, max: limit(r.license?.max_users) })}</span>
                  </td>
                  <td className="px-3 py-2.5 text-xs">
                    {r.license?.key_open ? (
                      <span className="inline-flex items-center gap-1 text-amber-700"><KeyRound className="h-3.5 w-3.5" />
                        {r.license.sent_to ? t("licenses.keySent") : t("licenses.keyOpen")}</span>
                    ) : <span className="text-slate-400">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {open && <DetailPanel tenantId={open} onClose={() => setOpen(null)} onOpen={setOpen} />}
    </div>
  );
}

const limit = (v: number | null | undefined) => (v === null || v === undefined ? "∞" : String(v));

function DaysLeft({ d }: { d: number | null | undefined }) {
  const t = useT();
  if (d === null || d === undefined) return null;
  return <span className={cx("ml-1.5 text-xs", d < 0 ? "text-red-600" : d <= 30 ? "text-amber-700" : "text-slate-400")}>
    {d < 0 ? t("licenses.endedAgo", { n: -d }) : t("licenses.daysLeft", { n: d })}
  </span>;
}

function StateBadge({ state }: { state: string }) {
  const t = useT();
  return <Badge tone={TONE[state] ?? "slate"}>{t(`licenses.state.${state}`)}</Badge>;
}

// ---------------------------------------------------------------- detail panel

type Dialog =
  | { kind: "issue"; renew: boolean }
  | { kind: "edit"; lic: Lic }
  | { kind: "send"; lic: Lic }
  | { kind: "suspend"; lic: Lic }
  | { kind: "revoke"; lic: Lic }
  | { kind: "extend"; lic: Lic }
  | { kind: "key"; key: string; emailed: boolean; to?: string | null };

function DetailPanel({ tenantId, onClose, onOpen }: { tenantId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: [...KEY, tenantId],
    queryFn: () => call(api.GET("/api/v1/licenses/partners/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const done = (d: Detail) => {
    qc.setQueryData([...KEY, tenantId], d);
    void qc.invalidateQueries({ queryKey: KEY, exact: true });
  };
  const step = useMutation({
    mutationFn: async ({ lic, what }: { lic: Lic; what: "activate" | "resume" | "copy" | "rotate" }) => {
      const path = { params: { path: { license_id: lic.id } } };
      if (what === "activate") return { d: await call(api.POST("/api/v1/licenses/{license_id}/activate", path)) };
      if (what === "resume") return { d: await call(api.POST("/api/v1/licenses/{license_id}/resume", path)) };
      if (what === "rotate") {
        const r = await call(api.POST("/api/v1/licenses/{license_id}/rotate", path));
        return { d: r.detail, key: r.key ?? undefined };
      }
      const r = await call(api.GET("/api/v1/licenses/{license_id}/key", path));
      return { key: r.key };
    },
    onMutate: () => setErr(null),
    onSuccess: (r) => {
      if (r.d) done(r.d);
      if (r.key) setDialog({ kind: "key", key: r.key, emailed: false });
    },
    onError: (e: Error) => setErr(e.message),
  });

  const d = q.data;
  const row = d?.row;
  const lic = row?.license ?? null;
  const live = lic && ["active", "expired"].includes(lic.status) ? lic : null;

  return (
    <aside className="flex w-[30rem] shrink-0 flex-col border-l border-slate-200 bg-white" data-testid="license-panel">
      <div className="flex items-start gap-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold">{row?.name ?? "…"}</p>
          {row && (
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <StateBadge state={row.state} />
              {row.code && <span className="font-mono">{row.code}</span>}
              <span>{t(`licenses.level.${row.level}`)}{row.parent_name && row.level === "sub_partner" ? ` · ${row.parent_name}` : ""}</span>
            </p>
          )}
        </div>
        <button type="button" aria-label={t("common.closeDialog")} onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
      </div>
      {!d || !row ? <div className="flex flex-1 items-center justify-center"><Spinner /></div> : (
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div className={cx("flex items-start gap-2 rounded-xl px-3 py-2.5 text-sm", row.works ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800")}>
            {row.works ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}
            <span>{row.works ? t("licenses.worksLong") : row.account_status !== "active" ? t("licenses.accountNotActive", { status: row.account_status }) : t("licenses.blockedLong")}</span>
          </div>
          {err && <Alert>{err}</Alert>}

          <div className="flex flex-wrap gap-2" data-testid="license-actions">
            {(!lic || ["revoked", "replaced"].includes(lic.status) || (row.state === "covered" && !lic)) && (
              <Button onClick={() => setDialog({ kind: "issue", renew: false })}><Sparkles className="h-4 w-4" />{t("licenses.issue")}</Button>
            )}
            {lic?.status === "issued" && <>
              <Button busy={step.isPending && step.variables?.what === "activate"} onClick={() => step.mutate({ lic, what: "activate" })}><CheckCircle2 className="h-4 w-4" />{t("licenses.activateNow")}</Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: "send", lic })}><Mail className="h-4 w-4" />{t(lic.sent_to ? "licenses.resend" : "licenses.email")}</Button>
              <Button variant="secondary" onClick={() => step.mutate({ lic, what: "copy" })}><Copy className="h-4 w-4" />{t("licenses.copyKey")}</Button>
              <Button variant="secondary" onClick={() => step.mutate({ lic, what: "rotate" })}><RefreshCw className="h-4 w-4" />{t("licenses.newKey")}</Button>
            </>}
            {live && <>
              <Button variant="secondary" onClick={() => setDialog({ kind: "extend", lic: live })}><CalendarPlus className="h-4 w-4" />{t("licenses.extend")}</Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: "issue", renew: true })}><Sparkles className="h-4 w-4" />{t("licenses.renew")}</Button>
            </>}
            {lic && !["revoked", "replaced"].includes(lic.status) && (
              <Button variant="secondary" onClick={() => setDialog({ kind: "edit", lic })}><Pencil className="h-4 w-4" />{t("licenses.edit")}</Button>
            )}
            {lic?.status === "active" && <Button variant="secondary" onClick={() => setDialog({ kind: "suspend", lic })}><Pause className="h-4 w-4" />{t("licenses.suspend")}</Button>}
            {lic?.status === "suspended" && <Button busy={step.isPending} onClick={() => step.mutate({ lic, what: "resume" })}><Play className="h-4 w-4" />{t("licenses.resume")}</Button>}
            {lic && !["revoked", "replaced"].includes(lic.status) && (
              <Button variant="danger" onClick={() => setDialog({ kind: "revoke", lic })}><Ban className="h-4 w-4" />{t("licenses.revoke")}</Button>
            )}
          </div>

          {lic ? <LicenseCard lic={lic} row={row} /> : (
            <div className="rounded-xl border border-dashed border-slate-300 px-4 py-5 text-center text-sm text-slate-500">
              {row.covered_by ? t("licenses.coveredBy", { name: row.covered_by }) : t("licenses.noLicense")}
            </div>
          )}

          {d.sub_partners.length > 0 && (
            <Section title={t("licenses.subPartners", { n: d.sub_partners.length })} icon={<Users className="h-4 w-4" />}>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {d.sub_partners.map((s) => (
                  <li key={s.tenant_id}>
                    <button type="button" onClick={() => onOpen(s.tenant_id)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                      <span className={cx("h-2 w-2 rounded-full", s.works ? "bg-emerald-500" : "bg-red-400")} />
                      <span className="flex-1 truncate">{s.name}</span>
                      <StateBadge state={s.state} />
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {d.licenses.length > 1 && (
            <Section title={t("licenses.allLicenses")} icon={<KeyRound className="h-4 w-4" />}>
              <ul className="space-y-1.5 text-sm">
                {d.licenses.map((l) => (
                  <li key={l.id} className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2">
                    <span className="font-mono text-xs text-slate-600">{l.number}</span>
                    <span className="text-slate-700">{t(`licenses.plan.${l.plan}`)}</span>
                    <span className="ml-auto text-xs text-slate-500">{day(l.created_at)}</span>
                    <StateBadge state={l.status} />
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title={t("licenses.history")} icon={<Activity className="h-4 w-4" />}>
            <Timeline events={d.events} />
          </Section>
        </div>
      )}
      {dialog && row && d && (
        dialog.kind === "key" ? <KeyDialog dialog={dialog} onClose={() => setDialog(null)} />
        : dialog.kind === "issue" ? <TermsDialog row={row} defaults={d.plan_defaults} renew={dialog.renew}
            onClose={() => setDialog(null)} onDone={(r, key, to) => { done(r.detail); setDialog(key ? { kind: "key", key, emailed: r.emailed, to } : null); }} />
        : dialog.kind === "edit" ? <TermsDialog row={row} defaults={d.plan_defaults} lic={dialog.lic}
            onClose={() => setDialog(null)} onDone={(r) => { done(r.detail); setDialog(null); }} />
        : dialog.kind === "send" ? <SendDialog row={row} lic={dialog.lic} onClose={() => setDialog(null)} onDone={(x) => { done(x); setDialog(null); }} />
        : dialog.kind === "extend" ? <ExtendDialog lic={dialog.lic} onClose={() => setDialog(null)} onDone={(x) => { done(x); setDialog(null); }} />
        : <ReasonDialog kind={dialog.kind} row={row} lic={dialog.lic} onClose={() => setDialog(null)} onDone={(x) => { done(x); setDialog(null); }} />
      )}
    </aside>
  );
}

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{icon}{title}</h3>
      {children}
    </section>
  );
}

function LicenseCard({ lic, row }: { lic: Lic; row: Row }) {
  const t = useT();
  const facts: [string, ReactNode][] = [
    [t("licenses.f.number"), <span className="font-mono">{lic.number}</span>],
    [t("licenses.f.plan"), t(`licenses.plan.${lic.plan}`)],
    [t("licenses.f.status"), <StateBadge state={lic.status} />],
    [t("licenses.f.starts"), day(lic.starts_at)],
    [t("licenses.f.ends"), lic.expires_at ? <>{day(lic.expires_at)}<DaysLeft d={lic.days_left} /></> : t("licenses.noEnd")],
    [t("licenses.f.covers"), t(lic.covers_sub_partners ? "licenses.yes" : "licenses.no")],
  ];
  return (
    <div className="rounded-xl border border-slate-200 p-4" data-testid="license-card">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
        {facts.map(([k, v]) => (
          <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="mt-0.5 text-slate-900">{v}</dd></div>
        ))}
      </dl>
      <div className="mt-4 space-y-2.5">
        <Meter label={t("licenses.f.subPartners")} n={row.usage.sub_partners} max={lic.max_sub_partners} />
        <Meter label={t("licenses.f.users")} n={row.usage.users} max={lic.max_users} />
      </div>
      {lic.status === "issued" && (
        <p className="mt-4 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {lic.sent_to ? t("licenses.keyWaitingSent", { to: lic.sent_to, when: lic.sent_at ? when(lic.sent_at) : "", hint: lic.key_hint ?? "" })
            : t("licenses.keyWaiting", { hint: lic.key_hint ?? "" })}
        </p>
      )}
      {lic.redeemed_at && <p className="mt-3 text-xs text-slate-500">{t("licenses.redeemed", { when: when(lic.redeemed_at), by: lic.redeemed_by ?? "" })}</p>}
      {lic.reason && <p className="mt-2 text-xs text-slate-500">{t("licenses.reason", { reason: lic.reason })}</p>}
      {lic.note && <p className="mt-2 whitespace-pre-line rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{lic.note}</p>}
    </div>
  );
}

function Meter({ label, n, max }: { label: string; n: number; max: number | null | undefined }) {
  const t = useT();
  const pct = max ? Math.min(100, Math.round((n / max) * 100)) : max === 0 ? 100 : 0;
  return (
    <div>
      <div className="flex justify-between text-xs"><span className="text-slate-600">{label}</span>
        <span className="tabular-nums text-slate-500">{max === null || max === undefined ? t("licenses.ofUnlimited", { n }) : `${n} / ${max}`}</span></div>
      <div className="mt-1 h-1.5 rounded-full bg-slate-100">
        <div className={cx("h-1.5 rounded-full", pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${max === null || max === undefined ? 0 : pct}%` }} />
      </div>
    </div>
  );
}

function Timeline({ events, showPartner }: { events: Ev[]; showPartner?: boolean }) {
  const t = useT();
  if (events.length === 0) return <p className="text-sm text-slate-500">{t("licenses.noHistory")}</p>;
  return (
    <ol className="relative space-y-3 border-l border-slate-200 pl-4" data-testid="license-history">
      {events.map((e) => (
        <li key={e.id} className="relative text-sm">
          <span className="absolute -left-[1.32rem] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-slate-400 ring-1 ring-slate-200" />
          <p className="text-slate-900">
            <span className="font-medium">{t(`licenses.ev.${e.action}`)}</span>
            {showPartner && e.tenant_name && <span className="text-slate-600"> · {e.tenant_name}</span>}
            {e.license_number && <span className="ml-1 font-mono text-xs text-slate-400">{e.license_number}</span>}
          </p>
          <p className="text-xs text-slate-500">{when(e.at)}{e.actor ? ` · ${e.actor}` : ""}{evDetail(e)}</p>
        </li>
      ))}
    </ol>
  );
}

const evDetail = (e: Ev) => {
  const d = e.details as Record<string, unknown>;
  if (typeof d.reason === "string") return ` · “${d.reason}”`;
  if (typeof d.to === "string") return ` · ${d.to}`;
  if (d.changes && typeof d.changes === "object") return ` · ${Object.keys(d.changes as object).join(", ")}`;
  return "";
};

// ---------------------------------------------------------------- dialogs

function KeyDialog({ dialog, onClose }: { dialog: Extract<Dialog, { kind: "key" }>; onClose: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={t("licenses.keyTitle")} onClose={onClose}>
      <div className="space-y-3">
        {dialog.emailed && <Alert tone="success">{t("licenses.emailedTo", { to: dialog.to ?? "" })}</Alert>}
        {dialog.to && !dialog.emailed && <Alert>{t("licenses.notEmailed")}</Alert>}
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
          <code data-testid="license-key" className="block max-h-40 overflow-y-auto break-all font-mono text-xs leading-relaxed text-amber-950">{dialog.key}</code>
        </div>
        <p className="text-xs text-slate-500">{t("licenses.keyNote")}</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("licenses.done")}</Button>
          <Button onClick={() => { void navigator.clipboard?.writeText(dialog.key); setCopied(true); }}><Copy className="h-4 w-4" />{copied ? t("common.copied") : t("common.copy")}</Button>
        </div>
      </div>
    </Modal>
  );
}

type Delivery = "email" | "activate" | "copy";

function TermsDialog({ row, defaults, lic, renew, onClose, onDone }: {
  row: Row; defaults: Detail["plan_defaults"]; lic?: Lic; renew?: boolean;
  onClose: () => void; onDone: (r: Schemas["Issued"], key: string | null, to: string | null) => void;
}) {
  const t = useT();
  const editing = !!lic;
  const [plan, setPlan] = useState<Plan>((lic?.plan as Plan | undefined) ?? "growth");
  const [start, setStart] = useState((lic?.starts_at ?? new Date().toISOString()).slice(0, 10));
  const [end, setEnd] = useState<string>(lic ? (lic.expires_at ?? "").slice(0, 10) : addDays(365));
  const [noEnd, setNoEnd] = useState(lic ? !lic.expires_at : false);
  const [subs, setSubs] = useState<string>(lic ? (lic.max_sub_partners ?? "").toString() : "10");
  const [users, setUsers] = useState<string>(lic ? (lic.max_users ?? "").toString() : "25");
  const [covers, setCovers] = useState(lic?.covers_sub_partners ?? true);
  const [note, setNote] = useState(lic?.note ?? "");
  const [delivery, setDelivery] = useState<Delivery>(row.email ? "email" : "copy");
  const [to, setTo] = useState(row.email ?? "");
  const pick = (p: Plan) => {
    setPlan(p);
    if (editing) return;
    const dft = defaults[p] as { days?: number; max_sub_partners?: number | null; max_users?: number | null; covers?: boolean } | undefined;
    if (!dft) return;
    if (dft.days) { setEnd(addDays(dft.days)); setNoEnd(false); }
    setSubs(dft.max_sub_partners === null || dft.max_sub_partners === undefined ? "" : String(dft.max_sub_partners));
    setUsers(dft.max_users === null || dft.max_users === undefined ? "" : String(dft.max_users));
    setCovers(!!dft.covers);
  };
  const num = (s: string) => (s.trim() === "" ? null : Math.max(0, Number(s)));
  const save = useMutation({
    mutationFn: async () => {
      const terms: TermsIn = {
        plan, starts_at: `${start}T00:00:00Z`, expires_at: noEnd || !end ? null : `${end}T23:59:59Z`, no_end: noEnd,
        max_sub_partners: num(subs), max_users: num(users), covers_sub_partners: covers, note,
      };
      if (lic) {
        const d = await call(api.PATCH("/api/v1/licenses/{license_id}", { params: { path: { license_id: lic.id } }, body: terms }));
        return { r: { detail: d, key: null, emailed: false } as Schemas["Issued"], to: null };
      }
      const r = await call(api.POST("/api/v1/licenses/partners/{tenant_id}/issue", {
        params: { path: { tenant_id: row.tenant_id } },
        body: { ...terms, activate_now: delivery === "activate", email_to: delivery === "email" ? to.trim() : null, app_url: window.location.origin },
      }));
      return { r, to: delivery === "email" ? to.trim() : null };
    },
    onSuccess: ({ r, to: sent }) => onDone(r, r.key ?? null, sent),
  });
  const durations: [string, number | null][] = [["30d", 30], ["90d", 90], ["6m", 182], ["1y", 365], ["2y", 730], ["none", null]];
  const plans = editing && lic?.plan === "legacy" ? (["legacy", ...PLANS] as Plan[]) : PLANS;

  return (
    <Modal title={editing ? t("licenses.editTitle", { name: row.name }) : t(renew ? "licenses.renewTitle" : "licenses.issueTitle", { name: row.name })} onClose={onClose} wide>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {renew && <Alert tone="info">{t("licenses.renewHint")}</Alert>}
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">{t("licenses.f.plan")}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {plans.map((p) => (
              <button key={p} type="button" onClick={() => pick(p)}
                className={cx("rounded-xl border px-3 py-2.5 text-left transition", plan === p ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 hover:border-slate-300")}>
                <span className="block text-sm font-semibold">{t(`licenses.plan.${p}`)}</span>
                <span className="block text-xs text-slate-500">{t(`licenses.planHint.${p}`)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("licenses.f.starts")} type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
          <div>
            <Field label={t("licenses.f.ends")} type="date" value={noEnd ? "" : end} disabled={noEnd} onChange={(e) => setEnd(e.target.value)} />
            <div className="mt-2 flex flex-wrap gap-1">
              {durations.map(([k, n]) => (
                <button key={k} type="button" onClick={() => { if (n === null) setNoEnd(true); else { setNoEnd(false); setEnd(new Date(new Date(start).getTime() + n * 86400000).toISOString().slice(0, 10)); } }}
                  className={cx("rounded-md px-2 py-0.5 text-xs ring-1", (n === null ? noEnd : false) ? "bg-slate-900 text-white ring-slate-900" : "text-slate-600 ring-slate-200 hover:bg-slate-50")}>
                  {t(`licenses.dur.${k}`)}
                </button>
              ))}
            </div>
          </div>
          <Field label={t("licenses.f.maxSubPartners")} type="number" min={0} value={subs} placeholder={t("licenses.unlimited")} onChange={(e) => setSubs(e.target.value)} hint={t("licenses.blankUnlimited")} />
          <Field label={t("licenses.f.maxUsers")} type="number" min={0} value={users} placeholder={t("licenses.unlimited")} onChange={(e) => setUsers(e.target.value)} hint={t("licenses.blankUnlimited")} />
        </div>
        <Check label={t("licenses.f.coversLong")} hint={t("licenses.coversHint")} checked={covers} onChange={setCovers} />
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("licenses.f.note")}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000}
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        {!editing && (
          <div className="rounded-xl border border-slate-200 p-3">
            <p className="mb-2 text-sm font-medium text-slate-700">{t("licenses.deliveryTitle")}</p>
            <div className="space-y-2">
              {(["email", "activate", "copy"] as const).map((k) => (
                <label key={k} className="flex items-start gap-2 text-sm">
                  <input type="radio" name="delivery" className="mt-0.5 accent-[var(--brand-primary)]" checked={delivery === k} onChange={() => setDelivery(k)} />
                  <span>
                    <span className="font-medium text-slate-800">{t(`licenses.delivery.${k}`)}</span>
                    <span className="block text-xs text-slate-500">{t(`licenses.deliveryHint.${k}`)}</span>
                  </span>
                </label>
              ))}
            </div>
            {delivery === "email" && <Field className="mt-3" label={t("licenses.sendTo")} type="email" required value={to} onChange={(e) => setTo(e.target.value)} />}
          </div>
        )}
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending}>{editing ? t("licenses.saveChanges") : t("licenses.issueKey")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function SendDialog({ row, lic, onClose, onDone }: { row: Row; lic: Lic; onClose: () => void; onDone: (d: Detail) => void }) {
  const t = useT();
  const [to, setTo] = useState(lic.sent_to ?? row.email ?? "");
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/licenses/{license_id}/send", {
      params: { path: { license_id: lic.id } }, body: { to: to.trim(), app_url: window.location.origin },
    })),
    onSuccess: onDone,
  });
  return (
    <Modal title={t("licenses.sendTitle", { name: row.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <p className="text-sm text-slate-600">{t("licenses.sendHint")}</p>
        <Field label={t("licenses.sendTo")} type="email" required value={to} onChange={(e) => setTo(e.target.value)} />
        {lic.send_count > 0 && <p className="text-xs text-slate-500">{t("licenses.sentBefore", { n: lic.send_count })}</p>}
        {send.error && <Alert>{send.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={send.isPending}><Mail className="h-4 w-4" />{t("licenses.sendKey")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ExtendDialog({ lic, onClose, onDone }: { lic: Lic; onClose: () => void; onDone: (d: Detail) => void }) {
  const t = useT();
  const [days, setDays] = useState(365);
  const go = useMutation({
    mutationFn: () => call(api.POST("/api/v1/licenses/{license_id}/extend", { params: { path: { license_id: lic.id } }, body: { days } })),
    onSuccess: onDone,
  });
  const base = lic.expires_at && new Date(lic.expires_at) > new Date() ? new Date(lic.expires_at) : new Date();
  const until = new Date(base.getTime() + days * 86400000).toISOString();
  return (
    <Modal title={t("licenses.extendTitle", { number: lic.number })} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {[30, 90, 182, 365, 730].map((n) => (
            <button key={n} type="button" onClick={() => setDays(n)}
              className={cx("rounded-lg px-3 py-1.5 text-sm ring-1", days === n ? "bg-slate-900 text-white ring-slate-900" : "ring-slate-200 hover:bg-slate-50")}>
              {t("licenses.plusDays", { n })}
            </button>
          ))}
        </div>
        <p className="text-sm text-slate-600">{t("licenses.extendTo", { from: day(lic.expires_at), to: day(until) })}</p>
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={go.isPending} onClick={() => go.mutate()}><CalendarPlus className="h-4 w-4" />{t("licenses.extend")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function ReasonDialog({ kind, row, lic, onClose, onDone }: { kind: "suspend" | "revoke"; row: Row; lic: Lic; onClose: () => void; onDone: (d: Detail) => void }) {
  const t = useT();
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const need = row.code ?? row.tenant_id;
  const go = useMutation({
    mutationFn: () => {
      const path = { params: { path: { license_id: lic.id } } };
      return kind === "suspend"
        ? call(api.POST("/api/v1/licenses/{license_id}/suspend", { ...path, body: { reason } }))
        : call(api.POST("/api/v1/licenses/{license_id}/revoke", { ...path, body: { reason, code } }));
    },
    onSuccess: onDone,
  });
  const ready = reason.trim().length >= 3 && (kind === "suspend" || code.trim().toUpperCase() === need.toUpperCase());
  return (
    <Modal title={t(`licenses.${kind}Title`, { name: row.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) go.mutate(); }}>
        <Alert tone={kind === "revoke" ? "error" : "info"}>{t(`licenses.${kind}Warn`, { n: row.usage.sub_partners })}</Alert>
        <Field label={t("licenses.f.reason")} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500} />
        {kind === "revoke" && <Field label={t("licenses.typeCode", { code: need })} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />}
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant={kind === "revoke" ? "danger" : "primary"} disabled={!ready} busy={go.isPending}>{t(`licenses.${kind}`)}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- activity and settings

function ActivityTab() {
  const t = useT();
  const q = useQuery({ queryKey: [...KEY, "activity"], queryFn: () => call(api.GET("/api/v1/licenses/activity", { params: { query: { limit: 300 } } })) });
  return (
    <div className="flex-1 overflow-y-auto p-5">
      <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 font-semibold">{t("licenses.activityTitle")}</h2>
        {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <Timeline events={q.data ?? []} showPartner />}
      </div>
    </div>
  );
}

function SettingsTab({ ov }: { ov: Overview }) {
  const t = useT();
  const qc = useQueryClient();
  const [ask, setAsk] = useState(false);
  const flip = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/licenses/settings", { body: { enforced: !ov.switch_on, confirm: true } })),
    onSuccess: (d) => { qc.setQueryData(KEY, d); setAsk(false); },
  });
  const rules = useMemo(() => ["r1", "r2", "r3", "r4", "r5", "r6"], []);
  return (
    <div className="flex-1 overflow-y-auto p-5">
      <div className="mx-auto max-w-3xl space-y-4">
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-start gap-4">
            <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", ov.enforced ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600")}>
              {ov.enforced ? <ShieldCheck className="h-5 w-5" /> : <ShieldOff className="h-5 w-5" />}
            </span>
            <div className="flex-1">
              <h2 className="font-semibold">{t("licenses.enforceTitle")}</h2>
              <p className="mt-1 text-sm text-slate-600">{t(ov.enforced ? "licenses.enforceOnText" : "licenses.enforceOffText")}</p>
              {!ov.config_on && <p className="mt-2 text-xs text-amber-700">{t("licenses.configOff")}</p>}
            </div>
            <Button variant={ov.switch_on ? "danger" : "primary"} onClick={() => setAsk(true)}>
              {t(ov.switch_on ? "licenses.turnOff" : "licenses.turnOn")}
            </Button>
          </div>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="mb-3 flex items-center gap-2 font-semibold"><Settings2 className="h-4 w-4 text-slate-400" />{t("licenses.rulesTitle")}</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-700">
            {rules.map((r) => <li key={r}>{t(`licenses.rules.${r}`)}</li>)}
          </ul>
        </section>
      </div>
      {ask && (
        <Modal title={t(ov.switch_on ? "licenses.turnOff" : "licenses.turnOn")} onClose={() => setAsk(false)}>
          <div className="space-y-4">
            <Alert tone={ov.switch_on ? "error" : "info"}>
              {t(ov.switch_on ? "licenses.offWarn" : "licenses.onWarn", { n: ov.kpis.pending + ov.kpis.expired + ov.kpis.suspended + ov.kpis.revoked })}
            </Alert>
            {flip.error && <Alert>{flip.error.message}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setAsk(false)}>{t("common.cancel")}</Button>
              <Button variant={ov.switch_on ? "danger" : "primary"} busy={flip.isPending} onClick={() => flip.mutate()}>{t("licenses.confirm")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
