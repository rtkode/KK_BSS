import { useMutation, useQuery } from "@tanstack/react-query";
import { Ban, Eye, EyeOff, Search, UserRound, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { api, call, type Me } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Alert, Badge, Button, EmptyRow, Modal, Spinner, cx } from "@/ui";

export const VIEW_AS = "tenants.view_as";

/** Whether the signed-in person may start viewing as this account. */
export const canViewAs = (me: Me | null | undefined, tenantId: string, tenantType: string) =>
  !!me && !me.view_as && me.permissions.includes(VIEW_AS) && tenantId !== me.tenant_id && tenantType !== "platform";

const time = (s: string) => new Date(s).toLocaleTimeString(getLanguage(), { hour: "2-digit", minute: "2-digit" });

/** The strip across the top of every page while viewing as a partner: who is being viewed,
 *  that it is read-only, when it ends, and the way out. */
export function ViewAsBanner({ me }: { me: Me | null | undefined }) {
  const t = useT();
  const exit = useMutation({
    mutationFn: () => call(api.POST("/api/v1/view-as/stop")),
    // A full reload drops every screen cached for the partner and brings back your own look.
    onSettled: () => window.location.replace(me?.view_as ? `/network/${me.view_as.tenant_id}` : "/"),
  });
  const v = me?.view_as;
  if (!v) return null;
  const who = v.user_name ? t("viewAs.banner.asUser", { account: v.tenant_name, user: v.user_name }) : t("viewAs.banner.asAccount", { account: v.tenant_name });
  return (
    <div role="status" className="sticky top-0 z-40 border-b border-violet-900/20 bg-gradient-to-r from-violet-700 via-violet-600 to-fuchsia-600 text-white shadow-[0_6px_20px_-10px_rgba(76,29,149,0.6)]">
      <div className="mx-auto flex w-full max-w-[105rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-sm sm:px-6 lg:px-8 2xl:px-12">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/25"><Eye className="size-4" /></span>
        <span className="min-w-0 flex-1 leading-snug">
          <b className="font-semibold">{who}</b>
          <span className="text-white/80"> · {t("viewAs.banner.readOnly")} · {t("viewAs.banner.until", { time: time(v.expires_at) })}</span>
        </span>
        <button type="button" onClick={() => exit.mutate()} disabled={exit.isPending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 font-medium text-violet-800 shadow-sm hover:bg-violet-50 disabled:opacity-60">
          {exit.isPending ? <Spinner className="size-4" /> : <EyeOff className="size-4" />}{t("viewAs.exit")}
        </button>
      </div>
      {v.blocked && (
        <div data-testid="view-as-blocked" className="border-t border-red-900/30 bg-red-600 text-white">
          <div className="mx-auto flex w-full max-w-[105rem] items-start gap-3 px-4 py-2.5 text-sm sm:px-6 lg:px-8 2xl:px-12">
            <Ban className="mt-0.5 size-4 shrink-0" />
            <span className="leading-snug">
              <b className="font-semibold">{t(`viewAs.blocked.${v.blocked}`, { account: v.blocked_by ?? v.tenant_name })}</b>
              <span className="text-white/85"> {t(v.blocked_by ? "viewAs.blocked.parentNote" : "viewAs.blocked.note", { account: v.tenant_name, parent: v.blocked_by ?? "" })}</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Pick how to view an account (as its admin, or as one of its people) and start. */
export function ViewAsDialog({ tenantId, tenantName, onClose }: { tenantId: string; tenantName: string; onClose: () => void }) {
  const t = useT();
  const me = useMe().data;
  const canUsers = !!me?.permissions.includes("users.view");
  const people = useQuery({
    queryKey: ["view-as", "users", tenantId],
    enabled: canUsers,
    queryFn: () => call(api.GET("/api/v1/view-as/targets/{tenant_id}/users", { params: { path: { tenant_id: tenantId } } })),
  });
  const [userId, setUserId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => call(api.POST("/api/v1/view-as/start", { body: { tenant_id: tenantId, user_id: userId } })),
    onSuccess: () => window.location.replace("/"),
  });
  const option = (id: string | null, title: string, hint: string, icon: ReactNode, extra?: ReactNode) => (
    <label key={id ?? "admin"} className={cx("flex cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 ring-1 transition",
      userId === id ? "bg-violet-50 ring-violet-300" : "ring-slate-200 hover:bg-slate-50")}>
      <input type="radio" name="view-as" className="mt-1 accent-violet-600" checked={userId === id} onChange={() => setUserId(id)} />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-900">{title}</span>
        <span className="block truncate text-xs text-slate-500">{hint}</span>
      </span>
      {extra}
    </label>
  );
  return (
    <Modal title={t("viewAs.dialog.title", { account: tenantName })} onClose={onClose}>
      <p className="mb-4 text-sm leading-relaxed text-slate-600">{t("viewAs.dialog.intro")}</p>
      <div className="max-h-[22rem] space-y-2 overflow-y-auto pr-1">
        {option(null, t("viewAs.dialog.asAdmin"), t("viewAs.dialog.asAdminHint"), <Users className="size-4" />)}
        {canUsers && people.isLoading && <div className="flex justify-center py-3"><Spinner /></div>}
        {(people.data ?? []).map((u) => option(u.id, u.full_name, `${u.email}${u.roles.length ? ` · ${u.roles.join(", ")}` : ""}`, <UserRound className="size-4" />,
          u.status !== "active" ? <Badge tone="amber">{t("viewAs.dialog.disabled")}</Badge> : undefined))}
      </div>
      <ul className="mt-4 space-y-1 rounded-xl bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-600">
        <li>• {t("viewAs.dialog.ruleReadOnly")}</li>
        <li>• {t("viewAs.dialog.ruleSame")}</li>
        <li>• {t("viewAs.dialog.ruleLogged")}</li>
      </ul>
      {start.error && <div className="mt-4"><Alert>{start.error.message}</Alert></div>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button busy={start.isPending} onClick={() => start.mutate()}><Eye className="size-4" />{t("viewAs.start")}</Button>
      </div>
    </Modal>
  );
}

/** "View as partner" for a partner page's header. */
export function ViewAsButton({ tenantId, tenantName, tenantType }: { tenantId: string; tenantName: string; tenantType: string }) {
  const t = useT();
  const me = useMe().data;
  const [open, setOpen] = useState(false);
  if (!canViewAs(me, tenantId, tenantType)) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Eye className="size-4" />{t("viewAs.button")}</Button>
      {open && <ViewAsDialog tenantId={tenantId} tenantName={tenantName} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Support > View as partner: every account below, to open the app as it sees it. */
export function ViewAsPage() {
  const t = useT();
  const targets = useQuery({ queryKey: ["view-as", "targets"], queryFn: () => call(api.GET("/api/v1/view-as/targets")) });
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (targets.data ?? []).filter((x) => !s || x.name.toLowerCase().includes(s) || (x.parent_name ?? "").toLowerCase().includes(s));
  }, [targets.data, q]);
  return (
    <>
      <PageHeader refresh title={t("viewAs.page.title")} subtitle={t("viewAs.page.subtitle")} />
      <div className="shadow-card rounded-3xl border border-slate-200/80 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
          <Search className="size-4 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("viewAs.page.search")}
            className="w-full bg-transparent text-sm outline-none placeholder:text-slate-400" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-2.5 font-medium">{t("viewAs.page.account")}</th><th className="hidden px-4 py-2.5 font-medium sm:table-cell">{t("viewAs.page.below")}</th><th className="px-4 py-2.5 font-medium">{t("viewAs.page.status")}</th><th /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {targets.isLoading && <EmptyRow cols={4}><Spinner /></EmptyRow>}
              {!targets.isLoading && rows.length === 0 && <EmptyRow cols={4}>{t("viewAs.page.none")}</EmptyRow>}
              {rows.map((x) => (
                <tr key={x.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2.5"><span className="font-medium text-slate-900">{x.name}</span> <span className="text-xs text-slate-500">· {t(`partners.tier.${x.tier}`)}</span></td>
                  <td className="hidden px-4 py-2.5 text-slate-600 sm:table-cell">{x.parent_name ?? "—"}</td>
                  <td className="px-4 py-2.5"><Badge tone={x.status === "active" ? "green" : x.status === "suspended" ? "red" : "amber"}>{t(`viewAs.status.${x.status}`)}</Badge></td>
                  <td className="px-4 py-2.5 text-right"><Button variant="secondary" onClick={() => setPicked({ id: x.id, name: x.name })}><Eye className="size-4" />{t("viewAs.button")}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {picked && <ViewAsDialog tenantId={picked.id} tenantName={picked.name} onClose={() => setPicked(null)} />}
    </>
  );
}
