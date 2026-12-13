import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CardSim, CornerDownRight, Handshake, Pencil, Plus, Search, Trash2, Users } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { ResellerOffers } from "./ResellerActivity";
import { Net, useResellersPnl } from "./ResellerPnl";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, SecretOnce, Select, Spinner, cx } from "@/ui";
import { PartnerStatus, TierIcon } from "./partners";

type Row = Schemas["ResellerRow"];
type Parent = Schemas["ResellerParentOption"];
type Kind = "" | "percent" | "fixed";
const KEY = ["resellers"] as const;

export function useResellers() {
  return useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/resellers")) });
}

/** The commission as people read it: "7.5 %" or "2.50 EUR per SIM". */
export function commissionText(t: ReturnType<typeof useT>, r: { commission_type?: string | null; commission_value?: string | number | null; currency?: string | null }) {
  if (!r.commission_type || r.commission_value == null) return t("resellers.noCommission");
  const v = Number(r.commission_value);
  return r.commission_type === "percent"
    ? t("resellers.percentOf", { value: v.toLocaleString(undefined, { maximumFractionDigits: 2 }) })
    : t("resellers.fixedPer", { value: v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 }), currency: r.currency ?? "" });
}

/**
 * Partners > Resellers: accounts that sell this account's SIM stock on commission. They have no
 * catalogues, shop, payments or billing of their own; a reseller can only add resellers below it.
 */
export function ResellersPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const list = useResellers();
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Row | null>(null);
  const [del, setDel] = useState<Row | null>(null);
  const adding = params.get("new") === "1";
  const setAdding = (on: boolean) => setParams(on ? { new: "1", ...(params.get("parent") ? { parent: params.get("parent")! } : {}) } : {}, { replace: true });
  const items = list.data?.items ?? [];
  const term = q.trim().toLowerCase();
  const shown = items.filter((r) => !term || `${r.name} ${r.code ?? ""} ${r.email ?? ""} ${r.contact_name ?? ""} ${r.parent_name ?? ""}`.toLowerCase().includes(term));
  const totals = useMemo(() => items.reduce((a, r) => ({ sims: a.sims + r.stock.total, free: a.free + r.stock.available, used: a.used + r.stock.in_use, active: a.active + (r.status === "active" ? 1 : 0) }), { sims: 0, free: 0, used: 0, active: 0 }), [items]);
  const can = !!list.data?.can_manage;
  const pnl = useResellersPnl().data;
  const net = new Map((pnl?.items ?? []).map((x) => [x.reseller_id, x.net]));
  const showNet = net.size > 0;

  return (
    <>
      <PageHeader refresh title={t("resellers.title")} subtitle={t("resellers.subtitle")}
        actions={can ? <Button onClick={() => setAdding(true)}><Plus className="size-4" />{t("resellers.add")}</Button> : undefined} />
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.isPending && <Spinner />}
      {list.data && (
        <>
          <div data-tour="resellers-kpis" className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { k: "count", v: items.length, tone: "text-violet-600" },
              { k: "active", v: totals.active, tone: "text-emerald-600" },
              { k: "sims", v: totals.sims, tone: "text-slate-800" },
              { k: "free", v: totals.free, tone: "text-sky-600" },
            ].map((x) => (
              <div key={x.k} className="rounded-2xl bg-white px-4 py-3 shadow-card ring-1 ring-slate-200/70">
                <div className={cx("text-2xl font-semibold tabular-nums", x.tone)}>{x.v.toLocaleString()}</div>
                <div className="mt-0.5 text-xs font-medium text-slate-500">{t(`resellers.kpi.${x.k}`)}</div>
              </div>
            ))}
          </div>
          {items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center" data-tour="resellers-list">
              <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-violet-50 text-violet-600"><Handshake className="size-6" /></span>
              <p className="mt-4 font-medium text-slate-900">{t("resellers.none")}</p>
              <p className="mx-auto mt-1 max-w-lg text-sm text-slate-500">{t("resellers.noneHint")}</p>
              {can && <Button className="mt-4" onClick={() => setAdding(true)}><Plus className="size-4" />{t("resellers.add")}</Button>}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white" data-tour="resellers-list">
              <div className="border-b border-slate-100 p-3">
                <label className="relative block max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("resellers.search")}
                    className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
                </label>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <tr className="border-b border-slate-100">
                      <th className="px-4 py-2">{t("resellers.col.name")}</th>
                      <th className="px-4 py-2">{t("resellers.col.contact")}</th>
                      <th className="px-4 py-2">{t("resellers.col.commission")}</th>
                      <th className="px-4 py-2 text-right">{t("resellers.col.stock")}</th>
                      <th className="px-4 py-2 text-right">{t("resellers.col.users")}</th>
                      {showNet && <th className="px-4 py-2 text-right" title={t("resellerPnl.netHint")}>{t("resellerPnl.col.net")}</th>}
                      <th className="px-4 py-2">{t("resellers.col.status")}</th>
                      {can && <th className="px-4 py-2" />}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.id} className="border-b border-slate-50 last:border-0 hover:bg-slate-50/60">
                        <td className="px-4 py-2.5">
                          <Link to={`/network/${r.id}?tab=stock`} className="flex items-center gap-2.5" style={{ paddingLeft: `${(r.depth - 1) * 1.25}rem` }}>
                            {r.depth > 1 && <CornerDownRight className="size-3.5 shrink-0 text-slate-300" />}
                            <TierIcon tier="reseller" className="size-7" />
                            <span className="min-w-0">
                              <span className="block font-medium text-slate-900">{r.name}</span>
                              <span className="block text-xs text-slate-500">{r.depth > 1 ? t("resellers.under", { name: r.parent_name ?? "" }) : r.code}</span>
                            </span>
                          </Link>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="block text-slate-800">{r.contact_name ?? "—"}</span>
                          <span className="block text-xs text-slate-500">{r.email}</span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{commissionText(t, r)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          <span className="inline-flex items-center gap-1.5 text-slate-800"><CardSim className="size-3.5 text-slate-400" />{r.stock.total.toLocaleString()}</span>
                          <span className="block text-xs text-slate-500">{t("resellers.stockSplit", { free: r.stock.available.toLocaleString(), used: r.stock.in_use.toLocaleString() })}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums"><span className="inline-flex items-center gap-1.5"><Users className="size-3.5 text-slate-400" />{r.users}</span></td>
                        {showNet && <td className="px-4 py-2.5 text-right">{net.has(r.id) ? <Net v={net.get(r.id) ?? 0} currency={pnl?.currency} /> : "—"}</td>}
                        <td className="px-4 py-2.5"><PartnerStatus status={r.status} /></td>
                        {can && (
                          <td className="px-4 py-2.5 text-right">
                            <button type="button" onClick={() => setEdit(r)} title={t("resellers.edit")} aria-label={t("resellers.edit")}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Pencil className="size-4" /></button>
                            {(() => {
                              const why = r.stock.total > 0 ? t("resellers.del.hasStock", { n: r.stock.total }) : items.some((x) => x.parent_id === r.id) ? t("resellers.del.hasBelow") : null;
                              return (
                                <button type="button" disabled={!!why} onClick={() => setDel(r)} title={why ?? t("resellers.del.title")} aria-label={t("resellers.del.title")}
                                  className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"><Trash2 className="size-4" /></button>
                              );
                            })()}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      {can && items.length > 0 && <div className="mt-5"><ResellerOffers resellers={items} /></div>}
      {adding && list.data && <NewReseller parents={list.data.parents} preset={params.get("parent")} onClose={() => setAdding(false)} />}
      {edit && <EditReseller row={edit} onClose={() => setEdit(null)} />}
      {del && <DeleteReseller row={del} onClose={() => setDel(null)} />}
    </>
  );
}

function CommissionFields({ kind, setKind, value, setValue, currency }: { kind: Kind; setKind: (k: Kind) => void; value: string; setValue: (v: string) => void; currency?: string | null }) {
  const t = useT();
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-slate-700">{t("resellers.form.commission")}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t("resellers.form.commissionType")} value={kind} onChange={(e) => setKind(e.target.value as Kind)}
          options={[{ value: "", label: t("resellers.form.none") }, { value: "percent", label: t("resellers.form.percent") }, { value: "fixed", label: t("resellers.form.fixed", { currency: currency ?? "" }) }]} />
        {kind && <Field label={kind === "percent" ? t("resellers.form.percentValue") : t("resellers.form.fixedValue")} type="number" min={0} max={kind === "percent" ? 100 : undefined}
          step="0.01" required value={value} onChange={(e) => setValue(e.target.value)} />}
      </div>
      <p className="mt-1 text-xs text-slate-500">{t("resellers.form.commissionHint")}</p>
    </fieldset>
  );
}

function NewReseller({ parents, preset, onClose }: { parents: Parent[]; preset?: string | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe().data;
  const [parent, setParent] = useState(parents.find((p) => p.id === preset)?.id ?? parents[0]?.id ?? "");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [kind, setKind] = useState<Kind>("");
  const [value, setValue] = useState("");
  const [welcome, setWelcome] = useState(true);
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers", { body: {
      parent_id: parent || null, name, contact_name: contact || null, email, phone: phone || null,
      commission_type: kind || null, commission_value: kind ? value : null, send_welcome: welcome,
    } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ["partners"] }); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  const done = save.data;
  return (
    <Modal title={t("resellers.new")} onClose={onClose}>
      {done ? (
        <div className="space-y-4">
          <Alert tone="success">{t("resellers.created", { name: done.reseller.name })}</Alert>
          {done.linked_login && <Alert tone="info">{t("resellers.linkedLogin", { email: done.admin_email ?? "" })}</Alert>}
          {done.admin_temporary_password && (
            <SecretOnce label={t("partners.review.tempPassword", { email: done.admin_email ?? "" })} value={done.admin_temporary_password}
              note={done.admin_emailed ? t("users.secretEmailed") : t("users.secretShare")} />
          )}
          <div className="flex justify-end gap-2">
            <Link to={`/network/${done.reseller.id}?tab=stock`} className="inline-flex items-center rounded-xl px-4 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">{t("resellers.open")}</Link>
            <Button onClick={onClose}>{t("common.done")}</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900">{t("resellers.form.what")}</p>
          {(parents.length > 1 || (parents[0] && parents[0].id !== me?.tenant_id)) && (
            <Select label={t("resellers.form.under")} value={parent} onChange={(e) => setParent(e.target.value)}
              options={parents.map((p) => ({ value: p.id, label: p.id === me?.tenant_id ? t("resellers.form.directly", { name: p.name }) : `${p.name} · ${t(`layout.accountType.${p.type}`)}` }))} />
          )}
          <Field label={t("resellers.form.name")} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="VFS Global" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("resellers.form.contact")} value={contact} onChange={(e) => setContact(e.target.value)} />
            <Field label={t("resellers.form.phone")} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <Field label={t("resellers.form.email")} hint={t("resellers.form.emailHint")} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <CommissionFields kind={kind} setKind={setKind} value={value} setValue={setValue} />
          <Check label={t("resellers.form.welcome")} checked={welcome} onChange={setWelcome} />
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" busy={save.isPending}>{t("resellers.create")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function EditReseller({ row, onClose }: { row: Row; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState(row.name);
  const [contact, setContact] = useState(row.contact_name ?? "");
  const [phone, setPhone] = useState(row.phone ?? "");
  const [kind, setKind] = useState<Kind>((row.commission_type ?? "") as Kind);
  const [value, setValue] = useState(row.commission_value != null ? String(Number(row.commission_value)) : "");
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/resellers/{tenant_id}", { params: { path: { tenant_id: row.id } }, body: {
      name, contact_name: contact || null, phone: phone || null, commission_type: kind || null, commission_value: kind ? value : null,
    } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ["partners"] }); onClose(); },
  });
  return (
    <Modal title={t("resellers.editTitle", { name: row.name })} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <Field label={t("resellers.form.name")} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("resellers.form.contact")} value={contact} onChange={(e) => setContact(e.target.value)} />
          <Field label={t("resellers.form.phone")} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <CommissionFields kind={kind} setKind={setKind} value={value} setValue={setValue} currency={row.currency} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteReseller({ row, onClose }: { row: Row; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const go = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/resellers/{tenant_id}", { params: { path: { tenant_id: row.id } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["resellers"] }); onClose(); },
  });
  return (
    <Modal title={t("resellers.del.title")} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("resellers.del.text", { name: row.name })}</p>
        <Field label={t("resellers.del.type", { name: row.name })} value={typed} onChange={(e) => setTyped(e.target.value)} />
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="danger" disabled={typed.trim() !== row.name} busy={go.isPending} onClick={() => go.mutate()}><Trash2 className="size-4" />{t("resellers.del.go")}</Button>
        </div>
      </div>
    </Modal>
  );
}
