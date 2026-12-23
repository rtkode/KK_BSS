import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BellOff, CheckCircle2, CopyCheck, Download, FileUp, Layers, Megaphone, Search, Smartphone, Trash2, UploadCloud, UserPlus, Users,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { CountUp } from "@/app/CountUp";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Check, Modal, Spinner, cx, fmtDate } from "@/ui";
import { EmailPill } from "./StatusPills";
import { ckeys, useCampaignAccounts, useCampaignsChanged, type CampaignAccount } from "./campaigns";

type Category = Schemas["ExtCategoryOut"];
type CheckOut = Schemas["ExtCheckOut"];
type ExtRow = Schemas["ExternalRow"];

const SIZE = 50;
const PART = 900 * 1024;
/** Steps on the way to buying again, in order: the furthest one wins when an email repeats. */
export const EXT_STAGES = ["registered", "not_installed", "installed", "used", "recharged"] as const;
export const EXT_TONE: Record<string, { card: string; dot: string; pill: string }> = {
  registered: { card: "from-sky-500/10 to-sky-500/0 ring-sky-200", dot: "bg-sky-500", pill: "bg-sky-50 text-sky-800 ring-sky-200" },
  not_installed: { card: "from-amber-500/10 to-amber-500/0 ring-amber-200", dot: "bg-amber-500", pill: "bg-amber-50 text-amber-800 ring-amber-200" },
  installed: { card: "from-orange-500/10 to-orange-500/0 ring-orange-200", dot: "bg-orange-500", pill: "bg-orange-50 text-orange-800 ring-orange-200" },
  used: { card: "from-violet-500/10 to-violet-500/0 ring-violet-200", dot: "bg-violet-500", pill: "bg-violet-50 text-violet-800 ring-violet-200" },
  recharged: { card: "from-emerald-500/10 to-emerald-500/0 ring-emerald-200", dot: "bg-emerald-500", pill: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
};
const stageOf = (cats: Category[], key: string) => cats.find((c) => c.key === key)?.stage ?? "registered";

export function useExtLabels(cats: Category[]) {
  const t = useT();
  const win = (w: string) => (w ? t(`campaigns.ext.win.${w}`) : t("campaigns.ext.win.any"));
  return {
    stage: (s: string) => t(`campaigns.ext.stage.${s}`),
    win,
    cat: (key: string) => {
      const c = cats.find((x) => x.key === key);
      return c ? `${t(`campaigns.ext.stage.${c.stage}`)} · ${win(c.window)}` : key;
    },
    code: (key: string) => cats.find((x) => x.key === key)?.code ?? key,
  };
}

function CatPill({ cats, k }: { cats: Category[]; k: string }) {
  const l = useExtLabels(cats);
  const s = stageOf(cats, k);
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", EXT_TONE[s]?.pill)} title={l.code(k)}>
      <span className={cx("size-1.5 rounded-full", EXT_TONE[s]?.dot)} />{l.cat(k)}
    </span>
  );
}

/** Contacts > External contacts: people from another system, one per email, ready for campaigns. */
export function ExternalContacts({ tenant, canEdit, canPlan }: { tenant: string; canEdit: boolean; canPlan: boolean }) {
  const t = useT();
  const accounts = useCampaignAccounts();
  const changed = useCampaignsChanged();
  const [cat, setCat] = useState("");
  const [q, setQ] = useState("");
  const [dup, setDup] = useState(false);
  const [page, setPage] = useState(1);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  // Picked rows: their campaign contact ids (contacts tab actions work on those).
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState<{ action: "unsubscribe" | "delete"; ids: string[] } | null>(null);

  const summary = useQuery({
    queryKey: [...ckeys.all, "external", "summary", tenant],
    queryFn: () => call(api.GET("/api/v1/campaigns/external/summary", { params: { query: tenant ? { tenant_id: tenant } : {} } })),
  });
  const list = useQuery({
    queryKey: [...ckeys.all, "external", "list", tenant, cat, q, dup, page],
    placeholderData: (p) => p,
    queryFn: () => call(api.GET("/api/v1/campaigns/external", {
      params: { query: { tenant_id: tenant || undefined, category: cat || undefined, q: q || undefined, dup, page, size: SIZE } },
    })),
  });
  const clear = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/campaigns/external", { params: { query: tenant ? { tenant_id: tenant } : {} } })),
    onSuccess: () => { changed(); setNotice({ tone: "success", text: t("campaigns.ext.cleared") }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });

  const act = useMutation({
    mutationFn: (b: { action: "unsubscribe" | "delete"; ids: string[] }) =>
      call(api.POST("/api/v1/campaigns/contacts/bulk", { body: { ids: b.ids, action: b.action } })),
    onSuccess: (d, b) => {
      setAsk(null); setPicked(new Set()); changed();
      setNotice({ tone: "success", text: t(b.action === "delete" ? "campaigns.ext.act.deleted" : "campaigns.ext.act.unsubscribed", { count: d.changed }) });
    },
    onError: (e) => { setAsk(null); setNotice({ tone: "error", text: e.message }); },
  });
  const s = summary.data;
  const cats = s?.categories ?? [];
  const l = useExtLabels(cats);
  const reset = (f: () => void) => { f(); setPage(1); setPicked(new Set()); };
  const items = list.data?.items ?? [];
  const pickable = items.filter((r) => r.contact_id).map((r) => r.contact_id!);
  const allPicked = pickable.length > 0 && pickable.every((id) => picked.has(id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / SIZE));
  const multi = (accounts.data?.length ?? 0) > 1;
  const own = accounts.data?.find((a) => a.own)?.id ?? "";
  const target = tenant || own;
  const dupUrl = `/api/v1/campaigns/external/duplicates.csv${tenant ? `?tenant_id=${tenant}` : ""}`;

  if (summary.isPending) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (summary.error) return <Alert>{summary.error.message}</Alert>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-6 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-teal-900 p-5 text-white shadow-lg">
        <div className="min-w-64 flex-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-teal-200"><UploadCloud className="size-4" />{t("campaigns.ext.title")}</div>
          <p className="mt-1 max-w-xl text-sm text-slate-200">{t("campaigns.ext.intro")}</p>
        </div>
        <Big value={s?.total ?? 0} label={t("campaigns.ext.people")} />
        <Big value={s?.duplicates ?? 0} label={t("campaigns.ext.merged")} onClick={() => reset(() => setDup(!dup))} on={dup} />
        <Big value={s?.with_iccid ?? 0} label={t("campaigns.ext.withIccid")} />
        <Big value={s?.gets_emails ?? 0} label={t("campaigns.ext.getsEmails")} />
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:flex-col">
          {canEdit && <Button onClick={() => setImporting(true)} data-tour="ext-import"><FileUp className="size-4" />{t("campaigns.ext.import")}</Button>}
          {(s?.duplicates ?? 0) > 0 && (
            <a href={dupUrl} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-sm font-medium text-white ring-1 ring-white/20 hover:bg-white/20">
              <Download className="size-4" />{t("campaigns.ext.dupCsv")}
            </a>
          )}
        </div>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {!s?.total ? (
        <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white/60 p-10 text-center">
          <UploadCloud className="mx-auto size-9 text-slate-300" />
          <p className="mt-3 font-medium text-slate-800">{t("campaigns.ext.emptyTitle")}</p>
          <p className="mx-auto mt-1 max-w-lg text-sm text-slate-500">{t("campaigns.ext.emptyText")}</p>
          {canEdit && <Button className="mt-4" onClick={() => setImporting(true)}><FileUp className="size-4" />{t("campaigns.ext.import")}</Button>}
        </div>
      ) : (
        <>
          <section data-tour="ext-board">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-semibold text-slate-900"><Layers className="size-4 text-slate-400" />{t("campaigns.ext.byCategory")}</h2>
              {cat && <button className="text-sm font-medium text-brand hover:underline" onClick={() => reset(() => setCat(""))}>{t("campaigns.ext.showAll")}</button>}
            </div>
            <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
              {EXT_STAGES.map((st) => {
                const inStage = cats.filter((c) => c.stage === st);
                const n = inStage.reduce((a, c) => a + (s.by_category[c.key] ?? 0), 0);
                return (
                  <div key={st} className={cx("rounded-2xl bg-gradient-to-b p-3 ring-1", EXT_TONE[st]?.card, cat === st && "ring-2")}>
                    <button className="flex w-full items-baseline justify-between gap-2 text-left" onClick={() => reset(() => setCat(cat === st ? "" : st))}>
                      <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600"><span className={cx("size-2 rounded-full", EXT_TONE[st]?.dot)} />{l.stage(st)}</span>
                      <span className="font-display text-2xl tabular-nums text-slate-900"><CountUp value={n} /></span>
                    </button>
                    <div className="mt-2 space-y-1.5">
                      {inStage.map((c) => {
                        const v = s.by_category[c.key] ?? 0;
                        return (
                          <div key={c.key} className={cx("group rounded-xl bg-white/80 px-3 py-2 ring-1 ring-slate-200/70 transition", cat === c.key ? "ring-2 ring-slate-900" : "hover:bg-white")}>
                            <button className="flex w-full items-center justify-between gap-2 text-left" onClick={() => reset(() => setCat(cat === c.key ? "" : c.key))} title={c.code}>
                              <span className="text-sm text-slate-700">{l.win(c.window)}</span>
                              <span className="text-lg font-semibold tabular-nums text-slate-900"><CountUp value={v} /></span>
                            </button>
                            <div className="mt-1 flex items-center justify-between gap-2">
                              <code className="truncate text-[11px] text-slate-400">{c.tag}</code>
                              {canPlan && v > 0 && (
                                <Link to={`/campaigns/new?tag=${encodeURIComponent(c.tag)}&name=${encodeURIComponent(l.cat(c.key))}`}
                                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-brand opacity-70 hover:underline group-hover:opacity-100">
                                  <Megaphone className="size-3" />{t("campaigns.ext.campaign")}
                                </Link>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
                <input value={q} onChange={(e) => reset(() => setQ(e.target.value))} placeholder={t("campaigns.ext.search")}
                  className="w-72 rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
              </div>
              <select value={cat} onChange={(e) => reset(() => setCat(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                <option value="">{t("campaigns.ext.anyCategory")}</option>
                {EXT_STAGES.map((st) => (
                  <optgroup key={st} label={l.stage(st)}>
                    <option value={st}>{t("campaigns.ext.allOf", { stage: l.stage(st) })}</option>
                    {cats.filter((c) => c.stage === st).map((c) => <option key={c.key} value={c.key}>{l.cat(c.key)}</option>)}
                  </optgroup>
                ))}
              </select>
              <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-slate-700 ring-1 ring-slate-200">
                <input type="checkbox" checked={dup} onChange={(e) => reset(() => setDup(e.target.checked))} className="accent-[var(--brand-primary)]" />
                {t("campaigns.ext.onlyDup")}
              </label>
              <span className="ml-auto text-sm text-slate-500">{t("campaigns.ext.count", { count: list.data?.total ?? 0 })}</span>
            </div>
            {canEdit && picked.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-brand/5 px-3 py-2 text-sm">
                <b>{t("campaigns.contacts.picked", { count: picked.size })}</b>
                <Button variant="secondary" className="!py-1 text-xs" onClick={() => setAsk({ action: "unsubscribe", ids: [...picked] })}><BellOff className="size-3.5" />{t("campaigns.contacts.bulk.unsubscribe")}</Button>
                <Button variant="secondary" className="!py-1 text-xs text-red-600" onClick={() => setAsk({ action: "delete", ids: [...picked] })}><Trash2 className="size-3.5" />{t("common.delete")}</Button>
                <button className="ml-auto text-xs text-slate-500 hover:underline" onClick={() => setPicked(new Set())}>{t("campaigns.contacts.clear")}</button>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    {canEdit && <th className="w-8 px-3 py-2"><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(pickable))} /></th>}
                    <th className="px-3 py-2">{t("campaigns.ext.col.email")}</th>
                    <th className="px-3 py-2">{t("campaigns.ext.col.category")}</th>
                    <th className="px-3 py-2">{t("campaigns.ext.col.last")}</th>
                    <th className="px-3 py-2">{t("campaigns.ext.col.sub")}</th>
                    <th className="px-3 py-2">ICCID</th>
                    <th className="px-3 py-2">{t("campaigns.ext.col.rows")}</th>
                    {multi && <th className="px-3 py-2">{t("campaigns.account")}</th>}
                    {canEdit && <th className="px-3 py-2" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((r) => (
                    <Row key={r.id} r={r} cats={cats} multi={multi}
                      edit={canEdit ? { picked: !!r.contact_id && picked.has(r.contact_id), toggle, ask: (action) => r.contact_id && setAsk({ action, ids: [r.contact_id] }) } : undefined} />
                  ))}
                  {list.data && !list.data.items.length && (
                    <tr><td colSpan={(multi ? 7 : 6) + (canEdit ? 2 : 0)} className="px-3 py-10 text-center text-slate-500">{t("campaigns.ext.noMatch")}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2 text-sm text-slate-600">
                <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("campaigns.back")}</Button>
                <span>{t("campaigns.pageOf", { page, pages })}</span>
                <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("campaigns.next")}</Button>
              </div>
            )}
          </div>
        </>
      )}

      {(s?.imports.length ?? 0) > 0 && (
        <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">{t("campaigns.ext.loads")}</h2>
            {canEdit && (s?.total ?? 0) > 0 && (
              <Button variant="secondary" className="!py-1 text-xs" busy={clear.isPending}
                onClick={() => { if (window.confirm(t("campaigns.ext.confirmClear", { count: s?.total ?? 0 }))) clear.mutate(); }}>
                <Trash2 className="size-3.5" />{t("campaigns.ext.clear")}
              </Button>
            )}
          </div>
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {s!.imports.map((r) => (
                <tr key={r.id} className="text-slate-600">
                  <td className="py-2 pr-3 text-slate-900">{r.file_name ?? "—"}{multi && <span className="ml-2 text-xs text-slate-400">{r.tenant_name}</span>}</td>
                  <td className="py-2 pr-3">{fmtDate(r.created_at)}</td>
                  <td className="py-2 pr-3">{t(`campaigns.ext.mode.${r.mode}`)}</td>
                  <td className="py-2 pr-3 tabular-nums">{t("campaigns.ext.loadLine", { people: r.people, added: r.added, updated: r.updated, removed: r.removed, dup: r.duplicates })}</td>
                  <td className="py-2 text-xs text-slate-400">{r.created_by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {ask && (
        <ConfirmBox
          title={ask.action === "delete" ? t("common.delete") : t("campaigns.contacts.bulk.unsubscribe")}
          text={t(ask.action === "delete" ? "campaigns.ext.act.confirmDelete" : "campaigns.contacts.confirmUnsub", { count: ask.ids.length })}
          action={ask.action === "delete" ? t("common.delete") : t("campaigns.contacts.bulk.unsubscribe")}
          danger={ask.action === "delete"} busy={act.isPending} onClose={() => setAsk(null)} onOk={() => act.mutate(ask)}
        />
      )}
      {importing && (
        <ImportExternal tenant={target} accounts={accounts.data ?? []} cats={cats} hasPeople={(s?.total ?? 0) > 0}
          onClose={() => setImporting(false)}
          onDone={(text) => { setImporting(false); changed(); setNotice({ tone: "success", text }); }} />
      )}
    </div>
  );
}

function Big({ value, label, onClick, on }: { value: number; label: string; onClick?: () => void; on?: boolean }) {
  const body = (
    <>
      <div className="font-display text-4xl tabular-nums"><CountUp value={value} /></div>
      <div className="text-xs text-slate-300">{label}</div>
    </>
  );
  return onClick
    ? <button onClick={onClick} className={cx("rounded-xl px-2 py-1 text-right transition hover:bg-white/10", on && "bg-white/15 ring-1 ring-white/30")}>{body}</button>
    : <div className="px-2 py-1 text-right">{body}</div>;
}

type RowEdit = { picked: boolean; toggle: (id: string) => void; ask: (action: "unsubscribe" | "delete") => void };

function Row({ r, cats, multi, edit }: { r: ExtRow; cats: Category[]; multi: boolean; edit?: RowEdit }) {
  const t = useT();
  const l = useExtLabels(cats);
  return (
    <tr className="group/row hover:bg-slate-50/60">
      {edit && <td className="px-3 py-2">{r.contact_id && <input type="checkbox" checked={edit.picked} onChange={() => edit.toggle(r.contact_id!)} />}</td>}
      <td className="px-3 py-2">
        <div className="font-medium text-slate-900">{r.email}</div>
        {r.subscribed != null && <div className="mt-0.5"><EmailPill on={r.subscribed} /></div>}
      </td>
      <td className="px-3 py-2"><CatPill cats={cats} k={r.category} /></td>
      <td className="px-3 py-2 whitespace-nowrap text-slate-600">
        {r.last_activity_at ? <>{fmtDate(r.last_activity_at)}<div className="text-xs text-slate-400">{t("campaigns.ext.daysAgo", { count: r.days ?? 0 })}</div></> : "—"}
      </td>
      <td className="px-3 py-2 font-mono text-xs text-slate-500">{r.subscriber_id ? <span title={r.subscriber_id}>{r.subscriber_id.slice(0, 8)}…</span> : "—"}</td>
      <td className="px-3 py-2 font-mono text-xs text-slate-600">{r.iccid ?? "—"}</td>
      <td className="px-3 py-2">
        {r.records > 1 ? (
          <span className="group relative inline-flex">
            <Badge tone="amber"><CopyCheck className="mr-1 inline size-3" />{t("campaigns.ext.rowsN", { count: r.records })}</Badge>
            <span className="pointer-events-none absolute right-0 top-6 z-20 hidden w-72 rounded-xl bg-white p-3 text-xs text-slate-600 shadow-xl ring-1 ring-slate-200 group-hover:block">
              <b className="text-slate-800">{t("campaigns.ext.kept", { cat: l.cat(r.category) })}</b>
              <span className="mt-1 block">{t("campaigns.ext.alsoIn")}</span>
              {r.seen.map((x, i) => (
                <span key={i} className="mt-1 block">• {l.cat(x.category)}{x.last_activity ? ` · ${fmtDate(x.last_activity)}` : ""}{x.iccid ? ` · ${x.iccid}` : ""}</span>
              ))}
            </span>
          </span>
        ) : <span className="text-xs text-slate-400">1</span>}
      </td>
      {multi && <td className="px-3 py-2 text-xs text-slate-500">{r.tenant_name}</td>}
      {edit && (
        <td className="whitespace-nowrap px-3 py-2 text-right">
          {r.contact_id && (
            <span className="inline-flex gap-1">
              {r.subscribed && (
                <button title={t("campaigns.contacts.bulk.unsubscribe")} onClick={() => edit.ask("unsubscribe")}
                  className="rounded-lg p-1.5 text-slate-400 ring-1 ring-slate-200 hover:bg-amber-50 hover:text-amber-700"><BellOff className="size-4" /></button>
              )}
              <button title={t("common.delete")} onClick={() => edit.ask("delete")}
                className="rounded-lg p-1.5 text-slate-400 ring-1 ring-slate-200 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
            </span>
          )}
        </td>
      )}
    </tr>
  );
}

/** Pick a file, send it in parts, show what loading would do (duplicates resolved), then load. */
function ImportExternal({ tenant, accounts, cats, hasPeople, onClose, onDone }: {
  tenant: string; accounts: CampaignAccount[]; cats: Category[]; hasPeople: boolean; onClose: () => void; onDone: (text: string) => void;
}) {
  const t = useT();
  const l = useExtLabels(cats);
  const input = useRef<HTMLInputElement>(null);
  const [account, setAccount] = useState(tenant);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<string | null>(null);
  const [sent, setSent] = useState(0);
  const [result, setResult] = useState<CheckOut | null>(null);
  const [mode, setMode] = useState<"replace" | "update">("replace");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = account ? { tenant_id: account } : {};
  const form = (fields: Record<string, string | Blob>) => {
    const b = new FormData();
    for (const [k, v] of Object.entries(fields)) b.append(k, v);
    return { body: b as never, bodySerializer: (x: unknown) => x as FormData };
  };

  const check = useMutation({
    mutationFn: async (f: File) => {
      let id: string | null = null;
      for (let at = 0; at < f.size; at += PART) {
        const part: { upload_id: string } = await call(api.POST("/api/v1/campaigns/external/parts", form({ file: f.slice(at, at + PART), ...(id ? { upload_id: id } : {}) })));
        id = part.upload_id;
        setSent(Math.min(f.size, at + PART));
      }
      if (!id) throw new Error(t("campaigns.ext.emptyFile"));
      setUpload(id);
      return call(api.POST("/api/v1/campaigns/external/check", { params: { query }, ...form({ upload_id: id }) }));
    },
    onSuccess: setResult,
    onError: (e) => setError(e.message),
  });
  const load = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/external/import", {
      params: { query }, ...form({ upload_id: upload!, file_name: file?.name ?? "", mode, consent: consent ? "true" : "false" }),
    })),
    onSuccess: (d) => onDone(t("campaigns.ext.loaded", { people: d.load.people, added: d.load.added, updated: d.load.updated, removed: d.load.removed })),
    onError: (e) => setError(e.message),
  });

  const pick = (f: File | undefined) => {
    if (!f) return;
    setFile(f); setResult(null); setError(null); setSent(0); setUpload(null);
    check.mutate(f);
  };
  const pct = file && file.size ? Math.round((sent / file.size) * 100) : 0;

  return (
    <Modal title={t("campaigns.ext.importTitle")} onClose={onClose} wide="xl">
      <div className="space-y-4">
        {accounts.length > 1 && (
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t("campaigns.ext.intoAccount")}</span>
            <select value={account} disabled={!!file} onChange={(e) => setAccount(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        )}
        <input ref={input} type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        <button onClick={() => input.current?.click()} disabled={check.isPending || load.isPending}
          className="flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 p-6 text-center hover:border-brand hover:bg-white">
          <UploadCloud className="size-8 text-slate-400" />
          <span className="font-medium text-slate-800">{file ? file.name : t("campaigns.ext.pickFile")}</span>
          <span className="text-xs text-slate-500">{file ? `${(file.size / 1048576).toFixed(1)} MB` : t("campaigns.ext.columns")}</span>
        </button>
        {check.isPending && (
          <div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pct}%` }} /></div>
            <p className="mt-1 text-xs text-slate-500">{pct < 100 ? t("campaigns.ext.sending", { pct }) : t("campaigns.ext.checking")}</p>
          </div>
        )}
        {error && <Alert>{error}</Alert>}

        {result && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Fig icon={<FileUp className="size-4" />} label={t("campaigns.ext.fig.rows")} value={result.rows} />
              <Fig icon={<Users className="size-4" />} label={t("campaigns.ext.fig.people")} value={result.people} strong />
              <Fig icon={<CopyCheck className="size-4" />} label={t("campaigns.ext.fig.dup")} value={result.duplicates} tone="amber" />
              <Fig icon={<Smartphone className="size-4" />} label={t("campaigns.ext.fig.invalid")} value={result.invalid} tone={result.invalid ? "rose" : undefined} />
            </div>

            {result.duplicates > 0 && (
              <div className="rounded-xl bg-amber-50/70 p-3 ring-1 ring-amber-200">
                <p className="text-sm font-medium text-amber-900">{t("campaigns.ext.dupTitle", { count: result.duplicates })}</p>
                <p className="mt-0.5 text-xs text-amber-800">{t("campaigns.ext.dupRule")}</p>
                <div className="mt-2 max-h-56 overflow-y-auto rounded-lg bg-white ring-1 ring-amber-100">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-white text-left text-slate-500">
                      <tr><th className="px-2 py-1.5">{t("campaigns.ext.dupSeen")}</th><th className="px-2 py-1.5">{t("campaigns.ext.dupKept")}</th><th className="px-2 py-1.5 text-right">{t("campaigns.ext.dupEmails")}</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {result.pairs.map((p, i) => (
                        <tr key={i}>
                          <td className="px-2 py-1.5 text-slate-600">{p.categories.length === 1 ? t("campaigns.ext.sameTwice", { cat: l.cat(p.categories[0]!) }) : p.categories.map((c) => l.cat(c)).join(" + ")}</td>
                          <td className="px-2 py-1.5"><CatPill cats={cats} k={p.kept} /></td>
                          <td className="px-2 py-1.5 text-right tabular-nums font-medium">{p.emails}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">{t("campaigns.ext.perCategory")}</p>
              <div className="grid gap-1.5 sm:grid-cols-3">
                {cats.map((c) => (
                  <div key={c.key} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
                    <CatPill cats={cats} k={c.key} />
                    <span className="tabular-nums font-semibold text-slate-900">{result.people_by[c.key] ?? 0}</span>
                  </div>
                ))}
              </div>
            </div>

            {result.invalid > 0 && (
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer font-medium text-rose-700">{t("campaigns.ext.invalidRows", { count: result.invalid })}</summary>
                <ul className="mt-1 list-disc pl-5">{result.invalid_rows.map((x) => <li key={x}>{x}</li>)}</ul>
              </details>
            )}

            <div className="space-y-2 rounded-xl bg-slate-50 p-3">
              {hasPeople && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Choice on={mode === "replace"} onClick={() => setMode("replace")} title={t("campaigns.ext.mode.replace")}
                    text={t("campaigns.ext.replaceHint", { leaving: result.leaving, new: result.new })} />
                  <Choice on={mode === "update"} onClick={() => setMode("update")} title={t("campaigns.ext.mode.update")} text={t("campaigns.ext.updateHint")} />
                </div>
              )}
              <Check checked={consent} onChange={setConsent} label={t("campaigns.ext.consent")} hint={t("campaigns.ext.consentHint")} />
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
              <Button busy={load.isPending} disabled={!result.people} onClick={() => load.mutate()}>
                <UserPlus className="size-4" />{t("campaigns.ext.load", { count: result.people })}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Fig({ icon, label, value, strong, tone }: { icon: ReactNode; label: string; value: number; strong?: boolean; tone?: "amber" | "rose" }) {
  return (
    <div className={cx("rounded-xl p-3 ring-1", tone === "amber" ? "bg-amber-50 ring-amber-200" : tone === "rose" ? "bg-rose-50 ring-rose-200" : strong ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200")}>
      <div className={cx("flex items-center gap-1.5 text-xs", strong ? "text-slate-300" : "text-slate-500")}>{icon}{label}</div>
      <div className="mt-1 font-display text-2xl tabular-nums">{value.toLocaleString()}</div>
    </div>
  );
}

function Choice({ on, onClick, title, text }: { on: boolean; onClick: () => void; title: string; text: string }) {
  return (
    <button onClick={onClick} className={cx("rounded-xl bg-white p-3 text-left ring-1 transition", on ? "ring-2 ring-brand" : "ring-slate-200 hover:ring-slate-300")}>
      <span className="flex items-center gap-1.5 text-sm font-medium text-slate-900">{on ? <CheckCircle2 className="size-4 text-brand" /> : <span className="size-4 rounded-full ring-1 ring-slate-300" />}{title}</span>
      <span className="mt-1 block text-xs text-slate-500">{text}</span>
    </button>
  );
}

/** In-app confirmation (no browser pop-up). */
export function ConfirmBox({ title, text, action, danger, busy, onOk, onClose }: {
  title: string; text: string; action: string; danger?: boolean; busy?: boolean; onOk: () => void; onClose: () => void;
}) {
  const t = useT();
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm text-slate-700">{text}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant={danger ? "danger" : "primary"} busy={busy} onClick={onOk}>{action}</Button>
      </div>
    </Modal>
  );
}
