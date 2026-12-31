import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarClock, CircleAlert, QrCode } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, Spinner, cx } from "@/ui";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { fmtMoney, fmtNum } from "@/modules/inventory/inventory";
import { lastDay, usePromoEsimsChanged, type PromoBatch, type PromoPlan } from "./promoEsims";

const DAYS = [30, 60, 90, 180];
const key = (p: PromoPlan) => `${p.bundle_id}|${p.area}`;

/** Give eSIMs to a brand: who, which plan is bound, how many and until when. The second step says
 *  what will happen before anything is issued. */
export function IssueDialog({ tenantId, onClose, onIssued }: { tenantId: string; onClose: () => void; onIssued: (b: PromoBatch) => void }) {
  const t = useT();
  const changed = usePromoEsimsChanged();
  const plans = useQuery({
    queryKey: ["promo-esims", tenantId, "plans"],
    queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}/plans", { params: { path: { tenant_id: tenantId } } })),
  });
  const [form, setForm] = useState({ brand_name: "", name: "", brand_contact: "", brand_email: "", note: "", plan: "", quantity: "50", iccids: "", days: "60" });
  const [how, setHow] = useState<"count" | "list">("count");
  const [touched, setTouched] = useState(false);
  const set = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); preview.reset(); };

  const plan = plans.data?.find((p) => key(p) === form.plan);
  const iccids = form.iccids.split(/[\s,;]+/).filter(Boolean);
  const wanted = how === "list" ? iccids.length : Number(form.quantity) || 0;
  const days = Number(form.days) || 0;
  const send = (apply: boolean) => call(api.POST("/api/v1/promo-esims/{tenant_id}", {
    params: { path: { tenant_id: tenantId } },
    body: {
      name: form.name || form.brand_name, brand_name: form.brand_name, brand_contact: form.brand_contact || null, brand_email: form.brand_email.trim() || null,
      note: form.note || null, bundle_id: plan!.bundle_id, area: plan!.area, quantity: how === "count" ? wanted : null, iccids: how === "list" ? iccids : [], days, apply,
    },
  }));
  const preview = useMutation({ mutationFn: () => send(false) });
  const issue = useMutation({ mutationFn: () => send(true), onSuccess: (r) => { changed(); onIssued(r.batch!); } });
  const missing = !form.brand_name.trim() ? "brand" : !plan ? "plan" : wanted < 1 ? "count" : days < 1 || days > 730 ? "days" : null;
  const next = () => { setTouched(true); if (!missing) preview.mutate(); };

  const r = preview.data;
  const each = plan ? Number(plan.cost ?? 0) + Number(plan.fees) : 0;
  const cur = plan?.currency ?? "USD";
  const short = !!r && r.matched < wanted;

  if (r && plan) {
    return (
      <Modal wide title={t("promoEsims.issue.checkTitle", { brand: form.brand_name })} onClose={onClose}>
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-200">
            <Fig label={t("promoEsims.issue.esims")} value={fmtNum(r.matched)} sub={t("promoEsims.issue.leftFree", { count: Math.max(0, r.free - r.matched) })} />
            <Fig label={t("promoEsims.issue.costIfAll")} value={fmtMoney(each * r.matched, cur)} sub={t("promoEsims.issue.each", { amount: fmtMoney(each, cur) })} />
            <Fig label={t("promoEsims.issue.until")} value={lastDay(r.expires_at)} sub={t("promoEsims.days", { count: days })} />
          </div>
          <ul className="space-y-1.5 text-sm text-slate-600">
            <li>{t("promoEsims.issue.say.plan", { plan: plan.name })}</li>
            <li>{t("promoEsims.issue.say.cost")}</li>
            <li>{t("promoEsims.issue.say.back", { date: lastDay(r.expires_at) })}</li>
          </ul>
          {(short || r.problems.length > 0) && (
            <div className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
              <p className="flex items-center gap-1.5 font-medium"><CircleAlert className="size-4" />{t("promoEsims.issue.short", { have: fmtNum(r.matched), want: fmtNum(wanted) })}</p>
              {r.problems.length > 0 && <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-xs">{r.problems.slice(0, 50).map((p) => <li key={p}>{p}</li>)}</ul>}
            </div>
          )}
          {issue.error && <Alert>{issue.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => preview.reset()}>{t("promoEsims.issue.change")}</Button>
            <Button busy={issue.isPending} disabled={!r.matched || (how === "count" && short)} onClick={() => issue.mutate()}><QrCode className="size-4" />{t("promoEsims.issue.go", { count: r.matched })}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal wide title={t("promoEsims.issue.title")} onClose={onClose}>
      {plans.isPending ? <Spinner /> : plans.error ? <Alert>{plans.error.message}</Alert> : !plans.data.length ? <Alert tone="info">{t("promoEsims.issue.noPlans")}</Alert> : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); next(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("promoEsims.issue.brand")} value={form.brand_name} maxLength={120} autoFocus onChange={(e) => set({ brand_name: e.target.value })} />
            <Field label={t("promoEsims.issue.name")} value={form.name} maxLength={120} placeholder={form.brand_name || undefined} onChange={(e) => set({ name: e.target.value })} />
            <Field label={t("promoEsims.issue.contact")} value={form.brand_contact} maxLength={120} onChange={(e) => set({ brand_contact: e.target.value })} />
            <Field label={t("promoEsims.issue.email")} type="email" value={form.brand_email} hint={t("promoEsims.issue.emailHint")} onChange={(e) => set({ brand_email: e.target.value })} />
          </div>

          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("promoEsims.issue.plan")}</legend>
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-xl bg-slate-50 p-1.5 ring-1 ring-slate-200">
              {plans.data.map((p) => {
                const on = key(p) === form.plan;
                const bad = !!p.problem || !p.free;
                return (
                  <label key={key(p)} className={cx("flex items-center gap-3 rounded-lg bg-white px-3 py-2 text-sm ring-1 transition", on ? "ring-2 ring-brand" : "ring-slate-200", bad ? "opacity-60" : "cursor-pointer hover:ring-slate-300")}>
                    <input type="radio" name="promo-plan" checked={on} disabled={bad} onChange={() => set({ plan: key(p) })} className="accent-[var(--brand-primary)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-slate-900">{p.name}</span>
                      <span className="block truncate text-xs text-slate-500">{[p.catalogue_name, p.data_label, t("promoEsims.days", { count: p.validity_days })].join(" · ")}</span>
                    </span>
                    <span className="text-right text-xs">
                      {p.problem ? <span className="font-medium text-amber-700">{t(`promoEsims.issue.problem.${p.problem}`)}</span> : <>
                        <span className="block font-semibold tabular-nums text-slate-900">{t("promoEsims.issue.each", { amount: fmtMoney(Number(p.cost ?? 0) + Number(p.fees), p.currency ?? "USD") })}</span>
                        <span className={p.free ? "text-slate-500" : "font-medium text-amber-700"}>{t("promoEsims.issue.free", { count: p.free })}</span>
                      </>}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Segmented size="sm" value={how} onChange={(v) => { setHow(v); preview.reset(); }} options={[["count", t("promoEsims.issue.byCount")], ["list", t("promoEsims.issue.byList")]]} />
              {how === "count"
                ? <Field className="mt-2" label={t("promoEsims.issue.howMany")} type="number" min={1} value={form.quantity} hint={plan ? t("promoEsims.issue.free", { count: plan.free }) : undefined} onChange={(e) => set({ quantity: e.target.value })} />
                : <label className="mt-2 block text-sm font-medium text-slate-700">ICCIDs
                    <textarea rows={4} value={form.iccids} onChange={(e) => set({ iccids: e.target.value })}
                      className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" /></label>}
            </div>
            <div>
              <Field label={t("promoEsims.issue.days")} type="number" min={1} max={730} value={form.days} hint={t("promoEsims.issue.daysHint")} onChange={(e) => set({ days: e.target.value })} />
              <div className="mt-2 flex flex-wrap items-center gap-1.5"><CalendarClock className="size-4 text-slate-400" />
                {DAYS.map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => set({ days: String(d) })}
                  className={cx("rounded-full px-2.5 py-1 text-xs font-medium ring-1", days === d ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>{t("promoEsims.days", { count: d })}</button>)}
              </div>
            </div>
          </div>
          <Field label={t("promoEsims.issue.note")} value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />

          {touched && missing && <Alert>{t(`promoEsims.issue.need.${missing}`)}</Alert>}
          {preview.error && <Alert>{preview.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" busy={preview.isPending}>{t("promoEsims.issue.next")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function Fig({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="bg-white px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900">{value}</p>
      <p className="text-xs text-slate-500">{sub}</p>
    </div>
  );
}
