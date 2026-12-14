import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, CircleAlert, Copy, FileSpreadsheet, Plus, RefreshCw, Sparkles, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Card, Modal, Spinner, cx, fmtDate } from "@/ui";
import { partnerKeys, type Partner } from "./partners";
import { CardStatus, RATE_FIELDS, fmtMarkup, prKeys, usePartnerRates, type PartnerCard, type PartnerRates, type RateField } from "./rates";

/** How many lines a 409 says sell below cost (["below_cost:<n>", ...]), else 0. */
export function belowCost(e: unknown): number {
  if (!(e instanceof ApiError) || e.status !== 409 || !Array.isArray(e.detail)) return 0;
  const m = /^below_cost:(\d+)$/.exec(String(e.detail[0] ?? ""));
  return m ? Number(m[1]) : 0;
}

/** A partner's rate cards: the active one first, building a new one, importing one. Used on the
 * partner page (Rate cards tab) and in the setup wizard's rate card step. */
export function PartnerRatesPanel({ p, compact }: { p: Partner; compact?: boolean }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = usePartnerRates(p.id);
  const [dialog, setDialog] = useState<null | "build" | "import">(null);
  const copy = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/{card_id}/copy", { params: { path: { tenant_id: p.id, card_id: id } }, body: { refresh_costs: true } })),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: prKeys.all }); nav(`/network/${p.id}/rate-cards/${c.id}`); },
  });
  // The suppliers' rates changed under the card in use: a new version on today's costs, same
  // margins, replacing it at once. Only the account above the partner can do it.
  const update = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/{card_id}/update-rates", { params: { path: { tenant_id: p.id, card_id: id } }, body: { accept_below_cost: accept } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: prKeys.all }); void qc.invalidateQueries({ queryKey: partnerKeys.all }); },
  });
  const updateBelow = belowCost(update.error);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const active = d.cards.find((c) => c.status === "active");
  const others = d.cards.filter((c) => c !== active);
  const manage = d.can_manage;
  const open = (c: PartnerCard) => nav(`/network/${p.id}/rate-cards/${c.id}`);

  return (
    <div className="space-y-4">
      {!active && (
        <div className="flex items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="flex-1">{p.status === "onboarding" ? t("prates.panel.noneOnboarding") : t("prates.panel.noneLive")}</span>
        </div>
      )}
      <Card title={t("prates.panel.title")}
        actions={manage ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setDialog("import")}><UploadCloud className="size-4" />{t("prates.panel.import")}</Button>
            <Button onClick={() => setDialog("build")}><Plus className="size-4" />{t("prates.panel.build")}</Button>
          </div>
        ) : undefined}>
        <p className="-mt-1 mb-4 text-sm text-slate-500">
          {d.source === "suppliers" ? t("prates.panel.introSuppliers") : t("prates.panel.introParent")}
        </p>
        {active && active.cost_changes > 0 && (
          <div className="mb-4 flex flex-wrap items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200" data-testid="rates-changed">
            <RefreshCw className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t(d.source === "suppliers" ? "prates.panel.changedSuppliers" : "prates.panel.changedParent", { count: active.cost_changes, version: active.version })}</p>
              {active.new_lines > 0 && <p className="mt-0.5 font-medium">{t("prates.panel.newLines", { count: active.new_lines })}</p>}
              <p className="mt-0.5 text-amber-800">{manage ? t("prates.panel.changedHint") : t("prates.panel.changedAbove")}</p>
              {updateBelow > 0 && <p className="mt-1 font-medium text-red-700">{t("prates.panel.updateBelow", { count: updateBelow })}</p>}
              {update.error && !updateBelow && <div className="mt-2"><Alert>{update.error.message}</Alert></div>}
            </div>
            {manage && (
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => open(active)}>{t("prates.panel.review")}</Button>
                <Button busy={update.isPending} variant={updateBelow ? "danger" : "primary"} onClick={() => update.mutate({ id: active.id, accept: updateBelow > 0 })}>
                  <RefreshCw className="size-4" />{updateBelow ? t("prates.panel.updateAnyway") : t("prates.panel.update")}
                </Button>
              </div>
            )}
          </div>
        )}
        {update.isSuccess && <div className="mb-4"><Alert tone="info">{t("prates.panel.updated", { version: update.data.version })}</Alert></div>}
        {active ? <ActiveCard c={active} onOpen={() => open(active)} onCopy={manage ? () => copy.mutate(active.id) : undefined} busy={copy.isPending} /> : null}
        {copy.error && <div className="mt-3"><Alert>{copy.error.message}</Alert></div>}
        {others.length > 0 && (
          <div className={cx("-mx-6 overflow-x-auto", active && "mt-5")}>
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="py-2 pl-6 pr-3">{t("prates.col.card")}</th>
                  <th className="px-3 py-2">{t("prates.col.status")}</th>
                  <th className="px-3 py-2 text-right">{t("prates.col.lines")}</th>
                  <th className="px-3 py-2 text-right">{t("prates.col.avg")}</th>
                  <th className="px-3 py-2 text-right">{t("prates.col.below")}</th>
                  <th className="px-3 py-2 pr-6">{t("prates.col.when")}</th>
                </tr>
              </thead>
              <tbody>
                {others.map((c) => (
                  <tr key={c.id} className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50/70" onClick={() => open(c)}>
                    <td className="py-2.5 pl-6 pr-3">
                      <Link to={`/network/${p.id}/rate-cards/${c.id}`} className="font-medium text-slate-900 hover:text-brand" onClick={(e) => e.stopPropagation()}>
                        v{c.version}{c.name ? ` · ${c.name}` : ""}
                      </Link>
                      <span className="block text-xs text-slate-500">{sourceLine(t, c)}</span>
                    </td>
                    <td className="px-3 py-2.5"><CardStatus status={c.status} /></td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{c.health.lines}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtMarkup(c.health.avg_markup)}</td>
                    <td className={cx("px-3 py-2.5 text-right tabular-nums", c.health.below_cost ? "font-medium text-red-700" : "text-slate-400")}>{c.health.below_cost}</td>
                    <td className="px-3 py-2.5 pr-6 text-xs text-slate-500">
                      {c.status === "inactive" && c.retired_at ? t("prates.panel.retired", { date: fmtDate(c.retired_at) }) : t("prates.panel.created", { date: fmtDate(c.created_at) })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {d.cards.length === 0 && (
          <div className="rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
            {d.suppliers.length === 0 ? t("prates.panel.noSuppliers") : t("prates.panel.empty")}
          </div>
        )}
        {!compact && <p className="mt-4 text-xs text-slate-500">{t("prates.panel.rules")}</p>}
      </Card>
      {dialog === "build" && <BuildDialog p={p} d={d} onClose={() => setDialog(null)} />}
      {dialog === "import" && <ImportDialog p={p} d={d} onClose={() => setDialog(null)} />}
    </div>
  );
}

function sourceLine(t: ReturnType<typeof useT>, c: PartnerCard) {
  const from = c.source === "import" ? t("prates.source.import", { file: c.source_file ?? "" })
    : c.source === "copy" ? t("prates.source.copy") : c.source === "parent" ? t("prates.source.parent") : t("prates.source.suppliers", { names: c.supplier_names.join(", ") });
  return `${from} · ${c.currency}`;
}

function ActiveCard({ c, onOpen, onCopy, busy }: { c: PartnerCard; onOpen: () => void; onCopy?: () => void; busy: boolean }) {
  const t = useT();
  const h = c.health;
  const stats: [string, string, string?][] = [
    [t("prates.stat.lines"), `${h.lines}`, t("prates.stat.countries", { count: h.countries })],
    [t("prates.stat.avg"), fmtMarkup(h.avg_markup)],
    [t("prates.stat.min"), fmtMarkup(h.min_markup)],
    [t("prates.stat.below"), `${h.below_cost}`],
  ];
  return (
    <div className="rounded-2xl bg-gradient-to-br from-emerald-50/80 to-white p-4 ring-1 ring-emerald-200">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-emerald-600" />
            <span className="text-sm font-semibold text-slate-900">v{c.version}{c.name ? ` · ${c.name}` : ""}</span>
            <CardStatus status={c.status} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {sourceLine(t, c)} · {t("prates.panel.activeSince", { date: fmtDate(c.activated_at), who: c.activated_by ?? "" })}
          </p>
        </div>
        <div className="flex gap-2">
          {onCopy && <Button variant="secondary" busy={busy} onClick={onCopy}><Copy className="size-4" />{t("prates.panel.change")}</Button>}
          <Button variant="secondary" onClick={onOpen}>{t("prates.panel.open")}</Button>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map(([k, v, sub], i) => (
          <div key={k} className="rounded-xl bg-white/80 px-3 py-2 ring-1 ring-slate-200/70">
            <dt className="text-xs text-slate-500">{k}</dt>
            <dd className={cx("text-lg font-semibold tabular-nums", (i === 3 && h.below_cost) || (i === 2 && (h.min_markup ?? 0) < 0) ? "text-red-700" : "text-slate-900")}>{v}</dd>
            {sub && <dd className="text-[11px] text-slate-500">{sub}</dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------- build from costs

function SupplierOrder({ d, value, onChange }: { d: PartnerRates; value: string[]; onChange: (v: string[]) => void }) {
  const t = useT();
  const move = (i: number, by: number) => { const n = [...value]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x!); onChange(n); };
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const rest = d.suppliers.filter((s) => !value.includes(s.id));
  const byId = new Map(d.suppliers.map((s) => [s.id, s]));
  return (
    <div className="space-y-1.5">
      {value.map((id, i) => {
        const s = byId.get(id)!;
        return (
          <div key={id} className="flex items-center gap-2 rounded-xl border border-brand/40 bg-brand/5 px-3 py-2 text-sm">
            <input type="checkbox" checked onChange={() => toggle(id)} className="size-4 accent-[var(--brand-primary)]" aria-label={s.name} />
            <span className="grid size-5 place-items-center rounded-full bg-white text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200">{i + 1}</span>
            <span className="min-w-0 flex-1"><span className="font-medium text-slate-900">{s.name}</span>
              <span className="ml-2 text-xs text-slate-500">{s.lines ? t("prates.build.priced", { count: s.countries, currency: s.currency ?? "" }) : t("prates.build.noRates")}</span></span>
            {value.length > 1 && (
              <span className="flex">
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-slate-400 hover:text-slate-800 disabled:opacity-30" aria-label={t("prates.build.up")}><ArrowUp className="size-3.5" /></button>
                <button type="button" disabled={i === value.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-slate-400 hover:text-slate-800 disabled:opacity-30" aria-label={t("prates.build.down")}><ArrowDown className="size-3.5" /></button>
              </span>
            )}
          </div>
        );
      })}
      {rest.map((s) => (
        <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm hover:border-slate-300">
          <input type="checkbox" checked={false} onChange={() => toggle(s.id)} className="size-4 accent-[var(--brand-primary)]" />
          <span className="font-medium text-slate-700">{s.name}</span>
          <span className="text-xs text-slate-500">{s.lines ? t("prates.build.priced", { count: s.countries, currency: s.currency ?? "" }) : t("prates.build.noRates")}</span>
        </label>
      ))}
      {value.length > 1 && <p className="text-xs text-slate-500">{t("prates.build.orderHint")}</p>}
    </div>
  );
}

function BuildDialog({ p, d, onClose }: { p: Partner; d: PartnerRates; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [suppliers, setSuppliers] = useState<string[]>(() => d.suppliers.filter((s) => s.lines > 0).map((s) => s.id));
  const [kind, setKind] = useState<"pct" | "amount">("pct");
  const [value, setValue] = useState("20");
  const [round, setRound] = useState<string>("4");
  const [rates, setRates] = useState<Set<RateField>>(new Set(RATE_FIELDS));
  const [name, setName] = useState("");
  const live = d.cards.find((c) => c.status === "active");
  // Build and put it in use at once, replacing the card in use (new margins on the supplier rates).
  const [activate, setActivate] = useState(true);
  const create = useMutation({
    mutationFn: (accept: boolean) => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards", {
      params: { path: { tenant_id: p.id } },
      body: { name: name.trim() || null, supplier_ids: suppliers, rates: [...rates], margin: { kind, value: Number(value || 0), round: round === "" ? null : Number(round) }, activate, accept_below_cost: accept },
    })),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: prKeys.all }); void qc.invalidateQueries({ queryKey: partnerKeys.all }); nav(`/network/${p.id}/rate-cards/${c.id}`); },
  });
  const example = 0.005;
  const v = Number(value || 0);
  const ex = Math.max(0, kind === "pct" ? example * (1 + v / 100) : example + v);
  return (
    <Modal title={t("prates.build.title", { name: p.name })} onClose={onClose} wide>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); create.mutate(belowCost(create.error) > 0); }}>
        <section>
          <h3 className="mb-1 text-sm font-medium text-slate-700">{d.source === "suppliers" ? t("prates.build.suppliers") : t("prates.build.parentSuppliers")}</h3>
          <p className="mb-2 text-xs text-slate-500">{d.source === "suppliers" ? t("prates.build.suppliersHint") : t("prates.build.parentHint")}</p>
          {d.suppliers.length ? <SupplierOrder d={d} value={suppliers} onChange={setSuppliers} />
            : <Alert tone="info">{t("prates.panel.noSuppliers")}</Alert>}
        </section>
        <section>
          <h3 className="mb-2 text-sm font-medium text-slate-700">{t("prates.build.margin")}</h3>
          <div className="flex flex-wrap items-end gap-3">
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
              {(["pct", "amount"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setKind(k)} className={cx("rounded-md px-3 py-1.5 text-xs font-medium", kind === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>{t(`prates.kind.${k}`)}</button>
              ))}
            </div>
            <label className="text-sm"><span className="sr-only">{t("prates.build.value")}</span>
              <span className="relative block">
                <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(",", "."))} className="w-28 rounded-lg border border-slate-300 px-3 py-1.5 pr-8 text-right tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{kind === "pct" ? "%" : d.suppliers[0]?.currency ?? ""}</span>
              </span>
            </label>
            <label className="text-sm text-slate-600">{t("prates.build.round")}{" "}
              <select value={round} onChange={(e) => setRound(e.target.value)} className="ml-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
                <option value="">{t("prates.round.none")}</option>
                {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{t("prates.round.n", { count: n })}</option>)}
              </select>
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">{t("prates.build.example", { cost: String(example), sell: String(roundTo4(ex)) })}</p>
        </section>
        <section>
          <h3 className="mb-2 text-sm font-medium text-slate-700">{t("prates.build.services")}</h3>
          <div className="flex flex-wrap gap-2">
            {RATE_FIELDS.map((r) => (
              <label key={r} className={cx("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm", rates.has(r) ? "border-brand bg-brand/5" : "border-slate-200")}>
                <input type="checkbox" className="size-4 accent-[var(--brand-primary)]" checked={rates.has(r)} onChange={() => { const n = new Set(rates); if (n.has(r)) n.delete(r); else n.add(r); setRates(n); }} />
                {t(`suppliers.rates.field.${r}`)}
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">{t("prates.build.servicesHint")}</p>
        </section>
        <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("prates.build.name")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={t("prates.build.namePlaceholder")} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand-primary)]" checked={activate} onChange={(e) => { setActivate(e.target.checked); create.reset(); }} />
          <span><span className="font-medium text-slate-800">{live ? t("prates.build.replace", { version: live.version }) : t("prates.build.activateNow")}</span>
            <span className="block text-xs text-slate-500">{activate ? t("prates.build.activateHint") : t("prates.build.draftHint")}</span></span>
        </label>
        {create.error && (belowCost(create.error) ? <Alert>{t("prates.build.below", { count: belowCost(create.error) })}</Alert> : <Alert>{create.error.message}</Alert>)}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={create.isPending} variant={belowCost(create.error) ? "danger" : "primary"} disabled={!suppliers.length && d.source === "suppliers"}><Sparkles className="size-4" />{belowCost(create.error) ? t("prates.build.goAnyway") : activate ? t("prates.build.goLive") : t("prates.build.go")}</Button>
        </div>
      </form>
    </Modal>
  );
}

const roundTo4 = (v: number) => Math.round(v * 1e6) / 1e6;

// ---------------------------------------------------------------- import a file

type ImportResult = Schemas["ImportResult"];

function ImportDialog({ p, d, onClose }: { p: Partner; d: PartnerRates; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [suppliers, setSuppliers] = useState<string[]>(() => d.suppliers.filter((s) => s.lines > 0).map((s) => s.id));
  const send = useMutation({
    mutationFn: (apply: boolean) => {
      const body = new FormData();
      body.append("file", file!);
      body.append("apply", String(apply));
      if (suppliers.length) body.append("supplier_ids", suppliers.join(","));
      if (name.trim()) body.append("name", name.trim());
      return call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/import", {
        params: { path: { tenant_id: p.id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
      }));
    },
    onSuccess: (r) => {
      setResult(r);
      if (r.applied && r.created) { void qc.invalidateQueries({ queryKey: prKeys.all }); nav(`/network/${p.id}/rate-cards/${r.created.id}`); }
    },
  });
  const pick = (f: File | null | undefined) => { if (f) { setFile(f); setResult(null); send.reset(); } };
  const r = result;
  const warnText = (m: string) => {
    const [code, rest] = m.split(":");
    if (code === "below_cost") return t("prates.import.belowCost", { rates: rest ?? "" });
    if (code === "not_offered") return t("prates.import.notOffered", { rates: rest ?? "" });
    if (code === "no_cost") return t("prates.import.noCost");
    if (code === "skipped_blank") return t("prates.import.skipped");
    return m;
  };
  return (
    <Modal title={t("prates.import.title", { name: p.name })} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("prates.import.intro")}</p>
        <button type="button" onClick={() => input.current?.click()}
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}
          className="flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 px-4 py-6 text-sm text-slate-600 hover:border-brand hover:bg-brand/5">
          {file ? <><FileSpreadsheet className="size-6 text-brand" /><span className="font-medium text-slate-900">{file.name}</span></>
            : <><UploadCloud className="size-6 text-slate-400" /><span>{t("prates.import.drop")}</span></>}
        </button>
        <input ref={input} type="file" accept=".csv,.xlsx,.txt" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
        {d.suppliers.length > 1 && (
          <section>
            <h3 className="mb-1 text-sm font-medium text-slate-700">{t("prates.import.costsFrom")}</h3>
            <SupplierOrder d={d} value={suppliers} onChange={(v) => { setSuppliers(v); setResult(null); }} />
          </section>
        )}
        <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("prates.build.name")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        {send.error && <Alert>{send.error.message}</Alert>}
        {r && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[[t("prates.import.lines"), r.lines], [t("prates.import.withCost"), r.with_cost], [t("prates.import.withoutCost"), r.without_cost], [t("prates.import.below"), r.below_cost]].map(([k, v], i) => (
                <div key={String(k)} className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200/70">
                  <div className="text-xs text-slate-500">{k}</div>
                  <div className={cx("text-lg font-semibold tabular-nums", i === 3 && Number(v) > 0 ? "text-red-700" : "text-slate-900")}>{v}</div>
                </div>
              ))}
            </div>
            {r.errors.length > 0 && (
              <div className="max-h-48 overflow-y-auto rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <p className="mb-1 font-medium">{t("prates.import.errors", { count: r.errors.length })}</p>
                <ul className="space-y-0.5">{r.errors.map((e) => <li key={e.row}>{t("prates.import.row", { row: e.row })} · {e.country}: {e.messages.join(" ")}</li>)}</ul>
              </div>
            )}
            {r.warnings.length > 0 && (
              <div className="max-h-48 overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle className="size-4" />{t("prates.import.warnings", { count: r.warnings.length })}</p>
                <ul className="space-y-0.5">{r.warnings.map((w) => <li key={w.row}>{t("prates.import.row", { row: w.row })} · {w.country}: {w.messages.map(warnText).join(" ")}</li>)}</ul>
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {!r || r.errors.length || !r.lines
            ? <Button disabled={!file} busy={send.isPending} onClick={() => send.mutate(false)}>{t("prates.import.check")}</Button>
            : <Button busy={send.isPending} onClick={() => send.mutate(true)}>{t("prates.import.save", { count: r.lines })}</Button>}
        </div>
        <p className="text-xs text-slate-500">{t("prates.import.tip")}</p>
      </div>
    </Modal>
  );
}
