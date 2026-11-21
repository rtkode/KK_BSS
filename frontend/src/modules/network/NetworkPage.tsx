import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call, type Tenant, type TenantDetail } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys, useMe, useTenants } from "@/app/queries";
import { ApiKeysPanel } from "@/modules/api/ApiKeysPanel";
import { UsersPanel } from "@/modules/iam/UsersPanel";
import { Alert, Badge, Button, Card, Field, Modal, SecretOnce, Select, Spinner, cx } from "@/ui";

const TYPE_LABEL: Record<string, string> = { platform: "Platform", partner: "Partner", reseller: "Reseller" };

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
  const { data: me } = useMe();
  const tenants = useTenants();
  const [adding, setAdding] = useState(false);
  const canManage = !!me?.permissions.includes("tenants.manage");
  const tree = asTree(tenants.data ?? []);

  return (
    <>
      <PageHeader title="Partner network" subtitle="Your account and every partner, sub-partner and reseller below it."
        actions={canManage ? <Button onClick={() => setAdding(true)}>Add partner or reseller</Button> : undefined} />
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
                  <Badge tone={t.type === "reseller" ? "slate" : "blue"}>{TYPE_LABEL[t.type]}</Badge>
                  {t.depth === 0 && <span className="text-xs text-slate-400">(you)</span>}
                </span>
                <span className="flex items-center gap-2">
                  {t.live_api_approved && <Badge tone="blue">live API</Badge>}
                  <Badge tone={t.status === "active" ? "green" : "red"}>{t.status}</Badge>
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
    <Modal title="Add partner or reseller" onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <Alert tone="success">{create.data.tenant.name} was created.</Alert>
          {create.data.admin_temporary_password && (
            <SecretOnce label={`Temporary password for ${create.data.admin_email}`} value={create.data.admin_temporary_password}
              note={create.data.admin_emailed
                ? "We also emailed it to them. It is shown only once, and they must choose a new one at first sign-in."
                : "Share it securely. It is shown only once, and they must choose a new one at first sign-in."} />
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Close</Button>
            <Button onClick={() => navigate(`/network/${create.data.tenant.id}`)}>Open account</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Select label="Under" name="parent" value={parentId} onChange={(e) => setParentId(e.target.value)}
            options={parents.map((p) => ({ value: p.id, label: `${"— ".repeat(p.depth)}${p.name}` }))} />
          <Select label="Type" name="type" value={type} onChange={(e) => setType(e.target.value as "partner" | "reseller")}
            options={[
              { value: "partner", label: parent && parent.type === "partner" ? "Sub-partner (can have its own network)" : "Partner (can have its own network)" },
              { value: "reseller", label: "Reseller (sells to customers, no network below)" },
            ]} />
          <Field label="Name" name="name" required minLength={2} maxLength={200} value={name}
            onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} />
          <Field label="Short name" name="slug" required pattern="[a-z0-9][a-z0-9\-]*[a-z0-9]" value={slug}
            onChange={(e) => { setSlug(e.target.value); setSlugTouched(true); }} hint="Lower-case letters, digits and hyphens. Used in links and reports." />
          <div className="space-y-3 rounded-lg bg-slate-50 p-3">
            <p className="text-sm font-medium text-slate-700">First admin (optional)</p>
            <Field label="Email" name="admin_email" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
            <Field label="Full name" name="admin_name" maxLength={200} value={adminName} onChange={(e) => setAdminName(e.target.value)} />
          </div>
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" busy={create.isPending}>Create</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const TABS = ["Overview", "Users", "API access"] as const;

export function TenantPage() {
  const { tenantId = "" } = useParams();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Overview");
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
        <Link to="/network" className="hover:text-slate-800">Partner network</Link>
        {t.path.slice(0, -1).map((c) => <span key={c.id}> / <Link to={`/network/${c.id}`} className="hover:text-slate-800">{c.name}</Link></span>)}
      </nav>
      <PageHeader title={t.name} subtitle={`${TYPE_LABEL[t.type]} · ${t.slug} · ${t.user_count} user${t.user_count === 1 ? "" : "s"} · ${t.api_key_count} API key${t.api_key_count === 1 ? "" : "s"}`}
        actions={below && perms.has("tenants.manage") ? (
          t.status === "active"
            ? <Button variant="danger" busy={setStatus.isPending} onClick={() => setStatus.mutate("suspended")}>Suspend</Button>
            : <Button busy={setStatus.isPending} onClick={() => setStatus.mutate("active")}>Reactivate</Button>
        ) : undefined} />
      {t.status === "suspended" && <div className="mb-4"><Alert>Suspended. Nobody in this account or below it can sign in or use the API.</Alert></div>}
      {setStatus.error && <div className="mb-4"><Alert>{setStatus.error.message}</Alert></div>}
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {TABS.map((name) => (
          <button key={name} type="button" onClick={() => setTab(name)}
            className={cx("-mb-px border-b-2 px-3 py-2 text-sm font-medium", tab === name ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {name}
          </button>
        ))}
      </div>
      {tab === "Overview" && <Overview t={t} canModules={below && perms.has("modules.manage")} canApprove={below && perms.has("api.live.approve")} onSaved={onSaved} />}
      {tab === "Users" && <Card><UsersPanel tenantId={t.id} /></Card>}
      {tab === "API access" && <ApiKeysPanel tenantId={t.id} />}
    </>
  );
}

function Overview({ t, canModules, canApprove, onSaved }: { t: TenantDetail; canModules: boolean; canApprove: boolean; onSaved: (t: TenantDetail) => void }) {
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
      <Card title="Modules">
        <p className="mb-3 text-sm text-slate-600">Switching a module off also switches it off for every account below.</p>
        <ul className="divide-y divide-slate-100">
          {t.modules.map((m) => {
            const blocked = !m.available ? "Coming later" : !m.parent_enabled ? "Not on for the account above" : null;
            return (
              <li key={m.key} className="flex items-center justify-between gap-4 py-2.5">
                <div>
                  <p className="text-sm font-medium text-slate-800">{m.name}</p>
                  <p className="text-xs text-slate-500">{blocked ?? m.description}</p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" role="switch" aria-label={m.name} className="h-4 w-4 accent-[var(--brand-primary)]"
                    checked={m.enabled} disabled={!canModules || (!m.enabled && !!blocked) || toggle.isPending}
                    onChange={(e) => toggle.mutate({ key: m.key, enabled: e.target.checked })} />
                  <span className={m.enabled ? "text-emerald-700" : "text-slate-400"}>{m.enabled ? "On" : "Off"}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {toggle.error && <div className="mt-3"><Alert>{toggle.error.message}</Alert></div>}
      </Card>
      <Card title="Live API access">
        <p className="text-sm text-slate-600">
          {t.live_api_approved
            ? `Approved ${new Date(t.live_api_approved_at ?? "").toLocaleDateString()}. Live keys can place real orders.`
            : "Not approved. This account can only use sandbox keys."}
        </p>
        {canApprove && (
          <div className="mt-4">
            {t.live_api_approved
              ? <Button variant="danger" busy={approve.isPending} onClick={() => approve.mutate(false)}>Withdraw approval</Button>
              : <Button busy={approve.isPending} disabled={!apiOn} onClick={() => approve.mutate(true)}>Approve live access</Button>}
            {!apiOn && !t.live_api_approved && <p className="mt-2 text-xs text-slate-500">Switch on the Partner API module first.</p>}
          </div>
        )}
        {approve.error && <div className="mt-3"><Alert>{approve.error.message}</Alert></div>}
      </Card>
    </div>
  );
}
