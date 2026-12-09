import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, CircleCheck, Play, PlugZap, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { type Adapter, type Operation, type Param, useAdapters } from "./integrations";

type ConsoleSupplier = Schemas["ConsoleSupplier"];
type ConsoleConnection = Schemas["ConsoleConnection"];
type CallDetail = Schemas["CallDetail"];
type Exchange = Schemas["ExchangeOut"];

const consoleKeys = {
  suppliers: ["supplier-api", "suppliers"] as const,
  calls: (connectionId: string) => ["supplier-api", "calls", connectionId] as const,
};

/**
 * Suppliers & Inventory > API console (/suppliers/api-console?connection=).
 * Pick a supplier connection, test it, run any of its operations and see each request and
 * response (secrets masked), the status and the time it took.
 */
export function ApiConsolePage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const suppliers = useQuery({ queryKey: consoleKeys.suppliers, queryFn: () => call(api.GET("/api/v1/supplier-api/suppliers")) });
  const catalog = useAdapters();
  const all = suppliers.data ?? [];
  const connectionId = params.get("connection") ?? all[0]?.connections[0]?.id ?? null;
  const found = useMemo(() => {
    for (const s of all) for (const c of s.connections) if (c.id === connectionId) return { s, c };
    return null;
  }, [all, connectionId]);

  return (
    <>
      <PageHeader title={t("supplierApi.title")} subtitle={t("supplierApi.subtitle")} />
      {(suppliers.error || catalog.error) && <Alert>{(suppliers.error ?? catalog.error)!.message}</Alert>}
      {suppliers.isPending || catalog.isPending ? (
        <Spinner />
      ) : all.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">{t("supplierApi.noConnections")}</p>
          <Link to="/suppliers" className="mt-3 inline-block text-sm font-medium text-brand-ink hover:underline">{t("supplierApi.toSuppliers")}</Link>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <ConnectionList suppliers={all} current={connectionId} onPick={(id) => setParams({ connection: id })} />
          <div className="min-w-0">
            {found ? (
              <Workbench key={found.c.id} supplier={found.s} connection={found.c} adapter={catalog.data?.adapters.find((a) => a.key === found.c.adapter)} />
            ) : (
              <Alert tone="info">{t("supplierApi.pick")}</Alert>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function ConnectionList({ suppliers, current, onPick }: { suppliers: ConsoleSupplier[]; current: string | null; onPick: (id: string) => void }) {
  const t = useT();
  return (
    <nav aria-label={t("supplierApi.connections")} className="space-y-4">
      {suppliers.map((s) => (
        <div key={s.id}>
          <p className="px-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{s.name}</p>
          <ul className="mt-1 space-y-1">
            {s.connections.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => onPick(c.id)} aria-current={c.id === current ? "true" : undefined}
                  className={cx("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition",
                    c.id === current ? "bg-white shadow-card ring-1 ring-slate-200" : "hover:bg-white/70")}>
                  <TestDot ok={c.last_test_ok} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800">{c.name}</span>
                    <span className="block truncate text-xs text-slate-500">{t(`suppliers.env.${c.environment}`)} · {c.adapter ?? t("supplierApi.noAdapter")}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function TestDot({ ok }: { ok: boolean | null | undefined }) {
  return <span aria-hidden className={cx("h-2 w-2 shrink-0 rounded-full", ok === true ? "bg-emerald-500" : ok === false ? "bg-red-500" : "bg-slate-300")} />;
}

function Workbench({ supplier, connection: c, adapter }: { supplier: ConsoleSupplier; connection: ConsoleConnection; adapter: Adapter | undefined }) {
  const t = useT();
  const qc = useQueryClient();
  const [result, setResult] = useState<CallDetail | null>(null);
  const ops = adapter?.operations.filter((o) => o.key !== "test_connection") ?? [];
  const [opKey, setOpKey] = useState(ops[0]?.key ?? "");
  const op = ops.find((o) => o.key === opKey);
  const done = (r: CallDetail) => {
    setResult(r);
    void qc.invalidateQueries({ queryKey: consoleKeys.suppliers });
    void qc.invalidateQueries({ queryKey: consoleKeys.calls(c.id) });
  };
  const test = useMutation({
    mutationFn: () => call(api.POST("/api/v1/supplier-api/connections/{connection_id}/test", { params: { path: { connection_id: c.id } } })),
    onSuccess: done,
  });
  const groups = useMemo(() => [...new Set(ops.map((o) => o.group))], [ops]);

  return (
    <div className="space-y-6">
      <Card title={`${supplier.name} · ${c.name}`}
        actions={<Link to={`/suppliers/${supplier.id}/setup?step=api`} className="text-sm font-medium text-brand-ink hover:underline">{t("supplierApi.editConnection")}</Link>}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={c.environment === "production" ? "green" : "amber"}>{t(`suppliers.env.${c.environment}`)}</Badge>
          <Badge>{adapter?.name ?? t("supplierApi.noAdapter")}</Badge>
          <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{c.base_url}</code>
          {!c.is_active && <Badge tone="red">{t("supplierApi.inactive")}</Badge>}
        </div>
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <Fact k={t("supplierApi.signIn")} v={t(`suppliers.auth.${c.auth_type}`)} />
          <Fact k={t("supplierApi.credentials")} v={c.username_set && (c.secret_set || c.private_key_set) ? (c.env_set.length > 0 || Object.keys(c.env_names).length > 0 ? t("supplierApi.fromEnv") : t("supplierApi.saved")) : t("supplierApi.missing")} bad={!(c.username_set && (c.secret_set || c.private_key_set)) && c.auth_type !== "none"} />
          <Fact k={t("supplierApi.lastTest")} v={c.last_test_at ? `${c.last_test_ok ? "✓" : "✕"} ${fmtDate(c.last_test_at)}` : "—"} />
        </dl>
        {Object.keys(c.settings).length > 0 && (
          <p className="mt-3 text-xs text-slate-500">
            {t("supplierApi.settings")}: {Object.entries(c.settings).map(([k, v]) => `${k} = ${String(v)}`).join(" · ")}
          </p>
        )}
        {Object.keys(c.env_names).length > 0 && (
          <p className="mt-3 text-xs text-slate-500">
            {t("supplierApi.fromEnvList")}{" "}
            {Object.values(c.env_names).map((n) => (
              <code key={n} className={cx("mr-2 rounded px-1.5 py-0.5", c.missing_env.includes(n) ? "bg-amber-100 text-amber-800" : "bg-emerald-50 text-emerald-800")}>{n}</code>
            ))}
          </p>
        )}
        {c.missing_env.length > 0 && (
          <div className="mt-3"><Alert>{t("supplierApi.missingEnv", { names: c.missing_env.join(", ") })}</Alert></div>
        )}
        {c.missing_settings.length > 0 && (
          <div className="mt-3"><Alert tone="info">{t("supplierApi.missingSettings", { names: c.missing_settings.join(", ") })}</Alert></div>
        )}
        {!adapter && <div className="mt-3"><Alert tone="info">{t("supplierApi.noAdapterHint")}</Alert></div>}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => test.mutate()} busy={test.isPending}><PlugZap className="h-4 w-4" /> {t("supplierApi.test")}</Button>
          <span className="text-xs text-slate-500">{adapter ? t("supplierApi.testHint") : t("supplierApi.testHintPlain")}</span>
        </div>
        {test.error && <div className="mt-3"><Alert>{test.error.message}</Alert></div>}
      </Card>

      {adapter && ops.length > 0 && (
        <Card title={t("supplierApi.operations")}>
          <div className="grid gap-4 md:grid-cols-[16rem_minmax(0,1fr)]">
            <div className="space-y-3">
              {groups.map((g) => (
                <div key={g}>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</p>
                  <ul className="mt-1 space-y-0.5">
                    {ops.filter((o) => o.group === g).map((o) => (
                      <li key={o.key}>
                        <button type="button" onClick={() => setOpKey(o.key)} aria-current={o.key === opKey ? "true" : undefined}
                          className={cx("flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm",
                            o.key === opKey ? "bg-brand/10 font-medium text-brand-ink" : "text-slate-700 hover:bg-slate-50")}>
                          <span className="min-w-0 flex-1 truncate">{o.label}</span>
                          {o.changes_service && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-label={t("supplierApi.changesService")} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            {op && <OperationForm key={op.key} connection={c} op={op} onDone={done} />}
          </div>
        </Card>
      )}

      {result && <ResultView r={result} />}
      <History connectionId={c.id} onOpen={setResult} />
    </div>
  );
}

function Fact({ k, v, bad }: { k: string; v: string; bad?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{k}</dt>
      <dd className={cx("mt-0.5 break-words", bad ? "text-red-700" : "text-slate-900")}>{v}</dd>
    </div>
  );
}

const initial = (p: Param): string | boolean => (p.type === "boolean" ? p.default === true : p.default === null || p.default === undefined ? "" : typeof p.default === "object" ? JSON.stringify(p.default) : String(p.default));

function OperationForm({ connection: c, op, onDone }: { connection: ConsoleConnection; op: Operation; onDone: (r: CallDetail) => void }) {
  const t = useT();
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(op.params.map((p) => [p.name, initial(p)])));
  const [confirming, setConfirming] = useState(false);
  const live = op.changes_service && c.environment === "production";
  const run = useMutation({
    mutationFn: (confirm: boolean) => {
      const params = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""));
      return call(api.POST("/api/v1/supplier-api/connections/{connection_id}/run", { params: { path: { connection_id: c.id } }, body: { operation: op.key, params, confirm } }));
    },
    onSuccess: (r) => { setConfirming(false); onDone(r); },
  });
  useEffect(() => {
    if (run.error instanceof ApiError && run.error.detail === "confirm_live_change") setConfirming(true);
  }, [run.error]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (live) setConfirming(true);
    else run.mutate(false);
  };

  return (
    <form onSubmit={submit} className="min-w-0 space-y-4">
      <div>
        <h3 className="font-semibold text-slate-900">{op.label}</h3>
        <p className="mt-0.5 text-sm text-slate-600">{op.description}</p>
        <code className="mt-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{op.method} {op.path}</code>
        {op.changes_service && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {live ? t("supplierApi.liveWarning") : t("supplierApi.testEnvNote")}</p>
        )}
      </div>
      {op.params.length === 0 && <p className="text-sm text-slate-500">{t("supplierApi.noInputs")}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {op.params.map((p) => (
          <ParamInput key={p.name} p={p} value={values[p.name] ?? ""} settings={c.settings} onChange={(v) => setValues((s) => ({ ...s, [p.name]: v }))} />
        ))}
      </div>
      {run.error && !(run.error instanceof ApiError && run.error.detail === "confirm_live_change") && <Alert>{run.error.message}</Alert>}
      <Button type="submit" variant={live ? "danger" : "primary"} busy={run.isPending && !confirming}><Play className="h-4 w-4" /> {t("supplierApi.run")}</Button>
      {confirming && (
        <Modal title={t("supplierApi.confirmTitle")} onClose={() => setConfirming(false)}>
          <p className="text-sm text-slate-700">{t("supplierApi.confirmBody", { operation: op.label, connection: c.name })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
            <Button type="button" variant="danger" busy={run.isPending} onClick={() => run.mutate(true)}>{t("supplierApi.confirmRun")}</Button>
          </div>
        </Modal>
      )}
    </form>
  );
}

export function ParamInput({ p, value, settings, onChange }: { p: Param; value: string | boolean; settings?: Record<string, unknown>; onChange: (v: string | boolean) => void }) {
  const t = useT();
  const fromSetting = p.setting && settings?.[p.setting] !== undefined ? String(settings[p.setting]) : null;
  const hint = [p.help, fromSetting !== null ? t("supplierApi.fromSetting", { value: fromSetting }) : null].filter(Boolean).join(" ");
  const label = p.required && fromSetting === null ? `${p.label} *` : p.label;
  if (p.type === "boolean") {
    return <div className="flex items-end pb-2"><Check label={p.label} hint={p.help ?? undefined} checked={value === true} onChange={onChange} /></div>;
  }
  if (p.type === "select") {
    const options = [...(p.required ? [] : [{ value: "", label: "—" }]), ...p.options.map((o) => ({ value: o, label: o }))];
    return <Select label={label} value={String(value)} onChange={(e) => onChange(e.target.value)} options={options} />;
  }
  if (p.type === "json" || p.type === "text") {
    return (
      <label className="block sm:col-span-2">
        <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
        <textarea rows={p.type === "json" ? 4 : 3} value={String(value)} placeholder={p.placeholder ?? undefined} onChange={(e) => onChange(e.target.value)}
          className={cx("block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15", p.type === "json" && "font-mono text-xs")} />
        {hint && <span className="mt-1.5 block text-xs text-slate-500">{hint}</span>}
      </label>
    );
  }
  return (
    <Field label={label} hint={hint || undefined} value={String(value)} placeholder={fromSetting ?? p.placeholder ?? undefined}
      type={p.type === "date" ? "date" : p.type === "integer" || p.type === "number" ? "number" : "text"}
      onChange={(e) => onChange(e.target.value)} />
  );
}

function ResultView({ r }: { r: CallDetail }) {
  const t = useT();
  return (
    <Card title={t("supplierApi.result")}
      actions={<span className="text-xs text-slate-500">{fmtDate(r.created_at)}</span>}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx("inline-flex items-center gap-1.5 text-sm font-semibold", r.ok ? "text-emerald-700" : "text-red-700")}>
          {r.ok ? <CircleCheck className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />} {r.ok ? t("supplierApi.ok") : t("supplierApi.failed")}
        </span>
        {r.http_status !== null && r.http_status !== undefined && r.http_status > 0 && <Badge tone={r.http_status < 300 ? "green" : r.http_status < 500 ? "amber" : "red"}>HTTP {r.http_status}</Badge>}
        <Badge>{r.duration_ms} ms</Badge>
        <Badge>{r.operation}</Badge>
      </div>
      {r.message && <p className="mt-2 text-sm text-slate-700">{r.message}</p>}
      {r.data !== null && r.data !== undefined && (
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("supplierApi.answer")}</p>
          <Json value={r.data} />
        </div>
      )}
      {r.exchanges.length > 0 && (
        <div className="mt-5 space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("supplierApi.exchanges", { count: r.exchanges.length })}</p>
          {r.exchanges.map((ex, i) => <ExchangeView key={i} ex={ex} />)}
        </div>
      )}
    </Card>
  );
}

function ExchangeView({ ex }: { ex: Exchange }) {
  const t = useT();
  const good = !ex.error && (ex.status === 0 || (ex.status !== null && ex.status < 300));
  return (
    <details className="rounded-xl border border-slate-200">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className={cx("h-2 w-2 rounded-full", good ? "bg-emerald-500" : "bg-red-500")} />
        <span className="font-medium text-slate-800">{ex.label}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-slate-500">{ex.method} {ex.url}</code>
        <span className="text-xs text-slate-500">{ex.status ? `${ex.status} · ` : ""}{ex.duration_ms} ms</span>
      </summary>
      <div className="grid gap-4 border-t border-slate-100 p-3 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-600">{t("supplierApi.request")}</p>
          <Json value={ex.request_headers} small />
          {ex.request_body !== null && ex.request_body !== undefined && <Json value={ex.request_body} />}
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-600">{t("supplierApi.response")}</p>
          {ex.error && <p className="mt-1 text-sm text-red-700">{ex.error}</p>}
          {Object.keys(ex.response_headers).length > 0 && <Json value={ex.response_headers} small />}
          {ex.response_body !== null && ex.response_body !== undefined && <Json value={ex.response_body} />}
        </div>
      </div>
    </details>
  );
}

function Json({ value, small }: { value: unknown; small?: boolean }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <pre className={cx("mt-1 max-h-96 overflow-auto rounded-lg bg-slate-950/[0.04] p-3 font-mono text-slate-800 ring-1 ring-slate-200", small ? "text-[0.7rem]" : "text-xs")}>{text}</pre>
  );
}

function History({ connectionId, onOpen }: { connectionId: string; onOpen: (r: CallDetail) => void }) {
  const t = useT();
  const q = useQuery({
    queryKey: consoleKeys.calls(connectionId),
    queryFn: () => call(api.GET("/api/v1/supplier-api/calls", { params: { query: { connection_id: connectionId, limit: 25 } } })),
  });
  const open = useMutation({
    mutationFn: (id: string) => call(api.GET("/api/v1/supplier-api/calls/{call_id}", { params: { path: { call_id: id } } })),
    onSuccess: onOpen,
  });
  return (
    <Card title={t("supplierApi.history")}>
      {q.isPending ? <Spinner /> : !q.data?.length ? (
        <p className="text-sm text-slate-500">{t("supplierApi.historyEmpty")}</p>
      ) : (
        <div className="-mx-6 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-6 py-2 font-medium">{t("supplierApi.when")}</th>
                <th className="px-2 py-2 font-medium">{t("supplierApi.operation")}</th>
                <th className="px-2 py-2 font-medium">{t("supplierApi.outcome")}</th>
                <th className="px-2 py-2 font-medium">{t("supplierApi.by")}</th>
                <th className="px-6 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.data.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-6 py-2 text-slate-600">{fmtDate(r.created_at)}</td>
                  <td className="px-2 py-2">
                    <span className="font-medium text-slate-800">{r.operation}</span>
                    {r.changes_service && <ShieldAlert className="ml-1 inline h-3.5 w-3.5 text-amber-600" aria-label={t("supplierApi.changesService")} />}
                  </td>
                  <td className="px-2 py-2">
                    <span className={r.ok ? "text-emerald-700" : "text-red-700"}>{r.ok ? "✓" : "✕"}</span>{" "}
                    <span className="text-slate-600">{r.http_status ? `HTTP ${r.http_status} · ` : ""}{r.duration_ms} ms</span>
                  </td>
                  <td className="px-2 py-2 text-slate-600">{r.source === "system" ? t("supplierApi.system") : r.actor_email ?? "—"}</td>
                  <td className="px-6 py-2 text-right">
                    <button type="button" className="text-xs font-medium text-brand-ink hover:underline" onClick={() => open.mutate(r.id)}>{t("supplierApi.view")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
