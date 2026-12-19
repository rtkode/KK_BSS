import { useMutation } from "@tanstack/react-query";
import { Copy, LayoutTemplate, Library, Plus, Search, Archive, ArchiveRestore, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { Alert, Badge, Button, Modal, Spinner, cx, fmtDate } from "@/ui";
import { TEMPLATE_STATUSES, statusTone, useCampaignAccounts, useCampaignsChanged, useTemplates, type TemplateRow } from "./campaigns";
import { ALL_STARTERS, STARTER_GROUPS, type Starter } from "./starters";
import { pageHtml, type Design } from "./render";

/** /campaigns/templates — the template master. */
export function TemplatesPage() {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("campaigns.manage");
  const accounts = useCampaignAccounts();
  const [tenant, setTenant] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"mine" | "library" | "ready">("mine");
  const [creating, setCreating] = useState<string | false>(false);
  const list = useTemplates(tenant, status, q);
  const changed = useCampaignsChanged();
  const [err, setErr] = useState("");

  const copy = useMutation({
    mutationFn: (r: TemplateRow) => call(api.POST("/api/v1/campaigns/templates", {
      body: { name: t("campaigns.templates.copyName", { name: r.name }), category: r.category as never, subject: r.subject, copy_from: r.id },
    })),
    onSuccess: (d) => { changed(); nav(`/campaigns/templates/${d.id}`); },
    onError: (e) => setErr(e.message),
  });
  const archive = useMutation({
    mutationFn: (r: TemplateRow) => call(api.POST("/api/v1/campaigns/templates/{template_id}/archive", {
      params: { path: { template_id: r.id }, query: { restore: r.status === "archived" } },
    })),
    onSuccess: changed, onError: (e) => setErr(e.message),
  });
  const del = useMutation({
    mutationFn: (r: TemplateRow) => call(api.DELETE("/api/v1/campaigns/templates/{template_id}", { params: { path: { template_id: r.id } } })),
    onSuccess: changed, onError: (e) => setErr(e.message),
  });

  const items = tab === "mine" ? list.data?.items : list.data?.library;
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of list.data?.items ?? []) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [list.data]);
  const pending = counts.pending ?? 0;

  return (
    <div>
      <PageHeader refresh title={t("campaigns.templates.title")} subtitle={t("campaigns.templates.subtitle")}
        actions={canManage && <Button onClick={() => setCreating("launch")} data-tour="templates-new"><Plus className="size-4" />{t("campaigns.templates.new")}</Button>} />

      <div className="mb-5 flex flex-wrap items-center gap-3" data-tour="templates-filters">
        <Segmented value={tab} onChange={setTab} options={[
          ["mine", t("campaigns.templates.mine")],
          ["library", t("campaigns.templates.library", { n: list.data?.library.length ?? 0 })],
          ["ready", t("campaigns.templates.ready", { n: ALL_STARTERS.length })],
        ]} />
        {tab === "mine" && (
          <Segmented value={status} onChange={setStatus} size="sm"
            options={[["", t("campaigns.all")], ...TEMPLATE_STATUSES.map((s) => [s, `${t(`campaigns.tstatus.${s}`)}${counts[s] ? ` · ${counts[s]}` : ""}`] as [string, string])]} />
        )}
        <div className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("campaigns.templates.search")}
            className="w-64 rounded-xl border border-slate-300 bg-white py-2 pl-8 pr-3 text-sm" />
        </div>
        {(accounts.data?.length ?? 0) > 1 && tab !== "ready" && (
          <select value={tenant} onChange={(e) => setTenant(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">{t("campaigns.allAccounts")}</option>
            {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
      </div>

      {pending > 0 && me?.permissions.includes("campaigns.approve") && status !== "pending" && tab === "mine" && (
        <button type="button" onClick={() => setStatus("pending")} className="mb-4 w-full text-left">
          <Alert tone="info">{t("campaigns.templates.pendingBanner", { count: pending })}</Alert>
        </button>
      )}
      {tab === "library" && <p className="mb-4 text-sm text-slate-500">{t("campaigns.templates.libraryHint")}</p>}
      {err && <div className="mb-4"><Alert>{err}</Alert></div>}

      {tab === "ready" ? (
        <StarterGallery q={q} onPick={canManage ? (key) => setCreating(key) : undefined} />
      ) : list.isPending ? <div className="flex justify-center py-20"><Spinner /></div> : list.error ? <Alert>{list.error.message}</Alert> : !items?.length ? (
        <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white/60 px-6 py-16 text-center">
          {tab === "library" ? <Library className="mx-auto mb-3 size-10 text-slate-300" /> : <LayoutTemplate className="mx-auto mb-3 size-10 text-slate-300" />}
          <p className="font-medium text-slate-700">{t(tab === "library" ? "campaigns.templates.libraryEmpty" : "campaigns.templates.empty")}</p>
          {tab === "mine" && canManage && <Button className="mt-4" onClick={() => setCreating("launch")}><Plus className="size-4" />{t("campaigns.templates.new")}</Button>}
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" data-tour="templates-grid">
          {items.map((r) => (
            <article key={r.id} className="group flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-xl">
              <button type="button" onClick={() => nav(`/campaigns/templates/${r.id}`)} className="relative block h-64 overflow-hidden bg-slate-100 text-left">
                <Thumb design={r.thumb as unknown as Design} brand={r.tenant_name} />
                <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-white to-transparent" />
                <div className="absolute left-3 top-3 flex gap-1.5">
                  <Badge tone={statusTone(r.status)}>{t(`campaigns.tstatus.${r.status}`)}</Badge>
                  {r.shared && <Badge tone="blue">{t("campaigns.templates.shared")}</Badge>}
                </div>
              </button>
              <div className="flex flex-1 flex-col gap-1 px-4 pb-4 pt-2">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="truncate font-semibold text-slate-900">{r.name}</h3>
                  <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">{t(`campaigns.category.${r.category}`)}</span>
                </div>
                <p className="truncate text-sm text-slate-500">{r.subject || <i>{t("campaigns.templates.noSubject")}</i>}</p>
                <p className="mt-auto pt-2 text-xs text-slate-400">
                  {r.own ? "" : `${r.tenant_name} · `}v{r.version} · {fmtDate(r.updated_at)}{r.used_by ? ` · ${t("campaigns.templates.usedBy", { count: r.used_by })}` : ""}
                </p>
                {r.status === "rejected" && r.review_note && <p className="mt-1 line-clamp-2 rounded-lg bg-red-50 px-2 py-1 text-xs text-red-700">{r.review_note}</p>}
                <div className="mt-2 flex gap-1.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                  {canManage && <Button variant="secondary" className="!px-2 !py-1 text-xs" onClick={() => copy.mutate(r)}><Copy className="size-3.5" />{t("campaigns.templates.copy")}</Button>}
                  {r.can_edit && tab === "mine" && (
                    <Button variant="secondary" className="!px-2 !py-1 text-xs" onClick={() => archive.mutate(r)}>
                      {r.status === "archived" ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
                      {t(r.status === "archived" ? "campaigns.templates.restore" : "campaigns.templates.archive")}
                    </Button>
                  )}
                  {r.can_edit && tab === "mine" && !r.used_by && (
                    <Button variant="secondary" className="!px-2 !py-1 text-xs text-red-600" onClick={() => { if (window.confirm(t("campaigns.templates.confirmDelete", { name: r.name }))) del.mutate(r); }}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {creating && <NewTemplate accounts={accounts.data ?? []} tenant={tenant} first={creating} onClose={() => setCreating(false)} />}
    </div>
  );
}

/** A scaled-down live render of the design. */
export function Thumb({ design, brand, scale = 0.42 }: { design: Design | undefined; brand: string; scale?: number }) {
  const html = useMemo(() => (design?.blocks ? pageHtml(design, { brandName: brand }) : ""), [design, brand]);
  if (!html) return <div className="flex size-full items-center justify-center text-slate-300"><LayoutTemplate className="size-10" /></div>;
  return (
    <iframe title="" aria-hidden tabIndex={-1} sandbox="" srcDoc={html} loading="lazy"
      className="pointer-events-none origin-top-left border-0" style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }} />
  );
}

function NewTemplate({ accounts, tenant, first, onClose }: { accounts: { id: string; name: string; own: boolean }[]; tenant: string; first: string; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const changed = useCampaignsChanged();
  const [starter, setStarter] = useState(first);
  const [name, setName] = useState("");
  const [owner, setOwner] = useState(tenant || accounts.find((a) => a.own)?.id || "");
  const create = useMutation({
    mutationFn: () => {
      const s = ALL_STARTERS.find((x) => x.key === starter) ?? ALL_STARTERS[0]!;
      return call(api.POST("/api/v1/campaigns/templates", {
        params: { query: owner ? { tenant_id: owner } : {} },
        body: { name: name.trim() || t(`campaigns.starter.${s.key}`), category: s.category, subject: s.subject, preheader: s.preheader || null, design: s.design() as never },
      }));
    },
    onSuccess: (d) => { changed(); nav(`/campaigns/templates/${d.id}`); },
  });
  return (
    <Modal title={t("campaigns.templates.new")} onClose={onClose} wide="xl">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_16rem]">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("campaigns.templates.name")}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t(`campaigns.starter.${starter}`)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" autoFocus />
          </label>
          {accounts.length > 1 && (
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">{t("campaigns.account")}</span>
              <select value={owner} onChange={(e) => setOwner(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className="text-sm font-medium text-slate-700">{t("campaigns.templates.pickStarter")}</p>
        <div className="max-h-[52vh] overflow-y-auto pr-1">
          <StarterGallery compact selected={starter} onSelect={setStarter} />
        </div>
        {create.error && <Alert>{create.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={create.isPending} onClick={() => create.mutate()}><Plus className="size-4" />{t("campaigns.templates.create")}</Button>
        </div>
      </div>
    </Modal>
  );
}

type GalleryFilter = "" | "animated" | Starter["group"];

/** The ready-made designs, grouped (sales, holidays, customer moments, basics). */
function StarterGallery({ q = "", compact, selected, onSelect, onPick }: {
  q?: string; compact?: boolean; selected?: string; onSelect?: (key: string) => void; onPick?: (key: string) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<GalleryFilter>("");
  const designs = useMemo(() => Object.fromEntries(ALL_STARTERS.map((s) => [s.key, s.design()])), []);
  const needle = q.trim().toLowerCase();
  const shown = ALL_STARTERS.filter((s) =>
    (!filter || (filter === "animated" ? s.animated : s.group === filter))
    && (!needle || `${t(`campaigns.starter.${s.key}`)} ${t(`campaigns.starterHint.${s.key}`)} ${s.subject}`.toLowerCase().includes(needle)));
  const count = (f: GalleryFilter) => ALL_STARTERS.filter((s) => !f || (f === "animated" ? s.animated : s.group === f)).length;
  const chips: [GalleryFilter, string][] = [
    ["", t("campaigns.all")], ...STARTER_GROUPS.map((g) => [g, t(`campaigns.starterGroup.${g}`)] as [GalleryFilter, string]), ["animated", t("campaigns.templates.animated")],
  ];
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {chips.map(([k, label]) => (
          <button key={k || "all"} type="button" onClick={() => setFilter(k)}
            className={cx("flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ring-1 transition",
              filter === k ? "bg-brand text-white ring-brand" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
            {k === "animated" && <Sparkles className="size-3.5" />}{label}<span className="opacity-60">{count(k)}</span>
          </button>
        ))}
      </div>
      <div className={cx("grid gap-4", compact ? "grid-cols-2 md:grid-cols-3" : "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4")} data-tour="templates-ready">
        {shown.map((s) => {
          const body = (
            <>
              <div className={cx("relative overflow-hidden bg-slate-100", compact ? "h-44" : "h-72")}>
                <Thumb design={designs[s.key]} brand="Your brand" scale={compact ? 0.32 : 0.45} />
                {s.animated && (
                  <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-gradient-to-r from-fuchsia-600 to-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow">
                    <Sparkles className="size-3" />{t("campaigns.templates.animatedBadge")}
                  </span>
                )}
                {!compact && <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-white to-transparent" />}
              </div>
              <div className="px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-sm font-semibold text-slate-900">{t(`campaigns.starter.${s.key}`)}</div>
                  <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">{t(`campaigns.starterGroup.${s.group}`)}</span>
                </div>
                <div className="text-xs text-slate-500">{t(`campaigns.starterHint.${s.key}`)}</div>
              </div>
            </>
          );
          return onSelect ? (
            <button key={s.key} type="button" onClick={() => onSelect(s.key)}
              className={cx("overflow-hidden rounded-xl bg-white text-left ring-2 transition", selected === s.key ? "ring-brand" : "ring-slate-200 hover:ring-slate-300")}>
              {body}
            </button>
          ) : (
            <article key={s.key} className="group flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-xl">
              {body}
              {onPick && (
                <div className="px-3 pb-3">
                  <Button variant="secondary" className="w-full !py-1.5 text-xs" onClick={() => onPick(s.key)}><Wand2 className="size-3.5" />{t("campaigns.templates.useThis")}</Button>
                </div>
              )}
            </article>
          );
        })}
      </div>
      {!shown.length && <p className="py-10 text-center text-sm text-slate-500">{t("campaigns.templates.noReady")}</p>}
    </div>
  );
}
