import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Role, type User } from "@/api/client";
import { keys, useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Badge, Button, Check, EmptyRow, Field, Modal, SecretOnce, Spinner, fmtDate } from "@/ui";

/** Users of one account (the caller's own when tenantId is undefined). */
export function UsersPanel({ tenantId }: { tenantId?: string }) {
  const t = useT();
  const cat = useCatalog();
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
        <p className="text-sm text-slate-600">{users.data ? t("roles.userCount", { count: users.data.length }) : ""}</p>
        {canManage && <Button onClick={() => setAdding(true)}>{t("users.add")}</Button>}
      </div>
      {users.isPending && <Spinner />}
      {users.error && <Alert>{users.error.message}</Alert>}
      {users.data && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-4">{t("users.user")}</th><th className="py-2 pr-4">{t("users.roles")}</th><th className="py-2 pr-4">{t("users.status")}</th><th className="py-2 pr-4">{t("users.lastSignIn")}</th><th className="py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td className="py-2 pr-4">
                    <p className="font-medium text-slate-800">{u.full_name}</p>
                    <p className="text-xs text-slate-500">{u.email}</p>
                  </td>
                  <td className="py-2 pr-4 text-xs">{u.roles.map((r) => cat.role(r.key, r.name)).join(", ") || <span className="text-slate-400">{t("users.noRole")}</span>}</td>
                  <td className="space-x-1 py-2 pr-4">
                    <Badge tone={u.status === "active" ? "green" : "red"}>{t(`users.statuses.${u.status}`)}</Badge>
                    {u.locked && <Badge tone="amber">{t("users.locked")}</Badge>}
                    {u.mfa_enabled && <Badge tone="blue">{u.mfa_method === "email" ? t("users.mfaEmail") : t("users.mfaApp")}</Badge>}
                    {u.must_change_password && <Badge>{t("users.passwordDue")}</Badge>}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-4 text-xs text-slate-500">{fmtDate(u.last_login_at)}</td>
                  <td className="py-2 text-right">
                    {canManage && u.id !== me?.id && <Button variant="secondary" onClick={() => setEditing(u)}>{t("users.manage")}</Button>}
                  </td>
                </tr>
              ))}
              {users.data.length === 0 && <EmptyRow cols={5}>{t("users.none")}</EmptyRow>}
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
  const t = useT();
  const cat = useCatalog();
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-700">{t("users.roles")}</legend>
      {roles.map((r) => (
        <Check key={r.id} label={r.is_system ? cat.role(r.key, r.name) : r.name}
          hint={r.grantable ? (r.is_system ? cat.roleText(r.key, r.description) : r.description) ?? undefined : t("users.notGrantable")}
          disabled={!r.grantable} checked={value.includes(r.id)}
          onChange={(on) => onChange(on ? [...value, r.id] : value.filter((x) => x !== r.id))} />
      ))}
      {roles.length === 0 && <p className="text-sm text-slate-500">{t("users.noRoles")}</p>}
    </fieldset>
  );
}

function AddUser({ tenantId, roles, onClose }: { tenantId?: string; roles: Role[]; onClose: () => void }) {
  const t = useT();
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
    <Modal title={t("users.add")} onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <p className="text-sm">{t("users.canSignIn", { name: create.data.user.full_name })} <b>{create.data.user.email}</b> {t("users.andPassword")}</p>
          <SecretOnce label={t("password.temporary")} value={create.data.temporary_password}
            note={create.data.emailed
              ? t("users.secretEmailed")
              : t("users.secretShare")} />
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.done")}</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Field label={t("login.email")} name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label={t("users.fullName")} name="full_name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          <RolePicker roles={roles} value={roleIds} onChange={setRoleIds} />
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" busy={create.isPending}>{t("users.create")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ManageUser({ user, roles, onClose }: { user: User; roles: Role[]; onClose: () => void }) {
  const t = useT();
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
    <Modal title={t("users.manageTitle", { name: user.full_name })} onClose={onClose}>
      <div className="space-y-5">
        <div className="space-y-3">
          <RolePicker roles={roles} value={roleIds} onChange={setRoleIds} />
          <Button variant="secondary" busy={save.isPending} onClick={() => save.mutate({ role_ids: roleIds })}>{t("users.saveRoles")}</Button>
          {save.isSuccess && <Alert tone="success">{t("common.saved")}</Alert>}
        </div>
        <div className="space-y-2 border-t border-slate-100 pt-4">
          <p className="text-sm font-medium text-slate-700">{t("users.access")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" busy={reset.isPending} onClick={() => reset.mutate()}>{t("users.resetPassword")}</Button>
            {user.mfa_enabled && <Button variant="secondary" busy={resetMfa.isPending} onClick={() => resetMfa.mutate()}>{t("users.resetMfa")}</Button>}
            {status === "active"
              ? <Button variant="danger" onClick={() => save.mutate({ status: "disabled" })}>{t("users.disable")}</Button>
              : <Button variant="secondary" onClick={() => save.mutate({ status: "active" })}>{t("users.enable")}</Button>}
          </div>
          {reset.data && <SecretOnce label={t("users.newTemporary")} value={reset.data.temporary_password}
            note={`${t("users.signedOutEverywhere")}${reset.data.emailed ? ` ${t("users.alsoEmailed")}` : ""}`} />}
          {resetMfa.isSuccess && <Alert tone="success">{t("users.mfaRemoved")}</Alert>}
        </div>
        {error && <Alert>{error.message}</Alert>}
      </div>
    </Modal>
  );
}
