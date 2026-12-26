import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CardSim, Coins, Map as MapIcon, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Field, Modal, Select, Spinner, fmtDate } from "@/ui";
import { useCountries, useGeoNames } from "@/modules/geo/geo";
import { BILLING, Chips, Facts, PLAN_TYPES, SERVICES, SIM_TYPES, StatusBadge, supplierKeys, useServiceLabel, useSupplierRights } from "@/modules/suppliers/suppliers";
import { AddS2PSimDialog } from "@/modules/inventory/S2PSimDialog";
import { useSupplierStatus } from "@/modules/suppliers/OfflineConfirm";
import { ContractBadge, CoverageMap, s2pKeys, simCount, useS2P, type Profile, type S2P } from "./s2p";

type Form = Schemas["S2PForm"];
const SIM_ORDER = ["available", "reserved", "assigned", "active", "suspended", "faulty", "terminated"];

const toForm = (s?: S2P): Form => ({
  name: s?.name ?? "", code: s?.code ?? "", legal_name: s?.legal_name ?? "", country_iso2: s?.country_iso2 ?? "",
  website: s?.website ?? "", email: s?.email ?? "", phone: s?.phone ?? "", contact_name: s?.contact_name ?? "",
  services: s?.services ?? ["data"], plan_types: s?.plan_types?.length ? s.plan_types : null, sim_types: s?.sim_types ?? ["esim"], currency: s?.currency ?? "USD",
  billing_model: s?.billing_model ?? "", payment_terms_days: s?.payment_terms_days ?? null,
  contract_start: s?.contract_start ?? "", contract_end: s?.contract_end ?? "", notes: s?.notes ?? "",
});

/** One S2P: its details and contract, and its profiles. /s2p/new creates one. */
export function S2PPage() {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { s2pId } = useParams();
  const rights = useSupplierRights();
  const isNew = s2pId === "new";
  const q = useS2P(s2pId);
  const s = q.data;
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const serviceLabel = useServiceLabel();
  const countries = useCountries();
  const names = useGeoNames();

  const refresh = (saved: S2P) => {
    qc.setQueryData(s2pKeys.one(saved.id), saved);
    void qc.invalidateQueries({ queryKey: s2pKeys.list });
    void qc.invalidateQueries({ queryKey: supplierKeys.all });
  };
  // Stopping the S2P stops its profiles: what is on sale on them goes offline, confirmed first.
  const setStatus = useSupplierStatus({
    name: s?.name ?? "", supplierId: s?.id ?? "",
    run: (status, confirm) => call(api.POST("/api/v1/s2p/{s2p_id}/status", { params: { path: { s2p_id: s!.id } }, body: { status, confirm_live: confirm } })),
    onSaved: refresh,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/s2p/{s2p_id}", { params: { path: { s2p_id: s!.id } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: s2pKeys.all }); nav("/s2p"); },
  });

  if (isNew) {
    return (
      <>
        <PageHeader title={t("s2p.new.title")} subtitle={t("s2p.new.subtitle")} />
        <Card><DetailsForm onSaved={(saved) => { refresh(saved); nav(`/s2p/${saved.id}?added=1`); }} onCancel={() => nav("/s2p")} /></Card>
      </>
    );
  }
  if (q.isPending) return <Spinner />;
  if (q.error || !s) return <Alert>{q.error?.message}</Alert>;
  const country = s.country_iso2 ? countries.data?.find((c) => c.iso2 === s.country_iso2) : undefined;
  const ready = s.profiles.some((p) => p.ready);

  return (
    <>
      <PageHeader refresh title={s.name} subtitleIsData subtitle={s.legal_name ?? undefined} actions={rights.manage && (
        <>
          <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> {t("s2p.page.editDetails")}</Button>
          {s.status !== "active" && <Button busy={setStatus.busy("active")} disabled={!ready} title={ready ? undefined : t("errors.s2p_no_ready_profile")} onClick={() => setStatus.set("active")}>{t("s2p.page.activate")}</Button>}
          {s.status === "active" && <Button variant="secondary" busy={setStatus.busy("suspended")} onClick={() => setStatus.set("suspended")}>{t("suppliers.page.suspend")}</Button>}
          {s.status !== "inactive" && s.status !== "draft" && <Button variant="danger" busy={setStatus.busy("inactive")} onClick={() => setStatus.set("inactive")}>{t("suppliers.page.deactivate")}</Button>}
          {s.status === "draft" && (confirmDelete
            ? <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("suppliers.page.confirmDelete")}</Button>
            : <Button variant="secondary" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" /> {t("s2p.page.delete")}</Button>)}
        </>
      )} />
      <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={s.status} />
        <Badge>{s.code}</Badge>
        <ContractBadge state={s.contract_state} />
      </div>
      {(setStatus.error || remove.error) && <div className="mb-4"><Alert>{(setStatus.error ?? remove.error)!.message}</Alert></div>}
      {setStatus.dialog}
      {s.profiles.length === 0 && <div className="mb-4"><Alert tone="info">{t("s2p.page.noProfiles")}</Alert></div>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <Card title={t("s2p.page.profiles", { count: s.profiles.length })}
            actions={rights.manage && <Button variant="secondary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t("s2p.page.addProfile")}</Button>}>
            <p className="mb-4 text-sm text-slate-600">{t("s2p.page.profilesHint")}</p>
            <div className="space-y-4">
              {s.profiles.map((p) => <ProfileCard key={p.id} s2p={s} p={p} manage={rights.manage} onSaved={refresh} />)}
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          <Card title={t("s2p.page.details")}>
            <Facts rows={[
              [t("suppliers.company.code"), <span className="font-mono">{s.code}</span>],
              [t("suppliers.company.country"), country ? names.country(country) : s.country_iso2],
              [t("s2p.form.contact"), s.contact_name],
              [t("s2p.form.email"), s.email],
              [t("s2p.form.phone"), s.phone],
              [t("suppliers.company.website"), s.website],
            ]} />
          </Card>
          <Card title={t("s2p.page.services")}>
            <Facts rows={[
              [t("s2p.form.services"), serviceLabel(s.services, s.plan_types)],
              [t("s2p.form.simTypes"), s.sim_types.map((x) => t(`suppliers.sim.${x}`)).join(" · ")],
              [t("suppliers.services.currency"), s.currency],
              [t("suppliers.services.billing"), s.billing_model ? t(`suppliers.billing.${s.billing_model}`) : null],
              [t("suppliers.services.terms"), s.payment_terms_days != null ? t("s2p.days", { count: s.payment_terms_days }) : null],
              [t("s2p.form.contractStart"), s.contract_start && fmtDate(s.contract_start).split(",")[0]],
              [t("s2p.form.contractEnd"), s.contract_end && fmtDate(s.contract_end).split(",")[0]],
            ]} />
            {s.notes && <p className="mt-4 whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{s.notes}</p>}
          </Card>
        </div>
      </div>
      {editing && (
        <Modal title={t("s2p.page.editDetails")} onClose={() => setEditing(false)} wide>
          <DetailsForm s={s} onSaved={(saved) => { refresh(saved); setEditing(false); }} onCancel={() => setEditing(false)} />
        </Modal>
      )}
      {adding && <ProfileDialog s2p={s} onClose={() => setAdding(false)} onSaved={(saved) => {
        refresh(saved);
        setAdding(false);
        const made = saved.profiles[saved.profiles.length - 1];
        if (made) nav(`/s2p/${saved.id}/profiles/${made.id}`);
      }} />}
    </>
  );
}

function ProfileCard({ s2p, p, manage, onSaved }: { s2p: S2P; p: Profile; manage: boolean; onSaved: (s: S2P) => void }) {
  const t = useT();
  const nav = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [addingSim, setAddingSim] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const path = { s2p_id: s2p.id, profile_id: p.id };
  const setStatus = useSupplierStatus({
    name: p.name, supplierId: p.id,
    run: (status, confirm) => call(api.POST("/api/v1/s2p/{s2p_id}/profiles/{profile_id}/status", { params: { path }, body: { status, confirm_live: confirm } })),
    onSaved,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/s2p/{s2p_id}/profiles/{profile_id}", { params: { path } })),
    onSuccess: onSaved,
  });
  const sims = simCount(p);
  const outside = p.suppliers.filter((x) => x.outside_coverage.length > 0)
    .map((x) => `${x.name}: ${x.outside_coverage.slice(0, 6).join(", ")}${x.outside_coverage.length > 6 ? ` +${x.outside_coverage.length - 6}` : ""}`);
  const err = setStatus.error ?? remove.error;

  return (
    <section className="rounded-2xl border border-slate-200 p-4">
      <div className="space-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-slate-900">{p.name}</h3>
            <StatusBadge status={p.status} />
            <span className="font-mono text-xs text-slate-500">{p.code}</span>
          </div>
          {p.description && <p className="mt-0.5 text-sm text-slate-600">{p.description}</p>}
          <p className="mt-1 text-xs text-slate-500">
            {t("s2p.profile.summary", { suppliers: p.suppliers.length, countries: p.countries })} · {p.sim_types.map((x) => t(`suppliers.sim.${x}`)).join(" · ")}
            {" · "}{t("s2p.profile.partners", { count: p.partners })} · {t("s2p.profile.rateCards", { count: p.rate_cards })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && <Button variant="secondary" onClick={() => nav(`/s2p/${s2p.id}/profiles/${p.id}`)}><MapIcon className="h-4 w-4" /> {t("s2p.profile.editServices")}</Button>}
          <Button variant="secondary" onClick={() => nav(`/suppliers/${p.id}/rates`)}><Coins className="h-4 w-4" /> {t("s2p.profile.rates")}</Button>
          <Button variant="secondary" disabled={!p.ready} onClick={() => nav(`/inventory?tab=sims&supplier_id=${p.id}`)}><CardSim className="h-4 w-4" /> {t("s2p.profile.inventory")}</Button>
          {manage && p.ready && <Button variant="secondary" onClick={() => setAddingSim(true)}><Plus className="h-4 w-4" /> {t("inventory.s2pAdd.button")}</Button>}
          {manage && p.ready && <Button variant="secondary" onClick={() => nav(`/inventory?tab=loads&import=1&supplier_id=${p.id}`)}><Upload className="h-4 w-4" /> {t("s2p.profile.loadSims")}</Button>}
        </div>
        {addingSim && <AddS2PSimDialog s2pId={s2p.id} profileId={p.id} onClose={() => setAddingSim(false)} />}
      </div>
      {p.suppliers.length > 0 ? <div className="mt-4"><CoverageMap profile={p} compact /></div>
        : <div className="mt-4"><Alert tone="info">{t("s2p.profile.noSuppliers")}</Alert></div>}
      {outside.length > 0 && <div className="mt-3"><Alert tone="info">{t("s2p.profile.outside", { list: outside.join("; ") })}</Alert></div>}
      {sims > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          {SIM_ORDER.filter((k) => p.sims[k]).map((k) => (
            <span key={k} className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">{t(`inventory.status.${k}`)} <b className="tabular-nums">{p.sims[k]!.toLocaleString()}</b></span>
          ))}
        </div>
      )}
      {err && <div className="mt-3"><Alert>{err.message}</Alert></div>}
      {manage && (
        <div className="mt-4 flex flex-wrap gap-3 border-t border-slate-100 pt-3 text-sm">
          <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => setRenaming(true)}>{t("s2p.profile.rename")}</button>
          {p.status !== "active" && <button type="button" disabled={!p.ready} className="font-medium text-brand-ink hover:underline disabled:text-slate-400 disabled:no-underline" onClick={() => setStatus.set("active")}>{t("s2p.page.activate")}</button>}
          {p.status === "active" && <button type="button" className="font-medium text-slate-600 hover:underline" onClick={() => setStatus.set("suspended")}>{t("suppliers.page.suspend")}</button>}
          {sims === 0 && p.rate_cards === 0 && p.partners === 0 && (confirm
            ? <button type="button" className="font-medium text-red-700 hover:underline" onClick={() => remove.mutate()}>{t("s2p.profile.confirmDelete")}</button>
            : <button type="button" className="font-medium text-slate-500 hover:text-red-700 hover:underline" onClick={() => setConfirm(true)}>{t("s2p.profile.delete")}</button>)}
        </div>
      )}
      {setStatus.dialog}
      {renaming && <ProfileDialog s2p={s2p} profile={p} onClose={() => setRenaming(false)} onSaved={(saved) => { onSaved(saved); setRenaming(false); }} />}
    </section>
  );
}

/** New profile, or a profile's name, description and SIM types. */
function ProfileDialog({ s2p, profile, onClose, onSaved }: { s2p: S2P; profile?: Profile; onClose: () => void; onSaved: (s: S2P) => void }) {
  const t = useT();
  const [f, setF] = useState({ name: profile?.name ?? "", description: profile?.description ?? "", sim_types: profile?.sim_types ?? s2p.sim_types });
  const save = useMutation({
    mutationFn: () => profile
      ? call(api.PUT("/api/v1/s2p/{s2p_id}/profiles/{profile_id}", { params: { path: { s2p_id: s2p.id, profile_id: profile.id } }, body: f }))
      : call(api.POST("/api/v1/s2p/{s2p_id}/profiles", { params: { path: { s2p_id: s2p.id } }, body: f })),
    onSuccess: onSaved,
  });
  return (
    <Modal title={profile ? t("s2p.profile.renameTitle") : t("s2p.page.addProfile")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("s2p.profile.name")} hint={t("s2p.profile.nameHint")} value={f.name} required maxLength={80} autoFocus onChange={(e) => setF({ ...f, name: e.target.value })} />
        <label className="block text-sm"><span className="mb-1.5 block font-medium text-slate-700">{t("s2p.profile.description")}</span>
          <textarea rows={2} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" /></label>
        <div><span className="mb-1.5 block text-sm font-medium text-slate-700">{t("s2p.form.simTypes")}</span>
          <Chips options={SIM_TYPES} value={f.sim_types} onChange={(v) => setF({ ...f, sim_types: v })} label={(x) => t(`suppliers.sim.${x}`)} /></div>
        {!profile && <p className="text-xs text-slate-500">{t("s2p.profile.nextStep")}</p>}
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending} disabled={!f.name.trim() || f.sim_types.length === 0}>{profile ? t("common.save") : t("s2p.profile.create")}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The S2P's basic details, services and contract period. */
function DetailsForm({ s, onSaved, onCancel }: { s?: S2P; onSaved: (s: S2P) => void; onCancel: () => void }) {
  const t = useT();
  const countries = useCountries();
  const names = useGeoNames();
  const [f, setF] = useState<Form>(() => toForm(s));
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const options = useMemo(() => [{ value: "", label: "—" }, ...(countries.data ?? []).map((c) => ({ value: c.iso2, label: names.country(c) })).sort((a, b) => a.label.localeCompare(b.label))], [countries.data, names]);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, payment_terms_days: f.payment_terms_days === null || Number.isNaN(f.payment_terms_days) ? null : f.payment_terms_days };
      return s ? call(api.PUT("/api/v1/s2p/{s2p_id}", { params: { path: { s2p_id: s.id } }, body }))
        : call(api.POST("/api/v1/s2p", { body }));
    },
    onSuccess: onSaved,
  });
  const v = (k: keyof Form) => (f[k] as string | null) ?? "";
  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("s2p.form.basics")}</legend>
        <Field label={t("s2p.form.name")} value={v("name")} required maxLength={150} autoFocus onChange={(e) => set({ name: e.target.value })} />
        <Field label={t("suppliers.company.code")} hint={t("s2p.form.codeHint")} value={v("code")} required maxLength={14} onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
        <Field label={t("suppliers.company.legalName")} value={v("legal_name")} maxLength={200} onChange={(e) => set({ legal_name: e.target.value })} />
        <Select label={t("suppliers.company.country")} options={options} value={v("country_iso2")} onChange={(e) => set({ country_iso2: e.target.value })} />
        <Field label={t("s2p.form.contact")} value={v("contact_name")} maxLength={120} onChange={(e) => set({ contact_name: e.target.value })} />
        <Field label={t("s2p.form.email")} type="email" value={v("email")} onChange={(e) => set({ email: e.target.value })} />
        <Field label={t("s2p.form.phone")} value={v("phone")} maxLength={40} onChange={(e) => set({ phone: e.target.value })} />
        <Field label={t("suppliers.company.website")} value={v("website")} maxLength={255} onChange={(e) => set({ website: e.target.value })} />
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("s2p.form.servicesTerms")}</legend>
        <div><span className="mb-1.5 block text-sm font-medium text-slate-700">{t("s2p.form.services")}</span>
          <Chips options={SERVICES} value={f.services ?? []} onChange={(x) => set({ services: x })} label={(x) => t(`suppliers.service.${x}`)} /></div>
        <div><span className="mb-1.5 block text-sm font-medium text-slate-700">{t("suppliers.services.what")}</span>
          <Chips options={PLAN_TYPES} value={f.plan_types ?? (f.services?.some((x) => x !== "data") ? ["full"] : ["data"])}
            onChange={(x) => x.length && set({ plan_types: x })} label={(x) => t(x === "full" ? "suppliers.services.full" : "suppliers.services.dataOnly")} />
          <p className="mt-1 text-xs text-slate-500">{t("suppliers.services.pickBoth")}</p></div>
        <div><span className="mb-1.5 block text-sm font-medium text-slate-700">{t("s2p.form.simTypes")}</span>
          <Chips options={SIM_TYPES} value={f.sim_types ?? []} onChange={(x) => set({ sim_types: x })} label={(x) => t(`suppliers.sim.${x}`)} /></div>
        <Field label={t("suppliers.services.currency")} value={v("currency")} maxLength={3} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
        <Select label={t("suppliers.services.billing")} value={v("billing_model")} onChange={(e) => set({ billing_model: e.target.value })}
          options={[{ value: "", label: "—" }, ...BILLING.map((b) => ({ value: b, label: t(`suppliers.billing.${b}`) }))]} />
        <Field label={t("suppliers.services.terms")} type="number" min={0} max={365} value={f.payment_terms_days ?? ""}
          onChange={(e) => set({ payment_terms_days: e.target.value === "" ? null : Number(e.target.value) })} />
        <div />
        <Field label={t("s2p.form.contractStart")} type="date" value={v("contract_start")} onChange={(e) => set({ contract_start: e.target.value })} />
        <Field label={t("s2p.form.contractEnd")} type="date" value={v("contract_end")} onChange={(e) => set({ contract_end: e.target.value })} />
      </fieldset>
      <label className="block text-sm"><span className="mb-1.5 block font-medium text-slate-700">{t("suppliers.rates.notes")}</span>
        <textarea rows={3} maxLength={5000} value={v("notes")} onChange={(e) => set({ notes: e.target.value })}
          className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" /></label>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" busy={save.isPending}>{s ? t("common.save") : t("s2p.new.create")}</Button>
      </div>
    </form>
  );
}
