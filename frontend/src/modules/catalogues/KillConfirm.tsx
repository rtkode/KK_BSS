import { CheckCircle2, ShieldAlert, Skull, Store, Tag } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";
import { getLanguage, useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Spinner } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";

export type KillImpact = Schemas["KillImpact"];

/** When a catalogue was killed, for the banner and the Killed list. */
export function killedOn(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(getLanguage(), { year: "numeric", month: "short", day: "numeric" });
}

/**
 * Before a catalogue is killed (retired for good): what goes offline (its plans on sale, the
 * countries nothing else sells, the shop) and that customers' plans keep working. Asks for the
 * name typed in and an "I'm authorised" tick, like going live; the server checks both again.
 */
export function KillConfirm({ id, name, busy, error, onConfirm, onClose }: {
  id: string; name: string; busy: boolean; error?: string | null;
  onConfirm: (typed: string) => void; onClose: () => void;
}) {
  const t = useT();
  const countries = useCountries();
  const geo = useGeoNames();
  const q = useQuery({
    queryKey: ["catalogues", "kill", id], staleTime: 0,
    queryFn: () => call(api.GET("/api/v1/catalogues/{catalogue_id}/kill", { params: { path: { catalogue_id: id } } })),
  });
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const nameOk = typed.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();
  const ready = nameOk && agree && !!q.data;
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (ready && !busy) onConfirm(typed); };
  const countryName = useMemo(() => {
    const by = new Map((countries.data ?? []).map((c) => [c.iso2, c]));
    return (iso: string) => { const c = by.get(iso); return c ? geo.country(c) : iso; };
  }, [countries.data, geo]);
  const d = q.data;

  return (
    <Modal title={t("catalogues.kill.title")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit} data-testid="kill-confirm">
        <div className="flex gap-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-red-600" />
          <div className="space-y-1">
            <p className="font-medium">{t(d?.on_sale ? "catalogues.kill.introLive" : "catalogues.kill.intro", { name })}</p>
            <p>{t("catalogues.kill.after")}</p>
          </div>
        </div>

        {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={t("catalogues.kill.plans")} value={d.plans} />
              <Stat label={t("catalogues.kill.countries")} value={d.countries.length} />
              <Stat label={t("catalogues.kill.customers")} value={d.customer_plans} />
            </div>

            {d.countries_lost.length > 0 && (
              <Section title={t("catalogues.kill.lostTitle", { count: d.countries_lost.length })}>
                <div className="flex flex-wrap gap-1.5">
                  {d.countries_lost.slice(0, 40).map((iso) => (
                    <span key={iso} className="inline-flex items-center gap-1.5 rounded-lg bg-red-50 px-2 py-0.5 text-xs text-red-800 ring-1 ring-red-100">
                      <Flag iso2={iso} className="h-3 w-4" />{countryName(iso)}
                    </span>
                  ))}
                  {d.countries_lost.length > 40 && <span className="text-xs text-slate-500">{t("catalogues.live.more", { count: d.countries_lost.length - 40 })}</span>}
                </div>
              </Section>
            )}

            {d.shop && (
              <Section title={t("catalogues.kill.shopTitle")}>
                <p className="flex flex-wrap items-center gap-x-2 text-sm text-slate-700">
                  <Store className="size-3.5 text-slate-400" />
                  <span className="font-medium text-slate-800">{d.shop.name}</span>
                  {!d.shop.open ? <span className="text-xs text-slate-500">{t("catalogues.kill.shopClosed")}</span>
                    : d.shop.catalogues_left ? <span className="text-xs text-slate-500">{t("catalogues.kill.shopLeft", { count: d.shop.catalogues_left })}</span>
                    : <span className="text-xs font-medium text-red-700">{t("catalogues.kill.shopEmpty")}</span>}
                </p>
              </Section>
            )}

            {d.promotions.length > 0 && (
              <Section title={t("catalogues.kill.promosTitle")}>
                <ul className="space-y-1 text-sm text-slate-700">
                  {d.promotions.map((p) => <li key={p} className="flex items-center gap-2"><Tag className="size-3.5 text-slate-400" />{p}</li>)}
                </ul>
              </Section>
            )}

            <p className="text-xs text-slate-500">
              {d.customer_plans ? t("catalogues.kill.customersKeep", { count: d.customer_plans }) : t("catalogues.kill.noCustomers")}
            </p>
          </>
        )}

        <div className="rounded-xl border border-slate-200 p-4">
          <Field label={t("catalogues.kill.typeName", { name })} name="confirm_kill_name" autoComplete="off" spellCheck={false}
            value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name}
            trailing={nameOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
          <div className="mt-3">
            <Check label={t("catalogues.kill.agree")} checked={agree} onChange={setAgree} />
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" busy={busy} disabled={!ready}><Skull className="size-4" />{t("catalogues.kill.go")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200/70">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-xl font-semibold tabular-nums text-slate-900">{value}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      {children}
    </div>
  );
}
