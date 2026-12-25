import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, CardSim } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Spinner } from "@/ui";
import { PortKind, day, money, mvnoKeys, statusTone, termLabel, type Subscription } from "./mvno";
import { StartPortDialog } from "./ports";

/** A customer's permanent numbers, with number transfers: on their profile, and on a ticket. */
export function CustomerMvnoCard({ customerId, ticketId, compact }: { customerId: string; ticketId?: string; compact?: boolean }) {
  const t = useT();
  const me = useMe();
  const [port, setPort] = useState<Subscription | null>(null);
  const q = useQuery({
    queryKey: [...mvnoKeys.customer(customerId), ticketId ?? ""],
    queryFn: () => call(api.GET("/api/v1/mvno/customers/{customer_id}", { params: { path: { customer_id: customerId }, query: { ticket_id: ticketId } } })),
    retry: false,
  });
  if (q.isPending) return compact ? null : <Card title={t("mvno.card.numbers")}><Spinner /></Card>;
  if (q.error) return compact ? null : <Card title={t("mvno.card.numbers")}><Alert>{q.error.message}</Alert></Card>;
  if (!q.data.items.length) return null;
  const linked = me.data?.permissions.includes("mvno.view");
  const list = (
    <ul className="space-y-3">
      {q.data.items.map((s) => {
        const p = s.ports.find((x) => ["requested", "submitted", "scheduled"].includes(x.status));
        const open = !["ended", "ported_out", "cancelled"].includes(s.status);
        const number = s.msisdn ?? s.number;
        return (
          <li key={s.id} className="rounded-xl p-3 ring-1 ring-slate-200/80">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-lg font-semibold tabular-nums text-slate-900">{linked ? <Link to={`/mvno/subscribers/${s.id}`} className="hover:underline">{number}</Link> : number}</span>
              <Badge tone={statusTone(s.status)}>{t(`mvno.status.${s.status}`)}</Badge>
            </div>
            <p className="text-sm text-slate-600">{s.plan_name} · {termLabel(t, s.term)} · {money(s.price, s.currency)}</p>
            <p className="text-xs text-slate-500">{t(s.cancel_at_end ? "mvno.endsOn" : "mvno.renewsOn")} {day(s.period_end)} · {t(s.auto_debit ? "mvno.autoDebit" : "mvno.byHand")}</p>
            {p ? <p className="mt-2 flex flex-wrap items-center gap-2 text-sm"><PortKind kind={p.kind} /><Badge tone={statusTone(p.status)}>{t(`mvno.portStatus.${p.status}`)}</Badge></p>
              : open && q.data.can_port && <div className="mt-2"><Button variant="secondary" onClick={() => setPort(s)}><ArrowLeftRight className="size-4" />{t("mvno.port.start")}</Button></div>}
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      {compact ? <div><p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500"><CardSim className="size-4" />{t("mvno.card.numbers")}</p>{list}</div> : <Card title={t("mvno.card.numbers")}>{list}</Card>}
      {port && <StartPortDialog sub={port} ticketId={ticketId} onClose={() => setPort(null)} />}
    </>
  );
}
