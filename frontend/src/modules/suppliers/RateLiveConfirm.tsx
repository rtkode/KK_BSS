import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Rocket, ShieldAlert } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Spinner } from "@/ui";
import { rateKeys } from "./rates";

const MAX_LINES = 12;
const MAX_USERS = 8;

/**
 * A firm confirmation before a supplier's rates are published: published rates reach the
 * running system (partner rate cards built on this supplier, catalogues on sale, what the shop
 * charges), so the person sees what changes and what it reaches, ticks that they are allowed
 * to, and types the supplier's name. `countries` are the countries changed (null: any).
 */
export function RateLiveConfirm({ supplierId, supplierName, countries, lines, children, busy, error, onConfirm, onClose }: {
  supplierId: string; supplierName: string; countries: string[] | null; lines: string[]; children?: ReactNode;
  busy: boolean; error?: string | null; onConfirm: () => void; onClose: () => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const list = countries ? [...new Set(countries)].sort().join(",") : "";
  const impact = useQuery({
    queryKey: [...rateKeys.all, supplierId, "impact", list],
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/rates/impact", { params: { path: { supplier_id: supplierId }, query: list ? { countries: list } : {} } })),
  });
  const nameOk = typed.trim().toLocaleLowerCase() === supplierName.trim().toLocaleLowerCase();
  const ready = nameOk && agree;
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !busy) onConfirm(); };
  const shown = lines.slice(0, MAX_LINES);
  const cats = impact.data?.catalogues ?? [];
  const cards = impact.data?.partner_cards ?? [];
  return (
    <Modal title={t("suppliers.rates.live.title")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <div className="flex gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <p>{t("suppliers.rates.live.intro", { name: supplierName })}</p>
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-800">{t("suppliers.rates.live.whatChanges")}</p>
          <ul className="mt-2 space-y-1 text-sm text-slate-700" data-testid="rate-live-changes">
            {shown.map((l, i) => <li key={i} className="flex gap-2"><span className="text-slate-400">•</span><span>{l}</span></li>)}
            {lines.length > shown.length && <li className="text-slate-500">{t("suppliers.rates.live.more", { count: lines.length - shown.length })}</li>}
          </ul>
          {children && <div className="mt-3 space-y-2">{children}</div>}
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-800">{t("suppliers.rates.live.reaches")}</p>
          {impact.isPending && <Spinner />}
          {impact.error && <Alert>{impact.error.message}</Alert>}
          {impact.data && !cats.length && !cards.length && <p className="mt-2 text-sm text-slate-500">{t("suppliers.rates.live.nothingInUse")}</p>}
          {cards.length > 0 && (
            <div className="mt-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("suppliers.rates.live.partnerCards", { count: cards.length })}</p>
              <ul className="mt-1 space-y-0.5 text-sm text-slate-700" data-testid="rate-live-cards">
                {cards.slice(0, MAX_USERS).map((c) => (
                  <li key={c.id}><Link to={`/network/${c.tenant_id}/rate-cards/${c.id}`} target="_blank" className="font-medium text-slate-900 hover:underline">{c.account}</Link>
                    {c.name && <span className="text-slate-500"> · {c.name}</span>}
                    <span className="text-xs text-slate-500"> · {t("suppliers.rates.live.countries", { count: c.countries.length })}</span></li>
                ))}
                {cards.length > MAX_USERS && <li className="text-slate-500">{t("suppliers.rates.live.more", { count: cards.length - MAX_USERS })}</li>}
              </ul>
            </div>
          )}
          {cats.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("suppliers.rates.live.catalogues", { count: cats.length })}</p>
              <ul className="mt-1 space-y-0.5 text-sm text-slate-700" data-testid="rate-live-catalogues">
                {cats.slice(0, MAX_USERS).map((c) => (
                  <li key={c.id}><span className="font-medium text-slate-900">{c.name}</span><span className="text-slate-500"> · {c.account}</span>
                    <span className="text-xs text-slate-500"> · {t("suppliers.rates.live.countries", { count: c.countries.length })}</span></li>
                ))}
                {cats.length > MAX_USERS && <li className="text-slate-500">{t("suppliers.rates.live.more", { count: cats.length - MAX_USERS })}</li>}
              </ul>
            </div>
          )}
          {(cats.length > 0 || cards.length > 0) && <p className="mt-3 text-xs text-slate-500">{t("suppliers.rates.live.follow")}</p>}
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <Field label={t("suppliers.rates.live.typeName", { name: supplierName })} name="confirm_supplier_name" autoComplete="off" spellCheck={false}
            value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={supplierName}
            trailing={nameOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
          <div className="mt-3"><Check label={t("suppliers.rates.live.agree")} checked={agree} onChange={setAgree} /></div>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={busy} disabled={!ready}><Rocket className="size-4" />{t("suppliers.rates.live.go")}</Button>
        </div>
      </form>
    </Modal>
  );
}
