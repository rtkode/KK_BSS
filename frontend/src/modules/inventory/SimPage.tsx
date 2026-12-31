import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, EyeOff, History, KeyRound, Pencil, Repeat, ShieldCheck, UserRound } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx, fmtDate } from "@/ui";
import { PlanCard, PlanCards, planCount } from "@/modules/customers/PlanCard";
import { fmtDay } from "@/modules/suppliers/rates";
import { PromoMark } from "@/modules/promo-esims/promoEsims";
import { EditSimDialog, StatusDialog } from "./SimDialogs";
import { FormChip, Iccid, SimStatusBadge, fmtMoney, invKeys, useInventoryRights, useServiceName, useSim, type SimDetail } from "./inventory";

/** One SIM: its numbers, codes (shown on request), who has it, and everything that happened to it. */
export function SimPage() {
  const t = useT();
  const { simId } = useParams();
  const sim = useSim(simId);
  const rights = useInventoryRights();
  const serviceName = useServiceName();
  const [dialog, setDialog] = useState<"edit" | "status" | null>(null);

  if (sim.isPending) return <Spinner />;
  if (sim.error) return <Alert>{sim.error.message}</Alert>;
  const s = sim.data;

  return (
    <>
      <PageHeader refresh back={{ to: "/inventory?tab=sims" }}
        title={s.iccid.replace(/(\d{4})(?=\d)/g, "$1 ")}
        subtitleIsData subtitle={`${s.supplier_name} · ${t(`inventory.form.${s.form_factor}`)} · ${serviceName(s.service_type)} · ${t(`supply.types.${s.supply_type ?? "travel"}`)}`}
        actions={rights.manage && s.status !== "terminated" && (
          <>
            <Button variant="secondary" onClick={() => setDialog("edit")}><Pencil className="h-4 w-4" /> {t("inventory.detail.edit")}</Button>
            <Button onClick={() => setDialog("status")}><Repeat className="h-4 w-4" /> {t("inventory.detail.changeStatus")}</Button>
          </>
        )}
      />

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card>
            <div className="flex flex-wrap items-center gap-3">
              <SimStatusBadge status={s.status} />
              <FormChip form={s.form_factor} />
              {s.promo && <span className="inline-flex items-center gap-1.5 text-xs text-slate-700"><PromoMark promo={s.promo} />{t("promoEsims.onSim", { brand: s.promo.brand_name, number: s.promo.number })} · {t(`promoEsims.state.${s.promo.state}`)}</span>}
              {s.status_changed_at && <span className="text-xs text-slate-500">{t("inventory.detail.since", { date: fmtDate(s.status_changed_at) })}</span>}
            </div>
            <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <Fact label="ICCID"><Iccid value={s.iccid} /></Fact>
              <Fact label="MSISDN" mono>{[s.msisdn, s.msisdn2, s.msisdn3].filter(Boolean).join(", ") || "—"}</Fact>
              <Fact label="IMSI" mono>{[s.imsi, s.imsi2, s.imsi3].filter(Boolean).join(", ") || "—"}</Fact>
              <Fact label={t("inventory.sims.subscription")} mono>{s.subscription_id ?? "—"}</Fact>
              {s.form_factor === "esim" && <Fact label="SM-DP+" mono>{s.smdp_address ?? "—"}</Fact>}
              {s.form_factor === "esim" && <Fact label="EID" mono>{s.eid ?? "—"}</Fact>}
            </dl>
          </Card>

          {s.iccids.length > 0 && (
            <Card title={t("inventory.detail.iccids", { count: s.iccids.length })}>
              <p className="-mt-1 mb-3 text-sm text-slate-600">{t("inventory.detail.iccidsHint")}</p>
              <div className="-mx-2 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-2 py-1.5">#</th><th className="px-2 py-1.5">{t("inventory.sims.supplier")}</th><th className="px-2 py-1.5">ICCID</th><th className="px-2 py-1.5">IMSI</th><th className="px-2 py-1.5">MSISDN</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {s.iccids.map((x) => (
                      <tr key={x.slot}>
                        <td className="px-2 py-2 tabular-nums text-slate-500">{x.slot}</td>
                        <td className="px-2 py-2"><span className="font-medium text-slate-800">{x.supplier_name}</span> <span className="font-mono text-xs text-slate-500">{x.supplier_code}</span></td>
                        <td className="px-2 py-2"><Iccid value={x.iccid} /></td>
                        <td className="px-2 py-2 font-mono text-[0.85rem]">{x.imsis.length ? x.imsis.map((m) => <div key={m}>{m}</div>) : (x.imsi ?? "—")}</td>
                        <td className="px-2 py-2 font-mono text-[0.85rem]">{x.msisdn ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {(s.plans.length > 0 || ["assigned", "active", "suspended"].includes(s.status)) && (
            <Card title={t("inventory.detail.plans")} actions={s.plans.length > 0 && <span className="text-sm font-semibold text-slate-700">{t("customers.plansOn", { count: planCount(s.plans) })}</span>}>
              {s.plans.length === 0 ? <p className="text-sm text-slate-500">{t("inventory.detail.noPlans")}</p> : (
                <>
                  <p className="-mt-1 mb-3 text-sm text-slate-600">{t("inventory.detail.plansHint")}</p>
                  <PlanCards>{s.plans.map((p) => <PlanCard key={p.id} plan={p} />)}</PlanCards>
                </>
              )}
            </Card>
          )}

          <Codes sim={s} />

          <Card title={t("inventory.detail.stock")}>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <Fact label={t("inventory.sims.supplier")}>{rights.partner ? s.supplier_name : <Link className="text-brand-ink hover:underline" to={`/suppliers/${s.supplier_id}`}>{s.supplier_name}</Link>}</Fact>
              <Fact label={t("inventory.fields.lot")}>{s.lot ?? "—"}</Fact>
              <Fact label={t("inventory.import.received")}>{fmtDay(s.received_on)}</Fact>
              <Fact label={t("inventory.import.expires")}>{s.expires_on ? fmtDay(s.expires_on) : "—"}</Fact>
              {!rights.partner && <Fact label={t("inventory.fields.unit_cost")}>{s.unit_cost != null ? fmtMoney(s.unit_cost, s.currency ?? "USD") : "—"}</Fact>}
              {!rights.partner && <Fact label={t("inventory.detail.load")}>
                {s.batch ? <Link className="text-brand-ink hover:underline" to={`/inventory?tab=sims&batch_id=${s.batch.id}`}>{s.batch.filename ?? t(`inventory.source.${s.batch.source}`)}</Link> : t("inventory.source.manual")}
                {s.batch && <div className="text-xs text-slate-500">{fmtDate(s.batch.created_at)}{s.batch.created_by ? ` · ${s.batch.created_by}` : ""}</div>}
              </Fact>}
            </dl>
            {Object.keys(s.extra).length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.extra")}</div>
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                  {Object.entries(s.extra).map(([k, v]) => <Fact key={k} label={k}>{String(v)}</Fact>)}
                </dl>
              </div>
            )}
            {s.notes && <p className="mt-4 whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">{s.notes}</p>}
            {s.legacy_id && <p className="mt-3 text-xs text-slate-400">{t("inventory.detail.legacy", { id: s.legacy_id })}</p>}
          </Card>
        </div>

        <div className="space-y-6">
          <Holder sim={s} />
          <Card title={t("inventory.detail.history")}>
            <ol className="relative space-y-4 border-l border-slate-200 pl-4">
              {s.events.map((e) => <EventItem key={e.id} e={e} />)}
              <li className="relative">
                <span className="absolute -left-[1.3rem] top-1 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-4 ring-white" />
                <div className="text-sm font-medium text-slate-800">{s.batch ? t("inventory.event.loaded", { file: s.batch.filename ?? t(`inventory.source.${s.batch.source}`) }) : t("inventory.event.created")}</div>
                <div className="text-xs text-slate-500">{fmtDate(s.created_at)}{s.batch?.created_by ? ` · ${s.batch.created_by}` : ""}</div>
              </li>
            </ol>
          </Card>
        </div>
      </div>
      {dialog === "edit" && <EditSimDialog sim={s} onClose={() => setDialog(null)} />}
      {dialog === "status" && <StatusDialog sim={s} onClose={() => setDialog(null)} />}
    </>
  );
}

function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className={cx("mt-0.5 break-words text-slate-900", mono && "font-mono text-[0.85rem]")}>{children}</dd>
    </div>
  );
}

/** Activation code (with its QR), PIN and PUK: masked until asked for; each look is logged. */
function Codes({ sim }: { sim: SimDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const rights = useInventoryRights();
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const reveal = useMutation({
    mutationFn: () => call(api.POST("/api/v1/inventory/sims/{sim_id}/secrets", { params: { path: { sim_id: sim.id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: invKeys.sim(sim.id) }),
  });
  const shown: Schemas["SimSecrets"] | undefined = reveal.data;
  useEffect(() => {
    if (shown?.activation_code) QRCode.toDataURL(shown.activation_code, { margin: 1, width: 220 }).then(setQr);
    else setQr(null);
  }, [shown?.activation_code]);
  useEffect(() => { reveal.reset(); }, [sim.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!sim.secret_fields.length) return null;
  const keys = ["activation_code", "confirmation_code", "pin1", "puk1", "pin2", "puk2"].filter((k) => sim.secret_fields.includes(k));
  const copy = (k: string, v: string) => { void navigator.clipboard?.writeText(v); setCopied(k); setTimeout(() => setCopied(null), 1500); };

  return (
    <Card title={t("inventory.detail.codes")} actions={rights.secrets && (
      shown ? <Button variant="secondary" className="!py-1 text-xs" onClick={() => reveal.reset()}><EyeOff className="h-3.5 w-3.5" /> {t("inventory.detail.hide")}</Button>
        : <Button variant="secondary" className="!py-1 text-xs" busy={reveal.isPending} onClick={() => reveal.mutate()}><Eye className="h-3.5 w-3.5" /> {t("inventory.detail.show")}</Button>
    )}>
      <div className="flex flex-wrap gap-6">
        <dl className="grid min-w-0 flex-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          {keys.map((k) => {
            const v = shown?.[k as keyof Schemas["SimSecrets"]];
            return (
              <div key={k} className={cx("min-w-0", k === "activation_code" && "sm:col-span-2")}>
                <dt className="text-xs font-medium text-slate-500">{["pin1", "puk1", "pin2", "puk2"].includes(k) ? k.toUpperCase() : t(`inventory.fields.${k}`)}</dt>
                <dd className="mt-0.5 flex items-center gap-2 font-mono text-[0.85rem] text-slate-900">
                  <span className="break-all">{v ?? "••••••••"}</span>
                  {v && <button type="button" aria-label={t("inventory.detail.copy")} onClick={() => copy(k, v)} className="text-slate-400 hover:text-slate-700">
                    {copied === k ? <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}</button>}
                </dd>
              </div>
            );
          })}
        </dl>
        {qr && <img src={qr} alt={t("inventory.detail.qr")} className="h-40 w-40 rounded-xl ring-1 ring-slate-200" />}
      </div>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500"><KeyRound className="h-3.5 w-3.5" />
        {rights.secrets ? t("inventory.detail.codesLogged") : t("inventory.detail.codesNoRight")}</p>
      {reveal.error && <div className="mt-2"><Alert>{reveal.error.message}</Alert></div>}
    </Card>
  );
}

/** Who has the SIM. The customer's profile shows here once customers are in the system. */
function Holder({ sim }: { sim: SimDetail }) {
  const t = useT();
  const holds = ["reserved", "assigned", "active", "suspended"].includes(sim.status);
  return (
    <Card title={t("inventory.detail.holder")}>
      {!holds && !sim.tenant_id && !sim.assigned_to && !sim.subscriber_id ? (
        <p className="text-sm text-slate-500">{sim.status === "available" ? t("inventory.detail.inStock") : t("inventory.detail.nobody")}</p>
      ) : (
        <div className="space-y-3 text-sm">
          {sim.tenant_name && <Fact label={t("inventory.fields.tenant")}><Link className="text-brand-ink hover:underline" to={`/network/${sim.tenant_id}`}>{sim.tenant_name}</Link></Fact>}
          {sim.assigned_to && <Fact label={t("inventory.sims.assignedTo")}>{sim.assigned_to}</Fact>}
          {sim.order_ref && <Fact label={t("inventory.fields.order")}>{sim.order_ref}</Fact>}
          <div className="grid grid-cols-2 gap-3">
            <Fact label={t("inventory.detail.assignedAt")}>{sim.assigned_at ? fmtDate(sim.assigned_at) : "—"}</Fact>
            <Fact label={t("inventory.detail.activatedAt")}>{sim.activated_at ? fmtDate(sim.activated_at) : "—"}</Fact>
          </div>
        </div>
      )}
      <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100"><UserRound className="h-5 w-5 text-slate-400" /></span>
          <div className="min-w-0 text-sm">
            <div className="font-medium text-slate-800">{t("inventory.detail.profile")}</div>
            <div className="text-xs text-slate-500">
              {sim.subscriber_id ? <>{t("inventory.fields.subscriber")}: <span className="font-mono">{sim.subscriber_id}</span></> : t("inventory.detail.noSubscriber")}
            </div>
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500">{t("inventory.detail.profileSoon")}</p>
      </div>
    </Card>
  );
}

function EventItem({ e }: { e: SimDetail["events"][number] }) {
  const t = useT();
  const dot = e.action === "secrets_viewed" ? "bg-amber-500" : e.action === "status" ? "bg-indigo-500" : "bg-slate-400";
  const fields = Object.keys(e.changes).filter((k) => k !== "fields" && k !== "service");
  // Edits record [before, after]; the shop records the value alone.
  const now = (v: unknown) => String((Array.isArray(v) ? v[1] : v) ?? "—");
  let title: React.ReactNode;
  if (e.action === "status") title = <span className="inline-flex flex-wrap items-center gap-1">{t("inventory.event.status")} {e.from_status && <SimStatusBadge status={e.from_status} />} → {e.to_status && <SimStatusBadge status={e.to_status} />}</span>;
  else title = t(`inventory.event.${e.action}`);
  return (
    <li className="relative">
      <span className={cx("absolute -left-[1.3rem] top-1 h-2.5 w-2.5 rounded-full ring-4 ring-white", dot)} />
      <div className="text-sm font-medium text-slate-800">{title}</div>
      {e.action === "edited" && fields.length > 0 && <div className="text-xs text-slate-600">{fields.map((k) => k === "secrets" ? t("inventory.event.codes") : t(`inventory.fields.${k}`)).join(", ")}</div>}
      {e.action !== "edited" && e.action !== "secrets_viewed" && fields.length > 0 && (
        <div className="text-xs text-slate-600">{fields.map((k) => `${t(`inventory.fields.${k}`)}: ${now(e.changes[k])}`).join(" · ")}</div>
      )}
      {e.note && <div className="text-xs italic text-slate-600">“{e.note}”</div>}
      <div className="flex items-center gap-1 text-xs text-slate-500"><History className="h-3 w-3" />{fmtDate(e.at)}{e.actor ? ` · ${e.actor}` : ""}</div>
    </li>
  );
}
