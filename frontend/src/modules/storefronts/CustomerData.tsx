import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, RotateCcw, ShieldCheck } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { useAccountLinks } from "@/modules/network/scope";
import { Alert, Button, Card, Check, Spinner, cx, fmtDate } from "@/ui";
import { customerKeys, useDataSettings, type DataSettings, type DataSettingsOut, type FieldMode } from "@/modules/customers/customers";
import { shopKeys } from "./storefronts";

// ---------------------------------------------------------------- data settings

const FIELD_MODES: FieldMode[] = ["required", "optional", "hidden"];
const editable = (s: DataSettingsOut): DataSettings => ({
  fields: s.fields, titles: s.titles, allowed_countries: s.allowed_countries, check_location: s.check_location,
  check_address: s.check_address, unknown_location: s.unknown_location, blocked_message: s.blocked_message,
  kyc_data: s.kyc_data, kyc_full: s.kyc_full, kyc_documents: s.kyc_documents, kyc_hold: s.kyc_hold,
  require_terms: s.require_terms, terms_url: s.terms_url, ask_marketing: s.ask_marketing, send_how_to: s.send_how_to,
});

/** Where the shops get a visitor's country (set once by the platform for every shop), and the
 *  country they see for the person looking now, so a location check can be tested. */
function LocationSource({ block }: { block: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["customers", "location"], queryFn: () => call(api.GET("/api/v1/customers/settings/location")) });
  const [mode, setMode] = useState<"auto" | "ip" | "cdn">("auto");
  const [headers, setHeaders] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (q.data) { setMode(q.data.mode); setHeaders(q.data.headers.join(", ")); }
  }, [q.data]);
  const done = (d: unknown, text: string) => { qc.setQueryData(["customers", "location"], d); setNote({ ok: true, text }); };
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/customers/settings/location", { body: { mode, headers: headers.split(",").map((h) => h.trim()).filter(Boolean) } })),
    onSuccess: (d) => done(d, t("customers.geo.saved")),
    onError: (e) => setNote({ ok: false, text: e.message }),
  });
  const refresh = useMutation({
    mutationFn: () => call(api.POST("/api/v1/customers/settings/location/database")),
    onSuccess: (d) => done(d, t("customers.geo.dbUpdated")),
    onError: (e) => setNote({ ok: false, text: e.message }),
  });
  if (!q.data) return null;
  const d = q.data;
  const ro = !d.can_edit;
  const dirty = mode !== d.mode || headers !== d.headers.join(", ");
  return (
    <div className="ml-7 space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-sm">
      <div className="font-medium text-slate-800">{t("customers.geo.title")}</div>
      <div className="space-y-1.5">
        {(["ip", "cdn", "auto"] as const).map((m) => (
          <label key={m} className={cx("flex items-start gap-2", ro && "opacity-80")}>
            <input type="radio" name="geo-mode" className="mt-1" disabled={ro} checked={mode === m} onChange={() => setMode(m)} />
            <span><span className="font-medium text-slate-700">{t(`customers.geo.mode_${m}`)}</span>
              <span className="block text-xs text-slate-500">{t(`customers.geo.mode_${m}Hint`)}</span></span>
          </label>
        ))}
      </div>
      {mode !== "ip" && (
        <label className="block text-xs font-medium text-slate-600">{t("customers.geo.headers")}
          <input disabled={ro} value={headers} onChange={(e) => setHeaders(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs font-normal" />
        </label>
      )}
      {mode !== "cdn" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          {d.database_ready
            ? t("customers.geo.dbReady", { date: d.database_updated_at ? fmtDate(d.database_updated_at) : "" })
            : <span className="text-amber-700">{t("customers.geo.dbMissing")}</span>}
          {d.can_edit && <Button variant="secondary" className="!px-2 !py-1 text-xs" busy={refresh.isPending} onClick={() => refresh.mutate()}>{t("customers.geo.dbUpdate")}</Button>}
        </div>
      )}
      {d.can_edit && dirty && <Button className="text-xs" busy={save.isPending} onClick={() => save.mutate()}>{t("customers.geo.save")}</Button>}
      {ro && <p className="text-xs text-slate-500">{t("customers.geo.platformOnly")}</p>}
      {note && <p className={cx("text-xs", note.ok ? "text-emerald-700" : "text-red-700")}>{note.text}</p>}
      <div className="border-t border-slate-200 pt-2 text-xs">
        {d.country ? (
          <p className="flex items-center gap-1.5 text-slate-600"><MapPin className="size-3.5" />
            {t("customers.set.whereSeen", { country: d.country, source: d.source === "ip" ? t("customers.geo.fromIp") : (d.source ?? "") })}</p>
        ) : (
          <p className={block ? "text-amber-800" : "text-slate-600"}>
            {t(d.mode === "ip" ? "customers.geo.unknownIp" : "customers.set.whereUnknown", { headers: d.headers.join(", ") })}{block ? ` ${t("customers.set.whereUnknownBlocked")}` : ""}
          </p>
        )}
        {d.test_country && <p className="mt-1 text-amber-700">{t("customers.geo.testCountry", { country: d.test_country })}</p>}
      </div>
    </div>
  );
}

/** What a shop asks its customers at checkout, where it sells and whether it checks identity:
 *  one account's customer data settings. Each partner's shop has its own (Storefronts > the shop >
 *  Customer data); a shop without its own uses the account above's, and the platform's are the
 *  default for every shop. */
export function CustomerDataSettings({ tenant, intro }: { tenant: string; intro?: ReactNode }) {
  const t = useT();
  const q = useDataSettings(tenant);
  const qc = useQueryClient();
  const changed = () => { void qc.invalidateQueries({ queryKey: customerKeys.all }); void qc.invalidateQueries({ queryKey: shopKeys.accounts }); };
  const canCustomers = useCan("customers.view");
  const links = useAccountLinks();
  const [form, setForm] = useState<DataSettings | null>(null);
  const [countries, setCountries] = useState("");
  const [titles, setTitles] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (q.data) {
      setForm(editable(q.data));
      setCountries((q.data.allowed_countries ?? []).join(", "));
      setTitles((q.data.titles ?? []).join(", "));
    }
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: DataSettings) => call(api.PUT("/api/v1/customers/settings", { params: { query: { tenant_id: tenant } }, body })),
    onSuccess: () => { setSaved(true); changed(); },
  });
  const reset = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/customers/settings", { params: { query: { tenant_id: tenant } } })),
    onSuccess: () => changed(),
  });
  if (q.isPending || !form) return q.error ? <Alert>{q.error.message}</Alert> : <Spinner />;
  const s = q.data!;
  const canEdit = s.can_edit;
  const ro = !canEdit;
  const patch = (p: Partial<DataSettings>) => { setForm({ ...form, ...p }); setSaved(false); };
  const setMode = (key: string, svc: "data" | "full", m: FieldMode) => patch({ fields: { ...form.fields, [key]: { ...form.fields[key]!, [svc]: m } } });
  const toggleDoc = (d: string, on: boolean) => {
    const docs = new Set(form.kyc_documents ?? []);
    if (on) docs.add(d as never); else docs.delete(d as never);
    patch({ kyc_documents: [...docs] as DataSettings["kyc_documents"] });
  };
  const submit = () => save.mutate({
    ...form,
    allowed_countries: countries.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean),
    titles: titles.split(",").map((x) => x.trim()).filter(Boolean),
  });
  return (
    <div className="space-y-5">
      {intro}
      <Alert tone="info">
        {s.source === "own" ? t("customers.set.own", { name: s.tenant_name }) : s.source === "inherited" ? t("customers.set.inherited", { name: s.source_name ?? "" }) : t("customers.set.default")}
        {s.updated_by && s.source === "own" && <> {t("customers.set.updated", { by: s.updated_by, at: fmtDate(s.updated_at) })}</>}
      </Alert>

      <Card title={t("customers.set.fieldsTitle")}>
        <p className="mb-3 text-sm text-slate-600">{t("customers.set.fieldsHint")}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-4">{t("customers.set.detail")}</th><th className="py-2 pr-4">{t("customers.set.data")}</th><th className="py-2">{t("customers.set.full")}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr><td className="py-2 pr-4 font-medium text-slate-800">{t("customers.field.email")}</td><td className="py-2 pr-4 text-slate-500">{t("customers.mode.always")}</td><td className="py-2 text-slate-500">{t("customers.mode.always")}</td></tr>
              {s.field_keys.map((k) => (
                <tr key={k}>
                  <td className="py-2 pr-4 font-medium text-slate-800">{t(`customers.field.${k}`)}</td>
                  {(["data", "full"] as const).map((svc) => (
                    <td key={svc} className="py-1.5 pr-4">
                      <select disabled={ro} value={form.fields[k]?.[svc] ?? "hidden"} onChange={(e) => setMode(k, svc, e.target.value as FieldMode)}
                        className={cx("rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm", form.fields[k]?.[svc] === "required" && "border-brand/50 font-medium text-brand-ink")}>
                        {FIELD_MODES.map((m) => <option key={m} value={m}>{t(`customers.mode.${m}`)}</option>)}
                      </select>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="mt-4 block text-sm font-medium text-slate-700">{t("customers.set.titles")}
          <input disabled={ro} value={titles} onChange={(e) => { setTitles(e.target.value); setSaved(false); }} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
      </Card>

      <Card title={t("customers.set.locationTitle")}>
        <div className="flex items-start gap-2 text-sm text-slate-600"><MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" />{t("customers.set.locationHint")}</div>
        <div className="mt-3 space-y-3">
          <label className="block text-sm font-medium text-slate-700">{t("customers.set.countries")}
            <input disabled={ro} value={countries} placeholder="IN, GB, AE" onChange={(e) => { setCountries(e.target.value); setSaved(false); }}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-normal uppercase" />
            <span className="mt-1 block text-xs font-normal text-slate-500">{t("customers.set.countriesHint")}</span>
          </label>
          <Check disabled={ro} label={t("customers.set.checkLocation")} hint={t("customers.set.checkLocationHint")} checked={form.check_location ?? false} onChange={(v) => patch({ check_location: v })} />
          {form.check_location && (
            <label className="ml-7 block text-sm text-slate-700">{t("customers.set.unknown")}
              <select disabled={ro} value={form.unknown_location} onChange={(e) => patch({ unknown_location: e.target.value as "allow" })} className="ml-2 rounded-lg border border-slate-300 px-2 py-1 text-sm">
                <option value="allow">{t("customers.set.unknownAllow")}</option>
                <option value="block">{t("customers.set.unknownBlock")}</option>
              </select>
            </label>
          )}
          <LocationSource block={!!form.check_location && form.unknown_location === "block"} />
          <Check disabled={ro} label={t("customers.set.checkAddress")} hint={t("customers.set.checkAddressHint")} checked={form.check_address ?? false} onChange={(v) => patch({ check_address: v })} />
          <label className="block text-sm font-medium text-slate-700">{t("customers.set.blockedMessage")}
            <input disabled={ro} value={form.blocked_message ?? ""} placeholder={t("customers.set.blockedPlaceholder")} onChange={(e) => patch({ blocked_message: e.target.value || null })}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
          </label>
        </div>
      </Card>

      <Card title={t("customers.set.kycTitle")}>
        <div className="flex items-start gap-2 text-sm text-slate-600"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-slate-400" />{t("customers.set.kycHint")}</div>
        <div className="mt-3 space-y-3">
          <Check disabled={ro} label={t("customers.set.kycData")} checked={form.kyc_data ?? false} onChange={(v) => patch({ kyc_data: v })} />
          <Check disabled={ro} label={t("customers.set.kycFull")} checked={form.kyc_full ?? false} onChange={(v) => patch({ kyc_full: v })} />
          {(form.kyc_data || form.kyc_full) && (
            <div className="ml-7 space-y-3">
              <div className="text-sm font-medium text-slate-700">{t("customers.set.documents")}</div>
              <div className="flex flex-wrap gap-4">
                {s.documents.map((d) => <Check key={d} disabled={ro} label={t(`customers.doc.${d}`)} checked={(form.kyc_documents ?? []).includes(d as never)} onChange={(v) => toggleDoc(d, v)} />)}
              </div>
              <Check disabled={ro} label={t("customers.set.kycHold")} hint={t("customers.set.kycHoldHint")} checked={form.kyc_hold ?? true} onChange={(v) => patch({ kyc_hold: v })} />
            </div>
          )}
        </div>
      </Card>

      <Card title={t("customers.set.consentTitle")}>
        <div className="space-y-3">
          <Check disabled={ro} label={t("customers.set.terms")} checked={form.require_terms ?? false} onChange={(v) => patch({ require_terms: v })} />
          {form.require_terms && (
            <input disabled={ro} value={form.terms_url ?? ""} placeholder="https://yourshop.com/terms" onChange={(e) => patch({ terms_url: e.target.value || null })}
              className="ml-7 w-[calc(100%-1.75rem)] rounded-xl border border-slate-300 px-3 py-2 text-sm" />
          )}
          <Check disabled={ro} label={t("customers.set.marketing")} checked={form.ask_marketing ?? false} onChange={(v) => patch({ ask_marketing: v })} />
        </div>
      </Card>

      <Card title={t("customers.set.emailsTitle")}>
        <p className="mb-3 text-sm text-slate-600">{t("customers.set.emailsHint")}</p>
        <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>{t("customers.set.emailOrder")}</li>
          <li>{t("customers.set.emailEsim")}</li>
          <li>{t("customers.set.emailKyc")}</li>
        </ul>
        {canCustomers && tenant && <Link to={links.engagement(tenant)} className="mr-4 inline-block text-sm font-medium text-brand hover:underline">{t("customers.set.engagement")}</Link>}
        <Link to="/settings/mail" className="inline-block text-sm font-medium text-brand hover:underline">{t("customers.set.editEmails")}</Link>
      </Card>

      {save.error && <Alert>{save.error.message}</Alert>}
      {saved && <Alert tone="success">{t("customers.set.saved")}</Alert>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button busy={save.isPending} onClick={submit}>{s.source === "own" ? t("customers.set.save") : t("customers.set.saveOwn")}</Button>
          {s.source === "own" && (
            <Button variant="secondary" busy={reset.isPending} onClick={() => window.confirm(t("customers.set.resetConfirm")) && reset.mutate()}>
              <RotateCcw className="size-4" />{t("customers.set.reset")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
