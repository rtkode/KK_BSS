import { ArrowRight, Boxes, CardSim, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, Coins, Globe2, LayoutGrid, ListTree, Lock, Plus, Rocket, Search, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { PartnerLogo, PartnerStatus, tierOf, usePartners, type PartnerRow } from "./partners";

type Node = PartnerRow & { tier: string; kids: Node[] };

function buildTree(rows: PartnerRow[]): Node | null {
  const byId = new Map<string, Node>();
  for (const r of rows) byId.set(r.id, { ...r, tier: "", kids: [] });
  let root: Node | null = null;
  for (const n of byId.values()) {
    const parent = n.parent_id ? byId.get(n.parent_id) : undefined;
    n.tier = n.depth === 0 && n.type === "platform" ? "platform" : tierOf(n.type, parent?.type ?? (n.depth === 0 ? null : "platform"));
    if (parent) parent.kids.push(n);
    else if (!root || n.depth < root.depth) root = n;
  }
  return root;
}

export function NetworkPage() {
  const t = useT();
  const nav = useNavigate();
  const { data: me } = useMe();
  const list = usePartners();
  const countries = useCountries();
  const names = useGeoNames();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("all");
  const [tier, setTier] = useState<string>("all");
  const [country, setCountry] = useState<string>("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<"cards" | "tree">(() => {
    try { return localStorage.getItem("partners.view") === "tree" ? "tree" : "cards"; } catch { return "cards"; }
  });
  const pickView = (x: "cards" | "tree") => { setView(x); try { localStorage.setItem("partners.view", x); } catch { /* private mode */ } };
  const canManage = !!me?.permissions.includes("tenants.manage");
  const root = useMemo(() => buildTree(list.data?.items ?? []), [list.data]);
  const countryName = (iso: string) => {
    const c = countries.data?.find((x) => x.iso2 === iso);
    return c ? names.country(c) : iso;
  };

  // Rows that match the filters, plus every account above them so the tree still reads.
  const visible = useMemo(() => {
    const keep = new Set<string>();
    const term = q.trim().toLowerCase();
    const walk = (n: Node, chain: Node[]): void => {
      const hit = (status === "all" || n.status === status || (status === "no_rate_card" && n.depth > 0 && !n.rate_card)) && (tier === "all" || n.tier === tier)
        && (!country || n.country_iso2 === country)
        && (!term || n.name.toLowerCase().includes(term) || (n.code ?? "").toLowerCase().includes(term));
      if (hit) { keep.add(n.id); chain.forEach((c) => keep.add(c.id)); }
      n.kids.forEach((k) => walk(k, [...chain, n]));
    };
    if (root) walk(root, []);
    return keep;
  }, [root, q, status, tier, country]);
  const filtering = !!(q.trim() || status !== "all" || tier !== "all" || country);
  const usedCountries = useMemo(() => [...new Set((list.data?.items ?? []).map((i) => i.country_iso2).filter(Boolean) as string[])], [list.data]);

  const k = list.data?.kpis;
  const tiles = k ? [
    { key: "partners", value: k.partners, tone: "text-brand" },
    { key: "sub_partners", value: k.sub_partners, tone: "text-sky-600" },
    { key: "resellers", value: k.resellers, tone: "text-violet-600" },
    { key: "onboarding", value: k.onboarding, tone: "text-amber-600", filter: "onboarding" },
    { key: "suspended", value: k.suspended, tone: "text-red-600", filter: "suspended" },
    { key: "no_rate_card", value: k.no_rate_card, tone: k.no_rate_card ? "text-red-600" : "text-slate-800", filter: "no_rate_card" },
    { key: "countries", value: k.countries, tone: "text-slate-800" },
    { key: "sims", value: k.sims, tone: "text-slate-800" },
  ] : [];

  const rows: { n: Node; guides: boolean[] }[] = [];
  const flatten = (n: Node, guides: boolean[]) => {
    if (!visible.has(n.id)) return;
    rows.push({ n, guides });
    if (closed.has(n.id) && !filtering) return;
    const kids = n.kids.filter((c) => visible.has(c.id));
    kids.forEach((c, i) => flatten(c, [...guides, i < kids.length - 1]));
  };
  if (root) flatten(root, []);
  const toggle = (id: string) => setClosed((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  return (
    <>
      <PageHeader title={t("partners.title")} subtitle={t("partners.subtitle")}
        actions={canManage ? <Button onClick={() => nav("/network/new")}><Plus className="size-4" />{t("partners.add")}</Button> : undefined} />
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.isPending && <Spinner />}
      {k && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
          {tiles.map((x) => (
            <button key={x.key} type="button" disabled={!x.filter} onClick={() => x.filter && setStatus(status === x.filter ? "all" : x.filter)}
              className={cx("rounded-2xl bg-white px-4 py-3 text-left shadow-card ring-1 ring-slate-200/70 transition",
                x.filter && "hover:ring-slate-300", x.filter && status === x.filter && "ring-2 ring-brand/40")}>
              <div className={cx("text-2xl font-semibold tabular-nums", x.tone)}>{x.value.toLocaleString()}</div>
              <div className="mt-0.5 text-xs font-medium text-slate-500">{t(`partners.kpi.${x.key}`)}</div>
            </button>
          ))}
        </div>
      )}

      {root && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label className="relative min-w-[14rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("partners.search")}
                className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            </label>
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
              {["all", "active", "onboarding", "suspended", "no_rate_card"].map((s) => (
                <button key={s} type="button" onClick={() => setStatus(s)}
                  className={cx("rounded-md px-3 py-1.5 text-xs font-medium", status === s ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                  {s === "all" ? t("partners.all") : t(`partners.status.${s}`)}
                </button>
              ))}
            </div>
            <select value={tier} onChange={(e) => setTier(e.target.value)} aria-label={t("partners.tierLabel")}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              <option value="all">{t("partners.allTiers")}</option>
              {["partner", "sub_partner", "reseller"].map((x) => <option key={x} value={x}>{t(`partners.tier.${x}`)}</option>)}
            </select>
            <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label={t("partners.countryLabel")}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              <option value="">{t("partners.allCountries")}</option>
              {usedCountries.sort().map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
            </select>
            <div className="inline-flex rounded-lg bg-white p-0.5 ring-1 ring-slate-200" role="radiogroup" aria-label={t("partners.view.label")}>
              {(["cards", "tree"] as const).map((x) => (
                <button key={x} type="button" role="radio" aria-checked={view === x} onClick={() => pickView(x)}
                  className={cx("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium", view === x ? "bg-slate-900 text-white" : "text-slate-500 hover:text-slate-800")}>
                  {x === "cards" ? <LayoutGrid className="size-3.5" /> : <ListTree className="size-3.5" />}{t(`partners.view.${x}`)}
                </button>
              ))}
            </div>
          </div>
          {view === "cards" ? (
            <BranchGrid root={root} visible={visible} filtering={filtering} countryName={countryName} />
          ) : (
        <Card>

          <div className="-mx-6 overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="py-2 pl-6 pr-3">{t("partners.col.account")}</th>
                  <th className="px-3 py-2">{t("partners.col.market")}</th>
                  <th className="px-3 py-2">{t("partners.col.status")}</th>
                  <th className="px-3 py-2">{t("partners.col.rateCard")}</th>
                  <th className="px-3 py-2 text-right">{t("partners.col.below")}</th>
                  <th className="px-3 py-2 text-right">{t("partners.col.users")}</th>
                  <th className="px-3 py-2 text-right">{t("partners.col.sims")}</th>
                  <th className="px-3 py-2 pr-6 text-right">{t("partners.col.modules")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ n, guides }) => {
                  const open = !closed.has(n.id) || filtering;
                  const kids = n.kids.filter((c) => visible.has(c.id)).length;
                  const dim = filtering && !(
                    (status === "all" || n.status === status || (status === "no_rate_card" && n.depth > 0 && !n.rate_card)) && (tier === "all" || n.tier === tier) && (!country || n.country_iso2 === country)
                    && (!q.trim() || n.name.toLowerCase().includes(q.trim().toLowerCase()) || (n.code ?? "").toLowerCase().includes(q.trim().toLowerCase())));
                  return (
                    <tr key={n.id} className={cx("group border-b border-slate-100 last:border-0 hover:bg-slate-50/70", n.depth === 0 && "bg-slate-50/40", dim && "opacity-50")}>
                      <td className="py-2 pl-6 pr-3">
                        <div className="flex items-center">
                          {guides.map((more, i) => (
                            <span key={i} className={cx("relative h-10 w-6 shrink-0", i === guides.length - 1 ? "" : more ? "border-l border-slate-200" : "")}
                              style={{ marginLeft: i === 0 ? 4 : 0 }}>
                              {i === guides.length - 1 && <span className={cx("absolute left-0 top-0 w-3.5 border-b border-l border-slate-200 rounded-bl-md", more ? "h-5" : "h-5")} />}
                              {i === guides.length - 1 && more && <span className="absolute bottom-0 left-0 top-5 border-l border-slate-200" />}
                            </span>
                          ))}
                          <button type="button" onClick={() => toggle(n.id)} disabled={!kids || filtering} aria-label={open ? t("partners.collapse") : t("partners.expand")}
                            className={cx("mr-1 grid size-5 place-items-center rounded text-slate-400 hover:bg-slate-200/60 hover:text-slate-700", !kids && "invisible")}>
                            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                          </button>
                          <Link to={`/network/${n.id}`} className="flex min-w-0 items-center gap-3">
                            <PartnerLogo name={n.name} url={n.logo_url} tier={n.tier} className="size-9" />
                            <span className="min-w-0">
                              <span className="flex items-center gap-2">
                                <span className="truncate font-medium text-slate-900 group-hover:text-brand">{n.name}</span>
                                {n.depth === 0 && <span className="rounded bg-slate-200/70 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-slate-600">{t("partners.you")}</span>}
                              </span>
                              <span className="block truncate text-xs text-slate-500">
                                {t(`partners.tier.${n.tier}`)}
                                {n.code && <> · <span className="font-mono">{n.code}</span></>}
                                {n.segment && <> · {t(`partners.segment.${n.segment}`)}</>}
                              </span>
                            </span>
                          </Link>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {n.country_iso2 ? (
                          <span className="flex items-center gap-2">
                            <Flag iso2={n.country_iso2} className="h-3.5 w-5 rounded-[2px]" />
                            <span className="text-slate-700">{countryName(n.country_iso2)}</span>
                            {n.currency && <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[11px] text-slate-600">{n.currency}</span>}
                          </span>
                        ) : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <PartnerStatus status={n.status} />
                          {n.onboarding_total > 0 && n.onboarding_done < n.onboarding_total && (
                            <Link to={`/network/${n.id}`} className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800" title={t("partners.setupProgress")}>
                              <span className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200">
                                <span className={cx("block h-full rounded-full", n.status === "onboarding" ? "bg-amber-500" : "bg-brand")} style={{ width: `${Math.round((n.onboarding_done / n.onboarding_total) * 100)}%` }} />
                              </span>
                              <span className="tabular-nums">{n.onboarding_done}/{n.onboarding_total}</span>
                            </Link>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {n.depth === 0 ? <span className="text-slate-300">—</span> : n.rate_card ? (
                          <Link to={`/network/${n.id}/rate-cards/${n.rate_card.id}`} className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 hover:ring-emerald-300">
                            <Coins className="size-3" />v{n.rate_card.version} · {n.rate_card.currency}
                          </Link>
                        ) : (
                          <Link to={`/network/${n.id}?tab=rates`} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 ring-1 ring-red-200 hover:ring-red-300">
                            <CircleAlert className="size-3" />{t("partners.noRateCard")}
                          </Link>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700">{n.children || <span className="text-slate-300">0</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700">{n.users || <span className="text-slate-300">0</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700">{n.sims ? n.sims.toLocaleString() : <span className="text-slate-300">0</span>}</td>
                      <td className="px-3 py-2 pr-6 text-right tabular-nums text-slate-700">{n.modules_on}</td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr><td colSpan={8} className="py-10 text-center text-sm text-slate-500">{t("partners.noMatch")}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <span className="flex items-center gap-1.5"><CircleDot className="size-3.5" />{t("partners.legendScope")}</span>
            <span className="flex items-center gap-1.5"><Users className="size-3.5" />{t("partners.legendAccess")}</span>
            <span className="flex items-center gap-1.5"><Globe2 className="size-3.5" />{t("partners.legendStock")}</span>
          </div>
        </Card>
          )}
        </>
      )}
    </>
  );
}


/** Every account below n, in tree order, with how deep it sits under n (1 = straight below). */
function branchOf(n: Node, depth = 1): { n: Node; level: number }[] {
  return n.kids.flatMap((k) => [{ n: k, level: depth }, ...branchOf(k, depth + 1)]);
}

function Progress({ n, wide }: { n: Node; wide?: boolean }) {
  const t = useT();
  if (!n.onboarding_total) return null;
  const pct = Math.round((n.onboarding_done / n.onboarding_total) * 100);
  if (pct === 100) {
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700"><CircleCheck className="size-3.5" />{t("partners.cards.onboarded")}</span>;
  }
  return (
    <span className="flex items-center gap-2 text-xs text-slate-500" title={t("partners.setupProgress")}>
      <span className={cx("h-1.5 overflow-hidden rounded-full bg-slate-200", wide ? "flex-1" : "w-12")}>
        <span className={cx("block h-full rounded-full", n.status === "onboarding" ? "bg-amber-500" : "bg-brand")} style={{ width: `${pct}%` }} />
      </span>
      <span className="tabular-nums">{wide ? t("partners.cards.progress", { done: n.onboarding_done, total: n.onboarding_total }) : `${pct}%`}</span>
    </span>
  );
}

/** Partners as cards: one card per account straight below you, with its whole branch inside. */
function BranchGrid({ root, visible, filtering, countryName }: { root: Node; visible: Set<string>; filtering: boolean; countryName: (iso: string) => string }) {
  const t = useT();
  const tops = root.kids.filter((k) => visible.has(k.id));
  if (!tops.length) {
    return <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{root.kids.length ? t("partners.noMatch") : t("partners.cards.empty")}</div>;
  }
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
      {tops.map((n) => <BranchCard key={n.id} n={n} visible={visible} filtering={filtering} countryName={countryName} />)}
    </div>
  );
}

const SHOWN = 4;

function BranchCard({ n, visible, filtering, countryName }: { n: Node; visible: Set<string>; filtering: boolean; countryName: (iso: string) => string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const branch = branchOf(n).filter((b) => !filtering || visible.has(b.n.id));
  const shown = all ? branch : branch.slice(0, SHOWN);
  const below = branchOf(n).length;
  const stats = [
    { icon: Boxes, label: t("partners.col.below"), value: below },
    { icon: Users, label: t("partners.col.users"), value: n.users },
    { icon: CardSim, label: t("partners.col.sims"), value: n.sims },
    { icon: Lock, label: t("partners.col.modules"), value: n.modules_on },
  ];
  const accent = n.status === "suspended" ? "before:bg-red-400" : n.status === "onboarding" ? "before:bg-amber-400" : "before:bg-emerald-400";
  return (
    <article className={cx("relative flex flex-col overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-slate-200/80 transition hover:ring-slate-300",
      "before:absolute before:inset-x-0 before:top-0 before:h-1", accent)}>
      <Link to={`/network/${n.id}`} className="group block px-5 pb-4 pt-5">
        <div className="flex items-start gap-3.5">
          <PartnerLogo name={n.name} url={n.logo_url} tier={n.tier} className="size-14 rounded-2xl text-base" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <h3 className="truncate text-base font-semibold text-slate-900 group-hover:text-brand">{n.name}</h3>
              <PartnerStatus status={n.status} />
            </div>
            <p className="truncate text-xs text-slate-500">
              {t(`partners.tier.${n.tier}`)}{n.code && <> · <span className="font-mono">{n.code}</span></>}{n.segment && <> · {t(`partners.segment.${n.segment}`)}</>}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
              {n.country_iso2 && (
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <Flag iso2={n.country_iso2} className="h-3 w-4 rounded-[2px]" />{countryName(n.country_iso2)}
                  {n.currency && <span className="rounded bg-slate-100 px-1 py-px font-mono text-[10px] text-slate-600">{n.currency}</span>}
                </span>
              )}
              {n.rate_card
                ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200"><Coins className="size-3" />{t("partners.cards.rateCard", { version: n.rate_card.version, currency: n.rate_card.currency })}</span>
                : <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700 ring-1 ring-red-200"><CircleAlert className="size-3" />{t("partners.cards.noRateCard")}</span>}
            </div>
          </div>
        </div>
        <div className="mt-4"><Progress n={n} wide /></div>
        <dl className="mt-4 grid grid-cols-4 gap-2">
          {stats.map((x) => (
            <div key={x.label} className="rounded-xl bg-slate-50 px-2 py-2 text-center">
              <dd className={cx("text-lg font-semibold tabular-nums", x.value ? "text-slate-900" : "text-slate-300")}>{x.value.toLocaleString()}</dd>
              <dt className="flex items-center justify-center gap-1 truncate text-[11px] text-slate-500"><x.icon className="size-3 shrink-0" />{x.label}</dt>
            </div>
          ))}
        </dl>
      </Link>
      {n.tier !== "reseller" && (
        <div className="border-t border-slate-100 px-5 py-3">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-semibold uppercase tracking-wide text-slate-500">{t("partners.cards.branch")}</span>
            <span className="text-slate-400">{below ? t("partners.cards.accounts", { count: below }) : ""}</span>
          </div>
          {branch.length === 0 ? (
            <p className="py-1 text-xs text-slate-400">{t("partners.cards.noBranch")}</p>
          ) : (
            <ul className="-mx-2">
              {shown.map(({ n: c, level }) => (
                <li key={c.id}>
                  <Link to={`/network/${c.id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-slate-50" style={{ paddingLeft: `${0.5 + (level - 1) * 1.25}rem` }}>
                    {level > 1 && <span className="-ml-2 h-3 w-2 shrink-0 rounded-bl border-b border-l border-slate-300" />}
                    <PartnerLogo name={c.name} url={c.logo_url} tier={c.tier} className="size-7 rounded-md text-[0.6rem]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-800">{c.name}</span>
                      <span className="block truncate text-[11px] text-slate-500">{t(`partners.tier.${c.tier}`)}{c.code && <> · <span className="font-mono">{c.code}</span></>}</span>
                    </span>
                    <Progress n={c} />
                    <span className={cx("size-2 shrink-0 rounded-full", c.status === "active" ? "bg-emerald-500" : c.status === "onboarding" ? "bg-amber-500" : "bg-red-500")} title={t(`partners.status.${c.status}`)} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {branch.length > SHOWN && (
            <button type="button" onClick={() => setAll(!all)} className="mt-1 text-xs font-medium text-brand hover:underline">
              {all ? t("partners.cards.less") : t("partners.cards.more", { count: branch.length - SHOWN })}
            </button>
          )}
        </div>
      )}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-5 py-2.5">
        <Link to={`/network/${n.id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">{t("partners.cards.open")}<ArrowRight className="size-4" /></Link>
        {n.status === "onboarding" && (
          <Link to={`/network/${n.id}/setup`} className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 hover:underline"><Rocket className="size-3.5" />{t("partners.cards.continue")}</Link>
        )}
      </div>
    </article>
  );
}
