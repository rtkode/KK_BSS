import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { useAccountLinks } from "@/modules/network/scope";
import { Alert, Badge, Button, EmptyRow, Spinner, fmtDate } from "@/ui";
import { engagementKeys, type Journey } from "./engagement";

const STATES = ["queued", "sent", "opened", "clicked", "failed", "skipped"] as const;
type State = (typeof STATES)[number];
const TONE = { queued: "blue", sent: "slate", opened: "green", clicked: "green", failed: "red", skipped: "amber" } as const;
const SIZE = 50;

/** Every email Engagement decided on, newest first, with what the customer did with it. */
export function EngagementActivity({ tenantId, journeys, journey, setJourney }: { tenantId: string; journeys: Journey[]; journey: string; setJourney: (k: string) => void }) {
  const t = useT();
  const links = useAccountLinks();
  const [state, setState] = useState<State | "">("");
  const [text, setText] = useState("");
  const [offset, setOffset] = useState(0);
  const q = useDeferredValue(text.trim());
  const list = useQuery({
    queryKey: [...engagementKeys.one(tenantId), "activity", journey, state, q, offset],
    placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/engagement/activity", { params: { query: { tenant_id: tenantId, journey: journey || undefined, state: state || undefined, q: q || undefined, offset, limit: SIZE } } })),
  });
  const pick = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand";
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" aria-hidden />
          <input value={text} onChange={(e) => { setText(e.target.value); setOffset(0); }} placeholder={t("engagement.activity.search")} aria-label={t("engagement.activity.search")} className={`${pick} w-full pl-9`} />
        </div>
        <select aria-label={t("engagement.activity.email")} value={journey} onChange={(e) => { setJourney(e.target.value); setOffset(0); }} className={pick}>
          <option value="">{t("engagement.activity.allEmails")}</option>
          {journeys.filter((j) => j.kind !== "existing").map((j) => <option key={j.key} value={j.key}>{t(`engagement.j.${j.key}.name`)}</option>)}
        </select>
        <select aria-label={t("engagement.activity.state")} value={state} onChange={(e) => { setState(e.target.value as State | ""); setOffset(0); }} className={pick}>
          <option value="">{t("engagement.activity.allStates")}</option>
          {STATES.map((s) => <option key={s} value={s}>{t(`engagement.state.${s}`)}</option>)}
        </select>
      </div>
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.isPending ? <Spinner /> : (
        <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-3">{t("engagement.activity.customer")}</th><th className="px-4 py-3">{t("engagement.activity.email")}</th><th className="px-4 py-3">{t("engagement.activity.state")}</th><th className="px-4 py-3">{t("engagement.activity.when")}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 && <EmptyRow cols={4}>{t("engagement.activity.none")}</EmptyRow>}
              {rows.map((r) => {
                const s: State = r.status !== "sent" ? (r.status as State) : r.clicked_at ? "clicked" : r.opened_at ? "opened" : "sent";
                const unit = journeys.find((j) => j.key === r.journey)?.unit;
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      {r.customer_id ? <Link to={links.customer(r.customer_id)} className="font-medium text-slate-900 hover:underline">{r.customer_name || r.email}</Link> : <span className="font-medium text-slate-900">{r.customer_name || r.email}</span>}
                      {r.customer_name && <span className="block text-xs text-slate-500">{r.email}</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{t(`engagement.j.${r.journey}.name`)}{unit && r.step != null && <span className="block text-xs text-slate-500">{t(`engagement.unit.${unit}`, { count: r.step })}</span>}</td>
                    <td className="px-4 py-3">
                      <Badge tone={TONE[s]}>{t(`engagement.state.${s}`)}</Badge>
                      {r.unsubscribed_at && <span className="ml-1.5"><Badge tone="amber">{t("engagement.activity.unsubscribed")}</Badge></span>}
                      {r.error && r.status !== "sent" && <span className="mt-1 block max-w-xs text-xs text-slate-500">{r.error}</span>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{fmtDate(r.sent_at ?? r.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {total > SIZE && (
        <div className="mt-3 flex items-center justify-end gap-3 text-sm text-slate-600">
          <span>{t("engagement.activity.range", { from: offset + 1, to: Math.min(offset + SIZE, total), total })}</span>
          <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - SIZE))}>{t("engagement.activity.newer")}</Button>
          <Button variant="secondary" disabled={offset + SIZE >= total} onClick={() => setOffset(offset + SIZE)}>{t("engagement.activity.older")}</Button>
        </div>
      )}
    </div>
  );
}
