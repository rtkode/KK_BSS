import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Role } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { Alert, Badge, Button, Card, Field, Modal, Select, Spinner } from "@/ui";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { UsersPanel } from "./UsersPanel";
import { useCan } from "@/app/access";
import { AccessGrid, LevelChip, moduleLevel, useAccessMap, type RoleAccess } from "./AccessGrid";

export function UsersPage() {
  const t = useT();
  return (
    <>
      <PageHeader refresh title={t("users.title")} subtitle={t("users.subtitle")} />
      <Card><UsersPanel /></Card>
    </>
  );
}

type Editing = { role: Role | null; copyOf?: Role; readOnly?: boolean };

export function RolesPage() {
  const t = useT();
  const cat = useCatalog();
  const roles = useQuery({ queryKey: keys.roles(), queryFn: () => call(api.GET("/api/v1/roles")) });
  const map = useAccessMap();
  const [editing, setEditing] = useState<Editing | null>(null);
  const canManage = useCan("roles.manage");
  const roleName = (r: Role) => (r.is_system ? cat.role(r.key, r.name) : r.name);
  return (
    <>
      <PageHeader refresh title={t("roles.title")} subtitle={t("roles.subtitle")}
        actions={canManage && <Button onClick={() => setEditing({ role: null })}>{t("roles.new")}</Button>} />
      <Card>
        {roles.isPending && <Spinner />}
        {roles.error && <Alert>{roles.error.message}</Alert>}
        <ul className="divide-y divide-slate-100">
          {roles.data?.map((r) => {
            const chips = (map.data ?? []).map((m) => ({ m, level: moduleLevel(m, r.permissions, r.hidden_screens) })).filter((x) => x.level !== "none");
            return (
              <li key={r.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">{roleName(r)} {r.is_system ? <Badge>{t("roles.builtIn")}</Badge> : <Badge tone="blue">{t("roles.custom")}</Badge>}</p>
                  {r.description && <p className="text-sm text-slate-600">{r.is_system ? cat.roleText(r.key, r.description) : r.description}</p>}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {chips.map(({ m, level }) => <LevelChip key={m.key} level={level}>{m.key === "general" ? t("roles.access.general") : cat.module(m.key, m.name)}</LevelChip>)}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{t("roles.permissionCount", { count: r.permissions.length })} · {t("roles.userCount", { count: r.user_count })}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {r.editable
                    ? <Button variant="secondary" onClick={() => setEditing({ role: r })}>{t("common.edit")}</Button>
                    : <Button variant="secondary" onClick={() => setEditing({ role: r, readOnly: true })}>{t("roles.seeAccess")}</Button>}
                  {canManage && r.grantable && <Button variant="secondary" onClick={() => setEditing({ role: null, copyOf: r })}>{t("roles.copy")}</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
      {editing && <RoleEditor {...editing} roles={roles.data ?? []} roleName={roleName} onClose={() => setEditing(null)} />}
    </>
  );
}

function RoleEditor({ role, copyOf, readOnly, roles, roleName, onClose }: Editing & {
  roles: Role[]; roleName: (r: Role) => string; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const map = useAccessMap();
  const [name, setName] = useState(role?.name ?? (copyOf ? t("roles.copyName", { name: roleName(copyOf) }) : ""));
  const [description, setDescription] = useState(role?.description ?? "");
  const [access, setAccess] = useState<RoleAccess>({ rights: role?.permissions ?? copyOf?.permissions ?? [], hidden: role?.hidden_screens ?? copyOf?.hidden_screens ?? [] });
  const done = () => { void qc.invalidateQueries({ queryKey: ["roles"] }); onClose(); };
  const save = useMutation({
    mutationFn: () => {
      const body = { name, description: description || null, permissions: access.rights, hidden_screens: access.hidden };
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
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  const sources = roles.filter((r) => r.grantable && r.id !== role?.id);
  const title = readOnly && role ? t("roles.accessTitle", { name: roleName(role) }) : role ? t("roles.editTitle", { name: role.name }) : t("roles.new");

  return (
    <Modal title={title} onClose={onClose} wide="xl">
      <form className="space-y-4" onSubmit={submit}>
        {!readOnly && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("roles.name")} name="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            <Field label={t("roles.description")} name="description" maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        )}
        {!readOnly && sources.length > 0 && (
          <Select label={t("roles.startFrom")} value="" onChange={(e) => { const r = sources.find((x) => x.id === e.target.value); if (r) setAccess({ rights: r.permissions, hidden: r.hidden_screens ?? [] }); }}
            options={[{ value: "", label: t("roles.startFromPick") }, ...sources.map((r) => ({ value: r.id, label: roleName(r) }))]} />
        )}
        {map.isPending && <Spinner />}
        {map.error && <Alert>{map.error.message}</Alert>}
        {map.data && <AccessGrid map={map.data} value={access} onChange={setAccess} readOnly={readOnly} />}
        {(save.error ?? remove.error) && <Alert>{(save.error ?? remove.error)?.message}</Alert>}
        {readOnly ? (
          <div className="flex justify-end"><Button type="button" variant="secondary" onClick={onClose}>{t("common.close")}</Button></div>
        ) : (
          <div className="flex justify-between gap-2">
            <div>{role && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("roles.delete")}</Button>}</div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
              <Button type="submit" busy={save.isPending} disabled={access.rights.length === 0}>{t("roles.save")}</Button>
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
}
