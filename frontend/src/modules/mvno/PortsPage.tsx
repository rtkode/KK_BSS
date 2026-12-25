import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Alert, Badge, Button, EmptyRow, Spinner, cx } from "@/ui";
import { PortKind, Segments, day, statusTone, type PortRow } from "./mvno";
import { MovePortDialog } from "./ports";

const TILES = ["requested", "submitted", "scheduled", "completed", "rejected"] as const;

/** /mvno/ports: numbers coming in and going out, one step at a time. */
export function MvnoPortsPage() {
  const t = useT();
  const can = useCan("mvno.subscribers");
  const [params, setParams] = useSearchParams();
  const state = params.get("state") ?? "open";
  const kind = params.get("kind") ?? "";
  const set = (x: Record<string, string>) => setParams((old) => { const n = new URLSearchParams(old); for (const [k, v] of Object.entries(x)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [open, setOpen] = useState<PortRow | null>(null);
  const q = useQuery({
    queryKey: ["mvno", "ports", state, kind],
    queryFn: () => call(api.GET("/api/v1/mvno/ports", { params: { query: { state: state === "all" ? undefined : state, kind: (kind || undefined) as "in" | "out" | undefined } } })),
    placeholderData: (old) => old,
  });
  return (
    <div>
      <PageHeader refresh title={t("mvno.ports.title")} subtitle={t("mvno.ports.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
        <div className="space-y-5">
          <div data-tour="mvno-port-steps" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {TILES.map((s) => (
              <button key={s} type="button" aria-pressed={state === s} onClick={() => set({ state: state === s ? "" : s })} className={cx("rounded-2xl bg-white px-4 py-3 text-left ring-1", state === s ? "ring-2 ring-brand" : "ring-slate-200/80")}>
                <span className={cx("block text-3xl font-semibold tabular-nums", q.data.counts[s] ? "text-slate-900" : "text-slate-300")}>{q.data.counts[s] ?? 0}</span>
                <span className="text-xs text-slate-500">{t(`mvno.portStatus.${s}`)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <Segments value={state === "all" ? "all" : "open"} label={t("mvno.statusHead")} onChange={(v) => set({ state: v === "all" ? "all" : "" })} options={[{ value: "open", label: t("mvno.ports.open") }, { value: "all", label: t("mvno.all") }]} />
            <Segments value={kind} label={t("mvno.ports.title")} onChange={(v) => set({ kind: v })} options={[{ value: "", label: t("mvno.all") }, { value: "in", label: t("mvno.port.in") }, { value: "out", label: t("mvno.port.out") }]} />
          </div>
          <div data-tour="mvno-port-list" className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
            <table className="w-full min-w-[50rem] text-sm">
              <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500"><tr>{["number", "customer", "ports.way", "statusHead", "ports.operator", "ports.when"].map((k) => <th key={k} className="px-4 py-3">{t(`mvno.${k}`)}</th>)}<th /></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {q.data.items.length === 0 ? <EmptyRow cols={7}>{t("mvno.ports.none")}</EmptyRow> : q.data.items.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-medium tabular-nums text-slate-900">{p.msisdn}</td>
                    <td className="px-4 py-3"><Link to={`/mvno/subscribers/${p.subscription_id}`} className="font-medium text-brand">{p.customer_name}</Link><span className="block text-xs text-slate-400">{p.account_name} · {t(`mvno.port.source.${p.source}`)}</span></td>
                    <td className="px-4 py-3"><PortKind kind={p.kind} /></td>
                    <td className="px-4 py-3"><Badge tone={statusTone(p.status)}>{t(`mvno.portStatus.${p.status}`)}</Badge></td>
                    <td className="px-4 py-3">{p.operator ?? "—"}</td>
                    <td className="px-4 py-3">{day(p.scheduled_on ?? p.wanted_on ?? p.created_at)}</td>
                    <td className="px-4 py-3 text-right">{can && p.next.length > 0 && <Button variant="secondary" onClick={() => setOpen(p)}>{t("mvno.port.next")}</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {open && <MovePortDialog port={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
