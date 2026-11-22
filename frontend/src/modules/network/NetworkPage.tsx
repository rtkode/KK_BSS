import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call, type Tenant, type TenantDetail } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys, useMe, useTenants } from "@/app/queries";
import { ApiKeysPanel } from "@/modules/api/ApiKeysPanel";
import { UsersPanel } from "@/modules/iam/UsersPanel";
import { getLanguage, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Badge, Button, Card, Field, Modal, SecretOnce, Select, Spinner, cx } from "@/ui";

/** Order tenants depth-first so each one sits right under its parent. */
function asTree(list: Tenant[]): Tenant[] {
  const children = new Map<string | null, Tenant[]>();
  for (const t of list) children.set(t.parent_id ?? null, [...(children.get(t.parent_id ?? null) ?? []), t]);
  const root = list.find((t) => t.depth === 0);
  const out: Tenant[] = [];
  const walk = (t: Tenant) => { out.push(t); for (const c of children.get(t.id) ?? []) walk(c); };
  if (root) walk(root);
  return out;
}

export function NetworkPage() {
  const tr = useT();
  const cat = useCatalog();
  const { data: me } = useMe();
  const tenants = useTenants();
  const [adding, setAdding] = useState(false);
  const canManage = !!me?.permissions.includes("tenants.manage");
  const tree = asTree(tenants.data ?? []);

  return (
    <>
      <PageHeader title={tr("network.title")} subtitle={tr("network.subtitle")}
        actions={canManage ? <Button onClick={() => setAdding(true)}>{tr("network.add")}</Button> : undefined} />
      <Card>
        {tenants.isPending && <Spinner />}
        {tenants.error && <Alert>{tenants.error.message}</Alert>}
        <ul className="divide-y divide-slate-100">
          {tree.map((t) => (
            <li key={t.id}>
              <Link to={`/network/${t.id}`} className="flex items-center justify-between gap-4 py-2.5 hover:bg-slate-50">
                <span className="flex items-center gap-2" style={{ paddingLeft: `${t.depth * 1.5}rem` }}>
                  {t.depth > 0 && <span className="text-slate-300">└</span>}
                  <span className="font-medium text-slate-800">{t.name}</span>
                  <Badge tone={t.type === "reseller" ? "slate" : "blue"}>{cat.tenantType(t.type)}</Badge>
                  {t.depth === 0 && <span className="text-xs text-slate-400">{tr("network.you")}</span>}
                </span>
                <span className="flex items-center gap-2">
                  {t.live_api_approved && <Badge tone="blue">{tr("network.liveApi")}</Badge>}
                  <Badge tone={t.status === "active" ? "green" : "red"}>{tr(`network.statuses.${t.status}`)}</Badge>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      {adding && <AddTenant tenants={tree} onClose={() => setAdding(false)} />}
    </>
  );
}

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);

function AddTenant({ tenants, onClose }: { tenants: Tenant[]; onClose: () => void }) {
  const tr = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const parents = tenants.filter((t) => t.type !== "reseller");
  const [parentId, setParentId] = useState(parents[0]?.id ?? "");
  const [type, setType] = useState<"partner" | "reseller">("partner");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [adminEmail, setAdminEmail] = useState("");
  const [adminName, setAdminName] = useState("");
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/tenants", {
      body: {
        parent_id: parentId, type, name, slug, modules: [],
        admin_email: adminEmail || null, admin_name: adminName || null,
      },
    })),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.tenants }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  const parent = parents.find((p) => p.id === parentId);

  return (
    <Modal title={tr("network.add")} onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <Alert tone="success">{tr("network.created", { name: create.data.tenant.name })}</Alert>
          {create.data.admin_temporary_password && (
            <SecretOnce label={tr("network.tempPasswordFor", { email: create.data.admin_email })} value={create.data.admin_temporary_password}
              note={create.data.admin_emailed
                ? tr("users.secretEmailed")
                : tr("users.secretShare")} />
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{tr("common.close")}</Button>
            <Button onClick={() => navigate(`/network/${create.data.tenant.id}`)}>{tr("network.openAccount")}</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Select label={tr("network.under")} name="parent" value={parentId} onChange={(e) => setParentId(e.target.value)}
            options={parents.map((p) => ({ value: p.id, label: `${"— ".repeat(p.depth)}${p.name}` }))} />
          <Select label={tr("network.type")} name="type" value={type} onChange={(e) => setType(e.target.value as "partner" | "reseller")}
            options={[
              { value: "partner", label: parent && parent.type === "partner" ? tr("network.typeSubPartner") : tr("network.typePartner") },
              { value: "reseller", label: tr("network.typeReseller") },
            ]} />
          <Field label={tr("roles.name")} name="name" required minLength={2} maxLength={200} value={name}
            onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} />
          <Field label={tr("network.shortName")} name="slug" required pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]" value={slug}
            onChange={(e) => { setSlug(e.target.value); setSlugTouched(true); }} hint={tr("network.shortNameHint")} />
          <div className="space-y-3 rounded-lg bg-slate-50 p-3">
            <p className="text-sm font-medium text-slate-700">{tr("network.firstAdmin")}</p>
            <Field label={tr("login.email")} name="admin_email" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
            <Field label={tr("users.fullName")} name="admin_name" maxLength={200} value={adminName} onChange={(e) => setAdminName(e.target.value)} />
          </div>
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{tr("common.cancel")}</Button>
            <Button type="submit" busy={create.isPending}>{tr("common.create")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const TABS = ["overview", "users", "api"] as const;

export function TenantPage() {
  const tr = useT();
  const cat = useCatalog();
  const { tenantId = "" } = useParams();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [tab, setTab] = useState<(typeof TABS)[number]>("overview");
  const tenant = useQuery({
    queryKey: keys.tenant(tenantId),
    queryFn: () => call(api.GET("/api/v1/tenants/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
  const onSaved = (t: TenantDetail) => {
    qc.setQueryData(keys.tenant(tenantId), t);
    void qc.invalidateQueries({ queryKey: keys.tenants });
    void qc.invalidateQueries({ queryKey: ["api-credentials"] });
  };
  const path = { params: { path: { tenant_id: tenantId } } };
  const setStatus = useMutation({
    mutationFn: (status: "active" | "suspended") => call(api.PATCH("/api/v1/tenants/{tenant_id}", { ...path, body: { status } })),
    onSuccess: onSaved,
  });

  if (tenant.isPending) return <Spinner />;
  if (tenant.error) return <Alert>{tenant.error.message}</Alert>;
  const t = tenant.data;
  const perms = new Set(me?.permissions ?? []);
  const below = t.depth > 0;

  return (
    <>
      <nav className="mb-2 text-sm text-slate-500">
        <Link to="/network" className="hover:text-slate-800">{tr("network.title")}</Link>
        {t.path.slice(0, -1).map((c) => <span key={c.id}> / <Link to={`/network/${c.id}`} className="hover:text-slate-800">{c.name}</Link></span>)}
      </nav>
      <PageHeader title={t.name} subtitle={`${cat.tenantType(t.type)} · ${t.slug} · ${tr("roles.userCount", { count: t.user_count })} · ${tr("network.keyCount", { count: t.api_key_count })}`}
        actions={below && perms.has("tenants.manage") ? (
          t.status === "active"
            ? <Button variant="danger" busy={setStatus.isPending} onClick={() => setStatus.mutate("suspended")}>{tr("network.suspend")}</Button>
            : <Button busy={setStatus.isPending} onClick={() => setStatus.mutate("active")}>{tr("network.reactivate")}</Button>
        ) : undefined} />
      {t.status === "suspended" && <div className="mb-4"><Alert>{tr("network.suspendedNote")}</Alert></div>}
      {setStatus.error && <div className="mb-4"><Alert>{setStatus.error.message}</Alert></div>}
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {TABS.map((name) => (
          <button key={name} type="button" onClick={() => setTab(name)}
            className={cx("-mb-px border-b-2 px-3 py-2 text-sm font-medium", tab === name ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {tr(`network.tabs.${name}`)}
          </button>
        ))}
      </div>
      {tab === "overview" && <Overview t={t} canModules={below && perms.has("modules.manage")} canApprove={below && perms.has("api.live.approve")} onSaved={onSaved} />}
      {tab === "users" && <Card><UsersPanel tenantId={t.id} /></Card>}
      {tab === "api" && <ApiKeysPanel tenantId={t.id} />}
    </>
  );
}

function Overview({ t, canModules, canApprove, onSaved }: { t: TenantDetail; canModules: boolean; canApprove: boolean; onSaved: (t: TenantDetail) => void }) {
  const tr = useT();
  const cat = useCatalog();
  const path = { params: { path: { tenant_id: t.id } } };
  const toggle = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) =>
      call(api.PUT("/api/v1/tenants/{tenant_id}/modules/{module_key}", { params: { path: { tenant_id: t.id, module_key: key } }, body: { enabled } })),
    onSuccess: onSaved,
  });
  const approve = useMutation({
    mutationFn: (approved: boolean) => call(api.PUT("/api/v1/tenants/{tenant_id}/live-api", { ...path, body: { approved } })),
    onSuccess: onSaved,
  });
  const apiOn = t.modules.find((m) => m.key === "partner_api")?.enabled;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <Card title={tr("dashboard.modules")}>
        <p className="mb-3 text-sm text-slate-600">{tr("network.modulesNote")}</p>
        <ul className="divide-y divide-slate-100">
          {t.modules.map((m) => {
            const blocked = !m.available ? tr("network.comingLater") : !m.parent_enabled ? tr("network.notOnAbove") : null;
            return (
              <li key={m.key} className="flex items-center justify-between gap-4 py-2.5">
                <div>
                  <p className="text-sm font-medium text-slate-800">{cat.module(m.key, m.name)}</p>
                  <p className="text-xs text-slate-500">{blocked ?? cat.moduleText(m.key, m.description)}</p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" role="switch" aria-label={cat.module(m.key, m.name)} className="h-4 w-4 accent-[var(--brand-primary)]"
                    checked={m.enabled} disabled={!canModules || (!m.enabled && !!blocked) || toggle.isPending}
                    onChange={(e) => toggle.mutate({ key: m.key, enabled: e.target.checked })} />
                  <span className={m.enabled ? "text-emerald-700" : "text-slate-400"}>{m.enabled ? tr("dashboard.on") : tr("network.off")}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {toggle.error && <div className="mt-3"><Alert>{toggle.error.message}</Alert></div>}
      </Card>
      <Card title={tr("network.liveAccess")}>
        <p className="text-sm text-slate-600">
          {t.live_api_approved
            ? tr("network.approvedOn", { date: new Date(t.live_api_approved_at ?? "").toLocaleDateString(getLanguage()) })
            : tr("network.notApproved")}
        </p>
        {canApprove && (
          <div className="mt-4">
            {t.live_api_approved
              ? <Button variant="danger" busy={approve.isPending} onClick={() => approve.mutate(false)}>{tr("network.withdraw")}</Button>
              : <Button busy={approve.isPending} disabled={!apiOn} onClick={() => approve.mutate(true)}>{tr("network.approve")}</Button>}
            {!apiOn && !t.live_api_approved && <p className="mt-2 text-xs text-slate-500">{tr("network.apiFirst")}</p>}
          </div>
        )}
        {approve.error && <div className="mt-3"><Alert>{approve.error.message}</Alert></div>}
      </Card>
    </div>
  );
}
