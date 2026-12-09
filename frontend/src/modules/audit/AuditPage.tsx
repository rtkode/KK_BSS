import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Alert, Button, Card, Spinner } from "@/ui";

const PAGE = 50;
const ACTIONS = [
  { value: "", label: "audit.filter.all" },
  { value: "auth.", label: "audit.filter.auth" },
  { value: "branding.", label: "audit.filter.branding" },
  { value: "bootstrap.", label: "audit.filter.setup" },
];

export function AuditPage() {
  const t = useT();
  const [offset, setOffset] = useState(0);
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const params = { limit: PAGE, offset, action: action || undefined, q: q || undefined };
  const logs = useQuery({
    queryKey: keys.audit(params),
    queryFn: () => call(api.GET("/api/v1/audit-logs", { params: { query: params } })),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader refresh title={t("audit.title")} subtitle={t("audit.subtitle")} />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <select aria-label={t("audit.filterActivity")} value={action} onChange={(e) => { setAction(e.target.value); setOffset(0); }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            {ACTIONS.map((a) => <option key={a.value} value={a.value}>{t(a.label)}</option>)}
          </select>
          <input aria-label={t("audit.filterEmail")} placeholder={t("audit.filterEmail")} value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        {logs.isPending && <Spinner />}
        {logs.error && <Alert>{logs.error.message}</Alert>}
        {logs.data && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr><th className="py-2 pr-4">{t("audit.when")}</th><th className="py-2 pr-4">{t("audit.who")}</th><th className="py-2 pr-4">{t("audit.what")}</th><th className="py-2 pr-4">{t("audit.details")}</th><th className="py-2">IP</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.data.items.map((e) => (
                    <tr key={e.id} className="align-top">
                      <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{new Date(e.created_at).toLocaleString(getLanguage())}</td>
                      <td className="py-2 pr-4">{e.actor_email ?? <span className="text-slate-400">{t("audit.system")}</span>}</td>
                      <td className="py-2 pr-4 font-mono text-xs">{e.action}</td>
                      <td className="py-2 pr-4 text-xs text-slate-600">{e.after ? <Changes before={e.before} after={e.after} /> : null}</td>
                      <td className="py-2 font-mono text-xs text-slate-500">{e.ip}</td>
                    </tr>
                  ))}
                  {logs.data.items.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-slate-500">{t("audit.none")}</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
              <span>{t("audit.range", { range: logs.data.total === 0 ? "0" : `${offset + 1}–${Math.min(offset + PAGE, logs.data.total)}`, total: logs.data.total })}</span>
              <div className="space-x-2">
                <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>{t("audit.newer")}</Button>
                <Button variant="secondary" disabled={offset + PAGE >= logs.data.total} onClick={() => setOffset(offset + PAGE)}>{t("audit.older")}</Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </>
  );
}

function Changes({ before, after }: { before: Record<string, unknown> | null; after: Record<string, unknown> }) {
  return (
    <ul className="space-y-0.5">
      {Object.entries(after).map(([k, v]) => (
        <li key={k}>
          <span className="font-medium">{k}</span>: {before && k in before ? <><s className="text-slate-400">{String(before[k] ?? "—")}</s> → </> : null}
          {String(v ?? "—")}
        </li>
      ))}
    </ul>
  );
}
