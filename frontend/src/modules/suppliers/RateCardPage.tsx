import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Copy, FileUp, Pencil, RotateCcw, Send, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx, fmtDate } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { NetworkSelect, nextNetwork, useAllNetworks } from "@/modules/geo/Networks";
import {
  ChangeChip, DownloadMenu, ModeChoice, NoDataChip, RATE_FIELDS, RateCell, StateBadge, SupplierRef, cardExportUrl, fmtDay, fmtRate, rateKeys,
  today, useEffectiveRates, useRateCard, useRateRights, type RateCardDetail, type RateField, type RateLine,
} from "./rates";
import { Facts, useSupplier, useSupplyLabel } from "./suppliers";
import { servedBy } from "./AddRatesDialog";
import { ImportRatesDialog } from "./ImportRatesDialog";
import { RateLiveConfirm } from "./RateLiveConfirm";

const KINDS = ["all", "new", "up", "down", "mixed", "removed", "same"] as const;

/** One version of a rate card: what it changes, and (while a draft) editing and publishing. */
export function RateCardPage() {
  const t = useT();
  const supplyLabel = useSupplyLabel();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { supplierId, cardId } = useParams();
  const rights = useRateRights();
  const sup = useSupplier(supplierId);
  const q = useRateCard(supplierId, cardId);
  const countries = useCountries();
  const names = useGeoNames();
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all");
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [reviving, setReviving] = useState(false);
  const live = useEffectiveRates(supplierId, today(), q.data?.supply_type ?? undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // ?import=1 (from "Start from: a rate file") opens the import straight away.
  const [params, setParams] = useSearchParams();
  const importing = params.get("import") === "1";
  const setImporting = (on: boolean) => setParams(on ? { import: "1" } : {}, { replace: true });

  const nameOf = (iso2: string) => { const c = countries.data?.find((x) => x.iso2 === iso2); return c ? names.country(c) : iso2; };
  const done = (c?: RateCardDetail) => {
    if (c) qc.setQueryData(rateKeys.card(supplierId!, c.id), c);
    void qc.invalidateQueries({ queryKey: rateKeys.all });
  };
  const path = { supplier_id: supplierId!, card_id: cardId! };
  const publish = useMutation({ mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}/publish", { params: { path }, body: { confirm_live: true } })), onSuccess: (c) => { done(c); setPublishing(false); } });
  const revive = useMutation({
    mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}/make-live", { params: { path }, body: { confirm_live: true } })),
    onSuccess: (n) => { done(n); setReviving(false); nav(`/suppliers/${supplierId}/rates/${n.id}`); },
  });
  const withdraw = useMutation({ mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}/withdraw", { params: { path } })), onSuccess: done });
  const remove = useMutation({ mutationFn: () => call(api.DELETE("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}", { params: { path } })), onSuccess: () => { done(); nav(`/suppliers/${supplierId}/rates`); } });

  const c = q.data;
  const all = useMemo(() => (c ? [...c.items, ...c.removed] : []), [c]);
  const shown = all
    .filter((l) => kind === "all" || l.change === kind)
    .map((l) => ({ ...l, cname: nameOf(l.country_iso2) }))
    .sort((a, b) => a.cname.localeCompare(b.cname) || a.network.localeCompare(b.network));

  if (q.isPending || sup.isPending) return <Spinner />;
  if (q.error || !c || !sup.data) return <Alert>{q.error?.message ?? sup.error?.message}</Alert>;
  const s = sup.data;
  const isDraft = c.status === "draft";
  // What publishing changes, one line per country (and network) that moves: each rate from → to.
  const moved = all.filter((l) => l.change !== "same");
  const liveLines = moved.map((l) => {
    const where = `${nameOf(l.country_iso2)}${l.network ? ` · ${l.network}` : ""}`;
    if (l.change === "removed") return `${where}: ${t("suppliers.rates.live.removed")}`;
    const parts = RATE_FIELDS.filter((f) => l.change === "new" ? l[f] != null : l.before?.[f] !== l[f])
      .map((f) => `${t(`suppliers.rates.field.${f}`)} ${l.change === "new" ? "" : `${fmtRate(l.before?.[f], c.currency)} → `}${fmtRate(l[f], c.currency)}`);
    return `${where}: ${parts.join(", ")}${l.change === "new" ? ` (${t("suppliers.rates.live.newRate")})` : ""}`;
  });
  const error = publish.error ?? withdraw.error ?? remove.error;
  // Making this (offline) version live again: each rate that moves from what is live today.
  const keyOf = (l: { country_iso2: string; mccmnc: string; network: string }) => `${l.country_iso2}|${l.mccmnc}|${l.network.trim().toLowerCase()}`;
  const nowLive = new Map((live.data?.lines ?? []).map((l) => [keyOf(l), l]));
  const mine = new Set(c.items.map(keyOf));
  const reviveIsos = [
    ...c.items.filter((l) => { const was = nowLive.get(keyOf(l)); return RATE_FIELDS.some((f) => (was?.[f] ?? null) !== (l[f] ?? null)); }).map((l) => l.country_iso2),
    ...(live.data?.lines ?? []).filter((l) => !mine.has(keyOf(l))).map((l) => l.country_iso2),
  ];
  const reviveLines = [
    ...c.items.flatMap((l) => {
      const was = nowLive.get(keyOf(l));
      const where = `${nameOf(l.country_iso2)}${l.network ? ` · ${l.network}` : ""}`;
      const parts = RATE_FIELDS.filter((f) => (was?.[f] ?? null) !== (l[f] ?? null))
        .map((f) => `${t(`suppliers.rates.field.${f}`)} ${fmtRate(was?.[f], c.currency)} → ${fmtRate(l[f], c.currency)}`);
      return parts.length ? [`${where}: ${parts.join(", ")}${was ? "" : ` (${t("suppliers.rates.live.newRate")})`}`] : [];
    }),
    ...(live.data?.lines ?? []).filter((l) => !mine.has(keyOf(l)))
      .map((l) => `${nameOf(l.country_iso2)}${l.network ? ` · ${l.network}` : ""}: ${t("suppliers.rates.live.removed")}`),
  ];

  return (
    <>
      <Link to={`/suppliers/${s.id}/rates`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t("suppliers.rates.back", { name: s.short_name || s.name })}</Link>
      <PageHeader refresh
        title={`${t("suppliers.rates.version")} ${c.version}${c.name ? ` · ${c.name}` : ""}`}
        subtitle={`${t("suppliers.rates.cardSubtitle", { supplier: s.name, date: fmtDay(c.effective_from) })}${supplyLabel(s.supply_types, c.supply_type)}`}
        actions={!editing && (
          <>
            <DownloadMenu href={cardExportUrl(s.id, c.id)} />
            {rights.manage && isDraft && (
              confirmDelete
                ? <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("suppliers.rates.confirmDelete")}</Button>
                : <Button variant="secondary" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" /> {t("suppliers.rates.deleteDraft")}</Button>
            )}
            {rights.manage && isDraft && <Button variant="secondary" onClick={() => setImporting(true)}><FileUp className="h-4 w-4" /> {t("suppliers.rates.importFile")}</Button>}
            {rights.manage && isDraft && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> {t("common.edit")}</Button>}
            {rights.manage && isDraft && <Button disabled={!c.can_publish} onClick={() => setPublishing(true)}><Send className="h-4 w-4" /> {t("suppliers.rates.publish")}</Button>}
            {rights.manage && c.state === "superseded" && <Button onClick={() => { revive.reset(); setReviving(true); }}><RotateCcw className="h-4 w-4" /> {t("suppliers.rates.makeLive")}</Button>}
            {rights.manage && c.state === "scheduled" && <Button variant="danger" busy={withdraw.isPending} onClick={() => withdraw.mutate()}><Undo2 className="h-4 w-4" /> {t("suppliers.rates.withdraw")}</Button>}
          </>
        )}
      />
      <div className="mb-5 flex flex-wrap items-center gap-2 text-sm"><StateBadge state={c.state} /><span className="text-xs text-slate-500">{t(`suppliers.rates.stateHint.${c.state}`)}</span></div>
      {error && <div className="mb-4"><Alert>{error.message}</Alert></div>}
      {c.warnings.length > 0 && (
        <div className="mb-4 space-y-2">
          {c.warnings.map((w) => (
            <div key={w} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t(`suppliers.rates.cardWarn.${w}`, { count: c.changes.removed ?? 0 })}
            </div>
          ))}
        </div>
      )}

      {editing ? (
        <CardEditor card={c} supplierId={s.id} coverage={servedBy(s)} onDone={(saved) => { if (saved) done(saved); setEditing(false); }} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[20rem_1fr]">
          <Card title={t("suppliers.rates.details")} className="self-start">
            <Facts rows={[
              [t("suppliers.rates.effective"), fmtDay(c.effective_from)],
              [t("suppliers.rates.kind"), t(`suppliers.rates.mode.${c.mode}`)],
              [t("suppliers.rates.currency"), c.currency],
              [t("suppliers.rates.lines"), `${c.lines} · ${t("suppliers.rates.countriesShort", { count: c.countries })}`],
              [t("suppliers.rates.source"), `${t(`suppliers.rates.sourceKind.${c.source}`)}${c.source_file ? ` · ${c.source_file}` : ""}`],
              [t("suppliers.rates.created"), `${fmtDate(c.created_at)}${c.created_by ? ` · ${c.created_by}` : ""}`],
              [t("suppliers.rates.published"), c.published_at ? `${fmtDate(c.published_at)}${c.published_by ? ` · ${c.published_by}` : ""}` : null],
            ]} />
            {c.notes && <p className="mt-4 whitespace-pre-line rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{c.notes}</p>}
          </Card>
          <Card>
            <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label={t("suppliers.rates.filterChanges")}>
              {KINDS.filter((k) => k === "all" || c.changes[k]).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                  className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1", kind === k ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
                  {k === "all" ? t("suppliers.list.all") : t(`suppliers.rates.change.${k}`)}
                  <span className="tabular-nums opacity-70">{k === "all" ? all.length : c.changes[k]}</span>
                </button>
              ))}
            </div>
            <p className="mb-3 text-xs text-slate-500">{t("suppliers.rates.comparedTo")}</p>
            <div className="-mx-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                    <th className="px-2 py-2">{t("suppliers.rates.changeLabel")}</th>
                    {RATE_FIELDS.map((f) => <th key={f} className="px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map((l, i) => (
                    <tr key={i} className={cx(l.change === "removed" && "bg-slate-50/70")}>
                      <td className="px-2 py-2">
                        <span className="inline-flex items-center gap-2"><Flag iso2={l.country_iso2} className="h-3 w-4" /><span className={cx("font-medium", l.change === "removed" ? "text-slate-500 line-through" : "text-slate-900")}>{l.cname}</span></span>
                        {(l.network || l.mccmnc) && <span className="block pl-6 text-xs text-slate-500">{l.network} <span className="font-mono">{l.mccmnc}</span></span>}
                        {(l.supplier_ref || (l.warnings ?? []).includes("no_data_rate")) && (
                          <span className="flex flex-wrap items-center gap-1.5 pl-6">
                            <SupplierRef value={l.supplier_ref} />
                            {l.change !== "removed" && (l.warnings ?? []).includes("no_data_rate") && <NoDataChip />}
                          </span>
                        )}
                        {(l.warnings ?? []).some((w) => w !== "no_data_rate") && <span className="block pl-6 text-[0.7rem] text-amber-700">{l.warnings!.filter((w) => w !== "no_data_rate").map((w) => t(`suppliers.rates.warn.${w}`)).join(" · ")}</span>}
                      </td>
                      <td className="px-2 py-2"><ChangeChip kind={l.change} /></td>
                      {RATE_FIELDS.map((f) => (
                        <td key={f} className="px-2 py-2">
                          {l.change === "removed"
                            ? <RateCell value={l.before?.[f]} currency={c.currency} />
                            : <RateCell value={l[f]} before={l.before?.[f]} pct={l.pct?.[f]} currency={c.currency} changed={l.change !== "new"} />}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={6} className="py-8 text-center text-slate-500">{t("suppliers.rates.noLines")}</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {importing && rights.manage && isDraft && <ImportRatesDialog supplier={s} draft={c} onClose={() => setImporting(false)} />}
      {reviving && (
        <RateLiveConfirm supplierId={s.id} supplierName={s.name} countries={reviveIsos.length ? reviveIsos : ["--"]} lines={reviveLines.length ? reviveLines : [t("suppliers.rates.live.unchanged")]}
          busy={revive.isPending} error={revive.error?.message} onConfirm={() => revive.mutate()} onClose={() => setReviving(false)}>
          <p className="text-sm text-slate-700">{t("suppliers.rates.makeLiveIntro", { version: c.version })}</p>
        </RateLiveConfirm>
      )}
      {publishing && (
        <RateLiveConfirm supplierId={s.id} supplierName={s.name} countries={moved.map((l) => l.country_iso2)} lines={liveLines}
          busy={publish.isPending} error={publish.error?.message} onConfirm={() => publish.mutate()} onClose={() => setPublishing(false)}>
          <p className="text-sm text-slate-700">{t("suppliers.rates.publishIntro", { date: fmtDay(c.effective_from) })}</p>
          <ul className="flex flex-wrap gap-2 text-sm">
            {(["new", "up", "down", "mixed", "removed"] as const).filter((k) => c.changes[k]).map((k) => (
              <li key={k} className="inline-flex items-center gap-1"><ChangeChip kind={k} /><span className="tabular-nums">{c.changes[k]}</span></li>
            ))}
          </ul>
          {c.warnings.includes("backdated") && <Alert>{t("suppliers.rates.cardWarn.backdated")}</Alert>}
          {c.mode === "full" && (c.changes.removed ?? 0) > 0 && <Alert>{t("suppliers.rates.cardWarn.full_removes", { count: c.changes.removed ?? 0 })}</Alert>}
          <p className="text-xs text-slate-500">{t("suppliers.rates.publishFixed")}</p>
        </RateLiveConfirm>
      )}
    </>
  );
}

type Row = { key: number; country_iso2: string; network: string; mccmnc: string; notes: string; supplier_ref: string } & Record<RateField, string>;

const toRow = (l: RateLine, key: number): Row => ({
  key, country_iso2: l.country_iso2, network: l.network, mccmnc: l.mccmnc, notes: l.notes ?? "", supplier_ref: l.supplier_ref ?? "",
  ...Object.fromEntries(RATE_FIELDS.map((f) => [f, l[f] == null ? "" : String(l[f])])) as Record<RateField, string>,
});

/** Edit a draft: its details and every line, in a grid. */
function CardEditor({ card, supplierId, coverage, onDone }: { card: RateCardDetail; supplierId: string; coverage: string[] | null; onDone: (saved?: RateCardDetail) => void }) {
  const t = useT();
  const countries = useCountries();
  const names = useGeoNames();
  const networks = useAllNetworks();
  const [head, setHead] = useState({ name: card.name ?? "", mode: card.mode as "full" | "partial", effective_from: card.effective_from, currency: card.currency, notes: card.notes ?? "" });
  const [rows, setRows] = useState<Row[]>(() => card.items.map(toRow));
  const [nextKey, setNextKey] = useState(card.items.length + 1);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState("");
  const options = useMemo(() => (countries.data ?? []).map((c) => ({ iso2: c.iso2, name: names.country(c) })).sort((a, b) => a.name.localeCompare(b.name)), [countries.data, names]);
  const served = useMemo(() => new Set(coverage ?? []), [coverage]);
  const addable = coverage ? options.filter((o) => served.has(o.iso2)) : options;
  const nameOf = (iso2: string) => options.find((o) => o.iso2 === iso2)?.name ?? iso2;

  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}", {
      params: { path: { supplier_id: supplierId, card_id: card.id } },
      body: {
        ...head, name: head.name || null, notes: head.notes || null,
        lines: rows.map((r) => ({
          country_iso2: r.country_iso2, network: r.network, mccmnc: r.mccmnc, notes: r.notes || null, supplier_ref: r.supplier_ref.trim() || null,
          ...Object.fromEntries(RATE_FIELDS.map((f) => [f, r[f].trim() === "" ? null : Number(r[f].replace(",", "."))])),
        })),
      },
    })),
    onSuccess: (saved) => onDone(saved),
  });
  const bad = rows.some((r) => RATE_FIELDS.some((f) => r[f].trim() !== "" && !(Number(r[f].replace(",", ".")) >= 0)));
  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // Another line for the same country, to price one more network separately.
  const takenFor = (r: Row) => new Set(rows.filter((x) => x.key !== r.key && x.country_iso2 === r.country_iso2).map((x) => x.network.trim().toLowerCase()));
  const nextFor = (r: Row) => nextNetwork(networks.get(r.country_iso2) ?? [], new Set([...takenFor(r), r.network.trim().toLowerCase()]));
  const addNetwork = (r: Row) => {
    const next = nextFor(r);
    if (!next) return;
    const copy: Row = { ...r, key: nextKey, network: next?.name ?? "", mccmnc: next?.mccmnc.length === 1 ? next.mccmnc[0]! : "", notes: "" };
    setRows((rs) => rs.flatMap((x) => (x.key === r.key ? [x, copy] : [x])));
    setNextKey(nextKey + 1);
  };
  const n = filter.trim().toLowerCase();
  const visible = rows.filter((r) => !n || `${nameOf(r.country_iso2)} ${r.network} ${r.mccmnc}`.toLowerCase().includes(n));
  const input = "w-full rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

  return (
    <div className="space-y-4">
      <Card title={t("suppliers.rates.details")}>
        <div className="grid gap-4 lg:grid-cols-2">
          <ModeChoice value={head.mode} onChange={(mode) => setHead({ ...head, mode })} />
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.effective")}</span>
              <input type="date" value={head.effective_from} onChange={(e) => setHead({ ...head, effective_from: e.target.value })} className={input} /></label>
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.currency")}</span>
              <input value={head.currency} maxLength={3} onChange={(e) => setHead({ ...head, currency: e.target.value.toUpperCase() })} className={cx(input, "font-mono uppercase")} /></label>
            <label className="col-span-2 text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.name")}</span>
              <input value={head.name} maxLength={120} onChange={(e) => setHead({ ...head, name: e.target.value })} className={input} /></label>
          </div>
          <label className="text-sm lg:col-span-2"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.notes")}</span>
            <textarea rows={2} value={head.notes} maxLength={2000} onChange={(e) => setHead({ ...head, notes: e.target.value })} className={input} /></label>
        </div>
      </Card>
      <Card title={t("suppliers.rates.linesTitle", { count: rows.length })} actions={
        <div className="flex items-center gap-2">
          <select value={adding} onChange={(e) => {
            const iso2 = e.target.value;
            if (!iso2) return;
            setRows([{ key: nextKey, country_iso2: iso2, network: "", mccmnc: "", notes: "", supplier_ref: rows.find((x) => x.country_iso2 === iso2)?.supplier_ref ?? "", data_per_mb: "", sms: "", voice_mo: "", voice_mt: "" }, ...rows]);
            setNextKey(nextKey + 1);
            setAdding("");
          }} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm" aria-label={t("suppliers.rates.addCountry")}>
            <option value="">{t("suppliers.rates.addCountry")}</option>
            {addable.map((o) => <option key={o.iso2} value={o.iso2}>{o.name}</option>)}
          </select>
        </div>
      }>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("suppliers.rates.search")} className={cx(input, "mb-3 max-w-xs")} />
        {head.mode === "partial" && <p className="mb-3 text-xs text-slate-500">{t("suppliers.rates.partialBlank")}</p>}
        <div className="-mx-2 max-h-[60vh] overflow-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                <th className="px-2 py-2">{t("suppliers.rates.network")}</th>
                <th className="w-24 px-2 py-2">MCCMNC</th>
                <th className="w-32 px-2 py-2">{t("suppliers.rates.ref")}</th>
                {RATE_FIELDS.map((f) => <th key={f} className="w-28 px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                <th className="w-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((r) => (
                <tr key={r.key}>
                  <td className="whitespace-nowrap px-2 py-1.5"><span className="inline-flex items-center gap-2"><Flag iso2={r.country_iso2} className="h-3 w-4" />{nameOf(r.country_iso2)}</span></td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1">
                      <NetworkSelect iso2={r.country_iso2} value={r.network} mccmnc={r.mccmnc} networks={networks} taken={takenFor(r)}
                        onChange={(p) => set(r.key, p)} className={input} />
                      {(() => {
                        const next = (networks.get(r.country_iso2)?.length ?? 0) > 1 ? nextFor(r) : undefined;
                        return next ? (
                          <button type="button" title={t("suppliers.rates.copyRow", { name: next.name })} aria-label={t("suppliers.rates.copyRow", { name: next.name })} onClick={() => addNetwork(r)}
                            className="shrink-0 rounded p-1 text-slate-400 hover:bg-brand/5 hover:text-brand-ink"><Copy className="h-4 w-4" /></button>
                        ) : <span className="w-6 shrink-0" />;
                      })()}
                    </div>
                  </td>
                  <td className="px-2 py-1.5"><input value={r.mccmnc} maxLength={6} inputMode="numeric" onChange={(e) => set(r.key, { mccmnc: e.target.value.replace(/\D/g, "") })} className={cx(input, "font-mono")} /></td>
                  <td className="px-2 py-1.5"><input value={r.supplier_ref} maxLength={64} aria-label={t("suppliers.rates.ref")}
                    onChange={(e) => { const v = e.target.value; setRows((rs) => rs.map((x) => (x.country_iso2 === r.country_iso2 ? { ...x, supplier_ref: v } : x))); }}
                    className={cx(input, "font-mono", !r.supplier_ref.trim() && "border-amber-300")} /></td>
                  {RATE_FIELDS.map((f) => {
                    const invalid = r[f].trim() !== "" && !(Number(r[f].replace(",", ".")) >= 0);
                    return <td key={f} className="px-2 py-1.5"><input value={r[f]} inputMode="decimal" onChange={(e) => set(r.key, { [f]: e.target.value })} aria-invalid={invalid}
                      className={cx(input, "text-right tabular-nums", invalid && "border-red-400 bg-red-50")} /></td>;
                  })}
                  <td className="px-1"><button type="button" aria-label={t("suppliers.rates.removeLine")} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><X className="h-4 w-4" /></button></td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-slate-500">{t("suppliers.rates.noLines")}</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => onDone()}>{t("common.cancel")}</Button>
        <Button busy={save.isPending} disabled={bad} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </div>
  );
}
