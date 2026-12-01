import { useMemo, useState } from "react";
import { useT } from "@/i18n";
import { Card, cx } from "@/ui";
import { PartnerLogo } from "@/modules/network/partners";
import { fmtNum, type StockSummary } from "./inventory";

/**
 * Inventory at a glance: where every SIM is (not allocated, with a partner, in use, out of
 * service), each supplier's share, and what each partner has taken from which supplier.
 */

type Go = (tab: "sims", extra?: Record<string, string>) => void;
type View = "all" | "stock";

/** Where a SIM is, for the charts. */
const PLACES = ["free", "partner", "inUse", "gone"] as const;
type Place = (typeof PLACES)[number];
const PLACE_COLOR: Record<Place, string> = { free: "#10b981", partner: "#0ea5e9", inUse: "#8b5cf6", gone: "#a3a3a3" };
const IN_STOCK = new Set(["available", "reserved"]);
const IN_USE = new Set(["assigned", "active", "suspended"]);
const placeOf = (status: string, partner: boolean): Place =>
  IN_STOCK.has(status) ? (partner ? "partner" : "free") : IN_USE.has(status) ? "inUse" : "gone";

/** One colour per supplier, biggest first; the rest share grey. */
const SUPPLIER_COLORS = ["#2563eb", "#f59e0b", "#14b8a6", "#e11d48", "#7c3aed", "#65a30d", "#0891b2", "#db2777", "#ea580c", "#4f46e5"];
const OTHER = "#94a3b8";
const FREE_KEY = "__free__";

type Sup = { id: string; name: string; color: string; total: number; places: Record<Place, number> };
type Holder = { id: string; name: string; logo?: string | null; total: number; unused: number; inUse: number; bySupplier: Record<string, number> };

const zero = (): Record<Place, number> => ({ free: 0, partner: 0, inUse: 0, gone: 0 });
const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

export function StockMap({ data, partnerView, go }: { data: StockSummary; partnerView: boolean; go: Go }) {
  const t = useT();
  const [view, setView] = useState<View>("all");

  const model = useMemo(() => {
    const names = new Map(data.rows.map((r) => [r.supplier_id, r.supplier_name]));
    const partners = new Map((data.partners ?? []).map((p) => [p.id, p]));
    const places = zero();
    const sups = new Map<string, Sup>();
    const holders = new Map<string, Holder>();
    for (const h of data.holdings ?? []) {
      for (const [st, n] of Object.entries(h.by_status)) {
        if (view === "stock" && !IN_STOCK.has(st)) continue;
        const place = placeOf(st, !!h.partner_id);
        places[place] += n;
        const s = sups.get(h.supplier_id) ?? { id: h.supplier_id, name: names.get(h.supplier_id) ?? h.supplier_id, color: OTHER, total: 0, places: zero() };
        s.total += n;
        s.places[place] += n;
        sups.set(h.supplier_id, s);
        // The flow: what is still with the platform goes to "not allocated"; the rest to its partner.
        if (!h.partner_id && place !== "free") continue;
        const key = h.partner_id ?? FREE_KEY;
        const p = partners.get(h.partner_id ?? "");
        const holder = holders.get(key) ?? { id: key, name: p?.name ?? t("inventory.map.free"), logo: p?.logo_url, total: 0, unused: 0, inUse: 0, bySupplier: {} };
        holder.total += n;
        if (IN_STOCK.has(st)) holder.unused += n;
        else if (IN_USE.has(st)) holder.inUse += n;
        holder.bySupplier[h.supplier_id] = (holder.bySupplier[h.supplier_id] ?? 0) + n;
        holders.set(key, holder);
      }
    }
    const supList = [...sups.values()].filter((s) => s.total).sort((a, b) => b.total - a.total);
    supList.forEach((s, i) => { s.color = SUPPLIER_COLORS[i] ?? OTHER; });
    const all = [...holders.values()].filter((h) => h.total);
    const free = all.find((h) => h.id === FREE_KEY);
    const partnerList = all.filter((h) => h.id !== FREE_KEY).sort((a, b) => b.total - a.total);
    return { places, total: PLACES.reduce((a, k) => a + places[k], 0), sups: supList, partners: partnerList, free };
  }, [data, view, t]);

  if (!model.total && view === "all") return null;
  const taken = model.partners.reduce((a, p) => a + p.total, 0);

  return (
    <Card title={t(partnerView ? "inventory.map.partnerTitle" : "inventory.map.title")} className="overflow-hidden"
      actions={
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium" role="radiogroup" aria-label={t("inventory.map.show")}>
          {(["all", "stock"] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
              className={cx("rounded-md px-2.5 py-1 transition", view === v ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`inventory.map.view.${v}`)}
            </button>
          ))}
        </div>
      }>
      <div data-tour="inventory-map" className="space-y-8">
        {!model.total ? <p className="py-8 text-center text-sm text-slate-500">{t("inventory.map.empty")}</p> : (
          <>
            <div className="grid items-center gap-6 md:grid-cols-[auto_1fr]">
              <Donut places={model.places} total={model.total} />
              <div className="grid grid-cols-2 gap-2 sm:gap-3">
                {PLACES.filter((k) => !(partnerView && k === "free")).map((k) => (
                  <div key={k} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                      <span className="size-2.5 shrink-0 rounded-sm" style={{ background: PLACE_COLOR[k] }} />{t(`inventory.map.places.${k}`)}
                    </div>
                    <div className="mt-1 flex items-baseline gap-2">
                      <span className="text-xl font-semibold tabular-nums text-slate-900">{fmtNum(model.places[k])}</span>
                      <span className="text-xs tabular-nums text-slate-500">{pct(model.places[k], model.total)}%</span>
                    </div>
                    <div className="mt-0.5 text-[0.7rem] text-slate-500">{t(`inventory.map.hints.${k}`)}</div>
                  </div>
                ))}
              </div>
            </div>

            {!partnerView && (model.partners.length > 0 || model.free) && (
              <section>
                <h3 className="text-sm font-semibold text-slate-900">{t("inventory.map.flow.title")}</h3>
                <p className="mb-3 text-xs text-slate-500">{t("inventory.map.flow.hint")}</p>
                <Flow sups={model.sups} holders={[...(model.free ? [model.free] : []), ...model.partners]} go={go} />
              </section>
            )}

            <div className={cx("grid gap-8", !partnerView && "lg:grid-cols-2")}>
              <section>
                <h3 className="text-sm font-semibold text-slate-900">{t("inventory.map.bySupplier.title")}</h3>
                <p className="mb-3 text-xs text-slate-500">{t("inventory.map.bySupplier.hint")}</p>
                <SupplierBars sups={model.sups} go={go} hideFree={partnerView} />
              </section>
              {!partnerView && (
                <section>
                  <h3 className="text-sm font-semibold text-slate-900">{t("inventory.map.byPartner.title")}</h3>
                  <p className="mb-3 text-xs text-slate-500">
                    {model.partners.length ? t("inventory.map.byPartner.hint", { taken: fmtNum(taken), pct: pct(taken, model.total) }) : t("inventory.map.byPartner.none")}
                  </p>
                  <PartnerBars partners={model.partners} sups={model.sups} go={go} />
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

/** A ring split by where the SIMs are, the total in the middle. */
function Donut({ places, total }: { places: Record<Place, number>; total: number }) {
  const t = useT();
  const r = 52, c = 2 * Math.PI * r;
  let at = 0;
  return (
    <div className="relative mx-auto size-44 shrink-0">
      <svg viewBox="0 0 140 140" className="size-full -rotate-90" role="img"
        aria-label={PLACES.map((k) => `${t(`inventory.map.places.${k}`)} ${places[k]}`).join(", ")}>
        <circle cx={70} cy={70} r={r} fill="none" strokeWidth={18} className="stroke-slate-100" />
        {PLACES.filter((k) => places[k]).map((k) => {
          const len = (places[k] / total) * c;
          const seg = (
            <circle key={k} cx={70} cy={70} r={r} fill="none" stroke={PLACE_COLOR[k]} strokeWidth={18}
              strokeDasharray={`${Math.max(0, len - (len > 3 ? 1.5 : 0))} ${c}`} strokeDashoffset={-at}>
              <title>{`${t(`inventory.map.places.${k}`)}: ${fmtNum(places[k])}`}</title>
            </circle>
          );
          at += len;
          return seg;
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold tabular-nums text-slate-900">{fmtNum(total)}</span>
        <span className="text-[0.7rem] uppercase tracking-wide text-slate-500">{t("inventory.map.sims")}</span>
      </div>
    </div>
  );
}

/**
 * Suppliers on the left, who holds their SIMs on the right (not allocated, then each partner),
 * bands as wide as the number of SIMs. Hover a name to follow its bands.
 */
function Flow({ sups, holders, go }: { sups: Sup[]; holders: Holder[]; go: Go }) {
  const t = useT();
  const [hover, setHover] = useState<string | null>(null);
  const SLOT = 34, GAP = 8, MAX = 300;
  const total = Math.max(1, sups.reduce((a, s) => a + holders.reduce((b, h) => b + (h.bySupplier[s.id] ?? 0), 0), 0));
  const scale = MAX / total;

  // Each node: a bar `h` px tall, centred in a slot at least SLOT px tall so labels never collide.
  const lay = <T,>(items: T[], value: (x: T) => number) => {
    let y = 0;
    return items.map((x) => {
      const h = Math.max(3, value(x) * scale);
      const slot = Math.max(SLOT, h);
      const node = { item: x, y: y + (slot - h) / 2, h, slotY: y, slot };
      y += slot + GAP;
      return node;
    });
  };
  const flowOf = (s: Sup) => holders.reduce((a, h) => a + (h.bySupplier[s.id] ?? 0), 0);
  const left = lay(sups.filter((s) => flowOf(s) > 0), flowOf);
  const right = lay(holders, (h) => h.total);
  const height = Math.max(...[left, right].map((side) => { const l = side[side.length - 1]; return l ? l.slotY + l.slot : 0; }));

  // Bands, stacked in order inside each node.
  const leftAt = new Map(left.map((n) => [n.item.id, n.y]));
  const rightAt = new Map(right.map((n) => [n.item.id, n.y]));
  const bands: { s: Sup; h: Holder; y0: number; y1: number; wl: number; wr: number; n: number }[] = [];
  for (const ln of left) {
    for (const rn of right) {
      const n = rn.item.bySupplier[ln.item.id] ?? 0;
      if (!n) continue;
      const wl = (n / flowOf(ln.item)) * ln.h;
      const wr = (n / rn.item.total) * rn.h;
      bands.push({ s: ln.item, h: rn.item, y0: leftAt.get(ln.item.id)!, y1: rightAt.get(rn.item.id)!, wl, wr, n });
      leftAt.set(ln.item.id, leftAt.get(ln.item.id)! + wl);
      rightAt.set(rn.item.id, rightAt.get(rn.item.id)! + wr);
    }
  }
  const lit = (b: { s: Sup; h: Holder }) => !hover || hover === b.s.id || hover === b.h.id;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(3rem,1.4fr)_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_minmax(6rem,2fr)_minmax(0,1fr)]" style={{ height }}
      onMouseLeave={() => setHover(null)}>
      <div className="relative">
        {left.map((n) => (
          <button key={n.item.id} type="button" onMouseEnter={() => setHover(n.item.id)} onFocus={() => setHover(n.item.id)}
            onClick={() => go("sims", { supplier_id: n.item.id })}
            className={cx("absolute inset-x-0 flex items-center justify-end gap-2 text-right transition-opacity", hover && hover !== n.item.id && "opacity-50")}
            style={{ top: n.slotY, height: n.slot }}>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-xs font-medium text-slate-800 hover:underline sm:text-sm">{n.item.name}</span>
              <span className="block text-[0.7rem] tabular-nums text-slate-500">{fmtNum(flowOf(n.item))}</span>
            </span>
            <span className="w-2 shrink-0 self-start rounded-sm" style={{ background: n.item.color, height: n.h, marginTop: n.y - n.slotY }} />
          </button>
        ))}
      </div>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="h-full w-full" aria-hidden>
        {bands.map((b) => {
          const { y0: yl, y1: yr, wl, wr } = b;
          return (
            <path key={`${b.s.id}-${b.h.id}`} fill={b.s.color} className="transition-opacity" opacity={lit(b) ? 0.42 : 0.08}
              d={`M0,${yl} C50,${yl} 50,${yr} 100,${yr} L100,${yr + wr} C50,${yr + wr} 50,${yl + wl} 0,${yl + wl} Z`}>
              <title>{`${b.s.name} → ${b.h.name}: ${fmtNum(b.n)}`}</title>
            </path>
          );
        })}
      </svg>
      <div className="relative">
        {right.map((n) => {
          const free = n.item.id === FREE_KEY;
          return (
            <button key={n.item.id} type="button" onMouseEnter={() => setHover(n.item.id)} onFocus={() => setHover(n.item.id)}
              onClick={free ? undefined : () => go("sims", { partner_id: n.item.id })}
              className={cx("absolute inset-x-0 flex items-center gap-2 text-left transition-opacity", hover && hover !== n.item.id && "opacity-50")}
              style={{ top: n.slotY, height: n.slot }}>
              <span className="w-2 shrink-0 self-start rounded-sm" style={{ background: free ? PLACE_COLOR.free : "#64748b", height: n.h, marginTop: n.y - n.slotY }} />
              <span className="min-w-0 leading-tight">
                <span className={cx("block truncate text-xs font-medium hover:underline sm:text-sm", free ? "text-emerald-700" : "text-slate-800")}>{n.item.name}</span>
                <span className="block truncate text-[0.7rem] tabular-nums text-slate-500">
                  {free ? fmtNum(n.item.total) : t("inventory.map.flow.split", { total: fmtNum(n.item.total), unused: fmtNum(n.item.unused), inUse: fmtNum(n.item.inUse) })}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** One bar per supplier, split by where its SIMs are. */
function SupplierBars({ sups, go, hideFree }: { sups: Sup[]; go: Go; hideFree: boolean }) {
  const t = useT();
  const max = Math.max(1, ...sups.map((s) => s.total));
  const shown = PLACES.filter((k) => !(hideFree && k === "free"));
  return (
    <div>
      <ul className="space-y-3">
        {sups.map((s) => (
          <li key={s.id}>
            <button type="button" className="group block w-full text-left" onClick={() => go("sims", { supplier_id: s.id })}>
              <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                <span className="flex min-w-0 items-center gap-2"><span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                  <span className="truncate font-medium text-slate-800 group-hover:underline">{s.name}</span></span>
                <span className="whitespace-nowrap text-xs tabular-nums text-slate-500"><b className="font-semibold text-slate-900">{fmtNum(s.total)}</b> · {t("inventory.map.bySupplier.free", { n: fmtNum(s.places.free + s.places.partner) })}</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-slate-100">
                <div className="flex h-full" style={{ width: `${(100 * s.total) / max}%` }} role="img"
                  aria-label={shown.filter((k) => s.places[k]).map((k) => `${t(`inventory.map.places.${k}`)} ${s.places[k]}`).join(", ")}>
                  {shown.filter((k) => s.places[k]).map((k) => (
                    <span key={k} style={{ width: `${(100 * s.places[k]) / s.total}%`, background: PLACE_COLOR[k] }} title={`${t(`inventory.map.places.${k}`)}: ${fmtNum(s.places[k])}`} />
                  ))}
                </div>
              </div>
            </button>
          </li>
        ))}
      </ul>
      <Legend items={shown.map((k) => ({ key: k, color: PLACE_COLOR[k], label: t(`inventory.map.places.${k}`) }))} />
    </div>
  );
}

/** One bar per partner: what it has taken, coloured by the supplier it came from. */
function PartnerBars({ partners, sups, go }: { partners: Holder[]; sups: Sup[]; go: Go }) {
  const t = useT();
  if (!partners.length) return <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-500">{t("inventory.map.byPartner.empty")}</div>;
  const max = Math.max(1, ...partners.map((p) => p.total));
  const used = sups.filter((s) => partners.some((p) => p.bySupplier[s.id]));
  return (
    <div>
      <ul className="space-y-3">
        {partners.map((p) => (
          <li key={p.id}>
            <button type="button" className="group block w-full text-left" onClick={() => go("sims", { partner_id: p.id })}>
              <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <PartnerLogo name={p.name} url={p.logo} className="size-5 rounded-md text-[0.55rem]" />
                  <span className="truncate font-medium text-slate-800 group-hover:underline">{p.name}</span>
                </span>
                <span className="whitespace-nowrap text-xs tabular-nums text-slate-500">
                  <b className="font-semibold text-slate-900">{fmtNum(p.total)}</b> · {t("inventory.map.byPartner.split", { unused: fmtNum(p.unused), inUse: fmtNum(p.inUse) })}
                </span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-slate-100">
                <div className="flex h-full" style={{ width: `${(100 * p.total) / max}%` }} role="img"
                  aria-label={used.filter((s) => p.bySupplier[s.id]).map((s) => `${s.name} ${p.bySupplier[s.id]}`).join(", ")}>
                  {used.filter((s) => p.bySupplier[s.id]).map((s) => (
                    <span key={s.id} style={{ width: `${(100 * p.bySupplier[s.id]!) / p.total}%`, background: s.color }} title={`${s.name}: ${fmtNum(p.bySupplier[s.id]!)}`} />
                  ))}
                </div>
              </div>
            </button>
          </li>
        ))}
      </ul>
      <Legend items={used.map((s) => ({ key: s.id, color: s.color, label: s.name }))} />
    </div>
  );
}

function Legend({ items }: { items: { key: string; color: string; label: string }[] }) {
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
      {items.map((x) => <span key={x.key} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: x.color }} />{x.label}</span>)}
    </div>
  );
}
