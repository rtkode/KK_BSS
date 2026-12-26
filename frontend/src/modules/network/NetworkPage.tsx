import { PartnerWallet } from "@/modules/wallets/WalletBand";
import { CountText, CountUp } from "@/app/CountUp";
import { ArrowRight, Ban, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, Coins, Globe2, Handshake, LayoutGrid, ListTree, Lock, Network, Plus, Search, Store, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { HUB_PREFIXES, useNav } from "@/app/nav";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { useFmt } from "@/modules/dashboard/widgets";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { StatePill, stateCard, type CardState } from "@/app/CardState";
import { PartnerLogo, PartnerStatus, tierOf, usePartners, type PartnerRow } from "./partners";
import { StageChip, StageTrack, needed, nextStage, openStages, stageHref } from "./Stages";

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
  // Onboarding stage filter: partners whose next required step is this one.
  const [stage, setStage] = useState<string>("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<"cards" | "tree">(() => {
    try { return localStorage.getItem("partners.view") === "tree" ? "tree" : "cards"; } catch { return "cards"; }
  });
  const pickView = (x: "cards" | "tree") => { setView(x); try { localStorage.setItem("partners.view", x); } catch { /* private mode */ } };
  const canManage = !!me?.permissions.includes("tenants.manage");
  // Resellers have their own page (/resellers); this one is partners and sub-partners.
  const root = useMemo(() => buildTree((list.data?.items ?? []).filter((i) => i.type !== "reseller")), [list.data]);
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
        && (!stage || (n.depth > 0 && nextStage(n.stages ?? [])?.key === stage))
        && (!term || n.name.toLowerCase().includes(term) || (n.code ?? "").toLowerCase().includes(term));
      if (hit) { keep.add(n.id); chain.forEach((c) => keep.add(c.id)); }
      n.kids.forEach((k) => walk(k, [...chain, n]));
    };
    if (root) walk(root, []);
    return keep;
  }, [root, q, status, tier, country, stage]);
  const filtering = !!(q.trim() || status !== "all" || tier !== "all" || country || stage);
  const usedCountries = useMemo(() => [...new Set((list.data?.items ?? []).map((i) => i.country_iso2).filter(Boolean) as string[])], [list.data]);

  const k = list.data?.kpis;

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
      <PageHeader refresh title={t("partners.title")} subtitle={t("partners.subtitle")}
        actions={canManage ? <Button onClick={() => nav("/network/new")}><Plus className="size-4" />{t("partners.add")}</Button> : undefined} />
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.isPending && <Spinner />}
      {k && root && (
        <NetworkHero root={root} kpis={k} status={status} setStatus={setStatus} stage={stage} setStage={setStage} />
      )}

      <AcrossPartners root={root} />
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
              {["partner", "sub_partner"].map((x) => <option key={x} value={x}>{t(`partners.tier.${x}`)}</option>)}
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
                                {(n.business_types ?? []).length > 0 && <> · {(n.business_types ?? []).map((x) => t(`partners.segment.${x}`)).join(" + ")}</>}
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
                          {(n.stages ?? []).length > 0 && nextStage(n.stages ?? []) && (
                            <StageTrack className="w-44" partnerId={n.id} stages={n.stages ?? []} />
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

function Progress({ n }: { n: Node }) {
  const t = useT();
  if (!n.onboarding_total) return null;
  const pct = Math.round((n.onboarding_done / n.onboarding_total) * 100);
  if (pct === 100) return <CircleCheck className="size-3.5 shrink-0 text-emerald-500" aria-label={t("partners.cards.onboarded")} />;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-slate-400" title={t("partners.cards.progress", { done: n.onboarding_done, total: n.onboarding_total })}>
      <span className="h-1 w-8 overflow-hidden rounded-full bg-slate-200">
        <span className={cx("block h-full rounded-full", n.status === "onboarding" ? "bg-amber-500" : "bg-brand")} style={{ width: `${pct}%` }} />
      </span>
      {pct}%
    </span>
  );
}

const DOT: Record<string, string> = { active: "bg-emerald-500", onboarding: "bg-amber-500", suspended: "bg-red-500" };

/** Partners as cards: one compact card per account straight below you, its branch inside. */
function BranchGrid({ root, visible, filtering, countryName }: { root: Node; visible: Set<string>; filtering: boolean; countryName: (iso: string) => string }) {
  const t = useT();
  const tops = root.kids.filter((k) => visible.has(k.id));
  if (!tops.length) {
    return <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{root.kids.length ? t("partners.noMatch") : t("partners.cards.empty")}</div>;
  }
  // Partners that still need something come first, so the calls to make are on top.
  const pending = tops.filter((n) => n.status !== "suspended" && nextStage(n.stages ?? []));
  const rest = tops.filter((n) => !pending.includes(n));
  const grid = (list: Node[]) => (
    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      {list.map((n) => <BranchCard key={n.id} n={n} visible={visible} filtering={filtering} countryName={countryName} />)}
    </div>
  );
  return (
    <div className="space-y-6">
      {pending.length > 0 && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">
            <span className="size-2 rounded-full bg-amber-500" />{t("partners.groups.pending", { count: pending.length })}
          </h2>
          {grid(pending)}
        </section>
      )}
      {rest.length > 0 && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">
            <span className="size-2 rounded-full bg-emerald-500" />{t("partners.groups.running", { count: rest.length })}
          </h2>
          {grid(rest)}
        </section>
      )}
    </div>
  );
}

function BranchCard({ n, visible, filtering, countryName }: { n: Node; visible: Set<string>; filtering: boolean; countryName: (iso: string) => string }) {
  const t = useT();
  const nav = useNavigate();
  const everyone = branchOf(n);
  const branch = everyone.filter((b) => !filtering || visible.has(b.n.id));
  const [open, setOpen] = useState(filtering && branch.length > 0);
  // Running = live, still onboarding = half way, suspended / switched off = off.
  const st: CardState = n.status === "suspended" ? "off" : n.status !== "active" || nextStage(n.stages ?? []) ? "part" : "live";
  return (
    <article data-state={st} className={cx("group/card rounded-xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-[0_6px_24px_-12px_rgba(15,23,42,0.25)] hover:ring-slate-300", stateCard(st))}>
      <div role="link" tabIndex={0} onClick={() => nav(`/network/${n.id}`)} onKeyDown={(e) => e.key === "Enter" && nav(`/network/${n.id}`)}
        className="cursor-pointer rounded-t-xl px-4 pb-1 pt-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">
        <div className="flex items-center gap-3">
          <div className="relative">
            <PartnerLogo name={n.name} url={n.logo_url} tier={n.tier} className="sc-dim size-10 rounded-xl text-xs" />
            <span className={cx("absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-white", DOT[n.status])} title={t(`partners.status.${n.status}`)} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[0.95rem] font-semibold leading-tight text-slate-900 group-hover/card:text-brand">{n.name}</h3>
            <p className="mt-0.5 truncate text-xs text-slate-500">
              <span className="font-mono text-[11px] text-slate-600">{n.code}</span>
              {(n.business_types ?? []).length > 0 && <> · {(n.business_types ?? []).map((x) => t(`partners.segment.${x}`)).join(" + ")}</>}
              {n.status !== "active" && <> · <span className={n.status === "onboarding" ? "text-amber-700" : "text-red-700"}>{t(`partners.status.${n.status}`)}</span></>}
            </p>
          </div>
          {st === "off" && <StatePill state="off">{t(`partners.status.${n.status}`)}</StatePill>}
          <ArrowRight className="size-4 shrink-0 -translate-x-1 text-slate-300 opacity-0 transition group-hover/card:translate-x-0 group-hover/card:opacity-100" />
        </div>

      </div>
      <PartnerWallet tenantId={n.id} className="mx-4 my-2" />
      <SmartBody n={n} countryName={countryName} />

      {n.tier !== "reseller" && (
        <div className="border-t border-slate-100">
          <div className="flex items-center pr-4">
          <button type="button" disabled={!branch.length} onClick={() => setOpen(!open)} aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-4 py-2 text-left disabled:cursor-default">
            {branch.length ? (
              <span className="flex -space-x-1.5">
                {branch.slice(0, 5).map(({ n: c }) => (
                  <PartnerLogo key={c.id} name={c.name} url={c.logo_url} tier={c.tier} className="size-6 rounded-full text-[0.55rem] ring-2 ring-white" />
                ))}
                {branch.length > 5 && <span className="grid size-6 place-items-center rounded-full bg-slate-100 text-[0.6rem] font-semibold text-slate-600 ring-2 ring-white">+{branch.length - 5}</span>}
              </span>
            ) : null}
            <span className="flex-1 text-xs text-slate-500">
              {everyone.length ? t("partners.cards.accounts", { count: everyone.length }) : t("partners.cards.noBranch")}
            </span>
            {branch.length > 0 && <ChevronDown className={cx("size-4 text-slate-400 transition", open && "rotate-180")} />}
          </button>
            {(n.figures?.resellers ?? 0) > 0 && (
              <Link to={`/network/${n.id}?tab=resellers`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 ring-1 ring-violet-200 hover:ring-violet-300">
                <Handshake className="size-3" />{t("partners.smart.resellers", { count: n.figures?.resellers ?? 0 })}
              </Link>
            )}
          </div>
          {open && branch.length > 0 && (
            <ul className="space-y-0.5 px-2 pb-2">
              {branch.map(({ n: c, level }) => (
                <li key={c.id}>
                  <Link to={`/network/${c.id}`} className="flex items-center gap-2 rounded-lg py-1 pr-2 hover:bg-slate-50" style={{ paddingLeft: `${0.5 + (level - 1) * 1.1}rem` }}>
                    <span className={cx("size-1.5 shrink-0 rounded-full", DOT[c.status])} title={t(`partners.status.${c.status}`)} />
                    <PartnerLogo name={c.name} url={c.logo_url} tier={c.tier} className="size-5 rounded text-[0.5rem]" />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-slate-700">{c.name}</span>
                    <span className="hidden shrink-0 text-[11px] text-slate-400 sm:inline">{t(`partners.tier.${c.tier}`)}</span>
                    <Progress n={c} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * The smart part of a partner card. While anything required (or needed for its shop) is left:
 * how far it got, the path with every step a click away, and the one button to the next step.
 * Once set up: its key figures in big numbers (sales this month first), the rest behind
 * "Show details".
 */
function SmartBody({ n, countryName }: { n: Node; countryName: (iso: string) => string }) {
  const t = useT();
  const fmt = useFmt();
  const lang = getLanguage();
  const [more, setMore] = useState(false);
  const stages = n.stages ?? [];
  const f = n.figures;
  const at = nextStage(stages);
  const open = openStages(stages);
  const need = needed(stages);
  const done = need.filter((s) => s.ok).length;
  const money = (v: number, cur?: string | null) => {
    try {
      return new Intl.NumberFormat(lang, cur ? { style: "currency", currency: cur, notation: v >= 100000 ? "compact" : "standard", maximumFractionDigits: v >= 1000 ? 0 : 2 } : {}).format(v);
    } catch { return fmt.num(v); }
  };
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  const details = (
    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <span className="flex min-w-0 items-center gap-1.5">
        {n.country_iso2 ? <><Flag iso2={n.country_iso2} className="h-3 w-4 shrink-0 rounded-[2px]" /><span className="truncate">{countryName(n.country_iso2)}</span>{n.currency && <span className="font-mono text-[10px] text-slate-400">{n.currency}</span>}</> : <span className="text-slate-300">—</span>}
      </span>
      <span className="justify-self-end">
        {n.rate_card
          ? <span className="inline-flex items-center gap-1 text-emerald-700"><Coins className="size-3" />{t("partners.cards.rateCard", { version: n.rate_card.version })}</span>
          : <span className="inline-flex items-center gap-1 font-medium text-red-600"><CircleAlert className="size-3" />{t("partners.cards.noRateCard")}</span>}
      </span>
      <span className="inline-flex items-center gap-1"><Users className="size-3.5 text-slate-400" />{t("partners.smart.users", { count: n.users })}</span>
      <span className="inline-flex items-center gap-1 justify-self-end"><Lock className="size-3.5 text-slate-400" />{t("partners.smart.modules", { count: n.modules_on })}</span>
      {f && <span className="inline-flex items-center gap-1"><Handshake className="size-3.5 text-slate-400" />{t("partners.smart.resellers", { count: f.resellers })}</span>}
      {f && <span className="inline-flex items-center gap-1 justify-self-end"><Network className="size-3.5 text-slate-400" />{t("partners.smart.subPartners", { count: f.sub_partners })}</span>}
    </div>
  );

  if (!stages.length) return <div className="px-4 pb-3">{details}</div>;

  if (n.status === "suspended") {
    return (
      <div className="px-4 pb-3" onClick={stop}>
        <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800 ring-1 ring-red-200"><Ban className="size-4" />{t("partners.smart.suspended")}</p>
        {details}
      </div>
    );
  }

  if (at) {
    // Not set up yet: progress, the path, what's left (each a click away), and the next step.
    return (
      <div className="px-4 pb-3" onClick={stop}>
        <div className="mt-2 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("partners.smart.reached")}</p>
            <p className="font-display text-[1.65rem] font-semibold leading-none tracking-tight text-slate-900">
              {done}<span className="text-base font-medium text-slate-400">/{need.length}</span>
              <span className="ml-2 align-middle text-sm font-semibold text-amber-700">{t(`partners.stages.${at.key}.title`)}</span>
            </p>
          </div>
          <Link to={stageHref(n.id, at)} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700">
            {t("partners.smart.goNext")}<ArrowRight className="size-3.5" />
          </Link>
        </div>
        <StageTrack className="mt-3" partnerId={n.id} stages={stages} labels />
        {open.length > 1 && (
          <div className="mt-3">
            <p className="mb-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("partners.smart.left", { count: open.length })}</p>
            <div className="flex flex-wrap gap-1.5">{open.map((s) => <StageChip key={s.key} partnerId={n.id} s={s} />)}</div>
          </div>
        )}
        <MoreToggle more={more} setMore={setMore} />
        {more && details}
      </div>
    );
  }

  // Set up: its business in big figures.
  const extras = open; // optional steps still open (tokens, the shop once unlocked)
  return (
    <div className="px-4 pb-3" onClick={stop}>
      <div className="mt-2 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">
            {t("partners.smart.salesMonth")}{f?.sales_mode === "test" && f.orders_month > 0 && <span className="ml-1.5 rounded bg-amber-100 px-1 py-px text-[9px] text-amber-800">{t("partners.smart.test")}</span>}
          </p>
          <p className="font-display truncate text-[2rem] font-semibold leading-none tracking-tight tabular-nums text-slate-900">
            {f && f.orders_month > 0 ? money(Number(f.sales_month), f.sales_currency) : <span className="text-slate-300">0</span>}
          </p>
          <p className="mt-1 text-xs text-slate-500">{t("partners.smart.orders", { count: f?.orders_month ?? 0 })}</p>
        </div>
        <span className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1",
          f?.shop_open ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-50 text-slate-500 ring-slate-200")}>
          <Store className="size-3.5" />{f?.shop_open ? t("partners.smart.shopOpen") : t("partners.smart.shopClosed")}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {[
          { k: "customers", v: f?.customers ?? 0, to: `/network/${n.id}?tab=customers` },
          { k: "sims", v: n.sims, to: `/network/${n.id}?tab=stock` },
          { k: "catalogues", v: f?.catalogues ?? 0, to: `/network/${n.id}?tab=catalogues` },
        ].map((x) => (
          <Link key={x.k} to={x.to} className="rounded-lg bg-slate-50 px-2.5 py-2 transition hover:bg-slate-100">
            <span className="block font-display text-xl font-semibold leading-none tabular-nums text-slate-900">{fmt.compact(x.v)}</span>
            <span className="mt-1 block truncate text-[0.7rem] text-slate-500">{t(`partners.smart.fig.${x.k}`)}</span>
          </Link>
        ))}
      </div>
      {extras.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("partners.smart.optional")}</span>
          {extras.map((s) => <StageChip key={s.key} partnerId={n.id} s={s} />)}
        </div>
      )}
      <MoreToggle more={more} setMore={setMore} />
      {more && <>{details}<StageTrack className="mt-3" partnerId={n.id} stages={stages} labels /></>}
    </div>
  );
}

function MoreToggle({ more, setMore }: { more: boolean; setMore: (v: boolean) => void }) {
  const t = useT();
  return (
    <button type="button" onClick={() => setMore(!more)} aria-expanded={more}
      className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900">
      {more ? t("partners.smart.hideDetails") : t("partners.smart.showDetails")}
      <ChevronDown className={cx("size-3 transition", more && "rotate-180")} />
    </button>
  );
}

const PIPELINE = ["details", "supplier", "rate_card", "activated", "catalogue", "payments"] as const;

/**
 * The page's head in the app's key-info style: live partners in the biggest figure, the month's
 * business beside it, and the onboarding pipeline (how many partners wait at each step; a click
 * shows them).
 */
function NetworkHero({ root, kpis, status, setStatus, stage, setStage }: {
  root: Node; kpis: NonNullable<ReturnType<typeof usePartners>["data"]>["kpis"];
  status: string; setStatus: (s: string) => void; stage: string; setStage: (s: string) => void;
}) {
  const t = useT();
  const fmt = useFmt();
  const lang = getLanguage();
  const all: Node[] = [];
  const walk = (n: Node) => n.kids.forEach((c) => { all.push(c); walk(c); });
  walk(root);
  const live = all.filter((n) => n.status === "active").length;
  const ready = all.filter((n) => n.status === "active" && !nextStage(n.stages ?? [])).length;
  // Sales: the currency most of the money came in (live figures where a partner has any).
  const byCur = new Map<string, { total: number; orders: number; test: boolean }>();
  for (const n of all) {
    const f = n.figures;
    if (!f?.orders_month || !f.sales_currency) continue;
    const x = byCur.get(f.sales_currency) ?? { total: 0, orders: 0, test: false };
    x.total += Number(f.sales_month); x.orders += f.orders_month; x.test ||= f.sales_mode === "test";
    byCur.set(f.sales_currency, x);
  }
  const top = [...byCur.entries()].sort((a, b) => b[1].total - a[1].total)[0];
  const money = (v: number, cur: string) => {
    try { return new Intl.NumberFormat(lang, { style: "currency", currency: cur, notation: v >= 100000 ? "compact" : "standard", maximumFractionDigits: 0 }).format(v); } catch { return fmt.num(v); }
  };
  const customers = all.reduce((a, n) => a + (n.figures?.customers ?? 0), 0);
  const shops = all.filter((n) => n.figures?.shop_open).length;
  const waiting = new Map<string, number>();
  for (const n of all) {
    if (n.status === "suspended") continue;
    const at = nextStage(n.stages ?? []);
    if (at) waiting.set(at.key, (waiting.get(at.key) ?? 0) + 1);
  }
  const pendingTotal = [...waiting.values()].reduce((a, b) => a + b, 0);
  const chip = (on: boolean) => cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 ring-1 transition", on && "ring-2");
  const figs = [
    { key: "sales", value: top ? money(top[1].total, top[0]) : "0", sub: t("partners.hero.orders", { count: top?.[1].orders ?? 0 }), test: !!top?.[1].test },
    { key: "customers", value: fmt.compact(customers), sub: t("partners.hero.shops", { count: shops }) },
    { key: "sims", value: fmt.compact(kpis.sims), sub: t("partners.hero.countries", { count: kpis.countries }) },
    { key: "network", value: fmt.num(kpis.partners + kpis.sub_partners), sub: t("partners.hero.split", { partners: kpis.partners, sub: kpis.sub_partners }) },
  ];
  return (
    <section className="shadow-card relative mb-5 overflow-hidden rounded-3xl border border-slate-200/80 bg-white" data-tour="partners-hero">
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-brand/10 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 left-1/3 h-64 w-64 rounded-full bg-emerald-400/10 blur-3xl" />
      <div className="relative grid gap-6 p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.1fr)] lg:p-8">
        <button type="button" onClick={() => setStatus(status === "active" ? "all" : "active")} className="text-left">
          <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t("partners.hero.live")}</p>
          <p className="font-display mt-1 text-[5rem] leading-none tabular-nums text-brand xl:text-[6.5rem]"><CountUp value={live} format={fmt.num} /></p>
          <p className="mt-3 text-sm text-slate-500">{t("partners.hero.ofTotal", { total: all.length, ready })}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs font-medium" onClick={(e) => e.stopPropagation()}>
            {kpis.onboarding > 0 && <span role="button" tabIndex={0} onClick={() => setStatus(status === "onboarding" ? "all" : "onboarding")} className={cx(chip(status === "onboarding"), "cursor-pointer bg-amber-50 text-amber-700 ring-amber-200")}><CircleDot className="size-3" />{t("partners.hero.settingUp", { count: kpis.onboarding })}</span>}
            {kpis.no_rate_card > 0 && <span role="button" tabIndex={0} onClick={() => setStatus(status === "no_rate_card" ? "all" : "no_rate_card")} className={cx(chip(status === "no_rate_card"), "cursor-pointer bg-rose-50 text-rose-700 ring-rose-200")}><CircleAlert className="size-3" />{t("partners.hero.noRateCard", { count: kpis.no_rate_card })}</span>}
            {kpis.suspended > 0 && <span role="button" tabIndex={0} onClick={() => setStatus(status === "suspended" ? "all" : "suspended")} className={cx(chip(status === "suspended"), "cursor-pointer bg-red-50 text-red-700 ring-red-200")}><Ban className="size-3" />{t("partners.hero.suspended", { count: kpis.suspended })}</span>}
            {kpis.resellers > 0 && <Link to="/resellers" className={cx(chip(false), "bg-violet-50 text-violet-700 ring-violet-200 hover:ring-violet-300")}><Handshake className="size-3" />{t("partners.smart.resellers", { count: kpis.resellers })}<ArrowRight className="size-3" /></Link>}
          </div>
        </button>
        <div className="grid grid-cols-2 gap-px self-center overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-100 sm:grid-cols-4">
          {figs.map((f) => (
            <div key={f.key} className="bg-white px-4 py-5">
              <p className="flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">
                {t(`partners.hero.fig.${f.key}`)}{f.test && <span className="rounded bg-amber-100 px-1 py-px text-[9px] text-amber-800">{t("partners.smart.test")}</span>}
              </p>
              <p className="font-display mt-1 truncate text-[2.1rem] leading-none tabular-nums text-slate-900 xl:text-[2.4rem]" title={f.value}><CountText text={f.value} /></p>
              <p className="mt-1.5 truncate text-xs text-slate-500">{f.sub}</p>
            </div>
          ))}
        </div>
      </div>
      {all.length > 0 && (
        <div className="relative border-t border-slate-100 bg-slate-50/60 px-6 py-4 lg:px-8">
          <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t("partners.hero.pipeline")}</h2>
            <span className="text-xs text-slate-500">
              {pendingTotal ? t("partners.hero.waiting", { count: pendingTotal }) : t("partners.hero.allReady")}
              {stage && <button type="button" onClick={() => setStage("")} className="ml-2 font-medium text-brand hover:underline">{t("partners.hero.clear")}</button>}
            </span>
          </div>
          <ol className="grid grid-cols-3 gap-2 sm:grid-cols-7">
            {PIPELINE.map((key, i) => {
              const n = waiting.get(key) ?? 0;
              const on = stage === key;
              return (
                <li key={key}>
                  <button type="button" disabled={!n} onClick={() => setStage(on ? "" : key)}
                    className={cx("group relative w-full rounded-xl px-3 py-2.5 text-left ring-1 transition",
                      on ? "bg-amber-50 ring-2 ring-amber-400" : n ? "bg-white ring-slate-200 hover:ring-amber-300" : "bg-white/60 ring-slate-100")}>
                    <span className="flex items-center gap-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.1em] text-slate-400">
                      <span className={cx("grid size-4 place-items-center rounded-full text-[0.55rem] text-white", key === "payments" ? "bg-sky-500" : "bg-amber-500", !n && "bg-slate-300")}>{i + 1}</span>
                      <span className="truncate">{t(`partners.stages.${key}.short`)}</span>
                    </span>
                    <span className={cx("font-display mt-1 block text-[1.9rem] leading-none tabular-nums", n ? "text-slate-900" : "text-slate-300")}><CountUp value={n} /></span>
                  </button>
                </li>
              );
            })}
            <li>
              <button type="button" disabled={!ready} onClick={() => { setStage(""); setStatus(status === "active" ? "all" : "active"); }}
                className={cx("w-full rounded-xl px-3 py-2.5 text-left ring-1 transition", ready ? "bg-emerald-50 ring-emerald-200 hover:ring-emerald-300" : "bg-white/60 ring-slate-100")}>
                <span className="flex items-center gap-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.1em] text-emerald-700"><CircleCheck className="size-4" />{t("partners.hero.ready")}</span>
                <span className={cx("font-display mt-1 block text-[1.9rem] leading-none tabular-nums", ready ? "text-emerald-700" : "text-slate-300")}><CountUp value={ready} /></span>
              </button>
            </li>
          </ol>
        </div>
      )}
    </section>
  );
}

/** The lists that cover every partner at once (all catalogues, all plans, every shop...), which
 * left the sidebar for the partner hub, plus your own account's hub when you are a partner. */
function AcrossPartners({ root }: { root: Node | null }) {
  const t = useT();
  const nav = useNav();
  const links = nav.pages.map((p) => p.item).filter((i) => HUB_PREFIXES.some((x) => i.to === x || i.to.startsWith(`${x}/`)));
  const own = root && root.type !== "platform" ? root : null;
  if (!links.length && !own) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-1 gap-y-1.5 rounded-2xl border border-slate-200/80 bg-white/70 px-3 py-2">
      <span className="mr-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("partners.across.title")}</span>
      {links.map((i) => (
        <Link key={i.to} to={i.to} title={i.hint || undefined}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.84rem] font-medium text-slate-600 hover:bg-slate-900/[0.05] hover:text-slate-900">
          <i.icon className="size-3.5 text-slate-400" />{i.label}
        </Link>
      ))}
      {own && (
        <Link to={`/network/${own.id}`} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.84rem] font-semibold text-brand hover:bg-brand/5">
          {t("partners.across.own")}<ArrowRight className="size-3.5" />
        </Link>
      )}
    </div>
  );
}
