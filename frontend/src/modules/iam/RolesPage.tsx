import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Role } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, Field, Modal, Spinner } from "@/ui";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { UsersPanel } from "./UsersPanel";
import { useCan } from "@/app/access";

export function UsersPage() {
  const t = useT();
  return (
    <>
      <PageHeader refresh title={t("users.title")} subtitle={t("users.subtitle")} />
      <Card><UsersPanel /></Card>
    </>
  );
}

export function RolesPage() {
  const t = useT();
  const cat = useCatalog();
  const roles = useQuery({ queryKey: keys.roles(), queryFn: () => call(api.GET("/api/v1/roles")) });
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const canManage = useCan("roles.manage");
  return (
    <>
      <PageHeader refresh title={t("roles.title")} subtitle={t("roles.subtitle")}
        actions={canManage && <Button onClick={() => setEditing("new")}>{t("roles.new")}</Button>} />
      <Card>
        {roles.isPending && <Spinner />}
        {roles.error && <Alert>{roles.error.message}</Alert>}
        <ul className="divide-y divide-slate-100">
          {roles.data?.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-4 py-3">
              <div>
                <p className="font-medium text-slate-800">{r.is_system ? cat.role(r.key, r.name) : r.name} {r.is_system ? <Badge>{t("roles.builtIn")}</Badge> : <Badge tone="blue">{t("roles.custom")}</Badge>}</p>
                {r.description && <p className="text-sm text-slate-600">{r.is_system ? cat.roleText(r.key, r.description) : r.description}</p>}
                <p className="mt-1 text-xs text-slate-500">{t("roles.permissionCount", { count: r.permissions.length })} · {t("roles.userCount", { count: r.user_count })}</p>
              </div>
              {r.editable && <Button variant="secondary" onClick={() => setEditing(r)}>{t("common.edit")}</Button>}
            </li>
          ))}
        </ul>
      </Card>
      {editing && <RoleEditor role={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RoleEditor({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const t = useT();
  const cat = useCatalog();
  const qc = useQueryClient();
  const perms = useQuery({ queryKey: keys.permissions, queryFn: () => call(api.GET("/api/v1/permissions")) });
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [selected, setSelected] = useState<string[]>(role?.permissions ?? []);
  const done = () => { void qc.invalidateQueries({ queryKey: ["roles"] }); onClose(); };
  const save = useMutation({
    mutationFn: () => {
      const body = { name, description: description || null, permissions: selected };
      return role
        ? call(api.PUT("/api/v1/roles/{role_id}", { params: { path: { role_id: role.id } }, body }))
        : call(api.POST("/api/v1/roles", { body }));
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/roles/{role_id}", { params: { path: { role_id: role!.id } } })),
    onSuccess: done,
  });
  const groups = new Map<string, { key: string; description: string }[]>();
  for (const p of perms.data ?? []) groups.set(p.module_key, [...(groups.get(p.module_key) ?? []), p]);
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };

  return (
    <Modal title={role ? t("roles.editTitle", { name: role.name }) : t("roles.new")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <Field label={t("roles.name")} name="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <Field label={t("roles.description")} name="description" maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-2">
          {[...groups].map(([module, list]) => (
            <fieldset key={module} className="space-y-2">
              <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">{cat.module(module, module.replace("_", " "))}</legend>
              {list.map((p) => (
                <Check key={p.key} label={cat.permission(p.key, p.description)} checked={selected.includes(p.key)}
                  onChange={(on) => setSelected(on ? [...selected, p.key] : selected.filter((k) => k !== p.key))} />
              ))}
            </fieldset>
          ))}
        </div>
        {(save.error ?? remove.error) && <Alert>{(save.error ?? remove.error)?.message}</Alert>}
        <div className="flex justify-between gap-2">
          <div>{role && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("roles.delete")}</Button>}</div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" busy={save.isPending} disabled={selected.length === 0}>{t("roles.save")}</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
