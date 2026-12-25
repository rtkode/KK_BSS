import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, CardSim, ChevronLeft, ChevronRight, Download, Eye, Search, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Check, EmptyRow, Field, Modal, Select, Spinner, cx } from "@/ui";
import { FirmConfirm, Segments, statusTone, useMvnoChanged } from "./mvno";

type Sims = Schemas["MvnoSimsOut"];
type Sim = Schemas["MvnoSimOut"];
type Checked = Schemas["MvnoImportOut"];
const PAGE = 50;
const STATES = ["available", "assigned", "active", "suspended", "ported_out", "terminated"] as const;

/** /mvno/sims: the permanent-number SIM stock, apart from the travel eSIM stock. */
export function MvnoSimsPage() {
  const t = useT();
  const can = useCan("mvno.stock");
  const load = useCan("mvno.packages");
  const codes = useCan("mvno.secrets");
  const [params, setParams] = useSearchParams();
  const g = (k: string) => params.get(k) ?? "";
  const set = (x: Record<string, string>) => setParams((old) => {
    const n = new URLSearchParams(old);
    if (!("page" in x)) n.delete("page");
    for (const [k, v] of Object.entries(x)) if (v) n.set(k, v); else n.delete(k);
    return n;
  }, { replace: true });
  const page = Number(g("page")) || 1;
  const [text, setText] = useState(g("q"));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<"load" | "give" | null>(null);
  const [secrets, setSecrets] = useState<Sim | null>(null);
  const [drop, setDrop] = useState<Sim | null>(null);
  const changed = useMvnoChanged();
  const q = useQuery({
    queryKey: ["mvno", "sims", g("q"), g("state"), g("form"), g("owner"), page],
    queryFn: () => call(api.GET("/api/v1/mvno/sims", { params: { query: {
      q: g("q") || undefined, state: g("state") || undefined, form: (g("form") || undefined) as "esim" | "psim" | undefined, owner: g("owner") || undefined, page,
    } } })),
    placeholderData: (old) => old,
  });
  const del = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/mvno/sims/{sim_id}", { params: { path: { sim_id: id } } })),
    onSuccess: () => { setDrop(null); changed(); },
  });
  const d = q.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / PAGE)) : 1;
  const free = (d?.items ?? []).filter((s) => s.status === "available");
  const toggle = (id: string) => setPicked((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div>
      <PageHeader refresh title={t("mvno.sims.title")} subtitle={t("mvno.sims.subtitle")} actions={
        <div className="flex gap-2">
          {can && !!d?.partners.length && <Button variant="secondary" onClick={() => setDialog("give")}><ArrowRightLeft className="size-4" />{t(picked.size ? "mvno.sims.giveCount" : "mvno.sims.give", { count: picked.size })}</Button>}
          {d?.can_load && load && <Button onClick={() => setDialog("load")}><Upload className="size-4" />{t("mvno.sims.load")}</Button>}
        </div>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <div className="space-y-5">
          <div data-tour="mvno-sim-states" className="grid grid-cols-3 gap-2 lg:grid-cols-6">
            {STATES.map((s) => (
              <button key={s} type="button" aria-pressed={g("state") === s} onClick={() => set({ state: g("state") === s ? "" : s })}
                className={cx("rounded-2xl bg-white px-4 py-3 text-left ring-1 transition hover:shadow-sm", g("state") === s ? "ring-2 ring-brand" : "ring-slate-200/80")}>
                <span className={cx("block text-3xl font-semibold tabular-nums", d.counts[s] ? "text-slate-900" : "text-slate-300")}>{d.counts[s] ?? 0}</span>
                <span className="text-xs text-slate-500">{t(`mvno.simStatus.${s}`)}</span>
              </button>
            ))}
          </div>
          {d.holders.length > 1 && (
            <div data-tour="mvno-sim-holders" className="flex gap-2 overflow-x-auto pb-1">
              {d.holders.map((h) => {
                const id = h.id ?? "main";
                return (
                  <button key={id} type="button" aria-pressed={g("owner") === id} onClick={() => set({ owner: g("owner") === id ? "" : id })}
                    className={cx("min-w-44 shrink-0 rounded-xl bg-white px-3 py-2 text-left text-xs ring-1", g("owner") === id ? "ring-2 ring-brand" : "ring-slate-200/80", h.esim + h.psim === 0 && "border border-dashed border-amber-400 ring-transparent")}>
                    <span className="block truncate text-sm font-semibold text-slate-900">{h.name ?? t("mvno.sims.main")}</span>
                    <span className="text-slate-500">{t("mvno.sims.holder", { esim: h.esim, psim: h.psim, used: h.in_use })}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <form className="relative" onSubmit={(e) => { e.preventDefault(); set({ q: text.trim() }); }}>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set({ q: text.trim() })} placeholder={t("mvno.sims.search")} className="w-64 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand" />
            </form>
            <Segments value={g("form")} onChange={(v) => set({ form: v })} label={t("mvno.sims.kind")} options={[{ value: "", label: t("mvno.all") }, { value: "esim", label: t("mvno.form.esim") }, { value: "psim", label: t("mvno.form.psim") }]} />
          </div>
          <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
            <table data-tour="mvno-sim-list" className="w-full min-w-[52rem] text-sm">
              <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-10 px-4 py-3">{can && d.partners.length > 0 && <input type="checkbox" aria-label={t("mvno.sims.pickAll")} checked={free.length > 0 && free.every((s) => picked.has(s.id))} onChange={(e) => setPicked(e.target.checked ? new Set([...picked, ...free.map((s) => s.id)]) : new Set())} />}</th>
                  <th className="px-3 py-3">{t("mvno.number")}</th><th className="px-3 py-3">ICCID</th><th className="px-3 py-3">{t("mvno.sims.kind")}</th>
                  <th className="px-3 py-3">{t("mvno.statusHead")}</th><th className="px-3 py-3">{t("mvno.sims.heldBy")}</th><th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.items.length === 0 ? <EmptyRow cols={7}>{t(d.can_load ? "mvno.sims.none" : "mvno.sims.nonePartner")}</EmptyRow> : d.items.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5">{can && d.partners.length > 0 && s.status === "available" && <input type="checkbox" aria-label={s.iccid} checked={picked.has(s.id)} onChange={() => toggle(s.id)} />}</td>
                    <td className="px-3 py-2.5 font-medium tabular-nums text-slate-900">{s.msisdn ?? "—"}</td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">{s.iccid}</td>
                    <td className="px-3 py-2.5">{t(`mvno.form.${s.form}`)}</td>
                    <td className="px-3 py-2.5"><Badge tone={statusTone(s.status)}>{t(`mvno.simStatus.${s.status}`)}</Badge></td>
                    <td className="px-3 py-2.5"><span className="block truncate text-slate-800">{s.subscription_id ? <Link className="font-medium text-brand" to={`/mvno/subscribers/${s.subscription_id}`}>{s.customer_name}</Link> : s.owner_name ?? t("mvno.sims.main")}</span>
                      <span className="text-xs text-slate-400">{[s.supplier_name, s.batch].filter(Boolean).join(" · ")}</span></td>
                    <td className="px-3 py-2.5 text-right">
                      <span className="inline-flex gap-2">
                        {codes && s.secrets.length > 0 && <button type="button" title={t("mvno.codes.show")} aria-label={t("mvno.codes.show")} onClick={() => setSecrets(s)} className="text-slate-400 hover:text-slate-800"><Eye className="size-4" /></button>}
                        {d.can_load && load && s.status === "available" && <button type="button" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => setDrop(s)} className="text-slate-400 hover:text-red-600"><Trash2 className="size-4" /></button>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm text-slate-600">
              <Button variant="secondary" aria-label={t("mvno.prev")} disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}><ChevronLeft className="size-4" /></Button>
              {t("mvno.pageOf", { page, pages })}
              <Button variant="secondary" aria-label={t("mvno.next")} disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}><ChevronRight className="size-4" /></Button>
            </div>
          )}
        </div>
      )}
      {dialog === "load" && d && <LoadDialog d={d} onClose={() => setDialog(null)} />}
      {dialog === "give" && d && <GiveDialog d={d} ids={[...picked]} onDone={() => { setPicked(new Set()); setDialog(null); }} onClose={() => setDialog(null)} />}
      {secrets && <CodesDialog title={secrets.msisdn ?? secrets.iccid} load={() => call(api.POST("/api/v1/mvno/sims/{sim_id}/secrets", { params: { path: { sim_id: secrets.id } } }))} onClose={() => setSecrets(null)} />}
      {drop && <FirmConfirm danger title={t("mvno.sims.deleteTitle")} intro={t("mvno.sims.deleteIntro")} name={drop.iccid} go={t("common.delete")} busy={del.isPending} error={del.error?.message} onConfirm={() => del.mutate(drop.id)} onClose={() => setDrop(null)} />}
    </div>
  );
}

/** PIN, PUK and activation codes, asked for one SIM at a time (each look is in the audit log). */
export function CodesDialog({ title, load, onClose }: { title: string; load: () => Promise<Record<string, string>>; onClose: () => void }) {
  const t = useT();
  const q = useMutation({ mutationFn: load });
  return (
    <Modal title={t("mvno.codes.title", { name: title })} onClose={onClose}>
      {!q.data ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">{t("mvno.codes.warn")}</p>
          {q.error && <Alert>{q.error.message}</Alert>}
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button busy={q.isPending} onClick={() => q.mutate()}><Eye className="size-4" />{t("mvno.codes.show")}</Button></div>
        </div>
      ) : (
        <dl className="space-y-2">
          {(["pin1", "puk1", "pin2", "puk2", "activation_code"] as const).filter((k) => q.data[k]).map((k) => (
            <div key={k} className="flex items-baseline justify-between gap-4 rounded-xl bg-slate-50 px-4 py-2.5">
              <dt className="text-sm text-slate-500">{t(`mvno.codes.${k}`)}</dt><dd className="break-all font-mono text-lg font-semibold text-slate-900">{q.data[k]}</dd>
            </div>
          ))}
          {!Object.keys(q.data).length && <p className="text-sm text-slate-500">{t("mvno.codes.none")}</p>}
        </dl>
      )}
    </Modal>
  );
}

function LoadDialog({ d, onClose }: { d: Sims; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ supplier_id: d.suppliers.length === 1 ? d.suppliers[0]!.id! : "", form: "esim", partner_id: "", batch: "" });
  const [skip, setSkip] = useState(false);
  const [res, setRes] = useState<Checked | null>(null);
  const send = useMutation({
    mutationFn: (apply: boolean) => {
      const body = new FormData();
      body.append("file", file!);
      body.append("supplier_id", f.supplier_id);
      body.append("form", f.form);
      if (f.partner_id) body.append("partner_id", f.partner_id);
      if (f.batch.trim()) body.append("batch", f.batch.trim());
      body.append("apply", String(apply));
      body.append("skip_errors", String(skip));
      return call(api.POST("/api/v1/mvno/sims/import", { body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: (r) => { setRes(r); if (r.loaded) changed(); },
  });
  const set = (x: Partial<typeof f>) => { setF((o) => ({ ...o, ...x })); setRes(null); };
  if (res?.loaded) {
    return <Modal title={t("mvno.sims.load")} onClose={onClose}><div className="space-y-4 text-center">
      <CardSim className="mx-auto size-10 text-emerald-600" /><p className="text-4xl font-semibold tabular-nums">{res.loaded}</p><p className="text-sm text-slate-600">{t("mvno.sims.loaded", { count: res.loaded })}</p>
      <Button onClick={onClose}>{t("common.done")}</Button></div></Modal>;
  }
  return (
    <Modal title={t("mvno.sims.load")} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("mvno.sims.loadHint")} <a className="inline-flex items-center gap-1 font-medium text-brand" href="/api/v1/mvno/sims/template"><Download className="size-3.5" />{t("mvno.sims.template")}</a></p>
        {d.suppliers.length === 0 && <Alert>{t("mvno.packages.noSupplier")}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label={t("mvno.supplier")} name="supplier_id" value={f.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })} options={[{ value: "", label: t("mvno.pick") }, ...d.suppliers.map((s) => ({ value: s.id!, label: s.name! }))]} />
          <Select label={t("mvno.sims.formDefault")} name="form" value={f.form} onChange={(e) => set({ form: e.target.value })} options={[{ value: "esim", label: t("mvno.form.esim") }, { value: "psim", label: t("mvno.form.psim") }]} />
          <Select label={t("mvno.sims.giveTo")} name="partner_id" value={f.partner_id} onChange={(e) => set({ partner_id: e.target.value })} options={[{ value: "", label: t("mvno.sims.main") }, ...d.partners.map((p) => ({ value: p.id!, label: p.name! }))]} />
          <Field label={t("mvno.sims.batch")} name="batch" maxLength={80} value={f.batch} onChange={(e) => set({ batch: e.target.value })} />
        </div>
        <label className="block rounded-xl border border-dashed border-slate-300 p-4 text-sm">
          <span className="mb-2 block font-medium text-slate-700">{t("mvno.sims.file")}</span>
          <input type="file" name="file" accept=".csv,.xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRes(null); }} />
        </label>
        {send.error && <Alert>{send.error.message}</Alert>}
        {res && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              {([["total", res.total, "text-slate-900"], ["good", res.good, "text-emerald-700"], ["wrong", res.wrong, res.wrong ? "text-red-600" : "text-slate-300"]] as const).map(([k, n, c]) => (
                <div key={k} className="rounded-xl bg-slate-50 py-3"><p className={cx("text-3xl font-semibold tabular-nums", c)}>{n}</p><p className="text-xs text-slate-500">{t(`mvno.sims.${k}`)}</p></div>
              ))}
            </div>
            <div className="max-h-60 overflow-auto rounded-xl ring-1 ring-slate-200">
              <table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                {res.rows.map((r) => (
                  <tr key={r.line} className={r.errors.length ? "bg-red-50" : ""}>
                    <td className="px-3 py-1.5 text-slate-400">{r.line}</td><td className="px-3 py-1.5 font-mono">{r.iccid ?? "—"}</td><td className="px-3 py-1.5 tabular-nums">{r.msisdn ?? "—"}</td>
                    <td className="px-3 py-1.5">{t(`mvno.form.${r.form}`)}</td><td className="px-3 py-1.5 text-red-700">{r.errors.join(" ") || <span className="text-slate-500">{r.codes.map((c) => t(`mvno.codes.${c}`)).join(", ")}</span>}</td>
                  </tr>
                ))}
              </tbody></table>
            </div>
            {res.wrong > 0 && <Check label={t("mvno.sims.skipWrong", { count: res.wrong })} checked={skip} onChange={setSkip} />}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {res ? <Button busy={send.isPending} disabled={!res.good || (res.wrong > 0 && !skip)} onClick={() => send.mutate(true)}>{t("mvno.sims.loadGo", { count: res.good })}</Button>
            : <Button busy={send.isPending} disabled={!file || !f.supplier_id} onClick={() => send.mutate(false)}>{t("mvno.sims.check")}</Button>}
        </div>
      </div>
    </Modal>
  );
}

function GiveDialog({ d, ids, onDone, onClose }: { d: Sims; ids: string[]; onDone: () => void; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [to, setTo] = useState("");
  const [count, setCount] = useState("10");
  const [form, setForm] = useState<"esim" | "psim">("esim");
  const [sup, setSup] = useState("");
  const mine = d.holders.find((h) => d.can_load ? h.id === null : !d.partners.some((p) => p.id === h.id));
  const give = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mvno/sims/allocate", { body: {
      partner_id: to === "back" ? null : to, form, ...(ids.length ? { sim_ids: ids } : { count: Number(count), supplier_id: sup || null }),
    } })),
    onSuccess: () => { changed(); onDone(); },
  });
  return (
    <Modal title={t("mvno.sims.give")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); give.mutate(); }}>
        <Select label={t("mvno.sims.giveTo")} name="to" value={to} onChange={(e) => setTo(e.target.value)} options={[{ value: "", label: t("mvno.pick") }, ...d.partners.map((p) => ({ value: p.id!, label: p.name! })), ...(ids.length ? [{ value: "back", label: t("mvno.sims.takeBack") }] : [])]} />
        {ids.length ? <p className="text-sm text-slate-600">{t("mvno.sims.picked", { count: ids.length })}</p> : (
          <>
            <Segments value={form} onChange={setForm} label={t("mvno.sims.kind")} options={[{ value: "esim", label: t("mvno.form.esim") }, { value: "psim", label: t("mvno.form.psim") }]} />
            <Field label={t("mvno.sims.howMany")} name="count" type="number" min={1} max={5000} value={count} onChange={(e) => setCount(e.target.value)} hint={t("mvno.sims.freeHere", { count: mine?.[form] ?? 0 })} />
            {d.suppliers.length > 1 && <Select label={t("mvno.supplier")} name="from_supplier" value={sup} onChange={(e) => setSup(e.target.value)} options={[{ value: "", label: t("mvno.allSuppliers") }, ...d.suppliers.map((s) => ({ value: s.id!, label: s.name! }))]} />}
          </>
        )}
        {give.error && <Alert>{give.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={give.isPending} disabled={!to || (!ids.length && !(Number(count) > 0))}>{t("mvno.sims.giveGo")}</Button></div>
      </form>
    </Modal>
  );
}
