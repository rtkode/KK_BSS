import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Role } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, Field, Modal, Spinner } from "@/ui";
import { UsersPanel } from "./UsersPanel";

export function UsersPage() {
  return (
    <>
      <PageHeader title="Users" subtitle="People who can sign in to your account. Manage users of accounts below you from the partner network." />
      <Card><UsersPanel /></Card>
    </>
  );
}

export function RolesPage() {
  const roles = useQuery({ queryKey: keys.roles(), queryFn: () => call(api.GET("/api/v1/roles")) });
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  return (
    <>
      <PageHeader title="Roles" subtitle="Built-in roles plus your own. A role can only include permissions you hold yourself."
        actions={<Button onClick={() => setEditing("new")}>New role</Button>} />
      <Card>
        {roles.isPending && <Spinner />}
        {roles.error && <Alert>{roles.error.message}</Alert>}
        <ul className="divide-y divide-slate-100">
          {roles.data?.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-4 py-3">
              <div>
                <p className="font-medium text-slate-800">{r.name} {r.is_system ? <Badge>built-in</Badge> : <Badge tone="blue">custom</Badge>}</p>
                {r.description && <p className="text-sm text-slate-600">{r.description}</p>}
                <p className="mt-1 text-xs text-slate-500">{r.permissions.length} permissions · {r.user_count} user{r.user_count === 1 ? "" : "s"}</p>
              </div>
              {r.editable && <Button variant="secondary" onClick={() => setEditing(r)}>Edit</Button>}
            </li>
          ))}
        </ul>
      </Card>
      {editing && <RoleEditor role={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RoleEditor({ role, onClose }: { role: Role | null; onClose: () => void }) {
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
    <Modal title={role ? `Edit ${role.name}` : "New role"} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <Field label="Name" name="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <Field label="Description" name="description" maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-2">
          {[...groups].map(([module, list]) => (
            <fieldset key={module} className="space-y-2">
              <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">{module.replace("_", " ")}</legend>
              {list.map((p) => (
                <Check key={p.key} label={p.description} checked={selected.includes(p.key)}
                  onChange={(on) => setSelected(on ? [...selected, p.key] : selected.filter((k) => k !== p.key))} />
              ))}
            </fieldset>
          ))}
        </div>
        {(save.error ?? remove.error) && <Alert>{(save.error ?? remove.error)?.message}</Alert>}
        <div className="flex justify-between gap-2">
          <div>{role && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>Delete role</Button>}</div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" busy={save.isPending} disabled={selected.length === 0}>Save role</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
