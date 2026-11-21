import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Credential } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys, useMe } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, EmptyRow, Field, Modal, SecretOnce, Select, Spinner, fmtDate } from "@/ui";

export function ApiKeysPage() {
  return (
    <>
      <PageHeader title="API access"
        subtitle="Keys for partners who integrate from their own backend. Sandbox keys use test data and simulated suppliers; live keys need approval." />
      <ApiKeysPanel />
    </>
  );
}

/** API keys of one account (the caller's own when tenantId is undefined). */
export function ApiKeysPanel({ tenantId }: { tenantId?: string }) {
  const { data: me } = useMe();
  const canManage = !!me?.permissions.includes("api.credentials.manage");
  const query = { tenant_id: tenantId };
  const options = useQuery({
    queryKey: keys.apiOptions(tenantId),
    queryFn: () => call(api.GET("/api/v1/api-credentials/options", { params: { query } })),
  });
  const creds = useQuery({
    queryKey: keys.credentials(tenantId),
    queryFn: () => call(api.GET("/api/v1/api-credentials", { params: { query } })),
  });
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Credential | null>(null);
  const o = options.data;

  return (
    <div className="space-y-4">
      {o && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Status label="Partner API module" ok={o.module_enabled} yes="Switched on" no="Switched off" />
          <Status label="Sandbox" ok={o.sandbox_available} yes="Available" no="Unavailable" />
          <Status label="Live access" ok={o.live_approved} yes="Approved" no="Not approved yet" />
        </div>
      )}
      {o && !o.module_enabled && (
        <Alert tone="info">The Partner API is switched off for this account. The account above it can switch it on under Partner network.</Alert>
      )}
      <Card title="Keys" actions={canManage && o?.module_enabled ? <Button onClick={() => setCreating(true)}>Create key</Button> : undefined}>
        {creds.isPending && <Spinner />}
        {creds.error && <Alert>{creds.error.message}</Alert>}
        {creds.data && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="py-2 pr-4">Name</th><th className="py-2 pr-4">Key</th><th className="py-2 pr-4">Environment</th><th className="py-2 pr-4">Status</th><th className="py-2 pr-4">Last used</th><th className="py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {creds.data.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-4 font-medium text-slate-800">{c.name}</td>
                    <td className="py-2 pr-4 font-mono text-xs text-slate-600">{c.key_hint}</td>
                    <td className="py-2 pr-4"><Badge tone={c.environment === "live" ? "blue" : "slate"}>{c.environment}</Badge></td>
                    <td className="py-2 pr-4">
                      <Badge tone={c.status === "active" && !c.expired ? "green" : "red"}>{c.expired ? "expired" : c.status}</Badge>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-4 text-xs text-slate-500">{fmtDate(c.last_used_at)}</td>
                    <td className="py-2 text-right"><Button variant="secondary" onClick={() => setOpen(c)}>Details</Button></td>
                  </tr>
                ))}
                {creds.data.length === 0 && <EmptyRow cols={6}>No keys yet. Start with a sandbox key.</EmptyRow>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Try it">
        <p className="mb-2 text-sm text-slate-600">Check a key from your server. The key decides whether the call uses the sandbox or live data.</p>
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
{`curl ${window.location.origin}${o?.base_path ?? "/partner-api/v1"}/ping \\
  -H "Authorization: Bearer kk_test_..."`}
        </pre>
      </Card>
      {creating && o && <CreateKey tenantId={tenantId} options={o} onClose={() => setCreating(false)} />}
      {open && <KeyDetails cred={open} canManage={canManage} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Status({ label, ok, yes, no }: { label: string; ok: boolean; yes: string; no: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={ok ? "font-medium text-emerald-700" : "font-medium text-slate-500"}>{ok ? yes : no}</p>
    </div>
  );
}

type Options = { live_approved: boolean; scopes: { key: string; description: string; available: boolean }[] };

const parseIps = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

function CreateKey({ tenantId, options, onClose }: { tenantId?: string; options: Options; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState<"sandbox" | "live">("sandbox");
  const [scopes, setScopes] = useState<string[]>(["account.read"]);
  const [ips, setIps] = useState("");
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials", {
      body: { tenant_id: tenantId, name, environment, scopes, ip_allowlist: parseIps(ips) },
    })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["api-credentials"] }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Modal title="Create API key" onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <SecretOnce label={`${create.data.credential.environment === "live" ? "Live" : "Sandbox"} API key`} value={create.data.api_key}
            note="Copy it now and store it in your server's secret store. It is shown only once; if lost, rotate the key." />
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Field label="Name" name="name" required minLength={2} maxLength={100} placeholder="e.g. Booking backend" value={name} onChange={(e) => setName(e.target.value)} />
          <Select label="Environment" name="environment" value={environment} onChange={(e) => setEnvironment(e.target.value as "sandbox" | "live")}
            options={[
              { value: "sandbox", label: "Sandbox (test data, simulated suppliers)" },
              ...(options.live_approved ? [{ value: "live", label: "Live (real orders and money)" }] : []),
            ]} />
          {!options.live_approved && <p className="text-xs text-slate-500">Live keys appear once live access is approved by the account above.</p>}
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">Scopes</legend>
            {options.scopes.map((s) => (
              <Check key={s.key} label={<span className="font-mono text-xs">{s.key}</span>}
                hint={s.available ? s.description : `${s.description} (module not switched on)`} disabled={!s.available}
                checked={scopes.includes(s.key)} onChange={(on) => setScopes(on ? [...scopes, s.key] : scopes.filter((x) => x !== s.key))} />
            ))}
          </fieldset>
          <Field label="Allowed IP addresses (optional)" name="ips" placeholder="203.0.113.10, 198.51.100.0/24" value={ips} onChange={(e) => setIps(e.target.value)}
            hint="Leave empty to allow any address. Separate entries with commas." />
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" busy={create.isPending}>Create key</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function KeyDetails({ cred, canManage, onClose }: { cred: Credential; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [grace, setGrace] = useState("24");
  const [ips, setIps] = useState(cred.ip_allowlist.join(", "));
  const requests = useQuery({
    queryKey: keys.apiRequests(cred.id),
    queryFn: () => call(api.GET("/api/v1/api-credentials/{credential_id}/requests", { params: { path: { credential_id: cred.id } } })),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["api-credentials"] });
  const path = { params: { path: { credential_id: cred.id } } };
  const rotate = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials/{credential_id}/rotate", { ...path, body: { grace_hours: Number(grace) } })),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials/{credential_id}/revoke", path)),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: () => call(api.PATCH("/api/v1/api-credentials/{credential_id}", { ...path, body: { ip_allowlist: parseIps(ips) } })),
    onSuccess: refresh,
  });
  const current = revoke.data ?? update.data ?? rotate.data?.credential ?? cred;
  const active = current.status === "active";
  const error = rotate.error ?? revoke.error ?? update.error;

  return (
    <Modal title={cred.name} onClose={onClose} wide>
      <div className="space-y-5 text-sm">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
          <dt className="text-slate-500">Key</dt><dd className="font-mono text-xs">{current.key_hint}</dd>
          <dt className="text-slate-500">Environment</dt><dd>{current.environment}</dd>
          <dt className="text-slate-500">Scopes</dt><dd className="font-mono text-xs">{current.scopes.join(", ")}</dd>
          <dt className="text-slate-500">Created</dt><dd>{fmtDate(current.created_at)}</dd>
          <dt className="text-slate-500">Status</dt><dd>{current.status}</dd>
          {current.previous_key_valid_until && <><dt className="text-slate-500">Old key works until</dt><dd>{fmtDate(current.previous_key_valid_until)}</dd></>}
        </dl>
        {rotate.data && <SecretOnce label="New API key" value={rotate.data.api_key} note="Shown only once. Update your server before the old key stops working." />}
        {canManage && active && (
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Allowed IP addresses" name="ips" className="min-w-64 flex-1" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="Any address" />
              <Button variant="secondary" busy={update.isPending} onClick={() => update.mutate()}>Save</Button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Select label="Keep the old key working for" name="grace" value={grace} onChange={(e) => setGrace(e.target.value)}
                options={[{ value: "0", label: "No time (stop at once)" }, { value: "1", label: "1 hour" }, { value: "24", label: "24 hours" }, { value: "168", label: "7 days" }]} />
              <Button variant="secondary" busy={rotate.isPending} onClick={() => rotate.mutate()}>Rotate key</Button>
              <Button variant="danger" busy={revoke.isPending} onClick={() => revoke.mutate()}>Revoke key</Button>
            </div>
          </div>
        )}
        {error && <Alert>{error.message}</Alert>}
        <div className="border-t border-slate-100 pt-4">
          <p className="mb-2 font-medium text-slate-700">Recent calls</p>
          {requests.isPending && <Spinner />}
          <table className="w-full text-left text-xs">
            <tbody className="divide-y divide-slate-100">
              {requests.data?.map((r, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap py-1 pr-3 text-slate-500">{fmtDate(r.created_at)}</td>
                  <td className="py-1 pr-3 font-mono">{r.method} {r.path}</td>
                  <td className="py-1 pr-3"><Badge tone={r.status_code < 400 ? "green" : "red"}>{r.status_code}</Badge></td>
                  <td className="py-1 pr-3 text-slate-500">{r.error ?? ""}</td>
                  <td className="py-1 text-right text-slate-500">{r.duration_ms} ms</td>
                </tr>
              ))}
              {requests.data?.length === 0 && <EmptyRow cols={5}>No calls yet.</EmptyRow>}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}
