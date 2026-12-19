import { CountUp } from "@/app/CountUp";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, FilePen, MessageSquare, Phone, Search, Wifi } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Spinner, cx } from "@/ui";

type P = Schemas["OverviewPartner"];

/**
 * Rate cards > Partners: every partner below with the card it holds. Cards in force come first,
 * then drafts, then partners without a card. Big figures: countries, and how many lines sell
 * data, voice and SMS. A card opens the partner's rate card.
 */
export function PartnerCards() {
  const t = useT();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const data = useQuery({ queryKey: ["partner-rates", "overview"], queryFn: () => call(api.GET("/api/v1/partners/rate-card-overview")) });
  const all = data.data ?? [];
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return all.filter((p) => !n || `${p.name} ${p.parent_name ?? ""} ${p.card?.supplier_names.join(" ") ?? ""}`.toLowerCase().includes(n));
  }, [all, q]);
  if (data.isPending) return <Spinner />;
  if (data.error) return <Alert>{data.error.message}</Alert>;

  const active = all.filter((p) => p.card?.status === "active");
  const figs = [
    { key: "active", label: t("suppliers.partnerCards.k.active"), value: active.length, sub: t("suppliers.partnerCards.k.of", { count: all.length }), tone: "text-emerald-700" },
    { key: "draft", label: t("suppliers.partnerCards.k.draft"), value: all.filter((p) => p.card?.status === "draft").length },
    { key: "none", label: t("suppliers.partnerCards.k.none"), value: all.filter((p) => !p.card).length, warn: all.some((p) => !p.card) },
    { key: "moved", label: t("suppliers.partnerCards.k.moved"), value: active.filter((p) => (p.card?.cost_changes ?? 0) > 0).length, warn: active.some((p) => (p.card?.cost_changes ?? 0) > 0) },
  ];
  const groups: { key: string; rows: P[] }[] = [
    { key: "active", rows: list.filter((p) => p.card?.status === "active") },
    { key: "draft", rows: list.filter((p) => p.card?.status === "draft") },
    { key: "none", rows: list.filter((p) => !p.card) },
  ].filter((g) => g.rows.length);

  return (
    <div className="space-y-6">
      <section className="shadow-card grid grid-cols-2 gap-px overflow-hidden rounded-3xl border border-slate-200/80 bg-slate-100 sm:grid-cols-4">
        {figs.map((f, i) => (
          <div key={f.key} className={cx("bg-white px-6 py-5", i === 0 && "relative")}>
            <p className="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-slate-400">{f.label}</p>
            <p className={cx("font-display mt-1 leading-none tabular-nums", i === 0 ? "text-[4rem]" : "text-[2.8rem]", f.warn ? "text-amber-600" : f.tone ?? "text-slate-900")}>{f.value}</p>
            {f.sub && <p className="mt-1.5 text-xs text-slate-500">{f.sub}</p>}
          </div>
        ))}
      </section>

      <label className="relative block w-full max-w-sm">
        <span className="sr-only">{t("suppliers.partnerCards.search")}</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.partnerCards.search")}
          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
      </label>

      {all.length === 0 && <div className="rounded-2xl border border-dashed border-slate-300 py-14 text-center text-sm text-slate-500">{t("suppliers.partnerCards.empty")}</div>}
      {groups.map((g) => (
        <section key={g.key}>
          <h2 className="mb-3 text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t(`suppliers.partnerCards.group.${g.key}`)} · {g.rows.length}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {g.rows.map((p) => (
              <Card key={p.tenant_id} p={p} onOpen={() => nav(p.card ? `/network/${p.tenant_id}/rate-cards/${p.card.id}` : `/network/${p.tenant_id}?tab=rates`)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Card({ p, onOpen }: { p: P; onOpen: () => void }) {
  const t = useT();
  const cat = useCatalog();
  const c = p.card;
  const bar = !c ? "before:bg-slate-300" : c.status === "active" ? "before:bg-emerald-500" : "before:bg-amber-400";
  const services = c ? [
    { key: "data", icon: Wifi, n: c.data },
    { key: "voice", icon: Phone, n: c.voice },
    { key: "sms", icon: MessageSquare, n: c.sms },
  ] : [];
  return (
    <button type="button" onClick={onOpen}
      className={cx("shadow-card group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 text-left transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 before:absolute before:inset-x-0 before:top-0 before:h-1", bar)}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block truncate font-medium text-slate-900">{p.name}</span>
          <span className="block truncate text-xs text-slate-500">{p.parent_name ? t("suppliers.partnerCards.under", { name: p.parent_name }) : cat.tenantType(p.type)}</span>
        </span>
        {c ? (
          <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset", c.status === "active" ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" : "bg-amber-50 text-amber-700 ring-amber-600/20")}>
            {t(`suppliers.partnerCards.status.${c.status}`)} · v{c.version}
          </span>
        ) : <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">{t("suppliers.partnerCards.noCard")}</span>}
      </div>

      {c ? (
        <>
          <div className="mt-3 flex items-end justify-between gap-3">
            <span>
              <span className="font-display block text-[3.2rem] leading-none tabular-nums text-slate-900"><CountUp value={c.countries} /></span>
              <span className="mt-1 block text-xs text-slate-500">{t("suppliers.partnerCards.countries", { count: c.countries })} · {t("suppliers.partnerCards.lines", { count: c.lines })}</span>
            </span>
            {c.avg_markup != null && (
              <span className="text-right">
                <span className="font-display block text-[1.6rem] leading-none tabular-nums text-emerald-700"><CountUp value={Math.round(c.avg_markup)} format={(v) => `${v}%`} /></span>
                <span className="mt-1 block text-[0.68rem] text-slate-500">{t("suppliers.partnerCards.markup")}</span>
              </span>
            )}
          </div>
          <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-100">
            {services.map((s) => (
              <div key={s.key} className={cx("bg-white px-2 py-2 text-center", !s.n && "opacity-50")}>
                <s.icon className={cx("mx-auto h-3.5 w-3.5", s.n ? "text-brand-ink" : "text-slate-300")} />
                <span className="font-display mt-0.5 block text-lg leading-none tabular-nums text-slate-900">{s.n || "—"}</span>
                <span className="mt-0.5 block text-[0.65rem] uppercase tracking-wider text-slate-500">{t(`suppliers.partnerCards.svc.${s.key}`)}</span>
              </div>
            ))}
          </div>
          <p className="mt-2 truncate text-xs text-slate-500" title={c.supplier_names.join(", ")}>{c.supplier_names.join(" · ") || "—"} · {c.currency}</p>
        </>
      ) : (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 px-3 py-5 text-center text-sm text-slate-500">{t("suppliers.partnerCards.noCardText")}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 text-xs">
        {c && c.cost_changes > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700"><AlertTriangle className="h-3 w-3" />{t("suppliers.partnerCards.moved", { count: c.cost_changes })}</span>}
        {c && c.below_cost > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 font-medium text-rose-700"><AlertTriangle className="h-3 w-3" />{t("suppliers.partnerCards.below", { count: c.below_cost })}</span>}
        {c?.status === "active" && p.drafts > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700"><FilePen className="h-3 w-3" />{t("suppliers.rateCards.draftsN", { count: p.drafts })}</span>}
        <span className="ml-auto inline-flex items-center gap-1 font-medium text-brand-ink opacity-70 transition group-hover:opacity-100">{t(c ? "suppliers.rateCards.open" : "suppliers.partnerCards.build")} <ArrowRight className="h-3.5 w-3.5" /></span>
      </div>
    </button>
  );
}
