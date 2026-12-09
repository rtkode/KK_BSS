import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { shopKeys, type ShopAccount, type Storefront } from "./storefronts";

/** The account's chatbot on its shop: a switch, which bot (when it has several live ones), and
 *  whether the shop's pages show it now. The bot answers with that account's own data. */
export function ShopChatRow({ a, canManage = true, boxed = false }: { a: ShopAccount; canManage?: boolean; boxed?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  // An API from before the chatbot switch sends no `chat`: show the switch, off, with why.
  const c = a.chat ?? { enabled: false, bot_id: null, service: false, bots: [], showing: null };
  const stale = !a.chat;
  const live = c.bots.filter((b) => b.live);
  const set = useMutation({
    mutationFn: (body: { enabled: boolean; bot_id?: string | null }) =>
      call(api.POST("/api/v1/storefronts/{tenant_id}/chat", { params: { path: { tenant_id: a.id } }, body })),
    onSuccess: (row) => {
      qc.setQueryData<ShopAccount[]>(shopKeys.accounts, (old) => old?.map((x) => (x.id === row.id ? row : x)));
      qc.setQueryData<Storefront>(shopKeys.one(row.id), (old) => (old ? { ...old, account: row } : old));
    },
  });
  const picked = c.bots.find((b) => b.id === c.bot_id);
  const blocked = stale ? t("storefronts.chat.serverOld") : !c.service ? t("storefronts.chat.needsService") : live.length === 0 ? t("storefronts.chat.noLiveBot") : null;
  let state: ReactNode;
  if (c.enabled && c.showing) state = <span className="text-emerald-700">{t("storefronts.chat.showing", { name: c.showing })}</span>;
  else if (c.enabled) state = <span className="text-amber-700">{blocked ?? t("storefronts.chat.notLive", { name: picked?.name ?? "" })}</span>;
  else state = <span className="text-slate-500">{blocked ?? t("storefronts.chat.off")}</span>;
  return (
    <div className={boxed ? "text-sm" : "border-t border-slate-100 px-3.5 py-2 text-xs"}>
      <div className="flex items-center gap-2">
        <MessageCircle className={cx("size-4 shrink-0", c.enabled && c.showing ? "text-emerald-600" : "text-slate-400")} />
        <span className="font-medium text-slate-700">{t("storefronts.chat.label")}</span>
        <span className="min-w-0 flex-1 truncate">{state}</span>
        {blocked && !c.enabled && a.own && (
          <Link to="/service/bots" className="shrink-0 font-medium text-brand hover:underline">{t("storefronts.chat.setUpBot")}</Link>
        )}
        <ChatSwitch on={c.enabled} label={t("storefronts.chat.switch", { name: a.name })} disabled={!canManage || set.isPending || (!c.enabled && !!blocked)}
          onChange={(v) => set.mutate({ enabled: v, bot_id: c.bot_id })} />
      </div>
      {c.enabled && live.length > 1 && (
        <label className="mt-1.5 flex items-center gap-2 pl-6 text-slate-500">
          {t("storefronts.chat.which")}
          <select value={c.bot_id ?? ""} disabled={!canManage || set.isPending} onChange={(e) => set.mutate({ enabled: true, bot_id: e.target.value || null })}
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-brand">
            <option value="">{t("storefronts.chat.firstLive", { name: live[0]?.name ?? "" })}</option>
            {live.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {boxed && <p className="mt-2 text-xs text-slate-500">{t("storefronts.chat.hint")}</p>}
      {set.error && <p className="mt-1 pl-6 text-red-600">{set.error.message}</p>}
    </div>
  );
}

function ChatSwitch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed", on ? "bg-emerald-500" : "bg-slate-300")}>
      <span className={cx("inline-block size-4 rounded-full bg-white shadow transition", on ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}
