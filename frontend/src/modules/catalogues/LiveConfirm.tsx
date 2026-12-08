import { CheckCircle2, Rocket, ShieldAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal } from "@/ui";
import { money, sizeLabel, type CatalogueDetail, type Service } from "./catalogues";

export type LiveKind = "publish" | "update" | "recost";

/** The bits of a bundle the summary compares: what it is, its price, and whether it's on sale. */
export type LiveRow = {
  id: string | null; service: Service; data_amount: number; data_unit: "MB" | "GB"; voice_minutes: number | null;
  sms_count: number | null; validity_days: number; price: number | null; is_active: boolean;
};
export type LiveForm = {
  name: string; description: string; image_url: string; icon: string; is_popular: boolean; is_favorite: boolean;
  kind: string; supplier_id: string | null; countries: string[];
};
type T = ReturnType<typeof useT>;

const MAX_LINES = 10;
const same = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) < 0.005);

function label(t: T, b: Pick<LiveRow, "service" | "data_amount" | "data_unit" | "validity_days" | "voice_minutes" | "sms_count">) {
  const extra = b.service === "full" ? ` + ${t("catalogues.live.voiceSms", { minutes: b.voice_minutes ?? 0, sms: b.sms_count ?? 0 })}` : "";
  return `${sizeLabel(b)}${extra} · ${t("catalogues.days", { count: b.validity_days })}`;
}

/** What customers will see change, in plain lines, so the person confirming knows what they approve. */
export function liveChanges(t: T, kind: LiveKind, saved: CatalogueDetail | undefined, form: LiveForm, rows: LiveRow[], currency: string,
  countryName: (iso: string) => string): string[] {
  const price = (v: number | null | undefined) => money(v, currency);
  const onSale = rows.filter((r) => r.is_active);
  if (kind === "recost") return [];
  if (kind === "publish" || !saved) {
    return [
      t("catalogues.live.goesOnSale", { count: onSale.length }),
      ...onSale.map((r) => `${label(t, r)}: ${price(r.price)}`),
    ];
  }
  const out: string[] = [];
  if (form.name.trim() !== saved.name) out.push(t("catalogues.live.renamed", { from: saved.name, to: form.name.trim() }));
  const details = ([
    ["description", (form.description || null) !== (saved.description ?? null)],
    ["image", (form.image_url || null) !== (saved.image_url ?? null)],
    ["icon", (form.icon || null) !== (saved.icon ?? null)],
    ["tags", form.is_popular !== saved.is_popular || form.is_favorite !== saved.is_favorite],
    ["kind", form.kind !== saved.kind],
    ["supplier", (form.supplier_id || null) !== (saved.supplier_id || null)],
  ] as const).filter(([, changed]) => changed).map(([k]) => t(`catalogues.live.field.${k}`));
  if (details.length) out.push(t("catalogues.live.details", { list: details.join(", ") }));
  const before = new Set(saved.countries);
  const after = new Set(form.countries);
  const added = form.countries.filter((i) => !before.has(i));
  const gone = saved.countries.filter((i) => !after.has(i));
  if (added.length) out.push(t("catalogues.live.countriesAdded", { list: added.map(countryName).join(", ") }));
  if (gone.length) out.push(t("catalogues.live.countriesRemoved", { list: gone.map(countryName).join(", ") }));

  const old = new Map(saved.items.map((b) => [b.id, b]));
  const kept = new Set<string>();
  for (const r of rows) {
    const was = r.id ? old.get(r.id) : undefined;
    if (!was) {
      if (r.is_active) out.push(t("catalogues.live.newBundle", { bundle: label(t, r), price: price(r.price) }));
      continue;
    }
    kept.add(was.id);
    const wasLabel = label(t, { ...was, voice_minutes: was.voice_minutes ?? null, sms_count: was.sms_count ?? null });
    const nowLabel = label(t, r);
    if (r.is_active && !was.is_active) out.push(t("catalogues.live.switchedOn", { bundle: nowLabel, price: price(r.price) }));
    else if (!r.is_active && was.is_active) out.push(t("catalogues.live.switchedOff", { bundle: wasLabel }));
    if (nowLabel !== wasLabel) out.push(t("catalogues.live.bundleChanged", { from: wasLabel, to: nowLabel }));
    if (!same(r.price, was.price) && (r.is_active || was.is_active)) {
      out.push(t("catalogues.live.priceChanged", { bundle: nowLabel, from: price(was.price), to: price(r.price) }));
    }
  }
  for (const b of saved.items) {
    if (!kept.has(b.id) && b.is_active) out.push(t("catalogues.live.removed", { bundle: label(t, { ...b, voice_minutes: b.voice_minutes ?? null, sms_count: b.sms_count ?? null }) }));
  }
  return out;
}

/**
 * A firm confirmation before anything reaches customers: the changes in plain lines, a tick
 * that the person is allowed to put them on sale, and the catalogue's name typed in.
 */
export function LiveConfirm({ kind, name, lines, below, drift, busy, error, onConfirm, onClose }: {
  kind: LiveKind; name: string; lines: string[]; below: number; drift?: number; busy: boolean; error?: string | null;
  onConfirm: () => void; onClose: () => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const nameOk = typed.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();
  const ready = nameOk && agree;
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !busy) onConfirm(); };
  const head = kind === "publish" ? lines[0] : null;
  const list = kind === "publish" ? lines.slice(1) : lines;
  const shown = list.slice(0, MAX_LINES);
  return (
    <Modal title={t(`catalogues.live.title.${kind}`)} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <div className="flex gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <p>{t(`catalogues.live.intro.${kind}`, { name, count: drift ?? 0 })}</p>
        </div>
        {kind !== "recost" && (
          <div className="rounded-xl border border-slate-200 p-4">
            <p className="text-sm font-medium text-slate-800">{head ?? t("catalogues.live.whatChanges")}</p>
            {shown.length ? (
              <ul className="mt-2 space-y-1 text-sm text-slate-700" data-testid="live-changes">
                {shown.map((l, i) => <li key={i} className="flex gap-2"><span className="text-slate-400">•</span><span>{l}</span></li>)}
                {list.length > shown.length && <li className="text-slate-500">{t("catalogues.live.more", { count: list.length - shown.length })}</li>}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-slate-500">{t("catalogues.live.noVisible")}</p>
            )}
            {below > 0 && <p className="mt-3 text-sm font-medium text-red-700">{t("catalogues.live.below", { count: below })}</p>}
          </div>
        )}
        <div className="rounded-xl border border-slate-200 p-4">
          <Field label={t("catalogues.live.typeName", { name })} name="confirm_catalogue_name" autoComplete="off" spellCheck={false}
            value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name}
            trailing={nameOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
          <div className="mt-3">
            <Check label={t("catalogues.live.agree")} checked={agree} onChange={setAgree} />
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={busy} disabled={!ready}><Rocket className="size-4" />{t(`catalogues.live.go.${kind}`)}</Button>
        </div>
      </form>
    </Modal>
  );
}
