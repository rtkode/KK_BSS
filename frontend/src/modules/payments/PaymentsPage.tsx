import { useMutation } from "@tanstack/react-query";
import { ArrowRight, CircleAlert, CircleCheck, Copy, CreditCard, KeyRound, Plug, Power, ShieldCheck, Trash2, Webhook } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Spinner, cx, fmtDate } from "@/ui";
import { NeedBar, StatePill, byState, legendOf, stateCard, StateLegend, type CardState } from "@/app/CardState";
import { PartnerLogo } from "@/modules/network/partners";
import { ProviderMark } from "./GatewaysPage";
import { money, useAccountPayments, useAccountSaved, usePayAccounts, type AccountGateway, type AccountPayments, type Order, type PayAccount } from "./payments";

/** Partners > Payments: every account's payment gateway, and what its shop has been paid. */
export function PaymentsPage() {
  const t = useT();
  const q = usePayAccounts();
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<CardState | null>(null);
  const rows = q.data ?? [];
  const shown = useMemo(() => byState(rows.filter((a) => (!search || a.name.toLowerCase().includes(search.toLowerCase())) && (!pick || payState(a) === pick)), payState, (a) => a.own), [rows, search, pick]);
  return (
    <div>
      <PageHeader refresh title={t("payments.acc.title")} subtitle={t("payments.acc.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{t("payments.acc.noAccounts")}</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.dash.search")}
              className="w-64 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
            <StateLegend value={pick} onPick={setPick} items={legendOf(rows, payState, { live: t("payments.acc.st.live"), part: t("payments.acc.st.part"), off: t("payments.acc.st.off") })} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((a) => <AccountCard key={a.id} a={a} />)}
          </div>
        </div>
      )}
    </div>
  );
}

/** Live gateway = live, test-mode gateway = half way, no active gateway = off. */
function payState(a: PayAccount): CardState {
  return !a.active_gateway ? "off" : a.mode === "live" ? "live" : "part";
}

function AccountCard({ a }: { a: PayAccount }) {
  const t = useT();
  const st = payState(a);
  return (
    <Link to={`/payments/${a.id}`} data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
      <div className="flex items-center gap-3 p-3.5">
        <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</h3>
          <p className="truncate text-xs text-slate-500">
            {a.active_gateway ? `${a.active_gateway} · ${t(`payments.mode.${a.mode}`)}` : a.gateways ? t("payments.acc.notOn", { count: a.gateways }) : t("payments.acc.noGatewayShort")}
          </p>
        </div>
        <StatePill state={st}>{st === "live" ? t("payments.acc.takingPayments") : st === "part" ? t("payments.mode.test") : t("payments.acc.off")}</StatePill>
      </div>
      {st === "off" ? (
        <NeedBar className="mt-auto" action={<>{t("payments.acc.setUpGateway")}<ArrowRight className="size-3.5" /></>}>
          {a.gateways ? t("payments.acc.needActivate") : t("payments.acc.noGateway")}
        </NeedBar>
      ) : (
        <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2 text-xs">
          <span className="truncate text-slate-500">{t("payments.acc.paidOrders", { count: a.paid_orders })}</span>
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-brand">{t("payments.acc.open")}<ArrowRight className="size-3.5" /></span>
        </div>
      )}
    </Link>
  );
}

/** /payments/:tenantId */
export function AccountPaymentsPage() {
  const t = useT();
  const { tenantId = "" } = useParams();
  const q = useAccountPayments(tenantId);
  return (
    <div>
      <PageHeader refresh title={q.data ? q.data.account.name : t("payments.acc.title")} subtitle={t("payments.acc.oneSubtitle")}
        actions={<Link to="/payments" className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("payments.acc.backToList")}</Link>} />
      <PaymentSettings tenantId={tenantId} />
    </div>
  );
}

/** An account's payment gateways and their set-up; also the Payments tab on a partner. */
export function PaymentSettings({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useAccountPayments(tenantId);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  return (
    <div className="space-y-5">
      {!d.account.module_on && <Alert tone="info">{t("payments.acc.moduleOff")}</Alert>}
      {d.account.currency == null && <Alert tone="info">{t("payments.acc.noCurrency")}</Alert>}
      {d.gateways.length === 0 && (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <CreditCard className="mx-auto size-8 text-slate-400" />
          <p className="mt-2 font-medium text-slate-800">{t("payments.acc.emptyTitle")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{d.can_set_up_gateways ? t("payments.acc.emptyAdmin") : t("payments.acc.emptyPartner")}</p>
        </div>
      )}
      {d.gateways.map((g) => <GatewaySetup key={g.id} tenantId={tenantId} g={g} d={d} />)}
      {d.can_set_up_gateways && <AssignGateway tenantId={tenantId} d={d} />}
      <OrdersCard orders={d.orders} />
    </div>
  );
}

function AssignGateway({ tenantId, d }: { tenantId: string; d: AccountPayments }) {
  const t = useT();
  const saved = useAccountSaved(tenantId);
  const [pick, setPick] = useState("");
  const assign = useMutation({
    mutationFn: (gateway_id: string) => call(api.POST("/api/v1/payments/accounts/{tenant_id}/gateways", { params: { path: { tenant_id: tenantId } }, body: { gateway_id } })),
    onSuccess: (x) => { saved(x); setPick(""); },
  });
  if (d.can_assign.length === 0) {
    return d.gateways.length === 0 ? (
      <p className="text-center text-sm text-slate-500">{t("payments.acc.noneOffered")} <Link to="/master-data/payment-gateways" className="font-medium text-brand hover:underline">{t("payments.acc.toMaster")}</Link></p>
    ) : null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200/80">
      <Plug className="size-4 text-slate-400" />
      <span className="text-sm font-medium text-slate-700">{t("payments.acc.assign")}</span>
      <select value={pick} onChange={(e) => setPick(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
        <option value="">{t("payments.acc.pickGateway")}</option>
        {d.can_assign.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.provider_name})</option>)}
      </select>
      <Button disabled={!pick} busy={assign.isPending} onClick={() => assign.mutate(pick)}>{t("payments.acc.assignButton")}</Button>
      {assign.error && <div className="w-full"><Alert>{assign.error.message}</Alert></div>}
    </div>
  );
}

// ---------------------------------------------------------------- one gateway, step by step

type StepState = "done" | "current" | "todo" | "optional";

function Step({ n, title, hint, state, children, aside }: { n: number; title: string; hint: string; state: StepState; children: ReactNode; aside?: ReactNode }) {
  return (
    <li className="relative flex gap-4 pb-6 last:pb-0">
      <span className="absolute left-[15px] top-9 h-[calc(100%-2.5rem)] w-px bg-slate-200 group-last:hidden" aria-hidden="true" />
      <span className={cx("z-[1] flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
        state === "done" ? "bg-emerald-100 text-emerald-700" : state === "current" ? "btn-primary text-white" : "bg-slate-100 text-slate-500")}>
        {state === "done" ? <CircleCheck className="size-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="font-semibold text-slate-900">{title}</h4>
          {aside}
        </div>
        <p className="mb-3 text-sm text-slate-500">{hint}</p>
        {children}
      </div>
    </li>
  );
}

function GatewaySetup({ tenantId, g, d }: { tenantId: string; g: AccountGateway; d: AccountPayments }) {
  const t = useT();
  const saved = useAccountSaved(tenantId);
  const can = d.can_manage;
  const path = { tenant_id: tenantId, tg_id: g.id };
  const [result, setResult] = useState<{ ok: boolean; message: string; step: "verify" | "webhook" } | null>(null);
  const verify = useMutation({
    mutationFn: () => call(api.POST("/api/v1/payments/accounts/{tenant_id}/gateways/{tg_id}/verify", { params: { path } })),
    onSuccess: (r) => { setResult({ ok: r.ok, message: r.message, step: "verify" }); saved(); },
  });
  const webhook = useMutation({
    mutationFn: () => call(api.POST("/api/v1/payments/accounts/{tenant_id}/gateways/{tg_id}/webhook", { params: { path } })),
    onSuccess: (r) => { setResult({ ok: r.ok, message: r.message, step: "webhook" }); saved(); },
  });
  const status = useMutation({
    mutationFn: (active: boolean) => call(api.POST("/api/v1/payments/accounts/{tenant_id}/gateways/{tg_id}/status", { params: { path }, body: { active } })),
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/payments/accounts/{tenant_id}/gateways/{tg_id}", { params: { path } })),
    onSuccess: saved,
  });
  const keysSet = g.fields.filter((f) => f.required).every((f) => f.is_set);
  const verified = !!g.verified_at && g.status !== "setup";
  const active = g.status === "active";
  const name = g.gateway.provider_name;

  return (
    <Card className="overflow-hidden">
      <div className="-mx-6 -mt-6 mb-6 flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50/60 px-6 py-4">
        <ProviderMark provider={g.gateway.provider} />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-slate-900">{g.gateway.name}</h3>
          <p className="text-xs text-slate-500">{g.gateway.description || g.gateway.provider_name}</p>
        </div>
        <Badge tone={g.mode === "live" ? "green" : "blue"}>{t(`payments.mode.${g.mode}`)}</Badge>
        <Badge tone={active ? "green" : verified ? "blue" : "amber"}>{t(`payments.acc.status.${g.status}`)}</Badge>
      </div>

      <ol className="group">
        <Step n={1} title={t("payments.acc.step.keys")} hint={t("payments.acc.step.keysHint", { provider: name })}
          state={keysSet ? "done" : "current"}>
          <KeysForm tenantId={tenantId} g={g} canManage={can} />
        </Step>

        <Step n={2} title={t("payments.acc.step.verify")} hint={t("payments.acc.step.verifyHint", { provider: name })}
          state={verified ? "done" : keysSet ? "current" : "todo"}
          aside={can && keysSet && <Button variant={verified ? "secondary" : "primary"} busy={verify.isPending} onClick={() => verify.mutate()}><ShieldCheck className="size-4" />{verified ? t("payments.acc.verifyAgain") : t("payments.acc.verify", { provider: name })}</Button>}>
          {g.account_id ? (
            <dl className="grid gap-x-6 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2">
              <Fact label={t("payments.acc.accountName")} value={g.account_name ?? "—"} />
              <Fact label={t("payments.acc.accountId")} value={<code className="text-xs">{g.account_id}</code>} />
              <Fact label={t("payments.acc.country")} value={g.account_country ?? "—"} />
              <Fact label={t("payments.acc.currency")} value={g.default_currency ?? "—"} />
              <Fact label={t("payments.acc.canCharge")} value={g.charges_enabled ? <span className="text-emerald-700">{t("payments.yes")}</span> : <span className="text-amber-700">{t("payments.acc.notYet")}</span>} />
              <Fact label={t("payments.acc.checked")} value={fmtDate(g.last_check_at)} />
            </dl>
          ) : !keysSet ? <p className="text-sm text-slate-400">{t("payments.acc.keysFirst")}</p> : null}
          {g.last_check_ok === false && g.last_check_message && !(result?.step === "verify") && <div className="mt-3"><Alert>{g.last_check_message}</Alert></div>}
          {result?.step === "verify" && <div className="mt-3"><Alert tone={result.ok ? "success" : "error"}>{result.message}</Alert></div>}
          {verify.error && <div className="mt-3"><Alert>{verify.error.message}</Alert></div>}
        </Step>

        <Step n={3} title={t("payments.acc.step.webhook")} hint={g.webhook === "auto" ? t("payments.acc.step.webhookHint", { provider: name }) : t("payments.acc.step.webhookManual", { provider: name })}
          state={g.webhook_connected ? "done" : verified ? "current" : "todo"}
          aside={can && g.webhook === "auto" && keysSet && <Button variant={g.webhook_connected ? "secondary" : "primary"} busy={webhook.isPending} onClick={() => webhook.mutate()}><Webhook className="size-4" />{g.webhook_connected ? t("payments.acc.webhookAgain") : t("payments.acc.webhookCreate", { provider: name })}</Button>}>
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
            <span className="text-slate-500">{t("payments.acc.webhookUrl")}</span>
            <code className="min-w-0 flex-1 break-all text-xs text-slate-800">{g.webhook_url}</code>
            <CopyButton text={g.webhook_url} />
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {g.webhook_connected ? <span className="inline-flex items-center gap-1 text-emerald-700"><CircleCheck className="size-3.5" />{t("payments.acc.webhookOn")}</span> : t("payments.acc.webhookOptional")}
          </p>
          {result?.step === "webhook" && <div className="mt-3"><Alert tone={result.ok ? "success" : "error"}>{result.message}</Alert></div>}
          {webhook.error && <div className="mt-3"><Alert>{webhook.error.message}</Alert></div>}
        </Step>

        <Step n={4} title={t("payments.acc.step.activate")} hint={t("payments.acc.step.activateHint")}
          state={active ? "done" : verified ? "current" : "todo"}
          aside={can && (active
            ? <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate(false)}><Power className="size-4" />{t("payments.acc.switchOff")}</Button>
            : <Button busy={status.isPending} disabled={g.problems.length > 0} onClick={() => status.mutate(true)}><Power className="size-4" />{t("payments.acc.activate")}</Button>)}>
          {active ? (
            <Alert tone="success">{g.mode === "live" ? t("payments.acc.liveOn") : t("payments.acc.testOn")}</Alert>
          ) : g.problems.length > 0 ? (
            <ul className="space-y-1">{g.problems.map((p) => <li key={p} className="flex gap-2 text-sm text-slate-600"><CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />{p}</li>)}</ul>
          ) : <p className="text-sm text-slate-600">{t("payments.acc.ready")}</p>}
          {!g.currency_ok && <div className="mt-3"><Alert tone="info">{t("payments.acc.currencyNo", { currency: d.account.currency ?? "", list: g.gateway.currencies.join(", ") })}</Alert></div>}
          {status.error && <div className="mt-3"><Alert>{status.error.message}</Alert></div>}
        </Step>
      </ol>

      {d.can_set_up_gateways && !active && (
        <div className="mt-5 flex justify-end border-t border-slate-100 pt-3">
          <button type="button" onClick={() => remove.mutate()} disabled={remove.isPending} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600">
            <Trash2 className="size-3.5" />{t("payments.acc.unassign")}
          </button>
          {remove.error && <Alert>{remove.error.message}</Alert>}
        </div>
      )}
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-0.5 sm:block">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-slate-900">{value}</dd>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-white">
      <Copy className="size-3.5" />{done ? t("payments.copied") : t("payments.copy")}
    </button>
  );
}

function KeysForm({ tenantId, g, canManage }: { tenantId: string; g: AccountGateway; canManage: boolean }) {
  const t = useT();
  const saved = useAccountSaved(tenantId);
  const modes = [g.gateway.allow_test && "test", g.gateway.allow_live && "live"].filter(Boolean) as ("test" | "live")[];
  const [mode, setMode] = useState<"test" | "live">(g.mode === "live" ? "live" : "test");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(g.fields.filter((f) => !f.secret).map((f) => [f.key, f.value ?? ""])));
  const [manualHook, setManualHook] = useState(false);
  const [okMsg, setOkMsg] = useState(false);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, string | null> = {};
      for (const f of g.fields) {
        const v = (values[f.key] ?? "").trim();
        if (f.secret) { if (v) body[f.key] = v; } else body[f.key] = v;
      }
      return call(api.PUT("/api/v1/payments/accounts/{tenant_id}/gateways/{tg_id}/credentials", { params: { path: { tenant_id: tenantId, tg_id: g.id } }, body: { mode, values: body } }));
    },
    onSuccess: () => {
      setValues((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !g.fields.find((f) => f.key === k)?.secret)));
      setOkMsg(true);
      saved();
    },
  });
  const prefixFor = (key: string) => {
    const f = g.fields.find((x) => x.key === key);
    if (!f) return [];
    return mode === g.mode ? f.prefixes : f.prefixes.map((p) => p.replace(g.mode === "test" ? "_test_" : "_live_", mode === "test" ? "_test_" : "_live_"));
  };
  const shown = g.fields.filter((f) => !f.automatic || manualHook || (f.is_set && g.webhook === "manual"));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setOkMsg(false); save.mutate(); }}>
      <div>
        <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("payments.acc.mode")}</span>
        <div className="inline-flex rounded-xl bg-slate-100 p-1">
          {(["test", "live"] as const).map((m) => (
            <button key={m} type="button" disabled={!canManage || !modes.includes(m)} onClick={() => setMode(m)}
              className={cx("rounded-lg px-4 py-1.5 text-sm font-medium transition", mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800", !modes.includes(m) && "cursor-not-allowed opacity-40")}>
              {t(`payments.mode.${m}`)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-slate-500">{mode === "test" ? t("payments.acc.testHint") : t("payments.acc.liveHint")}</p>
        {mode !== g.mode && g.fields.some((f) => f.is_set) && <p className="mt-1 text-xs text-amber-700">{t("payments.acc.modeChange")}</p>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {shown.map((f) => {
          const pre = prefixFor(f.key);
          const savedHint = f.is_set && mode === g.mode ? (f.hint ? t("payments.acc.savedEnding", { hint: f.hint }) : t("payments.acc.saved")) : null;
          return (
            <label key={f.key} className="block">
              <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-slate-700">
                {f.secret && <KeyRound className="size-3.5 text-slate-400" />}{f.label}
                {!f.required && <span className="text-xs font-normal text-slate-400">({t("payments.gw.optional").toLowerCase()})</span>}
                {savedHint && <span className="ml-auto inline-flex items-center gap-1 text-xs font-normal text-emerald-700"><CircleCheck className="size-3.5" />{savedHint}</span>}
              </span>
              <input type={f.secret ? "password" : "text"} autoComplete="off" spellCheck={false} disabled={!canManage}
                value={values[f.key] ?? ""} onChange={(e) => setValues((x) => ({ ...x, [f.key]: e.target.value }))}
                placeholder={savedHint ? t("payments.acc.keepSaved") : pre.length ? `${pre.join(" or ")}…` : ""}
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm outline-none transition placeholder:font-sans placeholder:text-slate-400 focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:bg-slate-50" />
              {f.where && <span className="mt-1 block text-xs text-slate-500">{f.where}</span>}
            </label>
          );
        })}
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" busy={save.isPending}>{t("payments.acc.saveKeys")}</Button>
          {g.webhook === "auto" && !manualHook && <button type="button" onClick={() => setManualHook(true)} className="text-xs text-slate-500 hover:text-slate-800 hover:underline">{t("payments.acc.ownWebhook")}</button>}
          {okMsg && !save.isPending && <span className="text-sm text-emerald-700">{t("payments.acc.keysSaved")}</span>}
        </div>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}
    </form>
  );
}

function OrdersCard({ orders }: { orders: Order[] }) {
  const t = useT();
  const tone = (s: string) => (s === "paid" ? "green" : s === "pending" ? "amber" : s === "refunded" ? "blue" : "slate");
  return (
    <Card title={t("payments.orders.title")}>
      {orders.length === 0 ? <p className="text-sm text-slate-500">{t("payments.orders.none")}</p> : (
        <div className="-mx-6 -my-2 overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-6 py-2 font-medium">{t("payments.orders.order")}</th>
                <th className="px-3 py-2 font-medium">{t("payments.orders.customer")}</th>
                <th className="px-3 py-2 font-medium">{t("payments.orders.plan")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("payments.orders.total")}</th>
                <th className="px-3 py-2 font-medium">{t("payments.orders.status")}</th>
                <th className="px-6 py-2 font-medium">{t("payments.orders.date")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-6 py-2.5 font-mono text-xs text-slate-800">{o.number}{o.mode === "test" && <span className="ml-1.5 rounded bg-blue-50 px-1 py-0.5 font-sans text-[10px] font-medium text-blue-700">{t("payments.mode.test")}</span>}{o.paid_with && o.paid_with !== "card" && <span className="ml-1.5 rounded bg-amber-50 px-1 py-0.5 font-sans text-[10px] font-medium text-amber-800">{t(o.paid_with === "wallet" ? "api.paidWallet" : o.paid_with === "partner" ? "api.paidPartner" : o.paid_with === "split" ? "tokens.paidSplit" : "tokens.paidWith")}</span>}</td>
                  <td className="px-3 py-2.5 text-slate-700">{o.email}</td>
                  <td className="px-3 py-2.5 text-slate-700">{o.plan_name}{o.validity_days ? <span className="text-slate-400"> · {t("payments.orders.days", { count: o.validity_days })}</span> : null}{o.promo_code && <span className="ml-1 text-xs text-emerald-700">{o.promo_code}</span>}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-900">{money(o.total, o.currency)}</td>
                  <td className="px-3 py-2.5"><Badge tone={tone(o.status)}>{t(`payments.orders.st.${o.status}`)}</Badge>{o.status === "paid" && o.fulfilment === "waiting" && <span className="ml-1.5 text-xs text-slate-500">{t("payments.orders.esimNext")}</span>}</td>
                  <td className="px-6 py-2.5 text-xs text-slate-500">{fmtDate(o.paid_at ?? o.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
