import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Eraser, PackageCheck, Search, ShieldAlert, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { PartnerLogo } from "@/modules/network/partners";
import { Alert, Badge, Button, Card, Spinner, cx } from "@/ui";
import { useFmt } from "./DatabasePage";
import { ConfirmModal, PreviewView } from "./FreshStartTab";

type Account = Schemas["RemovalAccount"];
type Supplier = Schemas["RemovalSupplier"];
type RunOut = Schemas["RemovalRunOut"];
type FreeSims = "return" | "delete";
const BASE = "/api/v1/system/database/removal";

/** Remove chosen partners, resellers and suppliers, each with everything that belongs to it. */
export function RemoveDataTab({ goBackups }: { goBackups: () => void }) {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["db-panel", "removal"], queryFn: () => call(api.GET(BASE)) });
  const [accounts, setAccounts] = useState<Set<string>>(new Set());
  const [suppliers, setSuppliers] = useState<Set<string>>(new Set());
  const [freeSims, setFreeSims] = useState<FreeSims>("return");
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ out: RunOut; names: string } | null>(null);
  const body = useMemo(() => ({ accounts: [...accounts], suppliers: [...suppliers], free_sims: freeSims }), [accounts, suppliers, freeSims]);
  const count = accounts.size + suppliers.size;
  const preview = useMutation({ mutationFn: () => call(api.POST(`${BASE}/preview`, { body })) });
  const { reset } = preview;
  useEffect(() => reset(), [body, reset]); // a count only holds for the choice it was made for

  if (info.isPending) return <Spinner />;
  if (info.error) return <Alert>{info.error.message}</Alert>;
  const d = info.data;
  const clear = () => { setAccounts(new Set()); setSuppliers(new Set()); };
  const names = [...d.accounts.filter((a) => accounts.has(a.id)), ...d.suppliers.filter((s) => suppliers.has(s.id))].map((x) => x.name);
  const picked = names.length === 1 ? names[0]! : t("dbp.remove.confirmMany", { count: names.length });
  const flip = (set: Set<string>, id: string) => { const next = new Set(set); if (!next.delete(id)) next.add(id); return next; };
  const p = preview.data;

  if (done) {
    return (
      <div className="space-y-4">
        <div className="flex gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" />
          <div>
            <p className="font-semibold">{t("dbp.remove.doneTitle")}</p>
            <p className="mt-1">{t("dbp.remove.doneText", { names: done.names, n: f.num(done.out.removed_total) })}</p>
            {done.out.sims_returned > 0 && <p className="mt-1">{t("dbp.remove.wereReturned", { n: f.num(done.out.sims_returned) })}</p>}
            {done.out.backup_id && (
              <p className="mt-2">{t("dbp.fresh.doneBackup")}{" "}
                <button type="button" onClick={goBackups} className="font-medium underline underline-offset-2">{t("dbp.fresh.openBackups")}</button>
              </p>
            )}
          </div>
        </div>
        <Card title={t("dbp.fresh.removedTitle")}><PreviewView p={done.out} done /></Card>
        <div className="flex justify-end"><Button variant="secondary" onClick={() => setDone(null)}>{t("dbp.remove.again")}</Button></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div>
          <p className="font-semibold">{t("dbp.remove.title")}</p>
          <p className="mt-1">{t("dbp.remove.intro")}</p>
          <p className="mt-2 text-amber-800">
            {d.last_backup_at ? t("dbp.fresh.lastBackup", { when: f.ago(d.last_backup_at) }) : t("dbp.fresh.noBackup")}{" "}
            <button type="button" onClick={goBackups} className="font-medium underline underline-offset-2">{t("dbp.fresh.openBackups")}</button>
          </p>
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <PickCard title={t("dbp.remove.accounts")} text={t("dbp.remove.accountsText")} total={d.accounts.length}
          rows={(q) => accountRows(d.accounts, accounts, q).map(({ a, via }) => (
            <Row key={a.id} name={a.name} checked={accounts.has(a.id) || !!via} disabled={!!via} indent={q ? 0 : a.depth}
              onChange={() => setAccounts(flip(accounts, a.id))} logo={<PartnerLogo name={a.name} url={a.logo_url} className="size-9 rounded-lg text-xs" />}
              badges={<>{a.type === "reseller" && <Badge tone="blue">{t("dbp.remove.reseller")}</Badge>}{via && <Badge tone="red">{t("dbp.remove.withParent", { name: via })}</Badge>}</>}
              facts={[q && a.parent_name ? t("dbp.remove.under", { name: a.parent_name }) : "", a.accounts_below ? t("dbp.remove.below", { count: a.accounts_below }) : "",
                a.customers ? t("dbp.remove.customers", { count: a.customers }) : "", a.sims ? t("dbp.remove.sims", { count: a.sims }) : ""]} live={a.live_paid_orders} />
          ))} />
        <PickCard title={t("dbp.remove.suppliers")} text={t("dbp.remove.suppliersText")} total={d.suppliers.length}
          rows={(q) => supplierRows(d.suppliers, suppliers, q).map(({ s, via }) => (
            <Row key={s.id} name={s.name} checked={suppliers.has(s.id) || !!via} disabled={!!via} indent={!q && s.parent_name ? 1 : 0}
              onChange={() => setSuppliers(flip(suppliers, s.id))} logo={<PartnerLogo name={s.name} url={null} className="size-9 rounded-lg text-xs" />}
              badges={<><span className="font-mono text-[11px] text-slate-400">{s.code}</span>{via && <Badge tone="red">{t("dbp.remove.withParent", { name: via })}</Badge>}</>}
              facts={[s.partners ? t("dbp.remove.partners", { count: s.partners }) : "", s.catalogues ? t("dbp.remove.catalogues", { count: s.catalogues }) : "",
                s.sims ? t("dbp.remove.sims", { count: s.sims }) : ""]} live={s.live_paid_orders} />
          ))} />
      </div>

      {accounts.size > 0 && (
        <Card title={t("dbp.remove.freeSims")}>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t("dbp.remove.freeSims")}>
            {(["return", "delete"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={freeSims === k} onClick={() => setFreeSims(k)}
                className={cx("rounded-xl border p-4 text-left transition", freeSims === k ? "border-brand ring-1 ring-brand" : "border-slate-200 hover:border-slate-300")}>
                <span className="text-sm font-medium text-slate-900">{t(k === "return" ? "dbp.remove.freeReturn" : "dbp.remove.freeDelete")}</span>
                <span className="mt-1 block text-xs text-slate-500">{t(k === "return" ? "dbp.remove.freeReturnHint" : "dbp.remove.freeDeleteHint")}</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      <Card title={t("dbp.fresh.previewTitle")}>
        {!count ? <p className="text-sm text-slate-500">{t("dbp.remove.pickFirst")}</p> : (
          <div className="space-y-4">
            {p && (
              <>
                <p className="text-sm text-slate-700"><span className="font-medium text-slate-900">{t("dbp.remove.goes")}:</span> {[...p.accounts, ...p.suppliers].join(", ")}</p>
                {p.live_paid_orders > 0 && (
                  <p className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
                    <TriangleAlert className="size-4 shrink-0" />{t("dbp.remove.liveWarn", { count: p.live_paid_orders, n: f.num(p.live_paid_orders) })}
                  </p>
                )}
                {p.sims_returned > 0 && (
                  <p className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                    <PackageCheck className="size-4 shrink-0" />{t("dbp.remove.returned", { count: p.sims_returned, n: f.num(p.sims_returned) })}
                  </p>
                )}
                <PreviewView p={p} />
                <p className="text-xs text-slate-500">{t("dbp.remove.stays")}</p>
              </>
            )}
            {preview.error && <Alert>{preview.error.message}</Alert>}
            <div className={cx("flex flex-wrap items-center gap-3", p && "border-t border-slate-100 pt-4")}>
              <span className="text-sm font-medium text-slate-700">{t("dbp.remove.picked", { count })}</span>
              <button type="button" onClick={clear} className="text-xs font-medium text-brand hover:underline">{t("dbp.remove.clearPick")}</button>
              <div className="ml-auto flex flex-wrap gap-3">
                <Button variant="secondary" busy={preview.isPending} onClick={() => preview.mutate()}>{t(p ? "dbp.fresh.recount" : "dbp.fresh.preview")}</Button>
                {p && <Button variant="danger" onClick={() => setConfirming(true)}><Eraser className="mr-1 size-4" />{t("dbp.remove.continue")}</Button>}
              </div>
            </div>
          </div>
        )}
      </Card>

      {confirming && p && (
        <ConfirmModal info={d} codeOptional={!d.code_required} word={p.confirm_word} title={t("dbp.remove.confirmTitle", { names: picked })}
          text={[t("dbp.remove.confirmText", { n: f.num(p.removed_total) }), p.live_paid_orders ? t("dbp.remove.liveWarn", { count: p.live_paid_orders, n: f.num(p.live_paid_orders) }) : ""].join(" ")}
          action={t("dbp.remove.run")} onRun={(proof) => call(api.POST(`${BASE}/run`, { body: { ...body, ...proof, code: proof.code || null } }))}
          onClose={() => setConfirming(false)}
          onDone={(out) => { setConfirming(false); setDone({ out, names: picked }); clear(); void qc.invalidateQueries(); }} />
      )}
    </div>
  );
}

const match = (q: string, ...texts: (string | null)[]) => texts.some((x) => x?.toLowerCase().includes(q));

/** The accounts to list; `via` names the picked account above that takes this one along. */
function accountRows(all: Account[], picked: Set<string>, q: string) {
  const path: Account[] = []; // the list is a tree in order, so this holds the row's ancestors
  const out: { a: Account; via: string | null }[] = [];
  for (const a of all) {
    path.length = a.depth;
    const via = path.find((x) => picked.has(x.id))?.name ?? null;
    path.push(a);
    if (!q || match(q, a.name)) out.push({ a, via });
  }
  return out;
}

function supplierRows(all: Supplier[], picked: Set<string>, q: string) {
  const names = new Set(all.filter((s) => picked.has(s.id) && s.kind === "s2p").map((s) => s.name));
  return all.filter((s) => !q || match(q, s.name, s.code)).map((s) => ({ s, via: s.parent_name && names.has(s.parent_name) ? s.parent_name : null }));
}

function PickCard({ title, text, total, rows }: { title: string; text: string; total: number; rows: (q: string) => React.ReactNode[] }) {
  const t = useT();
  const [q, setQ] = useState("");
  const list = rows(q.trim().toLowerCase());
  return (
    <Card title={title}>
      <p className="mb-3 text-sm text-slate-500">{text}</p>
      {total > 6 && (
        <label className="mb-2 flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 focus-within:border-brand">
          <Search className="size-4 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("dbp.remove.search")} aria-label={t("dbp.remove.search")} className="w-full bg-transparent text-sm outline-none" />
        </label>
      )}
      {list.length ? <ul className="max-h-[28rem] divide-y divide-slate-100 overflow-y-auto">{list}</ul>
        : <p className="py-6 text-center text-sm text-slate-500">{t(total ? "dbp.remove.noMatch" : "dbp.remove.none")}</p>}
    </Card>
  );
}

function Row({ name, logo, badges, facts, live, checked, disabled, indent, onChange }: {
  name: string; logo: React.ReactNode; badges: React.ReactNode; facts: string[]; live: number; checked: boolean; disabled: boolean; indent: number; onChange: () => void;
}) {
  const t = useT();
  const text = facts.filter(Boolean).join(" · ");
  return (
    <li style={{ paddingLeft: `${Math.min(indent, 5) * 1.25}rem` }}>
      <label className={cx("flex items-center gap-3 rounded-lg px-2 py-2.5", checked ? "bg-red-50/60" : "hover:bg-slate-50", !disabled && "cursor-pointer")}>
        <input type="checkbox" className="size-4 shrink-0 accent-red-600" checked={checked} disabled={disabled} onChange={onChange} aria-label={name} />
        {logo}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><span className="truncate text-sm font-medium text-slate-900">{name}</span>{badges}</span>
          <span className="block text-xs text-slate-500">{text || (live ? "" : t("dbp.remove.empty"))}</span>
        </span>
        {live > 0 && <Badge tone="amber">{t("dbp.remove.live", { count: live })}</Badge>}
      </label>
    </li>
  );
}
