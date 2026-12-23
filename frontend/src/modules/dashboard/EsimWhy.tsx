import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CardSim, CircleAlert, CircleCheck, ExternalLink, PackagePlus, Search, Store, Upload } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Modal, Spinner, cx } from "@/ui";
import { useFmt } from "./widgets";

type Diagnosis = Schemas["EsimDiagnosisOut"];
type Step = Schemas["EsimDiagnosisStep"];

const sims = (supplier: string, extra: Record<string, string> = {}) =>
  `/inventory?${new URLSearchParams({ tab: "sims", supplier_id: supplier, ...extra }).toString()}`;

/**
 * "Why wasn't the eSIM issued?": the eSIM the plan needs, then the supplier's eSIMs checked one
 * rule at a time (the same rules the system uses to pick one), so the step that leaves none is
 * the reason. Each step links to the eSIMs it ruled out; the footer has the fixes and Issue now.
 */
export function EsimWhy({ alarmId, onClose }: { alarmId: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["esim-alarms", "why", alarmId],
    queryFn: () => call(api.GET("/api/v1/esim-alarms/{alarm_id}/diagnosis", { params: { path: { alarm_id: alarmId } } })),
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const issue = useMutation({
    mutationFn: () => call(api.POST("/api/v1/esim-alarms/{alarm_id}/issue", { params: { path: { alarm_id: alarmId } } })),
    onSuccess: (r) => {
      setMsg({ ok: r.ok, text: r.ok ? t("esimAlarm.issued", { iccid: r.alarm.iccid ?? "" }) : r.message });
      qc.invalidateQueries({ queryKey: ["esim-alarms"] });
    },
    onError: (e) => setMsg({ ok: false, text: e.message }),
  });
  const d = q.data;
  return (
    <Modal title={d ? t("esimWhy.title", { order: d.order_number }) : t("esimWhy.titleShort")} onClose={onClose} wide>
      {q.isPending && <Spinner />}
      {q.error && <Alert>{q.error.message}</Alert>}
      {d && (
        <div className="space-y-5" data-testid="esim-why">
          <Verdict d={d} />
          {d.customer_esims.length > 0 && <Held d={d} />}
          <Needs d={d} />
          {d.supplier_id && <Funnel d={d} />}
          {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
          <footer className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
            {d.supplier_id && (
              <>
                <Link to={sims(d.supplier_id)} onClick={onClose} className={GHOST}><Search className="size-3.5" />{t("esimWhy.openStock")}</Link>
                <Link to={`/inventory?${new URLSearchParams({ import: "1", supplier_id: d.supplier_id }).toString()}`} onClick={onClose} className={GHOST}>
                  <Upload className="size-3.5" />{t("esimWhy.load")}
                </Link>
                {!d.own_account && (
                  <Link to={`/network/${d.seller_id}?tab=stock`} onClick={onClose} className={GHOST}>
                    <PackagePlus className="size-3.5" />{t("esimWhy.give", { account: d.seller_name })}
                  </Link>
                )}
              </>
            )}
            {d.alarm.customer_id && (
              <Link to={`/customers/${d.alarm.customer_id}`} onClick={onClose} className={GHOST}><ExternalLink className="size-3.5" />{t("esimWhy.customer")}</Link>
            )}
            {d.alarm.status === "open" && (
              <button type="button" disabled={issue.isPending} onClick={() => { setMsg(null); issue.mutate(); }}
                className="btn-primary ml-auto inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60">
                {issue.isPending ? <Spinner className="size-4" /> : <CardSim className="size-4" />}{t("esimAlarm.issueNow")}
              </button>
            )}
          </footer>
        </div>
      )}
    </Modal>
  );
}

const GHOST = "inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900";

function typeName(t: ReturnType<typeof useT>, v: string | null | undefined) {
  return v ? t(`supply.types.${v}`) : "";
}

/** The eSIMs the customer already holds from other orders, and why this plan isn't on them: so an
 * eSIM shown on the customer's page isn't taken for this order's. */
function Held({ d }: { d: Diagnosis }) {
  const t = useT();
  return (
    <section data-testid="esim-why-held">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("esimWhy.held.title")}</h3>
      <p className="mt-1 text-xs text-slate-600">{t("esimWhy.held.note", { order: d.order_number })}</p>
      <ul className="mt-2 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
        {d.customer_esims.map((e) => (
          <li key={e.iccid} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 text-sm">
            <span className="font-mono text-xs text-slate-900">{e.iccid}</span>
            <span className="text-xs text-slate-600">{e.plan_name}{e.order_number ? ` · ${e.order_number}` : ""}{e.supplier_name ? ` · ${e.supplier_name}` : ""}</span>
            <span className="basis-full text-xs text-slate-500">
              {t(`esimWhy.held.why.${e.why}`, { supplier: e.supplier_name ?? "", plan: d.supplier_name ?? "", type: e.why === "type" ? typeName(t, d.supply_type) : "" })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The reason in one sentence, and what fixes it. */
function Verdict({ d }: { d: Diagnosis }) {
  const t = useT();
  const f = useFmt();
  const vars = {
    supplier: d.supplier_name ?? "", seller: d.seller_name, type: typeName(t, d.supply_type),
    count: d.issuable, others: f.num(d.other_suppliers_available),
  };
  const ok = !d.blocked_at && d.issuable > 0;
  const key = d.blocked_at ?? (ok ? "ok" : "unknown");
  return (
    <div className={cx("flex gap-3 rounded-2xl p-4 ring-1", ok ? "bg-emerald-50 ring-emerald-200" : "bg-red-50 ring-red-200")}>
      {ok ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" /> : <CircleAlert className="mt-0.5 size-5 shrink-0 text-red-600" />}
      <div className="min-w-0 text-sm">
        <p className={cx("font-semibold", ok ? "text-emerald-900" : "text-red-900")}>{t(`esimWhy.reason.${key}`, vars)}</p>
        <p className={cx("mt-1", ok ? "text-emerald-800" : "text-red-800/90")}>{t(`esimWhy.fix.${key}`, vars)}</p>
        {!ok && d.other_suppliers_available > 0 && d.blocked_at !== null && (
          <p className="mt-2 text-xs text-slate-600">{t("esimWhy.otherSuppliers", vars)}</p>
        )}
        {d.alarm.last_result && d.alarm.attempts > 0 && <p className="mt-2 text-xs text-slate-500">{t("esimWhy.lastTry", { result: d.alarm.last_result, attempts: d.alarm.attempts })}</p>}
      </div>
    </div>
  );
}

/** What eSIM the plan needs, and whose stock it may come from (in that order). */
function Needs({ d }: { d: Diagnosis }) {
  const t = useT();
  const chips = [
    { label: t("esimWhy.need.supplier"), value: d.supplier_name ?? t("esimWhy.none") },
    ...(d.supply_type ? [{ label: t("esimWhy.need.type"), value: typeName(t, d.supply_type) }] : []),
    { label: t("esimWhy.need.kind"), value: d.service === "full" ? t("esimWhy.need.full") : t("esimWhy.need.data") },
    { label: t("esimWhy.need.plan"), value: d.plan_name },
  ];
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("esimWhy.needs")}</h3>
      <dl className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <div key={c.label} className="min-w-0 max-w-full rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200/70">
            <dt className="text-[11px] text-slate-500">{c.label}</dt>
            <dd className="text-sm font-semibold text-slate-900">{c.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 flex flex-wrap items-center gap-1 text-xs text-slate-500">
        <Store className="size-3.5 text-slate-400" />{t("esimWhy.order")}
        {[...d.chain, t("esimWhy.freeStock")].map((n, i) => (
          <span key={`${n}-${i}`} className="inline-flex items-center gap-1">
            {i > 0 && <ArrowRight className="size-3 text-slate-300" />}
            <span className={cx("rounded-md px-1.5 py-0.5", i === 0 ? "bg-slate-900 font-medium text-white" : "bg-slate-100 text-slate-700")}>{n}</span>
          </span>
        ))}
      </p>
    </section>
  );
}

/** The supplier's eSIMs, checked one rule at a time. */
function Funnel({ d }: { d: Diagnosis }) {
  const t = useT();
  const f = useFmt();
  const steps = d.steps.filter((s) => s.key !== "type" || d.supply_type);
  const top = Math.max(1, steps[0]?.kept ?? 1);
  const blocked = d.blocked_at;
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{t("esimWhy.check", { supplier: d.supplier_name ?? "" })}</h3>
      <ol className="space-y-1.5">
        {steps.map((s, i) => {
          const isBlock = s.key === blocked;
          const zero = s.kept === 0;
          return (
            <li key={s.key} className={cx("rounded-xl px-3 py-2 ring-1", isBlock ? "bg-red-50 ring-red-200" : zero ? "bg-slate-50 ring-slate-200/60 opacity-70" : "bg-white ring-slate-200")}>
              <div className="flex items-center gap-3">
                <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                  isBlock ? "bg-red-600 text-white" : zero ? "bg-slate-200 text-slate-500" : "bg-emerald-100 text-emerald-700")}>{i + 1}</span>
                <span className="min-w-0 flex-1 text-sm text-slate-800">{t(`esimWhy.step.${s.key}`, {
                  supplier: d.supplier_name ?? "", seller: d.seller_name, type: typeName(t, d.supply_type),
                })}</span>
                <span className="hidden w-28 sm:block" aria-hidden>
                  <span className="block h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <span className={cx("block h-full rounded-full", isBlock ? "bg-red-400" : "bg-emerald-400")} style={{ width: `${(s.kept / top) * 100}%` }} />
                  </span>
                </span>
                <span className={cx("w-16 text-right font-mono text-base font-semibold tabular-nums", isBlock ? "text-red-700" : "text-slate-900")}>{f.num(s.kept)}</span>
              </div>
              {s.lost > 0 && <Lost s={s} d={d} />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Lost({ s, d }: { s: Step; d: Diagnosis }) {
  const t = useT();
  const f = useFmt();
  const sid = d.supplier_id!;
  const link = (extra: Record<string, string>) => sims(sid, extra);
  return (
    <ul className="ml-9 mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
      {s.details.map((x) => {
        let text = "";
        let to = link({});
        if (s.key === "free") {
          text = x.key === "taken" ? t("esimWhy.lost.taken", { count: f.num(x.count) })
            : t("esimWhy.lost.status", { count: f.num(x.count), status: t(`inventory.status.${x.key}`) });
          to = x.key === "taken" ? link({}) : link({ status: x.key });
        } else if (s.key === "owner") {
          text = t("esimWhy.lost.account", { count: f.num(x.count), account: x.account_name ?? "" });
          to = link({ partner_id: x.account_id ?? "", status: "available" });
        } else if (s.key === "type") {
          text = t("esimWhy.lost.type", { count: f.num(x.count), type: typeName(t, x.key) });
          to = link({ supply_type: x.key, status: "available" });
        } else if (s.key === "kind") {
          text = t("esimWhy.lost.kind", { count: f.num(x.count) });
          to = link({ service_type: x.key, status: "available" });
        } else if (s.key === "expiry") {
          text = t("esimWhy.lost.expired", { count: f.num(x.count) });
          to = link({ status: "available", expiring: "1" });
        } else {
          text = t("esimWhy.lost.noCode", { count: f.num(x.count) });
          to = link({ status: "available" });
        }
        return (
          <li key={`${x.key}-${x.account_id ?? ""}`}>
            <span className="text-red-600">−</span> <Link to={to} className="underline decoration-slate-300 underline-offset-2 hover:text-slate-800">{text}</Link>
          </li>
        );
      })}
    </ul>
  );
}
