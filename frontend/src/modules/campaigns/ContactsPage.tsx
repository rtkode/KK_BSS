import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BellOff, CheckCircle2, Download, FileUp, MailOpen, MousePointerClick, Plus, RefreshCw, RotateCw, Search, Send, Tag, Trash2, Users,
} from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { Alert, Badge, Button, Check, EmptyRow, Modal, Spinner, cx, fmtDate } from "@/ui";
import { CampaignData } from "./CampaignData";
import { ConfirmBox, ExternalContacts } from "./ExternalContacts";
import { BouncedPill, CustomerPill, EmailPill, STATE_STYLE } from "./StatusPills";
import {
  CUSTOMER_STATES, IMPORT_CHUNK, IMPORT_FIELDS, IMPORT_MAX, attrKey, ckeys, guessColumn, parseCsv, statusTone, useCampaignAccounts, useCampaignsChanged, useTags, type CampaignAccount,
} from "./campaigns";

const SIZE = 50;

/** /campaigns/contacts — the master data library every campaign is sent to. */
export function ContactsPage() {
  const t = useT();
  const me = useMe().data;
  const canEdit = !!me?.permissions.includes("campaigns.contacts");
  const accounts = useCampaignAccounts();
  const tags = useTags();
  const changed = useCampaignsChanged();
  const canPlan = !!me?.permissions.includes("campaigns.manage");
  const [tab, setTab] = useState<"contacts" | "data" | "external" | "unsubscribes">(() => {
    const v = new URLSearchParams(window.location.search).get("tab");
    return v === "data" || v === "external" ? v : "contacts";
  });
  const [tenant, setTenant] = useState("");
  const [q, setQ] = useState("");
  const [subscribed, setSubscribed] = useState("");
  const [state, setState] = useState("");
  const [source, setSource] = useState("");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(1);
  const [picked, setPickedRaw] = useState<Set<string>>(new Set());
  // true = every contact matching the filters, not just the ticked rows on this page
  const [allMatch, setAllMatch] = useState(false);
  const setPicked = (v: Set<string> | ((p: Set<string>) => Set<string>)) => { setAllMatch(false); setPickedRaw(v); };
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<"add" | "import" | "tag" | "unsub" | "delete" | "extDelete" | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const filters = { tenant, q, subscribed, state, source, tag, page };
  const list = useQuery({
    queryKey: ckeys.contacts(filters),
    placeholderData: (p) => p,
    queryFn: () => call(api.GET("/api/v1/campaigns/contacts", {
      params: { query: {
        tenant_id: tenant || undefined, q: q || undefined, subscribed: (subscribed || undefined) as never, state: (state || undefined) as never,
        source: (source || undefined) as never, tag: tag || undefined, page, size: SIZE,
      } },
    })),
  });
  const reset = (f: () => void) => { f(); setPage(1); setPicked(new Set()); };

  const bulk = useMutation({
    mutationFn: (b: { action: "tag" | "untag" | "unsubscribe" | "delete"; tag?: string }) =>
      call(api.POST("/api/v1/campaigns/contacts/bulk", { body: {
        ...(allMatch
          ? { ids: [], match: { tenant_id: tenant || null, q: q || null, subscribed: (subscribed || null) as never, state: (state || null) as never, source: (source || null) as never, tag: tag || null } }
          : { ids: [...picked] }),
        action: b.action, tag: b.tag ?? null,
      } })),
    onSuccess: (d) => { setPicked(new Set()); setModal(null); changed(); setNotice({ tone: "success", text: t("campaigns.contacts.bulkDone", { count: d.changed }) }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });
  const sync = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/contacts/sync", { params: { query: tenant ? { tenant_id: tenant } : {} } })),
    onSuccess: (d) => { changed(); setNotice({ tone: "success", text: t("campaigns.contacts.synced", { count: d.changed }) }); },
    onError: (e) => setNotice({ tone: "error", text: e.message }),
  });

  const totals = useMemo(() => {
    const rows = (accounts.data ?? []).filter((a) => !tenant || a.id === tenant);
    return rows.reduce((s, a) => ({ contacts: s.contacts + a.contacts, subscribed: s.subscribed + a.subscribed, active: s.active + a.active, expired: s.expired + a.expired }),
      { contacts: 0, subscribed: 0, active: 0, expired: 0 });
  }, [accounts.data, tenant]);
  const items = list.data?.items ?? [];
  const allPicked = items.length > 0 && items.every((c) => picked.has(c.id));
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / SIZE));
  const total = list.data?.total ?? 0;
  const exportUrl = `/api/v1/campaigns/contacts/export.csv${tenant ? `?tenant_id=${tenant}` : ""}`;

  return (
    <div>
      <PageHeader refresh title={t("campaigns.contacts.title")} subtitle={t("campaigns.contacts.subtitle")}
        actions={
          <div className="flex flex-wrap gap-2">
            <a href={exportUrl} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"><Download className="size-4" />{t("campaigns.contacts.export")}</a>
            {canEdit && <Button variant="secondary" busy={sync.isPending} onClick={() => sync.mutate()} title={t("campaigns.contacts.syncHint")}><RefreshCw className="size-4" />{t("campaigns.contacts.sync")}</Button>}
            {canEdit && <Button variant="secondary" onClick={() => setModal("import")} data-tour="contacts-import"><FileUp className="size-4" />{t("campaigns.contacts.import")}</Button>}
            {canEdit && <Button onClick={() => setModal("add")} data-tour="contacts-add"><Plus className="size-4" />{t("campaigns.contacts.add")}</Button>}
          </div>
        } />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-tour="contacts-kpis">
        <Kpi icon={<Users className="size-5" />} label={t("campaigns.contacts.kpi.total")} value={totals.contacts} tone="from-indigo-500 to-violet-500"
          sub={t("campaigns.contacts.kpi.getEmails", { count: totals.subscribed })} on={!state} onClick={() => reset(() => setState(""))} />
        <Kpi icon={<StateIcon s="active" />} label={t("campaigns.cstate.active")} value={totals.active} tone={STATE_STYLE.active!.card}
          sub={t("campaigns.contacts.kpi.activeSub")} on={state === "active"} onClick={() => reset(() => setState("active"))} />
        <Kpi icon={<StateIcon s="expired" />} label={t("campaigns.cstate.expired")} value={totals.expired} tone={STATE_STYLE.expired!.card}
          sub={t("campaigns.contacts.kpi.expiredSub")} on={state === "expired"} onClick={() => reset(() => setState("expired"))} />
        <Kpi icon={<StateIcon s="none" />} label={t("campaigns.cstate.none")} value={totals.contacts - totals.active - totals.expired} tone={STATE_STYLE.none!.card}
          sub={t("campaigns.contacts.kpi.noneSub")} on={state === "none"} onClick={() => reset(() => setState("none"))} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented value={tab} onChange={setTab} options={[["contacts", t("campaigns.contacts.tab.contacts")], ["data", t("campaigns.contacts.tab.data")], ["external", t("campaigns.contacts.tab.external")], ["unsubscribes", t("campaigns.contacts.tab.unsubscribes")]]} />
        {(accounts.data?.length ?? 0) > 1 && (
          <select value={tenant} onChange={(e) => reset(() => setTenant(e.target.value))} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" data-tour="contacts-account">
            <option value="">{t("campaigns.allAccounts")}</option>
            {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.contacts})</option>)}
          </select>
        )}
      </div>

      {notice && <div className="mb-4"><Alert tone={notice.tone}>{notice.text}</Alert></div>}

      {tab === "data" ? <CampaignData tenant={tenant} canEdit={canEdit} canPlan={canPlan} onShowTag={(x) => { reset(() => setTag(x)); setTab("contacts"); }} />
        : tab === "external" ? <ExternalContacts tenant={tenant} canEdit={canEdit} canPlan={canPlan} />
        : tab === "unsubscribes" ? <Unsubscribes tenant={tenant} /> : (
        <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3" data-tour="contacts-filters">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
              <input value={q} onChange={(e) => reset(() => setQ(e.target.value))} placeholder={t("campaigns.contacts.search")}
                className="w-64 rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
            </div>
            <Filter value={subscribed} onChange={(v) => reset(() => setSubscribed(v))} all={t("campaigns.contacts.f.anySubscription")}
              options={[["yes", t("campaigns.contacts.subscribed")], ["no", t("campaigns.contacts.unsubscribed")], ["bounced", t("campaigns.bounce.pill")]]} />
            <Filter value={state} onChange={(v) => reset(() => setState(v))} all={t("campaigns.contacts.f.anyState")}
              options={[...CUSTOMER_STATES.map((s) => [s, t(`campaigns.cstate.${s}`)] as [string, string]), ["inactive", t("campaigns.cstate.inactive")]]} />
            <Filter value={source} onChange={(v) => reset(() => setSource(v))} all={t("campaigns.contacts.f.anySource")}
              options={(["shop", "import", "manual", "external"] as const).map((s) => [s, t(`campaigns.source.${s}`)])} />
            <Filter value={tag} onChange={(v) => reset(() => setTag(v))} all={t("campaigns.contacts.f.anyTag")} options={(tags.data ?? []).map((x) => [x, x])} />
            <span className="ml-auto text-sm text-slate-500">{t("campaigns.contacts.count", { count: list.data?.total ?? 0 })}</span>
            {canEdit && (!source || source === "external") && (
              <Button variant="secondary" className="!py-1.5 text-xs text-red-600" onClick={() => setModal("extDelete")} data-tour="contacts-ext-delete">
                <Trash2 className="size-3.5" />{t("campaigns.contacts.extDelete.button")}
              </Button>
            )}
          </div>

          {picked.size > 0 && canEdit && (
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-brand/5 px-3 py-2 text-sm">
              <b>{allMatch ? t("campaigns.contacts.pickedAll", { count: total }) : t("campaigns.contacts.picked", { count: picked.size })}</b>
              {!allMatch && allPicked && total > picked.size && (
                <button className="text-xs font-medium text-brand hover:underline" onClick={() => setAllMatch(true)}>{t("campaigns.contacts.pickAll", { count: total })}</button>
              )}
              <Button variant="secondary" className="!py-1 text-xs" onClick={() => setModal("tag")}><Tag className="size-3.5" />{t("campaigns.contacts.bulk.tag")}</Button>
              <Button variant="secondary" className="!py-1 text-xs" onClick={() => setModal("unsub")}><BellOff className="size-3.5" />{t("campaigns.contacts.bulk.unsubscribe")}</Button>
              <Button variant="secondary" className="!py-1 text-xs text-red-600" onClick={() => setModal("delete")}><Trash2 className="size-3.5" />{t("common.delete")}</Button>
              <button className="ml-auto text-xs text-slate-500 hover:underline" onClick={() => setPicked(new Set())}>{t("campaigns.contacts.clear")}</button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  {canEdit && <th className="w-8 px-3 py-2"><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(items.map((c) => c.id)))} /></th>}
                  <th className="px-3 py-2">{t("campaigns.contacts.col.contact")}</th>
                  {(accounts.data?.length ?? 0) > 1 && <th className="px-3 py-2">{t("campaigns.account")}</th>}
                  <th className="px-3 py-2">{t("campaigns.contacts.col.status")}</th>
                  <th className="px-3 py-2">{t("campaigns.contacts.col.tags")}</th>
                  <th className="px-3 py-2">{t("campaigns.contacts.col.source")}</th>
                  <th className="px-3 py-2 text-right">{t("campaigns.contacts.col.engagement")}</th>
                  <th className="px-3 py-2">{t("campaigns.contacts.col.added")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.isPending ? <EmptyRow cols={8}><Spinner /></EmptyRow> : !items.length ? (
                  <EmptyRow cols={8}>{t("campaigns.contacts.empty")}</EmptyRow>
                ) : items.map((c) => (
                  <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(c.id)}>
                    {canEdit && (
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={picked.has(c.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} />
                      </td>
                    )}
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={c.name || c.email} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-900">{c.name || "—"}</div>
                          <div className="truncate text-xs text-slate-500">{c.email}{c.country ? ` · ${c.country}` : ""}</div>
                        </div>
                      </div>
                    </td>
                    {(accounts.data?.length ?? 0) > 1 && <td className="px-3 py-2 text-slate-600">{c.tenant_name}</td>}
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        <CustomerPill state={c.customer_state} />
                        <EmailPill on={c.subscribed} />
                        {c.bounced_at && <BouncedPill kind={c.bounce_kind} />}
                      </div>
                    </td>
                    <td className="px-3 py-2"><div className="flex max-w-[14rem] flex-wrap gap-1">{c.tags.map((x) => <span key={x} className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{x}</span>)}</div></td>
                    <td className="px-3 py-2 text-slate-600">{t(`campaigns.source.${c.source}`)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                      <span title={t("campaigns.contacts.sent")} className="mr-3 inline-flex items-center gap-1"><Send className="size-3.5 text-slate-400" />{c.emails_sent}</span>
                      <span title={t("campaigns.contacts.opened")} className="inline-flex items-center gap-1"><MailOpen className="size-3.5 text-slate-400" />{c.emails_opened}</span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">{fmtDate(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-3 py-2 text-sm">
              <Button variant="secondary" className="!py-1" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>
              <span className="text-slate-500">{t("campaigns.pageOf", { page, pages })}</span>
              <Button variant="secondary" className="!py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</Button>
            </div>
          )}
        </div>
      )}

      {modal === "add" && <AddContact accounts={accounts.data ?? []} tenant={tenant} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setNotice({ tone: "success", text: m }); }} />}
      {modal === "import" && <ImportContacts accounts={accounts.data ?? []} tenant={tenant} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setNotice({ tone: "success", text: m }); }} />}
      {modal === "tag" && <TagModal tags={tags.data ?? []} busy={bulk.isPending} onClose={() => setModal(null)} onApply={(tg, remove) => bulk.mutate({ action: remove ? "untag" : "tag", tag: tg })} />}
      {(modal === "unsub" || modal === "delete") && (
        <ConfirmBox
          title={modal === "unsub" ? t("campaigns.contacts.bulk.unsubscribe") : t("common.delete")}
          text={t(modal === "unsub" ? "campaigns.contacts.confirmUnsub" : "campaigns.contacts.confirmDelete", { count: allMatch ? total : picked.size })}
          action={modal === "unsub" ? t("campaigns.contacts.bulk.unsubscribe") : t("common.delete")}
          danger={modal === "delete"} busy={bulk.isPending} onClose={() => setModal(null)}
          onOk={() => bulk.mutate({ action: modal === "unsub" ? "unsubscribe" : "delete" })}
        />
      )}
      {modal === "extDelete" && (
        <ExternalDelete
          query={{ tenant_id: tenant || undefined, q: q || undefined, subscribed: (subscribed || undefined) as never, tag: tag || undefined }}
          onClose={() => setModal(null)}
          onDone={(n) => { setModal(null); setPicked(new Set()); changed(); setNotice({ tone: "success", text: t("campaigns.contacts.extDelete.done", { count: n }) }); }}
        />
      )}
      {open && <ContactDrawer id={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </div>
  );
}

function StateIcon({ s }: { s: string }) {
  const Icon = STATE_STYLE[s]!.icon;
  return <Icon className="size-5" />;
}

function Kpi({ icon, label, value, tone, sub, on, onClick }: { icon: ReactNode; label: string; value: number; tone: string; sub?: string; on?: boolean; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cx("relative overflow-hidden rounded-2xl bg-white p-4 text-left shadow-sm ring-1 transition hover:shadow-md", on ? "ring-2 ring-brand" : "ring-slate-200/80")}>
      <div className={cx("absolute -right-6 -top-6 size-24 rounded-full bg-gradient-to-br opacity-15", tone)} />
      <div className={cx("mb-3 inline-flex rounded-xl bg-gradient-to-br p-2 text-white shadow-sm", tone)}>{icon}</div>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="font-display text-2xl text-slate-900">{value.toLocaleString()}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </button>
  );
}

function Filter({ value, onChange, options, all }: { value: string; onChange: (v: string) => void; options: [string, string][]; all: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={cx("rounded-lg border px-2.5 py-2 text-sm", value ? "border-brand bg-brand/5" : "border-slate-300 bg-white")}>
      <option value="">{all}</option>
      {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}

const HUES = ["bg-indigo-500", "bg-rose-500", "bg-emerald-500", "bg-amber-500", "bg-sky-500", "bg-violet-500", "bg-teal-500"];
function Avatar({ name }: { name: string }) {
  const h = [...name].reduce((s, c) => s + c.charCodeAt(0), 0);
  const initials = name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
  return <span className={cx("flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white", HUES[h % HUES.length])}>{initials}</span>;
}

function Unsubscribes({ tenant }: { tenant: string }) {
  const t = useT();
  const q = useQuery({
    queryKey: ckeys.unsubscribes(tenant),
    queryFn: () => call(api.GET("/api/v1/campaigns/unsubscribes", { params: { query: tenant ? { tenant_id: tenant } : {} } })),
  });
  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      <p className="border-b border-slate-100 px-4 py-3 text-sm text-slate-500">{t("campaigns.contacts.unsubHint")}</p>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">{t("campaigns.contacts.col.email")}</th>
            <th className="px-3 py-2">{t("campaigns.account")}</th>
            <th className="px-3 py-2">{t("campaigns.contacts.col.via")}</th>
            <th className="px-3 py-2">{t("campaigns.contacts.col.campaign")}</th>
            <th className="px-3 py-2">{t("campaigns.contacts.col.reason")}</th>
            <th className="px-3 py-2">{t("campaigns.contacts.col.when")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {q.isPending ? <EmptyRow cols={6}><Spinner /></EmptyRow> : !q.data?.length ? <EmptyRow cols={6}>{t("campaigns.contacts.noUnsubs")}</EmptyRow> : q.data.map((u, i) => (
            <tr key={i}>
              <td className="px-3 py-2 font-medium">{u.email}</td>
              <td className="px-3 py-2 text-slate-600">{u.tenant_name}</td>
              <td className="px-3 py-2"><Badge>{t(`campaigns.via.${u.via}`)}</Badge></td>
              <td className="px-3 py-2 text-slate-600">{u.campaign_name ?? "—"}</td>
              <td className="px-3 py-2 text-slate-600">{u.reason ?? "—"}</td>
              <td className="px-3 py-2 text-xs text-slate-500">{fmtDate(u.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
function L({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>{children}</label>;
}

function AccountPick({ accounts, value, onChange }: { accounts: CampaignAccount[]; value: string; onChange: (v: string) => void }) {
  const t = useT();
  if (accounts.length < 2) return null;
  return (
    <L label={t("campaigns.account")}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </L>
  );
}

function AddContact({ accounts, tenant, onClose, onDone }: { accounts: CampaignAccount[]; tenant: string; onClose: () => void; onDone: (m: string) => void }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const [owner, setOwner] = useState(tenant || accounts.find((a) => a.own)?.id || "");
  const [f, setF] = useState({ email: "", first_name: "", last_name: "", phone: "", country: "", language: "", tags: "", notes: "" });
  const [consent, setConsent] = useState(true);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/contacts", {
      params: { query: owner ? { tenant_id: owner } : {} },
      body: {
        email: f.email.trim(), first_name: f.first_name || null, last_name: f.last_name || null, phone: f.phone || null,
        country: f.country.toUpperCase() || null, language: f.language || null, tags: f.tags.split(",").map((x) => x.trim()).filter(Boolean),
        notes: f.notes || null, subscribed: consent, attributes: {},
      },
    })),
    onSuccess: (d) => { changed(); onDone(t(d.merged ? "campaigns.contacts.merged" : "campaigns.contacts.added", { email: d.email })); },
  });
  return (
    <Modal title={t("campaigns.contacts.add")} onClose={onClose} wide>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <AccountPick accounts={accounts} value={owner} onChange={setOwner} />
        <L label={t("campaigns.contacts.col.email")}><input type="email" required value={f.email} onChange={set("email")} className={inputCls} autoFocus /></L>
        <div className="grid gap-3 sm:grid-cols-2">
          <L label={t("campaigns.contacts.firstName")}><input value={f.first_name} onChange={set("first_name")} className={inputCls} /></L>
          <L label={t("campaigns.contacts.lastName")}><input value={f.last_name} onChange={set("last_name")} className={inputCls} /></L>
          <L label={t("campaigns.contacts.phone")}><input value={f.phone} onChange={set("phone")} className={inputCls} /></L>
          <L label={t("campaigns.contacts.country")}><input value={f.country} onChange={set("country")} maxLength={2} placeholder="ES" className={inputCls} /></L>
          <L label={t("campaigns.contacts.language")}><input value={f.language} onChange={set("language")} maxLength={5} placeholder="en" className={inputCls} /></L>
          <L label={t("campaigns.contacts.col.tags")}><input value={f.tags} onChange={set("tags")} placeholder="vip, europe" className={inputCls} /></L>
        </div>
        <L label={t("campaigns.contacts.notes")}><textarea value={f.notes} onChange={set("notes")} rows={2} className={inputCls} /></L>
        <Check label={t("campaigns.contacts.consent")} hint={t("campaigns.contacts.consentHint")} checked={consent} onChange={setConsent} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending}><Plus className="size-4" />{t("campaigns.contacts.add")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportContacts({ accounts, tenant, onClose, onDone }: { accounts: CampaignAccount[]; tenant: string; onClose: () => void; onDone: (m: string) => void }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const input = useRef<HTMLInputElement>(null);
  const [owner, setOwner] = useState(tenant || accounts.find((a) => a.own)?.id || "");
  const [rows, setRows] = useState<string[][]>([]);
  const [map, setMap] = useState<string[]>([]);
  const [file, setFile] = useState("");
  const [consent, setConsent] = useState(false);
  const [update, setUpdate] = useState(true);
  const [tags, setTags] = useState("");
  const [split, setSplit] = useState<"first_rest" | "rest_last">("first_rest");
  const [done, setDone] = useState(0);
  const [err, setErr] = useState("");
  const header = rows[0] ?? [];
  const body = rows.slice(1);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr("");
    const text = await f.text();
    const parsed = parseCsv(text);
    if (parsed.length < 2) { setErr(t("campaigns.import.emptyFile")); return; }
    if (parsed.length - 1 > IMPORT_MAX) { setErr(t("campaigns.import.tooMany", { count: parsed.length - 1, max: IMPORT_MAX.toLocaleString() })); return; }
    setFile(f.name);
    setRows(parsed);
    setMap((parsed[0] ?? []).map(guessColumn));
  };
  const ready = map.includes("email");
  const run = useMutation({
    mutationFn: async () => {
      const data = body.map((r) => {
        const o: Record<string, string> = {};
        const attributes: Record<string, string> = {};
        map.forEach((m, i) => {
          const v = r[i]?.trim();
          if (!m || !v) return;
          if (m === "extra") { const k = attrKey(header[i] ?? ""); if (k) attributes[k] = v; } else o[m] = v;
        });
        return { email: o.email ?? "", full_name: o.full_name || null, first_name: o.first_name || null, last_name: o.last_name || null, phone: o.phone || null,
          country: o.country || null, language: o.language || null, tags: o.tags || null, subscribed: o.subscribed || null, attributes };
      });
      // Big files go in parts, so the server never gets one huge request.
      const total = { added: 0, updated: 0, skipped: 0, invalid: [] as string[] };
      setDone(0);
      for (let start = 0; start < data.length; start += IMPORT_CHUNK) {
        const part = data.slice(start, start + IMPORT_CHUNK).map((r, i) => ({ ...r, n: start + i + 2 })).filter((r) => r.email);
        if (part.length) {
          const d = await call(api.POST("/api/v1/campaigns/contacts/import", {
            params: { query: owner ? { tenant_id: owner } : {} },
            body: {
              rows: part.map(({ n: _n, ...r }) => r), first_row: part[0]!.n, consent, update_existing: update, name_split: split,
              tags: tags.split(",").map((x) => x.trim()).filter(Boolean),
            },
          }));
          total.added += d.added; total.updated += d.updated; total.skipped += d.skipped;
          total.invalid.push(...d.invalid);
        }
        setDone(Math.min(data.length, start + IMPORT_CHUNK));
      }
      return total;
    },
    onSuccess: (d) => {
      changed();
      const summary = t("campaigns.import.done", { added: d.added, updated: d.updated, skipped: d.skipped });
      if (d.invalid.length) setErr(`${summary} ${t("campaigns.import.invalid", { count: d.invalid.length, list: d.invalid.slice(0, 5).join(", ") })}`);
      else onDone(summary);
    },
    onSettled: () => changed(),
  });
  return (
    <Modal title={t("campaigns.contacts.import")} onClose={onClose} wide="xl">
      <div className="space-y-4">
        <AccountPick accounts={accounts} value={owner} onChange={setOwner} />
        <input ref={input} type="file" accept=".csv,.txt,.tsv" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
        <button type="button" onClick={() => input.current?.click()}
          className="flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-8 text-sm text-slate-600 hover:border-brand hover:bg-brand/5"
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files[0]); }}>
          <FileUp className="size-8 text-slate-400" />
          {file ? <b>{file} · {t("campaigns.import.rows", { count: body.length })}</b> : <span>{t("campaigns.import.drop")}</span>}
          <span className="text-xs text-slate-400">{t("campaigns.import.format")}</span>
        </button>
        {rows.length > 0 && (
          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50">
                <tr>
                  {header.map((h, i) => (
                    <th key={i} className="px-2 py-2 text-left">
                      <div className="mb-1 truncate text-xs font-medium text-slate-500">{h}</div>
                      <select value={map[i] ?? ""} onChange={(e) => setMap(map.map((m, j) => (j === i ? e.target.value : m)))}
                        className={cx("w-full rounded-md border px-1.5 py-1 text-xs", map[i] ? "border-brand bg-brand/5" : "border-slate-300")}>
                        <option value="">{t("campaigns.import.skip")}</option>
                        {IMPORT_FIELDS.map((k) => <option key={k} value={k}>{t(`campaigns.import.field.${k}`)}</option>)}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {body.slice(0, 5).map((r, i) => <tr key={i}>{header.map((_, j) => <td key={j} className="max-w-[12rem] truncate px-2 py-1.5 text-slate-600">{r[j]}</td>)}</tr>)}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && !ready && <Alert tone="info">{t("campaigns.import.needEmail")}</Alert>}
        {map.includes("full_name") && (
          <L label={t("campaigns.import.split")}>
            <select value={split} onChange={(e) => setSplit(e.target.value as typeof split)} className={inputCls}>
              {(["first_rest", "rest_last"] as const).map((k) => <option key={k} value={k}>{t(`campaigns.import.splitAs.${k}`, { example: fullNameExample(body, map)[k] })}</option>)}
            </select>
            <span className="mt-1 block text-xs text-slate-500">{t("campaigns.import.splitHint")}</span>
          </L>
        )}
        <L label={t("campaigns.import.tags")}><input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="newsletter-2027" className={inputCls} /></L>
        <Check label={t("campaigns.import.consent")} hint={t("campaigns.import.consentHint")} checked={consent} onChange={setConsent} />
        <Check label={t("campaigns.import.update")} checked={update} onChange={setUpdate} />
        {run.isPending && body.length > IMPORT_CHUNK && (
          <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all" style={{ width: `${(100 * done) / Math.max(1, body.length)}%` }} /></div>
        )}
        {(err || run.error) && <Alert>{err || run.error?.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
          <Button busy={run.isPending} disabled={!ready} onClick={() => { setErr(""); run.mutate(); }}><FileUp className="size-4" />
            {run.isPending ? t("campaigns.import.progress", { done: done.toLocaleString(), total: body.length.toLocaleString() }) : t("campaigns.import.run", { count: body.length })}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** A real name from the file to show how each split rule cuts it. */
function fullNameExample(body: string[][], map: string[]): { first_rest: string; rest_last: string } {
  const col = map.indexOf("full_name");
  const name = body.map((r) => (r[col] ?? "").trim().replace(/\s+/g, " ")).find((n) => n.split(" ").length >= 3 && !n.includes(","))
    ?? body.map((r) => (r[col] ?? "").trim().replace(/\s+/g, " ")).find((n) => n.includes(" ") && !n.includes(",")) ?? "Ana María García";
  const p = name.split(" ");
  return { first_rest: `${p[0]} | ${p.slice(1).join(" ")}`, rest_last: `${p.slice(0, -1).join(" ")} | ${p[p.length - 1]}` };
}

function TagModal({ tags, busy, onClose, onApply }: { tags: string[]; busy: boolean; onClose: () => void; onApply: (tag: string, remove: boolean) => void }) {
  const t = useT();
  const [tag, setTag] = useState("");
  return (
    <Modal title={t("campaigns.contacts.bulk.tag")} onClose={onClose}>
      <div className="space-y-3">
        <input list="kk-tags" value={tag} onChange={(e) => setTag(e.target.value)} className={inputCls} placeholder="vip" autoFocus />
        <datalist id="kk-tags">{tags.map((x) => <option key={x} value={x} />)}</datalist>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={!tag.trim()} busy={busy} onClick={() => onApply(tag.trim(), true)}>{t("campaigns.contacts.removeTag")}</Button>
          <Button disabled={!tag.trim()} busy={busy} onClick={() => onApply(tag.trim(), false)}><Tag className="size-4" />{t("campaigns.contacts.addTag")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function ContactDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const q = useQuery({ queryKey: ckeys.contact(id), queryFn: () => call(api.GET("/api/v1/campaigns/contacts/{contact_id}", { params: { path: { contact_id: id } } })) });
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => call(api.PUT("/api/v1/campaigns/contacts/{contact_id}", { params: { path: { contact_id: id } }, body: body as never })),
    onSuccess: () => { setEdit(null); changed(); },
  });
  const sub = useMutation({
    mutationFn: (subscribed: boolean) => call(api.POST("/api/v1/campaigns/contacts/{contact_id}/subscription", { params: { path: { contact_id: id } }, body: { subscribed, reason: null } })),
    onSuccess: changed,
  });
  const again = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/contacts/{contact_id}/clear-bounce", { params: { path: { contact_id: id } } })),
    onSuccess: changed,
  });
  const c = q.data;
  return (
    <Modal title={c?.name || c?.email || t("campaigns.contacts.contact")} onClose={onClose} wide>
      {!c ? <div className="flex justify-center py-10"><Spinner /></div> : (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar name={c.name || c.email} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{c.email}</div>
              <div className="text-xs text-slate-500">{c.tenant_name} · {t(`campaigns.source.${c.source}`)} · {t("campaigns.contacts.since", { date: fmtDate(c.created_at) })}</div>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <CustomerPill state={c.customer_state} size="md" />
              <EmailPill on={c.subscribed} />
              {c.bounced_at && <BouncedPill kind={c.bounce_kind} />}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 text-center">
            <Mini icon={<Send className="size-4" />} label={t("campaigns.contacts.sent")} value={c.emails_sent} />
            <Mini icon={<MailOpen className="size-4" />} label={t("campaigns.contacts.opened")} value={c.emails_opened} />
            <Mini icon={<MousePointerClick className="size-4" />} label={t("campaigns.contacts.lastClick")} value={c.last_clicked_at ? fmtDate(c.last_clicked_at) : "—"} />
          </div>

          {c.bounced_at && (
            <Alert tone="info">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 flex-1">{t("campaigns.bounce.contact", { date: fmtDate(c.bounced_at), reason: t(`campaigns.bounce.kind.${c.bounce_kind ?? "other"}`) })}</span>
                {canEdit && <Button variant="secondary" busy={again.isPending} onClick={() => again.mutate()}><RotateCw className="size-4" />{t("campaigns.bounce.again")}</Button>}
              </div>
            </Alert>
          )}
          {again.error && <Alert>{again.error.message}</Alert>}
          {!c.subscribed && (
            <Alert tone="info">
              {t("campaigns.contacts.unsubscribedOn", { date: fmtDate(c.unsubscribed_at) })}
              {c.unsubscribe_reason ? ` ${t("campaigns.contacts.reason", { reason: c.unsubscribe_reason })}` : ""}
              {c.unsubscribed_from.length > 0 && ` ${t("campaigns.contacts.from", { list: c.unsubscribed_from.join(", ") })}`}
            </Alert>
          )}

          {edit ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {(["first_name", "last_name", "phone", "country", "language", "tags"] as const).map((k) => (
                <L key={k} label={t(`campaigns.contacts.field.${k}`)}><input value={edit[k] ?? ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} className={inputCls} /></L>
              ))}
              <div className="sm:col-span-2"><L label={t("campaigns.contacts.notes")}><textarea value={edit.notes ?? ""} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} rows={2} className={inputCls} /></L></div>
              {save.error && <div className="sm:col-span-2"><Alert>{save.error.message}</Alert></div>}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button variant="secondary" onClick={() => setEdit(null)}>{t("common.cancel")}</Button>
                <Button busy={save.isPending} onClick={() => save.mutate({
                  first_name: edit.first_name || null, last_name: edit.last_name || null, phone: edit.phone || null, country: edit.country?.toUpperCase() || null,
                  language: edit.language || null, notes: edit.notes || null,
                  tags: (edit.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean),
                })}>{t("common.save")}</Button>
              </div>
            </div>
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
              <Row k={t("campaigns.contacts.phone")} v={c.phone} />
              <Row k={t("campaigns.contacts.country")} v={c.country} />
              <Row k={t("campaigns.contacts.language")} v={c.language} />
              <dt className="self-center text-slate-500">{t("campaigns.contacts.col.customer")}</dt>
              <dd><CustomerPill state={c.customer_state} note={c.customer_state === "expired" && c.plan_ended_at ? t("campaigns.contacts.planEnded", { date: fmtDate(c.plan_ended_at) }) : undefined} /></dd>
              <Row k={t("campaigns.contacts.consentAt")} v={c.consent_at ? fmtDate(c.consent_at) : null} />
              <Row k={t("campaigns.contacts.col.tags")} v={c.tags.join(", ")} />
              {Object.entries(c.attributes).map(([k, v]) => <Row key={k} k={k} v={String(v)} />)}
              {c.notes && <div className="col-span-2 rounded-lg bg-slate-50 p-2 text-slate-600">{c.notes}</div>}
            </dl>
          )}

          {c.mails.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold">{t("campaigns.contacts.mails")}</h3>
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
                {c.mails.map((m) => (
                  <li key={m.campaign_id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <span className="flex-1 truncate">{m.campaign_name}</span>
                    {m.clicked_at ? <Badge tone="green">{t("campaigns.rstatus.clicked")}</Badge> : m.opened_at ? <Badge tone="blue">{t("campaigns.rstatus.opened")}</Badge>
                      : <Badge tone={statusTone(m.status)}>{t(`campaigns.rstatus.${m.status}`)}</Badge>}
                    <span className="text-xs text-slate-500">{fmtDate(m.sent_at)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {canEdit && !edit && (
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
              {c.subscribed
                ? <Button variant="secondary" busy={sub.isPending} onClick={() => sub.mutate(false)}><BellOff className="size-4" />{t("campaigns.contacts.unsubscribe")}</Button>
                : <Button variant="secondary" busy={sub.isPending} onClick={() => { if (window.confirm(t("campaigns.contacts.confirmResub"))) sub.mutate(true); }}><CheckCircle2 className="size-4" />{t("campaigns.contacts.resubscribe")}</Button>}
              <Button onClick={() => setEdit({
                first_name: c.first_name ?? "", last_name: c.last_name ?? "", phone: c.phone ?? "", country: c.country ?? "", language: c.language ?? "",
                tags: c.tags.join(", "), notes: c.notes ?? "",
              })}>{t("common.edit")}</Button>
            </div>
          )}
          {sub.error && <Alert>{sub.error.message}</Alert>}
        </div>
      )}
    </Modal>
  );
}

function Mini({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-3">
      <div className="mb-1 flex justify-center text-slate-400">{icon}</div>
      <div className="text-sm font-semibold text-slate-900">{value}</div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string | null | undefined }) => (
  <>
    <dt className="text-slate-500">{k}</dt>
    <dd className="truncate text-slate-800">{v || "—"}</dd>
  </>
);

type ExtQuery = { tenant_id?: string; q?: string; subscribed?: "yes" | "no" | "bounced"; tag?: string };

/** Delete the external system's emails that match the list filters (never ones linked to a shop customer). */
function ExternalDelete({ query, onClose, onDone }: { query: ExtQuery; onClose: () => void; onDone: (n: number) => void }) {
  const t = useT();
  const [sure, setSure] = useState(false);
  const check = useQuery({
    queryKey: ["campaigns", "ext-delete-check", query],
    queryFn: () => call(api.POST("/api/v1/campaigns/contacts/delete-external", { params: { query: { ...query, check: true } } })),
  });
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/contacts/delete-external", { params: { query } })),
    onSuccess: (d) => onDone(d.count),
  });
  const n = check.data?.count ?? 0;
  const filtered = !!(query.q || query.subscribed || query.tag);
  return (
    <Modal title={t("campaigns.contacts.extDelete.title")} onClose={onClose}>
      {check.isPending ? <Spinner /> : check.error ? <Alert tone="error">{check.error.message}</Alert> : (
        <div className="space-y-3 text-sm text-slate-700">
          <p>{t(filtered ? "campaigns.contacts.extDelete.filtered" : "campaigns.contacts.extDelete.all", { count: n })}</p>
          {(check.data?.kept ?? 0) > 0 && <p className="text-slate-500">{t("campaigns.contacts.extDelete.kept", { count: check.data?.kept ?? 0 })}</p>}
          <p className="text-slate-500">{t("campaigns.contacts.extDelete.note")}</p>
          {n > 0 && <Check checked={sure} onChange={setSure} label={t("campaigns.contacts.extDelete.sure")} />}
          {run.error && <Alert tone="error">{run.error.message}</Alert>}
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="danger" busy={run.isPending} disabled={!sure || !n} onClick={() => run.mutate()}>
          <Trash2 className="size-4" />{t("campaigns.contacts.extDelete.go", { count: n })}
        </Button>
      </div>
    </Modal>
  );
}
