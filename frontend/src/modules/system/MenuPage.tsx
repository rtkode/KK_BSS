import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CornerDownRight, EyeOff, FolderPlus, Lock, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { ICON_NAMES, iconFor } from "@/app/icons";
import { keys } from "@/app/queries";
import { KNOWN_ROUTES } from "@/app/routes";
import { Alert, Badge, Button, Card, Check, Field, Modal, Select, Spinner, cx } from "@/ui";

type Item = Schemas["MenuItemOut"];
type Form = Schemas["MenuItemForm"];

const ERRORS: Record<string, string> = {
  page_needs_route: "A page needs a route path, so the menu knows which screen to open.",
  menu_too_deep: "Pages can only sit inside a module, not inside another page.",
  module_has_pages: "This module has pages. Move or remove them before putting it inside another module.",
  built_in_menu_item: "Built-in items can't be deleted, because their screens are part of the app. Hide them instead.",
};
const explain = (e: Error) => ERRORS[e.message] ?? e.message;

/** Settings > Menu: modules, their pages, routes, icons, who sees them and the order. */
export function MenuPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: keys.menuAdmin, queryFn: () => call(api.GET("/api/v1/system/menu")) });
  const [editing, setEditing] = useState<{ item: Item | null; parent: string | null } | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);

  const refresh = (items?: Item[]) => {
    if (items) qc.setQueryData(keys.menuAdmin, items);
    else void qc.invalidateQueries({ queryKey: keys.menuAdmin });
    void qc.invalidateQueries({ queryKey: keys.menu, exact: true });
  };
  const order = useMutation({
    mutationFn: (items: Schemas["OrderEntry"][]) => call(api.PUT("/api/v1/system/menu/order", { body: { items } })),
    onSuccess: (items) => refresh(items),
  });

  const tree = useMemo(() => {
    const all = list.data ?? [];
    const sort = (a: Item, b: Item) => a.sequence - b.sequence || a.label.localeCompare(b.label);
    return all.filter((i) => !i.parent_id).sort(sort).map((m) => ({ module: m, pages: all.filter((i) => i.parent_id === m.id).sort(sort) }));
  }, [list.data]);

  /** Swap an item with its neighbour, then number the siblings 10, 20, 30… */
  const move = (siblings: Item[], index: number, by: -1 | 1) => {
    const next = [...siblings];
    const [it] = next.splice(index, 1);
    next.splice(index + by, 0, it!);
    order.mutate(next.map((s, i) => ({ id: s.id, parent_id: s.parent_id ?? null, sequence: (i + 1) * 10 })));
  };

  if (list.isPending) return <Spinner />;
  if (list.error) return <Alert>{list.error.message}</Alert>;
  const modules = tree.map((t) => t.module);

  return (
    <>
      <PageHeader
        title="Menu"
        subtitle="Add modules and pages, link each page to a screen by its route path, choose icons, decide who sees what, and set the order. Changes show in the menu straight away."
        actions={<Button onClick={() => setEditing({ item: null, parent: null })}><FolderPlus className="h-4 w-4" /> Add module</Button>}
      />
      {order.error && <div className="mb-4"><Alert>{explain(order.error)}</Alert></div>}

      <Card>
        <ul className="-my-2 divide-y divide-slate-100">
          {tree.map(({ module: m, pages }, mi) => (
            <li key={m.id} className="py-2">
              <Row item={m} isModule pageCount={pages.length}
                canUp={mi > 0} canDown={mi < tree.length - 1} busy={order.isPending}
                onUp={() => move(modules, mi, -1)} onDown={() => move(modules, mi, 1)}
                onEdit={() => setEditing({ item: m, parent: null })}
                onDelete={() => setDeleting(m)}
                onAddPage={() => setEditing({ item: null, parent: m.id })} />
              {pages.length > 0 && (
                <ul className="ml-6 mt-1 border-l border-slate-200 pl-3 sm:ml-9">
                  {pages.map((p, pi) => (
                    <li key={p.id}>
                      <Row item={p} canUp={pi > 0} canDown={pi < pages.length - 1} busy={order.isPending}
                        onUp={() => move(pages, pi, -1)} onDown={() => move(pages, pi, 1)}
                        onEdit={() => setEditing({ item: p, parent: m.id })} onDelete={() => setDeleting(p)} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <p className="mt-3 text-xs text-slate-500">
        A module with a route path is a single link (like Dashboard). A module without one opens to show its pages, and stays out of the menu until it has at least one page someone can see.
      </p>

      {editing && <Editor item={editing.item} parent={editing.parent} modules={modules} onClose={() => setEditing(null)} onSaved={() => { refresh(); setEditing(null); }} />}
      {deleting && <DeleteDialog item={deleting} pages={tree.find((t) => t.module.id === deleting.id)?.pages.length ?? 0} onClose={() => setDeleting(null)} onDone={() => { refresh(); setDeleting(null); }} />}
    </>
  );
}

function Row({ item, isModule, pageCount, canUp, canDown, busy, onUp, onDown, onEdit, onDelete, onAddPage }: {
  item: Item; isModule?: boolean; pageCount?: number; canUp: boolean; canDown: boolean; busy: boolean;
  onUp: () => void; onDown: () => void; onEdit: () => void; onDelete: () => void; onAddPage?: () => void;
}) {
  const Icon = iconFor(item.icon);
  const iconBtn = "rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-800 disabled:pointer-events-none disabled:opacity-30";
  return (
    <div className={cx("group flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-slate-50", !item.is_active && "opacity-60")}>
      <span className={cx("flex shrink-0 items-center justify-center rounded-lg", isModule ? "brand-tile h-9 w-9 text-white" : "brand-tile-soft h-8 w-8")}>
        <Icon className={isModule ? "h-[18px] w-[18px]" : "h-4 w-4"} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cx("truncate text-slate-900", isModule ? "font-semibold" : "font-medium text-sm")}>{item.label}</span>
          {!item.is_active && <Badge tone="amber"><EyeOff className="mr-1 h-3 w-3" />Hidden</Badge>}
          {item.is_system && <span title="Built in: can be renamed, moved or hidden, not deleted" className="text-slate-300"><Lock className="h-3.5 w-3.5" /></span>}
          {item.permission && <Badge>{item.permission}</Badge>}
        </div>
        <p className="truncate text-xs text-slate-500">
          {item.route_path
            ? <code className="text-slate-600">{item.route_path}</code>
            : <span>Opens to show {pageCount ?? 0} {pageCount === 1 ? "page" : "pages"}</span>}
          {item.hint && <span className="text-slate-400"> · {item.hint}</span>}
        </p>
      </div>
      <span className="hidden w-10 text-right text-xs tabular-nums text-slate-400 sm:inline" title="Order">{item.sequence}</span>
      <div className="flex shrink-0 items-center">
        <button type="button" aria-label={`Move ${item.label} up`} className={iconBtn} disabled={!canUp || busy} onClick={onUp}><ArrowUp className="h-4 w-4" /></button>
        <button type="button" aria-label={`Move ${item.label} down`} className={iconBtn} disabled={!canDown || busy} onClick={onDown}><ArrowDown className="h-4 w-4" /></button>
        {onAddPage && <button type="button" aria-label={`Add a page to ${item.label}`} title="Add page" className={iconBtn} onClick={onAddPage}><Plus className="h-4 w-4" /></button>}
        <button type="button" aria-label={`Edit ${item.label}`} className={iconBtn} onClick={onEdit}><Pencil className="h-4 w-4" /></button>
        <button type="button" aria-label={`Delete ${item.label}`} className={cx(iconBtn, "hover:bg-red-50 hover:text-red-600")} disabled={item.is_system} onClick={onDelete}><Trash2 className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

function Editor({ item, parent, modules, onClose, onSaved }: { item: Item | null; parent: string | null; modules: Item[]; onClose: () => void; onSaved: () => void }) {
  const perms = useQuery({ queryKey: keys.permissions, queryFn: () => call(api.GET("/api/v1/permissions")) });
  const [f, setF] = useState<Form>({
    parent_id: item ? item.parent_id ?? null : parent,
    label: item?.label ?? "",
    route_path: item?.route_path ?? "",
    icon: item?.icon ?? (parent ? "file-text" : "folder"),
    hint: item?.hint ?? "",
    permission: item?.permission ?? null,
    sequence: item?.sequence ?? null,
    is_active: item?.is_active ?? true,
  });
  const set = (patch: Partial<Form>) => setF((v) => ({ ...v, ...patch }));
  const isPage = !!f.parent_id;
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, route_path: f.route_path || null, hint: f.hint || null };
      return item
        ? call(api.PUT("/api/v1/system/menu/{item_id}", { params: { path: { item_id: item.id } }, body }))
        : call(api.POST("/api/v1/system/menu", { body }));
    },
    onSuccess: onSaved,
  });
  // A module that has pages cannot be moved inside another module.
  const placeOptions = [
    { value: "", label: "Top level (a module)" },
    ...modules.filter((m) => m.id !== item?.id).map((m) => ({ value: m.id, label: `Inside “${m.label}” (a page)` })),
  ];
  const title = item ? `Edit “${item.label}”` : isPage ? "Add a page" : "Add a module";

  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.error && <Alert>{explain(save.error)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name in the menu" required maxLength={80} value={f.label} onChange={(e) => set({ label: e.target.value })} autoFocus />
          <Select label="Place" value={f.parent_id ?? ""} options={placeOptions} onChange={(e) => set({ parent_id: e.target.value || null })} />
        </div>
        <div>
          <Field label="Route path" list="known-routes" placeholder={isPage ? "/catalogue/bundles" : "Leave empty to open its pages"}
            value={f.route_path ?? ""} onChange={(e) => set({ route_path: e.target.value })}
            hint={isPage ? "The screen this page opens. Pick one or type the path of a screen still being built." : "Leave empty for a module that opens to show its pages, or give a path to make it a single link."} />
          <datalist id="known-routes">{KNOWN_ROUTES.map((r) => <option key={r.path} value={r.path}>{r.label}</option>)}</datalist>
        </div>
        <Field label="Short description" maxLength={150} placeholder="Shown in quick search and on hub pages" value={f.hint ?? ""} onChange={(e) => set({ hint: e.target.value })} />
        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <Select label="Who can see it" value={f.permission ?? ""} onChange={(e) => set({ permission: e.target.value || null })}
            options={[{ value: "", label: "Everyone who can sign in" }, ...(perms.data ?? []).map((p) => ({ value: p.key, label: `${p.description} (${p.key})` }))]} />
          <Field label="Order" type="number" min={0} max={100000} className="sm:w-28" placeholder="Last"
            value={f.sequence ?? ""} onChange={(e) => set({ sequence: e.target.value === "" ? null : Number(e.target.value) })} />
        </div>
        <IconPicker value={f.icon ?? null} onChange={(icon) => set({ icon })} />
        <Check label="Show in the menu" hint="Hidden items stay here so you can show them again later." checked={f.is_active ?? true} onChange={(v) => set({ is_active: v })} />
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!f.label.trim()}>{item ? "Save" : isPage ? "Add page" : "Add module"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function IconPicker({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  const [q, setQ] = useState("");
  const names = ICON_NAMES.filter((n) => n.includes(q.trim().toLowerCase()));
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-700">Icon</span>
        <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1 text-sm">
          <Search className="h-3.5 w-3.5 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an icon" aria-label="Find an icon" className="w-28 bg-transparent outline-none placeholder:text-slate-400" />
        </label>
      </div>
      <div role="radiogroup" aria-label="Icon" className="grid max-h-44 grid-cols-8 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2 sm:grid-cols-12">
        {names.map((n) => {
          const I = iconFor(n);
          return (
            <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={n} title={n} onClick={() => onChange(n)}
              className={cx("flex aspect-square items-center justify-center rounded-lg transition", value === n ? "brand-tile text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900 hover:ring-slate-300")}>
              <I className="h-4 w-4" />
            </button>
          );
        })}
        {names.length === 0 && <p className="col-span-full py-3 text-center text-xs text-slate-500">No icon matches “{q}”.</p>}
      </div>
    </div>
  );
}

function DeleteDialog({ item, pages, onClose, onDone }: { item: Item; pages: number; onClose: () => void; onDone: () => void }) {
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/system/menu/{item_id}", { params: { path: { item_id: item.id } } })),
    onSuccess: onDone,
  });
  return (
    <Modal title={`Delete “${item.label}”?`} onClose={onClose}>
      <div className="space-y-4">
        {del.error && <Alert>{explain(del.error)}</Alert>}
        <p className="text-sm text-slate-600">
          It leaves the menu for everyone.{pages > 0 && <> Its {pages} {pages === 1 ? "page goes" : "pages go"} with it.</>} The screens themselves are not affected.
        </p>
        {pages > 0 && <p className="flex items-center gap-1.5 text-xs text-slate-500"><CornerDownRight className="h-3.5 w-3.5" />To keep a page, move it to another module first.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" busy={del.isPending} onClick={() => del.mutate()}>Delete</Button>
        </div>
      </div>
    </Modal>
  );
}
