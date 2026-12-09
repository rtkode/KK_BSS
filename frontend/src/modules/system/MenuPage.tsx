import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CornerDownRight, Eye, EyeOff, FolderPlus, Lock, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { ICON_NAMES, iconFor } from "@/app/icons";
import { keys } from "@/app/queries";
import { KNOWN_ROUTES } from "@/app/routes";
import { HUB_PREFIXES } from "@/app/nav";
import { useI18n, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Badge, Button, Card, Check, Field, Modal, Select, Spinner, cx } from "@/ui";

type Item = Schemas["MenuItemOut"];
type Form = Schemas["MenuItemForm"];

// The server's codes (page_needs_route, ...) are explained by the "errors" texts.
const explain = (e: Error) => e.message;

/** Settings > Menu: modules, their pages, routes, icons, who sees them and the order. */
export function MenuPage() {
  const t = useT();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: keys.menuAdmin, queryFn: () => call(api.GET("/api/v1/system/menu")) });
  const [editing, setEditing] = useState<{ item: Item | null; parent: string | null } | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);
  // The sidebar's "Add a page…" link of an empty module lands here with ?add=<module id>.
  const [params, setParams] = useSearchParams();
  const addTo = params.get("add");
  useEffect(() => {
    if (!addTo || !list.data) return;
    if (list.data.some((i) => i.id === addTo && !i.parent_id)) setEditing({ item: null, parent: addTo });
    setParams({}, { replace: true });
  }, [addTo, list.data, setParams]);

  const refresh = (items?: Item[]) => {
    if (items) qc.setQueryData(keys.menuAdmin, items);
    else void qc.invalidateQueries({ queryKey: keys.menuAdmin });
    void qc.invalidateQueries({ queryKey: keys.menu, exact: true });
  };
  const order = useMutation({
    mutationFn: (items: Schemas["OrderEntry"][]) => call(api.PUT("/api/v1/system/menu/order", { body: { items } })),
    onSuccess: (items) => refresh(items),
  });
  // One click hides or shows a module (with its pages) or a single page.
  const toggle = useMutation({
    mutationFn: (m: Item) => call(api.PUT("/api/v1/system/menu/{item_id}", { params: { path: { item_id: m.id } }, body: {
      parent_id: m.parent_id ?? null, label: m.label, route_path: m.route_path ?? null, icon: m.icon, hint: m.hint ?? null,
      permission: m.permission ?? null, sequence: m.sequence, is_active: !m.is_active,
    } })),
    onSuccess: () => refresh(),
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
  const modules = tree.map((x) => x.module);

  return (
    <>
      <PageHeader
        title={t("menuEditor.title")}
        subtitle={t("menuEditor.subtitle")}
        actions={<Button onClick={() => setEditing({ item: null, parent: null })}><FolderPlus className="h-4 w-4" /> {t("menuEditor.addModule")}</Button>}
      />
      {(order.error ?? toggle.error) && <div className="mb-4"><Alert>{explain((order.error ?? toggle.error)!)}</Alert></div>}

      <Card>
        <ul className="-my-2 divide-y divide-slate-100">
          {tree.map(({ module: m, pages }, mi) => (
            <li key={m.id} className="py-2">
              <Row item={m} isModule pageCount={pages.length} empty={!m.route_path && !pages.some((p) => p.is_active)}
                canUp={mi > 0} canDown={mi < tree.length - 1} busy={order.isPending}
                onUp={() => move(modules, mi, -1)} onDown={() => move(modules, mi, 1)}
                onEdit={() => setEditing({ item: m, parent: null })} onToggle={() => toggle.mutate(m)} toggling={toggle.isPending && toggle.variables?.id === m.id}
                onDelete={() => setDeleting(m)}
                onAddPage={() => setEditing({ item: null, parent: m.id })} />
              {pages.length > 0 && (
                <ul className="ml-6 mt-1 border-l border-slate-200 pl-3 sm:ml-9">
                  {pages.map((p, pi) => (
                    <li key={p.id}>
                      <Row item={p} canUp={pi > 0} canDown={pi < pages.length - 1} busy={order.isPending}
                        onUp={() => move(pages, pi, -1)} onDown={() => move(pages, pi, 1)}
                        onEdit={() => setEditing({ item: p, parent: m.id })} onDelete={() => setDeleting(p)}
                        onToggle={() => toggle.mutate(p)} toggling={toggle.isPending && toggle.variables?.id === p.id} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <p className="mt-3 text-xs text-slate-500">
        {t("menuEditor.help")} {t("menuEditor.languageHelp")}
      </p>

      {editing && <Editor item={editing.item} parent={editing.parent} modules={modules} onClose={() => setEditing(null)} onSaved={(saved) => {
        refresh();
        // A new module without a route needs a page before it is useful: ask for one straight away.
        setEditing(!editing.item && !saved.parent_id && !saved.route_path ? { item: null, parent: saved.id } : null);
      }} />}
      {deleting && <DeleteDialog item={deleting} pages={tree.find((x) => x.module.id === deleting.id)?.pages.length ?? 0} onClose={() => setDeleting(null)} onDone={() => { refresh(); setDeleting(null); }} />}
    </>
  );
}

function Row({ item, isModule, pageCount, empty, canUp, canDown, busy, onUp, onDown, onEdit, onDelete, onAddPage, onToggle, toggling }: {
  item: Item; isModule?: boolean; pageCount?: number; empty?: boolean; canUp: boolean; canDown: boolean; busy: boolean;
  onUp: () => void; onDown: () => void; onEdit: () => void; onDelete: () => void; onAddPage?: () => void; onToggle: () => void; toggling: boolean;
}) {
  const hub = !!item.route_path && HUB_PREFIXES.some((x) => item.route_path === x || item.route_path!.startsWith(`${x}/`));
  const t = useT();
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
          {!item.is_active && <Badge tone="amber"><EyeOff className="mr-1 h-3 w-3" />{t("menuEditor.hidden")}</Badge>}
          {item.is_system && <span title={t("menuEditor.builtIn")} className="text-slate-300"><Lock className="h-3.5 w-3.5" /></span>}
          {item.permission && <Badge>{item.permission}</Badge>}
          {hub && item.is_active && <span title={t("menuEditor.inHubHint")}><Badge tone="blue">{t("menuEditor.inHub")}</Badge></span>}
          {empty && item.is_active && <span title={t("menuEditor.noPagesYet")}><Badge tone="amber">{t("menuEditor.noPagesBadge")}</Badge></span>}
        </div>
        <p className="truncate text-xs text-slate-500">
          {item.route_path
            ? <code className="text-slate-600">{item.route_path}</code>
            : <span>{t("menuEditor.opensPages", { count: pageCount ?? 0 })}</span>}
          {item.hint && <span className="text-slate-400"> · {item.hint}</span>}
        </p>
      </div>
      <span className="hidden w-10 text-right text-xs tabular-nums text-slate-400 sm:inline" title={t("menuEditor.order")}>{item.sequence}</span>
      <div className="flex shrink-0 items-center">
        <button type="button" aria-label={t("menuEditor.moveUp", { label: item.label })} className={iconBtn} disabled={!canUp || busy} onClick={onUp}><ArrowUp className="h-4 w-4" /></button>
        <button type="button" aria-label={t("menuEditor.moveDown", { label: item.label })} className={iconBtn} disabled={!canDown || busy} onClick={onDown}><ArrowDown className="h-4 w-4" /></button>
        {onAddPage && <button type="button" aria-label={t("menuEditor.addPageTo", { label: item.label })} title={t("menuEditor.addPage")} className={iconBtn} onClick={onAddPage}><Plus className="h-4 w-4" /></button>}
        <button type="button" aria-pressed={!item.is_active} disabled={toggling}
          aria-label={item.is_active ? t("menuEditor.hide", { label: item.label }) : t("menuEditor.show", { label: item.label })}
          title={item.is_active ? (isModule ? t("menuEditor.hideModule") : t("menuEditor.hidePage")) : t("menuEditor.showAgain")}
          className={cx(iconBtn, !item.is_active && "text-amber-600")} onClick={onToggle}>
          {item.is_active ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
        </button>
        <button type="button" aria-label={t("menuEditor.edit", { label: item.label })} className={iconBtn} onClick={onEdit}><Pencil className="h-4 w-4" /></button>
        <button type="button" aria-label={t("menuEditor.delete", { label: item.label })} className={cx(iconBtn, "hover:bg-red-50 hover:text-red-600")} disabled={item.is_system} onClick={onDelete}><Trash2 className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

function Editor({ item, parent, modules, onClose, onSaved }: { item: Item | null; parent: string | null; modules: Item[]; onClose: () => void; onSaved: (saved: Item) => void }) {
  const { t, tMenu } = useI18n();
  const cat = useCatalog();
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
    { value: "", label: t("menuEditor.topLevel") },
    ...modules.filter((m) => m.id !== item?.id).map((m) => ({ value: m.id, label: t("menuEditor.inside", { label: m.label }) })),
  ];
  const title = item ? t("menuEditor.editTitle", { label: item.label }) : isPage ? t("menuEditor.addAPage") : t("menuEditor.addAModule");

  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.error && <Alert>{explain(save.error)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("menuEditor.name")} required maxLength={80} value={f.label} onChange={(e) => set({ label: e.target.value })} autoFocus />
          <Select label={t("menuEditor.place")} value={f.parent_id ?? ""} options={placeOptions} onChange={(e) => set({ parent_id: e.target.value || null })} />
        </div>
        <div>
          <Field label={t("menuEditor.route")} list="known-routes" placeholder={isPage ? "/catalogue/bundles" : t("menuEditor.routeEmpty")}
            value={f.route_path ?? ""} onChange={(e) => set({ route_path: e.target.value })}
            hint={isPage ? t("menuEditor.routeHintPage") : t("menuEditor.routeHintModule")} />
          <datalist id="known-routes">{KNOWN_ROUTES.map((r) => <option key={r.path} value={r.path}>{tMenu(r.label)}</option>)}</datalist>
        </div>
        <Field label={t("menuEditor.description")} maxLength={150} placeholder={t("menuEditor.descriptionPlaceholder")} value={f.hint ?? ""} onChange={(e) => set({ hint: e.target.value })} />
        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <Select label={t("menuEditor.who")} value={f.permission ?? ""} onChange={(e) => set({ permission: e.target.value || null })}
            options={[{ value: "", label: t("menuEditor.everyone") }, ...(perms.data ?? []).map((p) => ({ value: p.key, label: `${cat.permission(p.key, p.description)} (${p.key})` }))]} />
          <Field label={t("menuEditor.order")} type="number" min={0} max={100000} className="sm:w-28" placeholder={t("menuEditor.last")}
            value={f.sequence ?? ""} onChange={(e) => set({ sequence: e.target.value === "" ? null : Number(e.target.value) })} />
        </div>
        <IconPicker value={f.icon ?? null} onChange={(icon) => set({ icon })} />
        <Check label={t("menuEditor.show")} hint={t("menuEditor.showHint")} checked={f.is_active ?? true} onChange={(v) => set({ is_active: v })} />
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={save.isPending} disabled={!f.label.trim()}>{item ? t("common.save") : isPage ? t("menuEditor.addPage") : t("menuEditor.addModule")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function IconPicker({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const names = ICON_NAMES.filter((n) => n.includes(q.trim().toLowerCase()));
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-700">{t("menuEditor.icon")}</span>
        <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1 text-sm">
          <Search className="h-3.5 w-3.5 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("menuEditor.findIcon")} aria-label={t("menuEditor.findIcon")} className="w-28 bg-transparent outline-none placeholder:text-slate-400" />
        </label>
      </div>
      <div role="radiogroup" aria-label={t("menuEditor.icon")} className="grid max-h-44 grid-cols-8 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2 sm:grid-cols-12">
        {names.map((n) => {
          const I = iconFor(n);
          return (
            <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={n} title={n} onClick={() => onChange(n)}
              className={cx("flex aspect-square items-center justify-center rounded-lg transition", value === n ? "brand-tile text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900 hover:ring-slate-300")}>
              <I className="h-4 w-4" />
            </button>
          );
        })}
        {names.length === 0 && <p className="col-span-full py-3 text-center text-xs text-slate-500">{t("menuEditor.noIcon", { q })}</p>}
      </div>
    </div>
  );
}

function DeleteDialog({ item, pages, onClose, onDone }: { item: Item; pages: number; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/system/menu/{item_id}", { params: { path: { item_id: item.id } } })),
    onSuccess: onDone,
  });
  return (
    <Modal title={t("menuEditor.deleteTitle", { label: item.label })} onClose={onClose}>
      <div className="space-y-4">
        {del.error && <Alert>{explain(del.error)}</Alert>}
        <p className="text-sm text-slate-600">
          {t("menuEditor.deleteText")}{pages > 0 && <> {t("menuEditor.pagesGo", { count: pages })}</>} {t("menuEditor.screensKept")}
        </p>
        {pages > 0 && <p className="flex items-center gap-1.5 text-xs text-slate-500"><CornerDownRight className="h-3.5 w-3.5" />{t("menuEditor.keepPage")}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="danger" busy={del.isPending} onClick={() => del.mutate()}>{t("common.delete")}</Button>
        </div>
      </div>
    </Modal>
  );
}
