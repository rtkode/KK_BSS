import { CheckCircle2, PowerOff, ShieldAlert, Store } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { ApiError, api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";

export type OfflineImpact = Schemas["OfflineImpact"];
/** suspend / deactivate: a supplier's own status. remove: taken off a partner. */
export type OfflineAction = "suspend" | "deactivate" | "remove";

const MAX = 8;

/** The server refused because something on sale would go offline unconfirmed. */
export function isOfflineConflict(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && Array.isArray(e.detail) && e.detail[0] === "confirm_offline";
}

/**
 * Before a supplier stops (suspended, deactivated or taken off a partner): every catalogue on
 * sale on it goes offline. Lists the catalogues, plans, countries and live shops hit, and asks
 * for the name typed in and an "I'm authorised" tick, like a catalogue going live.
 */
export function OfflineConfirm({ action, name, impact, busy, error, onConfirm, onClose }: {
  action: OfflineAction; name: string; impact: OfflineImpact; busy: boolean; error?: string | null;
  onConfirm: () => void; onClose: () => void;
}) {
  const t = useT();
  const countries = useCountries();
  const geo = useGeoNames();
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const nameOk = typed.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();
  const ready = nameOk && agree;
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (ready && !busy) onConfirm(); };
  const accounts = new Set(impact.catalogues.map((c) => c.tenant_id));
  const many = accounts.size > 1;
  const countryName = useMemo(() => {
    const by = new Map((countries.data ?? []).map((c) => [c.iso2, c]));
    return (iso: string) => { const c = by.get(iso); return c ? geo.country(c) : iso; };
  }, [countries.data, geo]);
  const lost = impact.countries.filter((c) => !c.still_sold_by.length);
  const kept = impact.countries.filter((c) => c.still_sold_by.length);
  const where = (c: { tenant_name: string }) => (many ? ` · ${c.tenant_name}` : "");

  return (
    <Modal title={t(`suppliers.offline.title.${action}`)} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit} data-testid="offline-confirm">
        <div className="flex gap-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-red-600" />
          <div className="space-y-1">
            <p className="font-medium">{t(`suppliers.offline.intro.${action}`, { name: impact.suppliers.join(", ") || name })}</p>
            <p>{t("suppliers.offline.why")}</p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label={t("suppliers.offline.catalogues")} value={impact.catalogues.length} />
          <Stat label={t("suppliers.offline.plans")} value={impact.plans} />
          <Stat label={t("suppliers.offline.shops")} value={impact.shops.length} />
        </div>

        <Section title={t("suppliers.offline.cataloguesTitle")}>
          <ul className="space-y-1 text-sm text-slate-700">
            {impact.catalogues.slice(0, MAX).map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline gap-x-2">
                <PowerOff className="size-3.5 shrink-0 translate-y-0.5 text-red-500" />
                <span className="font-medium text-slate-800">{c.name}</span>
                <span className="text-xs text-slate-500">
                  {t("suppliers.offline.catalogueLine", { plans: c.plans, count: c.countries.length })}{where(c)}
                  {impact.suppliers.length > 1 ? ` · ${c.supplier_name}` : ""}
                </span>
              </li>
            ))}
            {impact.catalogues.length > MAX && <li className="text-slate-500">{t("catalogues.live.more", { count: impact.catalogues.length - MAX })}</li>}
          </ul>
        </Section>

        {impact.countries.length > 0 && (
          <Section title={t("suppliers.offline.countriesTitle")}>
            {lost.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-red-700">{t("suppliers.offline.nothingLeft", { count: lost.length })}</p>
                <div className="flex flex-wrap gap-1.5">
                  {lost.slice(0, 40).map((c) => (
                    <span key={`${c.tenant_id}-${c.iso2}`} className="inline-flex items-center gap-1.5 rounded-lg bg-red-50 px-2 py-0.5 text-xs text-red-800 ring-1 ring-red-100">
                      <Flag iso2={c.iso2} className="h-3 w-4" />{countryName(c.iso2)}{where(c)}
                    </span>
                  ))}
                  {lost.length > 40 && <span className="text-xs text-slate-500">{t("catalogues.live.more", { count: lost.length - 40 })}</span>}
                </div>
              </div>
            )}
            {kept.length > 0 && (
              <div className={lost.length ? "mt-3" : ""}>
                <p className="mb-1.5 text-xs font-medium text-slate-600">{t("suppliers.offline.stillSold", { count: kept.length })}</p>
                <ul className="space-y-1 text-sm text-slate-700">
                  {kept.slice(0, MAX).map((c) => (
                    <li key={`${c.tenant_id}-${c.iso2}`} className="flex flex-wrap items-center gap-x-2">
                      <Flag iso2={c.iso2} className="h-3 w-4" />
                      <span>{countryName(c.iso2)}{where(c)}</span>
                      <span className="text-xs text-slate-500">{t("suppliers.offline.soldBy", { list: c.still_sold_by.join(", ") })}</span>
                      {c.was_default && <span className="rounded bg-amber-50 px-1.5 py-px text-[11px] text-amber-800 ring-1 ring-amber-200">{t("suppliers.offline.defaultCleared")}</span>}
                    </li>
                  ))}
                  {kept.length > MAX && <li className="text-slate-500">{t("catalogues.live.more", { count: kept.length - MAX })}</li>}
                </ul>
              </div>
            )}
          </Section>
        )}

        {impact.shops.length > 0 && (
          <Section title={t("suppliers.offline.shopsTitle")}>
            <ul className="space-y-1 text-sm text-slate-700">
              {impact.shops.map((s) => (
                <li key={s.tenant_id} className="flex flex-wrap items-center gap-x-2">
                  <Store className="size-3.5 text-slate-400" />
                  <span className="font-medium text-slate-800">{s.name}</span>
                  {s.name !== s.tenant_name && <span className="text-xs text-slate-500">{s.tenant_name}</span>}
                  <span className={s.catalogues_left ? "text-xs text-slate-500" : "text-xs font-medium text-red-700"}>
                    {s.catalogues_left ? t("suppliers.offline.shopLeft", { count: s.catalogues_left }) : t("suppliers.offline.shopEmpty")}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <p className="text-xs text-slate-500">{t("suppliers.offline.comeBack")}</p>

        <div className="rounded-xl border border-slate-200 p-4">
          <Field label={t(action === "remove" ? "suppliers.offline.typePartner" : "suppliers.offline.typeSupplier", { name })} name="confirm_offline_name" autoComplete="off" spellCheck={false}
            value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name}
            trailing={nameOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
          <div className="mt-3">
            <Check label={t("suppliers.offline.agree")} checked={agree} onChange={setAgree} />
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" busy={busy} disabled={!ready}><PowerOff className="size-4" />{t(`suppliers.offline.go.${action}`)}</Button>
        </div>
      </form>
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-200 px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <p className="mb-2 text-sm font-medium text-slate-800">{title}</p>
      {children}
    </div>
  );
}

type Stop = "suspended" | "inactive";
type AnyStatus = "active" | Stop;

/**
 * A supplier's (or an S2P's, or a profile's) status buttons. Suspending or deactivating first
 * looks at what would go offline: nothing on sale, it goes ahead; otherwise the dialog lists it
 * and the change is sent confirmed. The server refuses an unconfirmed one (409), which opens the
 * dialog too.
 */
export function useSupplierStatus<T>({ name, supplierId, run, onSaved }: {
  name: string; supplierId: string; run: (status: AnyStatus, confirm: boolean) => Promise<T>; onSaved: (saved: T) => void;
}) {
  const [offline, setOffline] = useState<{ status: Stop; impact: OfflineImpact } | null>(null);
  const save = useMutation({
    mutationFn: ({ status, confirm }: { status: AnyStatus; confirm: boolean }) => run(status, confirm),
    onSuccess: (saved) => { setOffline(null); onSaved(saved); },
    onError: (e, v) => { if (isOfflineConflict(e) && v.status !== "active") check.mutate(v.status); },
  });
  const check = useMutation({
    mutationFn: (status: Stop) =>
      call(api.GET("/api/v1/suppliers/{supplier_id}/offline-impact", { params: { path: { supplier_id: supplierId } } })).then((impact) => ({ status, impact })),
    onSuccess: (v) => {
      if (v.impact.catalogues.length) { save.reset(); setOffline(v); } else save.mutate({ status: v.status, confirm: false });
    },
  });
  const quiet = (e: Error | null) => (e && !isOfflineConflict(e) ? e : null);
  return {
    set: (status: AnyStatus) => (status === "active" ? save.mutate({ status, confirm: false }) : check.mutate(status)),
    busy: (status: AnyStatus) => (status === "active" ? save.isPending : (check.isPending && check.variables === status) || (save.isPending && save.variables?.status === status)),
    error: offline ? null : quiet(save.error) ?? check.error,
    dialog: offline && (
      <OfflineConfirm action={offline.status === "suspended" ? "suspend" : "deactivate"} name={name} impact={offline.impact}
        busy={save.isPending} error={quiet(save.error)?.message}
        onConfirm={() => save.mutate({ status: offline.status, confirm: true })} onClose={() => { setOffline(null); save.reset(); }} />
    ),
  };
}
