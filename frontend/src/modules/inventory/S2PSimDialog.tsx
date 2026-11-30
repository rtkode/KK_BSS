import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Layers } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, Spinner, cx } from "@/ui";
import { colorOf, useS2PList } from "@/modules/s2p/s2p";
import { Iccid, invKeys, offeredServices, useServiceName, type Form } from "./inventory";

const clean = (s: string) => s.replace(/[\s-]/g, "").replace(/F$/i, "");
const iccidOk = (s: string) => /^\d{18,22}$/.test(s);
const imsiOk = (s: string) => s === "" || /^\d{14,15}$/.test(s);

/**
 * Add SIMs of a SIM service provider by hand. Pick the provider and one of its profiles (buttons,
 * not a long supplier list), then type one ICCID (and optionally the IMSI) per supplier of the
 * profile, in the profile's order. "Save and add next" keeps the choices for the next SIM.
 */
export function AddS2PSimDialog({ onClose, s2pId, profileId }: { onClose: () => void; s2pId?: string; profileId?: string }) {
  const t = useT();
  const qc = useQueryClient();
  const serviceName = useServiceName();
  const list = useS2PList();
  const [pick, setPick] = useState({ s2p: s2pId ?? "", profile: profileId ?? "" });
  const [form, setForm] = useState<Form>("esim");
  const [service, setService] = useState<"F" | "D">("D");
  const [lot, setLot] = useState("");
  const [iccids, setIccids] = useState<string[]>([]);
  const [imsis, setImsis] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const first = useRef<HTMLInputElement>(null);

  const providers = useMemo(() => (list.data ?? []).filter((s) => s.profiles.some((p) => p.ready)), [list.data]);
  const s2p = providers.find((s) => s.id === pick.s2p) ?? (providers.length === 1 ? providers[0] : undefined);
  const profiles = (s2p?.profiles ?? []).filter((p) => p.ready);
  const profile = profiles.find((p) => p.id === pick.profile) ?? (profiles.length === 1 ? profiles[0] : undefined);
  const parts = [...(profile?.suppliers ?? [])].sort((a, b) => a.slot - b.slot);

  // Defaults from the provider: its SIM type and the plans it offers (data only first).
  const offered = offeredServices(s2p);
  useEffect(() => {
    if (!s2p) return;
    if (s2p.sim_types.length === 1) setForm(s2p.sim_types[0] as Form);
    setService(offeredServices(s2p)[0] ?? "D");
  }, [s2p]);
  useEffect(() => { setIccids(parts.map(() => "")); setImsis(parts.map(() => "")); first.current?.focus(); }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const codes = iccids.map(clean);
  const dup = codes.filter((c) => c).length !== new Set(codes.filter((c) => c)).size;
  const ready = !!profile && parts.length > 0 && codes.length === parts.length && codes.every(iccidOk) && !dup && imsis.every((x) => imsiOk(x.trim()));

  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/inventory/sims", {
      body: {
        iccid: codes[0]!, more_iccids: codes.slice(1), slot_imsis: imsis.map((x) => x.trim() || null),
        supplier_id: profile!.id, form_factor: form, service_type: service, status: "available", lot: lot.trim() || null,
      } as never,
    })),
    onSuccess: (sim) => {
      void qc.invalidateQueries({ queryKey: invKeys.all });
      setAdded((a) => [sim.iccid, ...a]);
      setIccids(parts.map(() => ""));
      setImsis(parts.map(() => ""));
      first.current?.focus();
    },
  });

  const input = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";
  const chip = (on: boolean) => cx("rounded-xl px-3 py-2 text-left text-sm ring-1 transition", on ? "bg-violet-50 ring-violet-400" : "bg-white ring-slate-200 hover:ring-slate-300");

  return (
    <Modal title={t("inventory.s2pAdd.title")} onClose={() => onClose()} wide="xl">
      {list.isPending ? <Spinner /> : providers.length === 0 ? <Alert tone="info">{t("inventory.s2pAdd.none")}</Alert> : (
        <div className="space-y-5">
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.s2pAdd.provider")}</h3>
            <div className="flex flex-wrap gap-2">
              {providers.map((s) => (
                <button key={s.id} type="button" aria-pressed={s.id === s2p?.id} onClick={() => setPick({ s2p: s.id, profile: "" })} className={chip(s.id === s2p?.id)}>
                  <span className="flex items-center gap-2 font-medium text-slate-900"><Layers className="h-4 w-4 text-violet-600" />{s.name}</span>
                  <span className="block font-mono text-xs text-slate-500">{s.code}</span>
                </button>
              ))}
            </div>
          </section>

          {s2p && (
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.s2pAdd.profile")}</h3>
              <div className="flex flex-wrap gap-2">
                {profiles.map((p) => (
                  <button key={p.id} type="button" aria-pressed={p.id === profile?.id} onClick={() => setPick({ ...pick, s2p: s2p.id, profile: p.id })} className={chip(p.id === profile?.id)}>
                    <span className="block font-medium text-slate-900">{p.name}</span>
                    <span className="block text-xs text-slate-500">{t("inventory.s2pAdd.iccidsPerSim", { count: p.suppliers.length })} · {p.suppliers.map((x) => x.name).join(", ")}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {profile && (
            <section className="rounded-2xl border border-slate-200 p-4">
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label={t("inventory.import.simType")}>
                  {(["esim", "psim"] as const).map((x) => (
                    <button key={x} type="button" aria-pressed={form === x} onClick={() => setForm(x)}
                      className={cx("rounded-md px-3 py-1 text-sm font-medium", form === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-600")}>{t(`inventory.form.${x}`)}</button>
                  ))}
                </div>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label={t("inventory.import.service")}>
                  {offered.map((x) => (
                    <button key={x} type="button" aria-pressed={service === x} onClick={() => setService(x)}
                      className={cx("rounded-md px-3 py-1 text-sm font-medium", service === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-600")}>{serviceName(x)}</button>
                  ))}
                </div>
                <input value={lot} onChange={(e) => setLot(e.target.value)} maxLength={100} placeholder={t("inventory.s2pAdd.lot")} aria-label={t("inventory.s2pAdd.lot")}
                  className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              </div>
              <div className="space-y-2">
                {parts.map((x, i) => {
                  const v = codes[i] ?? "";
                  const bad = v !== "" && (!iccidOk(v) || codes.indexOf(v) !== i);
                  const badImsi = !imsiOk((imsis[i] ?? "").trim());
                  return (
                    <div key={x.supplier_id} className="grid items-start gap-2 sm:grid-cols-[13rem_minmax(0,1fr)_12rem]">
                      <div className="flex items-center gap-2 pt-2 text-sm">
                        <span className="size-3 shrink-0 rounded-sm" style={{ background: colorOf(x.slot) }} />
                        <span className="min-w-0"><span className="block truncate font-medium text-slate-900">{x.name}</span><span className="text-xs text-slate-500">ICCID {x.slot}</span></span>
                      </div>
                      <label className="block">
                        <span className="sr-only">ICCID {x.slot} · {x.name}</span>
                        <input ref={i === 0 ? first : undefined} value={iccids[i] ?? ""} inputMode="numeric" placeholder={t("inventory.s2pAdd.iccidOf", { name: x.name })}
                          onChange={(e) => setIccids((a) => a.map((y, j) => (j === i ? e.target.value : y)))}
                          onKeyDown={(e) => { if (e.key === "Enter" && ready && !save.isPending) save.mutate(); }}
                          className={cx(input, "font-mono", bad && "border-red-400 bg-red-50")} />
                        {bad && <span className="mt-0.5 block text-xs text-red-600">{codes.indexOf(v) !== i ? t("inventory.s2pAdd.same") : t("inventory.s2pAdd.badIccid")}</span>}
                      </label>
                      <label className="block">
                        <span className="sr-only">IMSI · {x.name}</span>
                        <input value={imsis[i] ?? ""} inputMode="numeric" placeholder={t("inventory.s2pAdd.imsi")}
                          onChange={(e) => setImsis((a) => a.map((y, j) => (j === i ? e.target.value.replace(/\D/g, "") : y)))}
                          className={cx(input, "font-mono", badImsi && "border-red-400 bg-red-50")} />
                      </label>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-xs text-slate-500">{t("inventory.s2pAdd.hint")}</p>
            </section>
          )}

          {save.error && <Alert>{save.error.message}</Alert>}
          {added.length > 0 && (
            <div className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">
              <span className="inline-flex items-center gap-1.5 font-medium"><CheckCircle2 className="h-4 w-4" /> {t("inventory.s2pAdd.added", { count: added.length })}</span>
              <span className="ml-2 text-emerald-800">{added.slice(0, 3).map((x) => <Iccid key={x} value={x} className="mr-3 text-xs" />)}</span>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <Button variant="secondary" onClick={() => onClose()}>{added.length ? t("common.done") : t("common.cancel")}</Button>
            <Button disabled={!ready} busy={save.isPending} onClick={() => save.mutate()}>{t("inventory.s2pAdd.save")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
