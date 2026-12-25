import { ArrowRight, Phone } from "lucide-react";
import { Link } from "react-router-dom";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Badge } from "@/ui";
import { useOverview } from "./mvno";

/** On the page of a partner that sells MVNO: where its rate card, plans and subscribers are. */
export function PartnerMvnoStrip({ tenantId, className = "" }: { tenantId: string; className?: string }) {
  const t = useT();
  const can = useCan("mvno.view");
  return can ? <Strip tenantId={tenantId} className={className} t={t} /> : null;
}

function Strip({ tenantId, className, t }: { tenantId: string; className: string; t: ReturnType<typeof useT> }) {
  const a = useOverview().data?.accounts.find((x) => x.id === tenantId);
  if (!a) return null;
  const selling = a.plans === "live";
  const link = "inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium text-brand hover:bg-slate-50";
  return (
    <section className={`flex flex-wrap items-center gap-3 rounded-2xl border bg-white px-4 py-3 ${selling ? "border-emerald-200" : "border-dashed border-slate-300"} ${className}`}>
      <Phone className="size-5 text-brand" />
      <span className="font-semibold">{t("mvno.partner.title")}</span>
      <Badge tone={selling ? "green" : "slate"}>{t(selling ? "mvno.partner.selling" : "mvno.partner.notSelling")}</Badge>
      <span className="ml-auto flex flex-wrap">
        {!a.own && <Link className={link} to={`/mvno/rate-cards/${tenantId}`}>{t("mvno.partner.card")}<ArrowRight className="size-3.5" /></Link>}
        <Link className={link} to={`/mvno/plans?tenant=${tenantId}`}>{t("mvno.partner.plans")}<ArrowRight className="size-3.5" /></Link>
        <Link className={link} to={`/mvno/subscribers?tenant=${tenantId}`}>{t("mvno.partner.subscribers")}<ArrowRight className="size-3.5" /></Link>
      </span>
    </section>
  );
}
