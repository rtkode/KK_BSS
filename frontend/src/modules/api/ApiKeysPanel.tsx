import { useMutation, useQuery } from "@tanstack/react-query";
import { BookOpen, Check as Tick, Copy, Download, FlaskConical, History, Monitor, OctagonX, Rocket, Server } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, call, type Credential, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { NeedBar, StatePill, stateCard, type CardState } from "@/app/CardState";
import { keys, useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Switch } from "@/modules/catalogues/AllPlansPage";
import { Alert, Badge, Button, Card, EmptyRow, Modal, Spinner, cx, fmtDate } from "@/ui";
import { CreateKey, KeyDetails } from "./KeyDialogs";
import { MODULE, RIGHTS, useRefresh, type Api, type Env, type Options } from "./shared";

export function ApiKeysPage() {
  const t = useT();
  return (
    <>
      <PageHeader refresh title={t("api.title")} subtitle={t("api.subtitle")} />
      <ApiKeysPanel />
    </>
  );
}

const APIS: { key: Api; icon: typeof Server }[] = [{ key: "b2b", icon: Server }, { key: "b2c", icon: Monitor }];

/** The two APIs of one account (the caller's own when tenantId is undefined), one at a time. */
export function ApiKeysPanel({ tenantId }: { tenantId?: string }) {
  const t = useT();
  const { data: me } = useMe();
  const [params, setParams] = useSearchParams();
  const mine = APIS.filter((a) => me?.permissions.includes(`${RIGHTS[a.key]}.view`));
  const which = mine.find((a) => a.key === params.get("api"))?.key ?? mine[0]?.key;
  if (!which) return null;
  return (
    <div className="space-y-4">
      <div role="tablist" className="grid gap-3 sm:grid-cols-2">
        {mine.map(({ key, icon: Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={which === key}
            onClick={() => setParams((p) => { p.set("api", key); return p; }, { replace: true })}
            className={cx("flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left transition",
              which === key ? "border-brand ring-2 ring-brand/20" : "border-slate-200 hover:border-slate-300")}>
            <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl", which === key ? "bg-brand/10 text-brand-ink" : "bg-slate-100 text-slate-500")}><Icon className="size-5" /></span>
            <span className="min-w-0">
              <span className="block font-semibold text-slate-900">{t(`api.${key}.name`)}</span>
              <span className="block text-xs text-slate-500">{t(`api.${key}.text`)}</span>
            </span>
          </button>
        ))}
      </div>
      <OneApi key={`${which}${tenantId ?? ""}`} which={which} tenantId={tenantId} />
    </div>
  );
}

function OneApi({ which, tenantId }: { which: Api; tenantId?: string }) {
  const t = useT();
  const { data: me } = useMe();
  const canManage = !!me?.permissions.includes(`${RIGHTS[which]}.manage`);
  const query = { tenant_id: tenantId, api: which };
  const options = useQuery({
    queryKey: keys.apiOptions(which, tenantId),
    queryFn: () => call(api.GET("/api/v1/api-credentials/options", { params: { query } })),
  });
  const creds = useQuery({
    queryKey: keys.credentials(which, tenantId),
    queryFn: () => call(api.GET("/api/v1/api-credentials", { params: { query } })),
  });
  const setup = useQuery({
    queryKey: keys.b2cSetup(tenantId), enabled: which === "b2c",
    queryFn: () => call(api.GET("/api/v1/api-credentials/b2c", { params: { query: { tenant_id: tenantId } } })),
  });
  const [creating, setCreating] = useState<Env | null>(null);
  const [open, setOpen] = useState<Credential | null>(null);
  const [asking, setAsking] = useState(false);
  const [history, setHistory] = useState(false);
  const o = options.data;
  if (options.error) return <Alert>{options.error.message}</Alert>;
  if (!o) return <Spinner />;
  const running = (creds.data ?? []).filter((c) => c.status === "active" && !c.expired && !c.paused);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {(["sandbox", "live"] as const).map((env) => (
          <EnvCard key={env} which={which} env={env} o={o} setup={setup.data} tenantId={tenantId} canManage={canManage}
            count={running.filter((c) => c.environment === env).length} onCreate={() => setCreating(env)} />
        ))}
      </div>
      <Address which={which} o={o} />
      {which === "b2c" && setup.data && <OnSale setup={setup.data} canManage={canManage} />}
      <Card title={t("api.keys")} actions={
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setHistory(true)}><History className="size-4" />{t("api.history")}</Button>
          {canManage && running.length > 0 && <Button variant="danger" onClick={() => setAsking(true)}><OctagonX className="size-4" />{t("api.stopAll")}</Button>}
        </div>}>
        {creds.isPending && <Spinner />}
        {creds.error && <Alert>{creds.error.message}</Alert>}
        {creds.data && <KeyTable which={which} rows={creds.data} o={o} onOpen={setOpen} />}
      </Card>
      {creating && <CreateKey tenantId={tenantId} which={which} env={creating} options={o} onClose={() => setCreating(null)} />}
      {open && <KeyDetails cred={open} options={o} canManage={canManage} onClose={() => setOpen(null)} />}
      {asking && <StopAll which={which} tenantId={tenantId} count={running.length} onClose={() => setAsking(false)} />}
      {history && <KeyHistory which={which} tenantId={tenantId} onClose={() => setHistory(false)} />}
    </div>
  );
}

function EnvCard({ which, env, o, setup, tenantId, canManage, count, onCreate }: {
  which: Api; env: Env; o: Options; setup?: Schemas["B2cSetup"]; tenantId?: string; canManage: boolean; count: number; onCreate: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const live = env === "live";
  const switchOn = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/tenants/{tenant_id}/modules/{module_key}", { params: { path: { tenant_id: tenantId ?? "", module_key: MODULE[which] } }, body: { enabled: true } })),
    onSuccess: refresh,
  });
  const approve = useMutation({
    mutationFn: (approved: boolean) => call(api.PUT("/api/v1/tenants/{tenant_id}/live-api", { params: { path: { tenant_id: tenantId ?? "" } }, body: { approved, api: which } })),
    onSuccess: refresh,
  });
  // What still stands in the way, the first thing first.
  let need: ReactNode = null;
  let action: ReactNode = null;
  if (!o.module_enabled) {
    need = t(o.can_switch ? "api.need.off" : "api.need.offAsk");
    action = o.can_switch && <Button busy={switchOn.isPending} onClick={() => switchOn.mutate()}>{t("api.switchOn")}</Button>;
  } else if (!live && !o.sandbox_available) need = t("api.need.sandbox");
  else if (live && !o.live_approved) {
    need = t(o.can_approve ? "api.need.approve" : "api.need.approveAsk");
    action = o.can_approve && <Button busy={approve.isPending} onClick={() => approve.mutate(true)}>{t("network.approve")}</Button>;
  } else if (live && which === "b2b" && !o.wallet) need = t("api.need.wallet");
  else if (which === "b2c" && setup) {
    if (!setup.sells_retail) need = t("api.need.retail");
    else if (!setup.catalogues.some((c) => c.open)) need = t("api.need.catalogue");
    else if (live && !setup.payments_ready) need = t("api.need.payments");
    else if (live && setup.payments_mode === "test") need = t("api.need.paymentsTest");
    else if (live && !setup.allotted) need = t("api.need.stock");
  }
  const usable = o.module_enabled && (live ? o.live_approved : o.sandbox_available);
  const state: CardState = !usable ? "off" : need || !count ? "part" : "live";
  const Icon = live ? Rocket : FlaskConical;
  const error = switchOn.error ?? approve.error;
  return (
    <section data-tour={`api-${env}`} className={cx("flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white", stateCard(state))}>
      <div className="flex flex-1 items-start gap-3 p-4">
        <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl", live ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-sky-700", state === "off" && "sc-dim")}><Icon className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-slate-900">{t(`api.env.${env}`)}</h2>
            <StatePill state={state}>{t(!usable ? "api.state.off" : need ? "api.state.notReady" : count ? "api.state.inUse" : "api.state.ready")}</StatePill>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{t(`api.${which}.${env}`)}</p>
          {live && o.live_approved && o.can_approve && (
            <button type="button" className="mt-1 text-xs font-medium text-slate-500 underline-offset-2 hover:underline" disabled={approve.isPending} onClick={() => approve.mutate(false)}>{t("api.withdraw")}</button>
          )}
        </div>
        {canManage && usable && <Button onClick={onCreate}>{t("api.createKey")}</Button>}
      </div>
      {error && <div className="px-4 pb-3"><Alert>{error.message}</Alert></div>}
      {need && <NeedBar action={action}>{need}</NeedBar>}
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <button type="button" title={t("common.copy")} aria-label={t("common.copy")} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
      onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}>
      {done ? <Tick className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
    </button>
  );
}

function Address({ which, o }: { which: Api; o: Options }) {
  const t = useT();
  const [guide, setGuide] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm">
        <span className="text-slate-500">{t("api.address")}</span>
        <span className="flex min-w-0 flex-1 basis-60 items-center gap-1"><code className="min-w-0 break-all font-mono text-xs text-slate-800">{o.base_url}</code><CopyButton text={o.base_url} /></span>
        <Button variant="secondary" onClick={() => setGuide(true)}><BookOpen className="size-4" />{t("api.guide")}</Button>
      </div>
      {!o.secure && <Alert tone="info">{t("api.notSecure")}</Alert>}
      {guide && <Guide which={which} onClose={() => setGuide(false)} />}
    </>
  );
}

function Guide({ which, onClose }: { which: Api; onClose: () => void }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["api-credentials", "guide", which],
    queryFn: () => call(api.GET("/api/v1/api-credentials/guide", { params: { query: { api: which } } })),
  });
  const save = () => {
    if (!q.data) return;
    const url = URL.createObjectURL(new Blob([q.data.html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url; a.download = q.data.filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Modal wide="xl" title={t(`api.${which}.guide`)} onClose={onClose}>
      {q.isPending && <Spinner />}
      {q.error && <Alert>{q.error.message}</Alert>}
      {q.data && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">{t("api.guideText")}</p>
            <Button onClick={save}><Download className="size-4" />{t("api.download")}</Button>
          </div>
          <iframe title={t(`api.${which}.guide`)} sandbox="" srcDoc={q.data.html} className="h-[65vh] w-full rounded-xl border border-slate-200 bg-white" />
        </div>
      )}
    </Modal>
  );
}

function OnSale({ setup, canManage }: { setup: Schemas["B2cSetup"]; canManage: boolean }) {
  const t = useT();
  const refresh = useRefresh();
  const flip = useMutation({
    mutationFn: ({ id, open }: { id: string; open: boolean }) => call(api.PUT("/api/v1/api-credentials/b2c/catalogues/{catalogue_id}", { params: { path: { catalogue_id: id } }, body: { open } })),
    onSuccess: refresh,
  });
  return (
    <Card title={t("api.sale.title")} actions={<Badge tone={setup.allotted ? "green" : "amber"}>{t("api.sale.allotted", { count: setup.allotted.toLocaleString(getLanguage()) })}</Badge>}>
      <p className="mb-3 text-xs text-slate-500">{t("api.sale.text")}</p>
      {setup.catalogues.length === 0 && <p className="py-4 text-center text-sm text-slate-500">{t("api.sale.none")}</p>}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {setup.catalogues.map((c) => {
          const state: CardState = !c.open ? "off" : c.stock && c.plans ? "live" : "part";
          return (
            <li key={c.id} className={cx("flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-3", stateCard(state))}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">{c.name}</p>
                <p className="text-xs text-slate-500">{t("api.sale.line", { plans: c.plans, countries: c.countries })}</p>
                <p className={cx("text-xs", c.stock ? "text-slate-500" : "font-medium text-amber-800")}>{c.stock ? t("api.sale.stock", { count: c.stock.toLocaleString(getLanguage()) }) : t("api.sale.noStock")}</p>
              </div>
              <Switch label={t("api.sale.open", { name: c.name })} on={c.open} disabled={!canManage || flip.isPending} onChange={(open) => flip.mutate({ id: c.id, open })} />
            </li>
          );
        })}
      </ul>
      {flip.error && <div className="mt-3"><Alert>{flip.error.message}</Alert></div>}
    </Card>
  );
}

function KeyTable({ which, rows, o, onOpen }: { which: Api; rows: Credential[]; o: Options; onOpen: (c: Credential) => void }) {
  const t = useT();
  const n = (v: number) => v.toLocaleString(getLanguage());
  const b2b = which === "b2b";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr>{["roles.name", "api.environment", "users.status", "api.calls24", ...(b2b ? ["api.today"] : []), "api.expires"].map((k) => <th key={k} className="py-2 pr-4">{t(k)}</th>)}<th className="py-2" /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((c) => {
            const on = c.status === "active" && !c.expired && !c.paused;
            const limited = c.daily_orders != null || c.daily_spend != null;
            return (
              <tr key={c.id} className={cx(!on && "text-slate-400")}>
                <td className="py-2 pr-4">
                  <span className={cx("block font-medium", on && "text-slate-800")}>{c.name}</span>
                  <span className="block font-mono text-xs text-slate-500">{c.key_hint}</span>
                  {c.warnings.length > 0 && <span className="mt-0.5 block text-xs font-medium text-amber-800">{c.warnings.map((w) => t(`api.warn.${w}`)).join(" · ")}</span>}
                </td>
                <td className="py-2 pr-4"><Badge tone={c.environment === "live" ? "blue" : "slate"}>{t(`api.env.${c.environment}`)}</Badge></td>
                <td className="py-2 pr-4"><Badge tone={on ? "green" : c.paused ? "amber" : "red"}>{t(`api.statuses.${c.status === "revoked" ? "revoked" : c.expired ? "expired" : c.paused ? "paused" : "active"}`)}</Badge></td>
                <td className="whitespace-nowrap py-2 pr-4 tabular-nums">{n(c.calls_24h)}{c.errors_24h > 0 && <span className="ml-1 text-xs text-red-700">{t("api.errors", { count: n(c.errors_24h) })}</span>}</td>
                {b2b && <td className="whitespace-nowrap py-2 pr-4 text-xs tabular-nums">
                  {c.environment === "live" && (limited || c.orders_today > 0) ? (
                    <>
                      <span className="block">{c.daily_orders != null ? t("api.ordersOf", { used: n(c.orders_today), limit: n(c.daily_orders) }) : t("api.orders", { used: n(c.orders_today) })}</span>
                      <span className="block text-slate-500">{o.currency} {c.daily_spend != null ? t("api.of", { used: n(c.spent_today), limit: n(c.daily_spend) }) : n(c.spent_today)}</span>
                    </>
                  ) : "—"}
                </td>}
                <td className="whitespace-nowrap py-2 pr-4 text-xs">{c.expires_at ? new Date(c.expires_at).toLocaleDateString(getLanguage()) : t("api.never")}</td>
                <td className="py-2 text-right"><Button variant="secondary" onClick={() => onOpen(c)}>{t("audit.details")}</Button></td>
              </tr>
            );
          })}
          {rows.length === 0 && <EmptyRow cols={b2b ? 7 : 6}>{t("api.none")}</EmptyRow>}
        </tbody>
      </table>
    </div>
  );
}

function StopAll({ which, tenantId, count, onClose }: { which: Api; tenantId?: string; count: number; onClose: () => void }) {
  const t = useT();
  const refresh = useRefresh();
  const stop = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials/stop", { body: { tenant_id: tenantId, api: which } })),
    onSuccess: () => { refresh(); onClose(); },
  });
  return (
    <Modal title={t("api.stopTitle", { api: t(`api.${which}.name`) })} onClose={onClose}>
      <p className="text-sm text-slate-600">{t("api.stopText", { count })}</p>
      {stop.error && <div className="mt-3"><Alert>{stop.error.message}</Alert></div>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="danger" busy={stop.isPending} onClick={() => stop.mutate()}>{t("api.stopAll")}</Button>
      </div>
    </Modal>
  );
}

function KeyHistory({ which, tenantId, onClose }: { which: Api; tenantId?: string; onClose: () => void }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["api-credentials", "history", which, tenantId ?? "own"],
    queryFn: () => call(api.GET("/api/v1/api-credentials/history", { params: { query: { tenant_id: tenantId, api: which } } })),
  });
  return (
    <Modal wide title={t("api.history")} onClose={onClose}>
      {q.isPending && <Spinner />}
      {q.error && <Alert>{q.error.message}</Alert>}
      <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-auto text-sm">
        {q.data?.map((e, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
            <span><span className="font-medium text-slate-900">{e.key_name}</span> <span className="text-slate-600">{t(`api.did.${e.action}`)}</span></span>
            <span className="text-xs text-slate-500">{[e.by, e.ip, fmtDate(e.created_at)].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
        {q.data?.length === 0 && <li className="py-6 text-center text-slate-500">{t("api.none")}</li>}
      </ul>
    </Modal>
  );
}
