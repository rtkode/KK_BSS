import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Role, type User } from "@/api/client";
import { keys, useMe } from "@/app/queries";
import { Alert, Badge, Button, Check, EmptyRow, Field, Modal, SecretOnce, Spinner, fmtDate } from "@/ui";

/** Users of one account (the caller's own when tenantId is undefined). */
export function UsersPanel({ tenantId }: { tenantId?: string }) {
  const { data: me } = useMe();
  const canManage = !!me?.permissions.includes("users.manage");
  const query = { tenant_id: tenantId };
  const users = useQuery({
    queryKey: keys.users(tenantId),
    queryFn: () => call(api.GET("/api/v1/users", { params: { query } })),
  });
  const roles = useQuery({
    queryKey: keys.roles(tenantId),
    queryFn: () => call(api.GET("/api/v1/roles", { params: { query } })),
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);

  return (
    <>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-slate-600">{users.data ? `${users.data.length} user${users.data.length === 1 ? "" : "s"}` : ""}</p>
        {canManage && <Button onClick={() => setAdding(true)}>Add user</Button>}
      </div>
      {users.isPending && <Spinner />}
      {users.error && <Alert>{users.error.message}</Alert>}
      {users.data && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-4">User</th><th className="py-2 pr-4">Roles</th><th className="py-2 pr-4">Status</th><th className="py-2 pr-4">Last sign-in</th><th className="py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td className="py-2 pr-4">
                    <p className="font-medium text-slate-800">{u.full_name}</p>
                    <p className="text-xs text-slate-500">{u.email}</p>
                  </td>
                  <td className="py-2 pr-4 text-xs">{u.roles.map((r) => r.name).join(", ") || <span className="text-slate-400">No role</span>}</td>
                  <td className="space-x-1 py-2 pr-4">
                    <Badge tone={u.status === "active" ? "green" : "red"}>{u.status}</Badge>
                    {u.locked && <Badge tone="amber">locked</Badge>}
                    {u.mfa_enabled && <Badge tone="blue">{u.mfa_method === "email" ? "2FA · email" : "2FA · app"}</Badge>}
                    {u.must_change_password && <Badge>new password due</Badge>}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-4 text-xs text-slate-500">{fmtDate(u.last_login_at)}</td>
                  <td className="py-2 text-right">
                    {canManage && u.id !== me?.id && <Button variant="secondary" onClick={() => setEditing(u)}>Manage</Button>}
                  </td>
                </tr>
              ))}
              {users.data.length === 0 && <EmptyRow cols={5}>No users yet.</EmptyRow>}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddUser tenantId={tenantId} roles={roles.data ?? []} onClose={() => setAdding(false)} />}
      {editing && <ManageUser user={editing} roles={roles.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function RolePicker({ roles, value, onChange }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-700">Roles</legend>
      {roles.map((r) => (
        <Check key={r.id} label={r.name} hint={r.grantable ? r.description ?? undefined : "Has permissions you don't hold"}
          disabled={!r.grantable} checked={value.includes(r.id)}
          onChange={(on) => onChange(on ? [...value, r.id] : value.filter((x) => x !== r.id))} />
      ))}
      {roles.length === 0 && <p className="text-sm text-slate-500">No roles available.</p>}
    </fieldset>
  );
}

function AddUser({ tenantId, roles, onClose }: { tenantId?: string; roles: Role[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/users", { body: { tenant_id: tenantId, email, full_name: name, role_ids: roleIds } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Modal title="Add user" onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <p className="text-sm">{create.data.user.full_name} can now sign in with <b>{create.data.user.email}</b> and this temporary password:</p>
          <SecretOnce label="Temporary password" value={create.data.temporary_password}
            note={create.data.emailed
              ? "We also emailed it to them. It is shown only once, and they must choose a new one when they first sign in."
              : "Share it securely. It is shown only once, and they must choose a new one when they first sign in."} />
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Field label="Email" name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Full name" name="full_name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          <RolePicker roles={roles} value={roleIds} onChange={setRoleIds} />
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" busy={create.isPending}>Create user</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ManageUser({ user, roles, onClose }: { user: User; roles: Role[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [roleIds, setRoleIds] = useState(user.roles.map((r) => r.id));
  const done = () => qc.invalidateQueries({ queryKey: ["users"] });
  const save = useMutation({
    mutationFn: (body: { role_ids?: string[]; status?: "active" | "disabled" }) =>
      call(api.PATCH("/api/v1/users/{user_id}", { params: { path: { user_id: user.id } }, body })),
    onSuccess: done,
  });
  const reset = useMutation({
    mutationFn: () => call(api.POST("/api/v1/users/{user_id}/reset-password", { params: { path: { user_id: user.id } } })),
    onSuccess: done,
  });
  const resetMfa = useMutation({
    mutationFn: () => call(api.POST("/api/v1/users/{user_id}/reset-mfa", { params: { path: { user_id: user.id } } })),
    onSuccess: done,
  });
  const error = save.error ?? reset.error ?? resetMfa.error;
  const status = save.data?.status ?? user.status;
  return (
    <Modal title={`Manage ${user.full_name}`} onClose={onClose}>
      <div className="space-y-5">
        <div className="space-y-3">
          <RolePicker roles={roles} value={roleIds} onChange={setRoleIds} />
          <Button variant="secondary" busy={save.isPending} onClick={() => save.mutate({ role_ids: roleIds })}>Save roles</Button>
          {save.isSuccess && <Alert tone="success">Saved.</Alert>}
        </div>
        <div className="space-y-2 border-t border-slate-100 pt-4">
          <p className="text-sm font-medium text-slate-700">Access</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" busy={reset.isPending} onClick={() => reset.mutate()}>Reset password</Button>
            {user.mfa_enabled && <Button variant="secondary" busy={resetMfa.isPending} onClick={() => resetMfa.mutate()}>Reset 2FA</Button>}
            {status === "active"
              ? <Button variant="danger" onClick={() => save.mutate({ status: "disabled" })}>Disable user</Button>
              : <Button variant="secondary" onClick={() => save.mutate({ status: "active" })}>Enable user</Button>}
          </div>
          {reset.data && <SecretOnce label="New temporary password" value={reset.data.temporary_password}
            note={`The user was signed out everywhere and must choose a new password at next sign-in.${reset.data.emailed ? " We also emailed it to them." : ""}`} />}
          {resetMfa.isSuccess && <Alert tone="success">Two-factor authentication removed. They can set it up again.</Alert>}
        </div>
        {error && <Alert>{error.message}</Alert>}
      </div>
    </Modal>
  );
}
