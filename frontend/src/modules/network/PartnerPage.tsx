import { PartnerWallet } from "@/modules/wallets/WalletBand";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, Ban, Coins, Handshake, Lock, Pencil, Plus, Rocket, RotateCcw, Trash2 } from "lucide-react";
import { useCan } from "@/app/access";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { BackButton, type BackFallback } from "@/app/BackButton";
import { RefreshButton } from "@/app/RefreshButton";
import { useFocusLayout } from "@/app/focusLayout";
import { useFit } from "@/app/useFit";
import { ViewAsButton, canViewAs } from "@/modules/viewAs/ViewAs";
import { keys, useMe } from "@/app/queries";
import { CopyLine } from "@/modules/branding/BrandingPage";
import { ApiKeysPanel } from "@/modules/api/ApiKeysPanel";
import { UsersPanel } from "@/modules/iam/UsersPanel";
import { getLanguage, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Button, Card, Modal, Spinner, cx, fmtDate } from "@/ui";
import { BusinessTypeChips, NoStorefrontTag } from "./BusinessTypes";
import { MarketsLine } from "./MarketsPicker";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { offeredServices, useServiceName } from "@/modules/inventory/inventory";
import { AccessEditor, SupplierPicker, accessDirty, accessOf, resellerIdsOf, type AccessValue, type ResellerIds } from "./PartnerWizard";
import { PartnerLogo, PartnerStatus, partnerKeys, tierOf, usePartner, type Partner } from "./partners";
import { OnboardingStrip } from "./OnboardingPanel";
import { useSupplierSave } from "./supplierRemoval";
import { AccountUsagePanel } from "@/modules/usage/usage";
import { PartnerInvoices } from "./PartnerInvoices";
import { PartnerRatesPanel } from "./PartnerRatesPanel";
import { PartnerHub } from "./PartnerHub";
import { PartnerAreaNav, partnerParent, usePartnerTabs, type Tab } from "./PartnerBar";
import { ResellerStock } from "./ResellerStock";
import { HeldSims } from "./HeldSims";
import { EditReseller, commissionText, useResellers } from "./ResellersPage";
import { SignInPanel } from "./SignInPanel";
import { AccountCustomers } from "@/modules/customers/CustomersPage";
import { AccountCatalogues } from "@/modules/catalogues/CataloguesPage";
import { AccountPromotions } from "@/modules/promotions/PromotionsPage";
import { ShopPanels } from "@/modules/storefronts/StorefrontEditor";
import { MvnoPlansPanel } from "@/modules/mvno/PlansPage";
import { MvnoRateCardPanel } from "@/modules/mvno/RateCardsPage";
import { MvnoSubscribersPanel } from "@/modules/mvno/SubscribersPage";
import { PaymentSettings } from "@/modules/payments/PaymentsPage";
import { WalletPanel } from "@/modules/wallets/WalletsPage";
import { TokenPanel } from "@/modules/tokens/TokensPage";
import { LayoutThumb } from "@/app/simple/LayoutThumb";
import { LAYOUTS, type Layout } from "@/app/simple/simple";

export function PartnerPage() {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { tenantId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const q = usePartner(tenantId);
  const partnerTabs = usePartnerTabs(q.data, params.get("tab"));
  const me = useMe().data;
  const p = q.data;
  const onSaved = (x: Partner) => { qc.setQueryData(partnerKeys.one(x.id), x); void qc.invalidateQueries({ queryKey: partnerKeys.list }); void qc.invalidateQueries({ queryKey: keys.tenants }); };
  const setStatus = useMutation({
    mutationFn: (status: "active" | "suspended") => call(api.PATCH("/api/v1/tenants/{tenant_id}", { params: { path: { tenant_id: tenantId } }, body: { status } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: partnerKeys.all }); },
  });
  const discard = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/partners/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: partnerKeys.all }); nav("/network"); },
  });
  const [confirm, setConfirm] = useState<null | "suspend" | "discard">(null);
  const box = useFit("(min-width: 1024px)", 430);
  // On a small laptop the home page folds the main menu to icons, so four columns still read well.
  const narrow = useNarrow();
  useFocusLayout(narrow && (params.get("tab") ?? "overview") === "overview");
  const [editReseller, setEditReseller] = useState(false);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  if (!p) return null;
  const parentType = p.path.length > 1 ? undefined : null;
  const tier = p.type === "platform" ? "platform" : tierOf(p.type, p.parent_name && parentType === undefined ? guessParentType(p) : null);
  const tabs = partnerTabs;
  const tab: Tab = (tabs as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";
  const home = tab === "overview";
  const isReseller = p.type === "reseller";

  return (
    <div ref={box.ref} style={home ? box.style : undefined} className={cx(home && "flex min-h-0 flex-col gap-3")}>
      <PartnerHead p={p} tier={tier} className={home ? undefined : "mb-4"}
        back={home ? { ...partnerParent(p, me?.tenant_id), fixed: true } : { to: `/network/${p.id}`, label: p.name, fixed: true }}
        actions={p.rights.manage || canViewAs(me, p.id, p.type) ? (
          <>
            <ViewAsButton tenantId={p.id} tenantName={p.name} tenantType={p.type} />
            {!p.rights.manage ? null : p.status === "onboarding" ? (
              <>
                <Button variant="danger" onClick={() => setConfirm("discard")}><Trash2 className="size-4" />{t("partners.page.discard")}</Button>
                {/* On the home page the onboarding line has this button. */}
                {!home && <Button onClick={() => nav(`/network/${p.id}/setup`)}><Rocket className="size-4" />{t("partners.page.continue")}</Button>}
              </>
            ) : (
              <>
                <Button variant="secondary" data-testid="edit-account" onClick={() => isReseller ? setEditReseller(true) : nav(`/network/${p.id}/setup?step=basics`)}><Pencil className="size-4" />{t("partners.page.edit")}</Button>
                {p.status === "active"
                  ? <Button variant="danger" onClick={() => setConfirm("suspend")}><Ban className="size-4" />{t("partners.page.suspend")}</Button>
                  : <Button busy={setStatus.isPending} onClick={() => setStatus.mutate("active")}><RotateCcw className="size-4" />{t("partners.page.reactivate")}</Button>}
              </>
            )}
          </>
        ) : undefined} />
      {editReseller && <ResellerEdit id={p.id} onClose={() => setEditReseller(false)} />}

      {/* On the home page the onboarding line and the Rate cards row say these two. */}
      {p.status === "onboarding" && !home && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <Lock className="mt-0.5 size-4 shrink-0" /><span className="flex-1">{t("partners.wizard.lockedNote")}</span>
        </div>
      )}
      {p.status === "suspended" && <div className={home ? "shrink-0" : "mb-5"}><Alert>{t("network.suspendedNote")}</Alert></div>}
      {p.depth > 0 && p.type !== "platform" && p.type !== "reseller" && !p.rate_card && tabs.includes("rates") && tab !== "rates" && !home && (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200">
          <Coins className="size-4 shrink-0" />
          <span className="flex-1">{p.status === "onboarding" ? t("prates.flag.onboarding") : t("prates.flag.live")}</span>
          <button type="button" className="text-xs font-semibold underline" onClick={() => setParams({ tab: "rates" })}>{t("prates.flag.open")}</button>
        </div>
      )}
      {(setStatus.error || discard.error) && <div className={home ? "shrink-0" : "mb-4"}><Alert>{(setStatus.error ?? discard.error)!.message}</Alert></div>}

      {/* Home: one screen with every area of the partner. What is left to onboard sits on one
          line above it; every other tab opens from a row and leads back here. */}
      {home && <OnboardingStrip p={p} tabs={tabs} goTab={(x) => setParams({ tab: x })} />}
      {home && <PartnerHub p={p} tabs={tabs} fit={box.fit} />}

      {/* Inside an area: back to the hub, and the other areas in their three groups to hop across. */}
      {!home && <PartnerAreaNav p={p} tabs={tabs} current={tab} />}

      {tab === "details" && <Details p={p} />}
      {tab === "access" && <AccessTab p={p} onSaved={onSaved} />}
      {tab === "suppliers" && <SuppliersTab p={p} onSaved={onSaved} />}
      {tab === "rates" && <PartnerRatesPanel p={p} />}
      {tab === "mvnoCard" && <MvnoRateCardPanel tenantId={p.id} />}
      {tab === "mvnoPlans" && <MvnoPlansPanel tenant={p.id} />}
      {tab === "mvnoSubs" && <MvnoSubscribersPanel tenant={p.id} />}
      {tab === "invoices" && <PartnerInvoices tenantId={p.id} name={p.name} />}
      {tab === "usage" && <AccountUsagePanel tenantId={p.id} onInvoice={tabs.includes("invoices") ? (m) => setParams({ tab: "invoices", month: m }, { replace: true }) : undefined} />}
      {tab === "catalogues" && <AccountCatalogues tenantId={p.id} embedded />}
      {tab === "promotions" && <AccountPromotions tenantId={p.id} />}
      {tab === "storefront" && <ShopPanels tenantId={p.id} />}
      {tab === "customers" && <AccountCustomers tenantId={p.id} />}
      {tab === "payments" && <PaymentSettings tenantId={p.id} />}
      {tab === "wallet" && <WalletPanel tenantId={p.id} />}
      {tab === "tokens" && <TokenPanel tenantId={p.id} />}
      {tab === "stock" && (p.type === "reseller" ? <ResellerStock tenantId={p.id} /> : <StockTab p={p} onSaved={onSaved} />)}
      {tab === "network" && <NetworkTab p={p} />}
      {tab === "resellers" && <ResellersTab p={p} />}
      {tab === "users" && <SignInPanel className="mb-5" p={p} open />}
      {tab === "users" && <Card><UsersPanel tenantId={p.id} /></Card>}
      {tab === "api" && <ApiKeysPanel tenantId={p.id} />}

      {confirm && (
        <Modal title={confirm === "suspend" ? t("partners.page.suspendTitle", { name: p.name }) : t("partners.page.discardTitle", { name: p.name })} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">{confirm === "suspend" ? t("partners.page.suspendText") : t("partners.page.discardText")}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={setStatus.isPending || discard.isPending}
              onClick={() => { if (confirm === "suspend") setStatus.mutate("suspended", { onSuccess: () => setConfirm(null) }); else discard.mutate(); }}>
              {confirm === "suspend" ? t("partners.page.suspend") : t("partners.page.discard")}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

const NARROW = "(max-width: 1279px)";
const onNarrow = (cb: () => void) => {
  const m = window.matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useNarrow = () => useSyncExternalStore(onNarrow, () => window.matchMedia(NARROW).matches);

/** Who this is, in one line: logo, name, status, where it sits and trades, and what can be done. */
function PartnerHead({ p, tier, back, actions, className }: { p: Partner; className?: string; tier: ReturnType<typeof tierOf>; back: BackFallback; actions?: ReactNode }) {
  const t = useT();
  const pr = p.profile;
  const above = p.path.length > 1 ? p.path[p.path.length - 2] : undefined;
  const types = (pr.business_types ?? []).map((x) => t(`partners.segment.${x}`)).join(" + ");
  return (
    <header data-tour="page-header" className={cx("partner-head flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2.5", className)}>
      <div data-tour="page-title" className="flex min-w-0 flex-1 basis-72 items-center gap-3">
        <BackButton fallback={back} />
        <PartnerLogo name={p.name} url={p.logo_url} tier={tier} className="size-11 rounded-xl text-sm" />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="font-display truncate text-[1.45rem] leading-tight text-slate-900">{p.name}</h1>
            <PartnerStatus status={p.status} />
          </div>
          <p className="mt-0.5 flex min-w-0 items-center gap-x-2 overflow-hidden whitespace-nowrap text-xs text-slate-500">
            <span>{t(`partners.tier.${tier}`)}{above && <> {t("partners.page.under")} <Link to={`/network/${above.id}`} className="font-medium text-slate-700 hover:underline">{above.name}</Link></>}</span>
            {pr.country_iso2 && <span className="inline-flex items-center gap-1.5"><Flag iso2={pr.country_iso2} className="h-3 w-4 rounded-[2px]" /><CountryName iso={pr.country_iso2} /></span>}
            {pr.currency && <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[0.68rem] text-slate-600">{pr.currency}</span>}
            {types && <span className="hidden sm:inline">{types}</span>}
            {pr.activated_at && <span className="hidden xl:inline">{t("partners.page.liveSince", { date: new Date(pr.activated_at).toLocaleDateString(getLanguage()) })}</span>}
          </p>
        </div>
      </div>
      <PartnerWallet tenantId={p.id} className="max-sm:w-full" />
      <div className="flex flex-wrap items-center gap-2 [&>button]:size-9">
        <RefreshButton />
        {actions && <div data-tour="page-actions" className="flex flex-wrap gap-2 [&_button]:h-9 [&_button]:px-3 [&_button]:py-1.5 max-sm:[&_button]:w-9 max-sm:[&_button]:gap-0 max-sm:[&_button]:px-0 max-sm:[&_button]:text-[0px]!">{actions}</div>}
      </div>
    </header>
  );
}

// The page only needs to tell a partner from a sub-partner; the crumbs say whether the parent is
// a partner (anything above that isn't the platform root).
function guessParentType(p: Partner): string | null {
  return p.path.length >= 3 || (p.path.length === 2 && p.depth > 1) ? "partner" : null;
}

function CountryName({ iso }: { iso: string }) {
  const countries = useCountries();
  const names = useGeoNames();
  const c = countries.data?.find((x) => x.iso2 === iso);
  return <>{c ? names.country(c) : iso}</>;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!shown.length) return <p className="text-sm text-slate-400">—</p>;
  return (
    <dl className="space-y-2 text-sm">
      {shown.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[9rem_1fr] gap-3">
          <dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words text-slate-900">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Details({ p }: { p: Partner }) {
  const t = useT();
  const qc = useQueryClient();
  const pr = p.profile;
  const approve = useMutation({
    mutationFn: (approved: boolean) => call(api.PUT("/api/v1/tenants/{tenant_id}/live-api", { params: { path: { tenant_id: p.id } }, body: { approved } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: partnerKeys.one(p.id) }); },
  });
  const apiOn = p.modules.find((m) => m.key === "partner_api")?.level !== "off";
  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={t("partners.page.business")}>
          <Facts rows={[
            [t("partners.basics.legalName"), pr.legal_name], [t("partners.basics.code"), pr.code ? <span className="font-mono">{pr.code}</span> : null],
            [t("partners.review.segment"), pr.business_types?.length ? <span className="inline-flex flex-wrap justify-end gap-1"><BusinessTypeChips types={pr.business_types} />{!pr.business_types.includes("retail") && <NoStorefrontTag />}</span> : null], [t("partners.basics.parent"), p.parent_name],
            [t("partners.company.registration"), pr.registration_number], [t("partners.company.taxId"), pr.tax_id],
            [t("partners.company.address"), [pr.address_line1, pr.address_line2, [pr.postal_code, pr.city].filter(Boolean).join(" "), pr.state].filter(Boolean).join(", ")],
            [t("partners.company.website"), pr.website ? <a href={pr.website} target="_blank" rel="noreferrer" className="text-brand hover:underline">{pr.website}</a> : null],
          ]} />
        </Card>
        <Card title={t("partners.page.market")}>
          <Facts rows={[
            [t("partners.market.country"), pr.country_iso2 ? <span className="inline-flex items-center gap-1.5"><Flag iso2={pr.country_iso2} className="h-3 w-4 rounded-[2px]" /><CountryName iso={pr.country_iso2} /></span> : null],
            [t("partners.market.currency"), pr.currency], [t("partners.market.timezone"), pr.timezone], [t("partners.market.language"), pr.language],
            [t("partners.market.markets"), pr.markets.length ? <MarketsLine markets={pr.markets} /> : null],
          ]} />
        </Card>
        <Card title={t("partners.page.commercial")}>
          <Facts rows={[
            [t("partners.commercial.billing"), t(`partners.billing.${pr.billing_model}`)],
            [t("partners.commercial.creditLimit"), pr.credit_limit != null ? `${pr.credit_limit.toLocaleString(getLanguage())} ${pr.currency ?? ""}` : null],
            [t("partners.commercial.terms"), pr.payment_terms_days != null ? t("partners.review.days", { count: pr.payment_terms_days }) : null],
            [t("partners.commercial.commission"), pr.commission_pct != null ? `${pr.commission_pct}%` : null],
            [t("partners.page.contract"), pr.contract_start || pr.contract_end ? `${pr.contract_start ?? "…"} → ${pr.contract_end ?? "…"}` : null],
            [t("partners.commercial.billingEmail"), pr.billing_email],
          ]} />
        </Card>
        <Card title={t("partners.page.contacts")}>
          <Facts rows={[
            [t("partners.company.email"), pr.email], [t("partners.company.phone"), pr.phone],
            [t("partners.company.supportEmail"), pr.support_email], [t("partners.contacts.admin"), pr.admin_email ? `${pr.admin_name ?? ""} · ${pr.admin_email}` : null],
            ...pr.contacts.map((c) => [t(`partners.contactRole.${c.role}`), [c.name, c.job_title, c.email, c.phone].filter(Boolean).join(" · ")] as [string, string]),
          ]} />
        </Card>
      </div>
      {p.type !== "platform" && (
        <div id="live-access" className="scroll-mt-24"><Card title={t("network.liveAccess")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">
              {p.live_api_approved ? t("partners.page.liveApproved") : t("network.notApproved")}
            </p>
            {p.rights.manage && p.status === "active" && (
              p.live_api_approved
                ? <Button variant="danger" busy={approve.isPending} onClick={() => approve.mutate(false)}>{t("network.withdraw")}</Button>
                : <Button busy={approve.isPending} disabled={!apiOn} onClick={() => approve.mutate(true)}>{t("network.approve")}</Button>
            )}
          </div>
          {!apiOn && !p.live_api_approved && <p className="mt-2 text-xs text-slate-500">{t("network.apiFirst")}</p>}
          {approve.error && <div className="mt-3"><Alert>{approve.error.message}</Alert></div>}
        </Card></div>
      )}
      {p.type !== "platform" && <PartnerHomeView p={p} />}
      {p.type !== "platform" && <PartnerLoginPage p={p} />}
      <p className="text-xs text-slate-400">{t("partners.page.created", { date: fmtDate(p.created_at) })}</p>
    </div>
  );
}

/** The screen the partner's people land on: the full menu, the simple view (big tiles for the
 * modules they can use, no menu) or the cockpit (one screen, no scrolling). Locked keeps
 * everyone on it. */
function PartnerHomeView({ p }: { p: Partner }) {
  const t = useT();
  const qc = useQueryClient();
  const saved = { view: (p.profile.home_view ?? "full") as Layout, locked: !!p.profile.home_view_locked };
  const [view, setView] = useState<Layout>(saved.view);
  const [locked, setLocked] = useState(saved.locked);
  useEffect(() => { setView(saved.view); setLocked(saved.locked); }, [saved.view, saved.locked]);
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/partners/{tenant_id}/home-view", { params: { path: { tenant_id: p.id } }, body: { home_view: view, locked: view !== "full" && locked } })),
    onSuccess: (x) => qc.setQueryData(partnerKeys.one(p.id), x),
  });
  const can = p.rights.manage;
  const dirty = view !== saved.view || (view !== "full" && locked !== saved.locked);
  return (
    <div data-partner-home-view><Card title={t("partners.homeView.title")}
      actions={can && dirty ? <Button busy={save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button> : undefined}>
      <p className="-mt-1 mb-4 max-w-2xl text-sm text-slate-500">{t("partners.homeView.intro")}</p>
      <div role="radiogroup" aria-label={t("partners.homeView.title")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:max-w-5xl">
        {LAYOUTS.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={view === id} disabled={!can} onClick={() => setView(id)}
            className={cx("rounded-xl border bg-white p-3 text-left transition disabled:cursor-default",
              view === id ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
            <LayoutThumb layout={id} />
            <div className="mt-3 font-medium text-slate-900">{t(`myAppearance.layouts.${id}.name`)}</div>
            <p className="mt-1 text-xs leading-snug text-slate-500">{t(`partners.homeView.${id}`)}</p>
          </button>
        ))}
      </div>
      {view !== "full" && (
        <label className="mt-4 flex max-w-2xl items-start gap-3 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300" checked={locked} disabled={!can} onChange={(e) => setLocked(e.target.checked)} />
          <span><span className="font-medium text-slate-900">{t("partners.homeView.lockLayout", { view: t(`myAppearance.layouts.${view}.name`) })}</span><br /><span className="text-slate-500">{t("partners.homeView.lockHint")}</span></span>
        </label>
      )}
      {save.error && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
    </Card></div>
  );
}

/** The partner's own sign-in page: its addresses, and switching it on or off. */
function PartnerLoginPage({ p }: { p: Partner }) {
  const t = useT();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const key = ["branding", "tenant", p.id] as const;
  const branding = useQuery({
    queryKey: key,
    enabled: !!me?.permissions.includes("branding.view"),
    queryFn: () => call(api.GET("/api/v1/branding", { params: { query: { tenant_id: p.id } } })),
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) => {
      const b = branding.data!;
      return call(api.PUT("/api/v1/branding", {
        params: { query: { tenant_id: p.id } },
        body: {
          platform_name: b.platform_name, primary_color: b.primary_color, accent_color: b.accent_color,
          login_title: b.login_title, login_subtitle: b.login_subtitle, support_email: b.support_email,
          custom_domain: b.custom_domain, own_login_page: on,
        },
      }));
    },
    onSuccess: (b) => qc.setQueryData(key, b),
  });
  const b = branding.data;
  if (!b) return null;
  const canEdit = !!me?.permissions.includes("branding.manage") && p.rights.manage;
  const addresses = b.own_login_page ? b.login_addresses ?? [] : b.login_url ? [b.login_url] : [];
  return (
    <Card title={t("branding.loginPage")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-xl text-sm text-slate-600">{b.own_login_page ? t("partners.page.loginOwn") : t("partners.page.loginParent")}</p>
        {canEdit && (
          <Button variant="secondary" busy={toggle.isPending} onClick={() => toggle.mutate(!b.own_login_page)}>
            {b.own_login_page ? t("partners.page.loginUseParent") : t("partners.page.loginGiveOwn")}
          </Button>
        )}
      </div>
      <ul className="mt-3 space-y-2">{addresses.map((url) => <CopyLine key={url} value={url} />)}</ul>
      {toggle.error && <div className="mt-3"><Alert>{toggle.error.message}</Alert></div>}
    </Card>
  );
}

function AccessTab({ p, onSaved }: { p: Partner; onSaved: (p: Partner) => void }) {
  const t = useT();
  const [value, setValue] = useState<AccessValue>(() => accessOf(p));
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/partners/{tenant_id}/access", { params: { path: { tenant_id: p.id } }, body: value })),
    onSuccess: (x) => { onSaved(x); setValue(accessOf(x)); },
  });
  const dirty = accessDirty(p, value);
  return (
    <Card title={t("partners.tabs.access")}>
      <p className="-mt-1 mb-4 text-sm text-slate-500">{p.rights.modules ? t("partners.access.tabIntro") : t("partners.access.readOnly")}</p>
      <AccessEditor p={p} value={value} onChange={setValue} disabled={!p.rights.modules} />
      {p.rights.modules && (
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {save.error && <div className="mr-auto"><Alert>{save.error.message}</Alert></div>}
          {save.isSuccess && !dirty && <span className="mr-auto text-sm text-emerald-700">{t("common.saved")}</span>}
          <Button variant="secondary" disabled={!dirty} onClick={() => setValue(accessOf(p))}>{t("common.discard")}</Button>
          <Button disabled={!dirty} busy={save.isPending} onClick={() => save.mutate()}>{t("common.saveChanges")}</Button>
        </div>
      )}
    </Card>
  );
}

function SuppliersTab({ p, onSaved }: { p: Partner; onSaved: (p: Partner) => void }) {
  const t = useT();
  const initial = () => new Set(p.suppliers.filter((s) => s.assigned).map((s) => s.id));
  const [value, setValue] = useState<Set<string>>(initial);
  const [rids, setRids] = useState<ResellerIds>(() => resellerIdsOf(p));
  const save = useSupplierSave(p, value, rids, (saved) => { setRids(resellerIdsOf(saved)); onSaved(saved); });
  const had = initial();
  const ridsWas = resellerIdsOf(p);
  const ridsDirty = [...value].some((id) => (rids[id] ?? "").trim() !== (ridsWas[id] ?? "").trim());
  const dirty = ridsDirty || had.size !== value.size || [...value].some((x) => !had.has(x));
  return (
    <Card title={t("partners.tabs.suppliers")}>
      <p className="-mt-1 mb-4 text-sm text-slate-500">{t("partners.suppliers.tabIntro")}</p>
      <SupplierPicker p={p} value={value} onChange={setValue} disabled={!p.rights.manage} rids={rids} onRids={setRids} />
      {p.rights.manage && (
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {save.error && <div className="mr-auto"><Alert>{save.error.message}</Alert></div>}
          {[...had].some((x) => !value.has(x)) && <span className="mr-auto text-xs text-amber-700">{t("partners.suppliers.removeNote")} {t("partners.suppliers.offlineNote")}</span>}
          <Button variant="secondary" disabled={!dirty} onClick={() => { setValue(initial()); setRids(resellerIdsOf(p)); }}>{t("common.discard")}</Button>
          <Button disabled={!dirty} busy={save.busy} onClick={save.start}>{t("common.saveChanges")}</Button>
        </div>
      )}
      {save.dialog}
    </Card>
  );
}

function StockTab({ p, onSaved }: { p: Partner; onSaved: (p: Partner) => void }) {
  const t = useT();
  const serviceName = useServiceName();
  const [dialog, setDialog] = useState<null | "allocate" | "release">(null);
  const assigned = p.suppliers.filter((s) => s.assigned);
  const total = p.stock.reduce((a, r) => a + r.total, 0);
  return (
    <Card title={t("partners.stock.title")}
      actions={p.rights.allocate ? (
        <div className="flex gap-2">
          <Button variant="secondary" disabled={!total} onClick={() => setDialog("release")}><ArrowUpFromLine className="size-4" />{t("partners.stock.release")}</Button>
          <Button disabled={!assigned.length} onClick={() => setDialog("allocate")}><ArrowDownToLine className="size-4" />{t("partners.stock.allocate")}</Button>
        </div>
      ) : undefined}>
      <p className="-mt-1 mb-4 text-sm text-slate-500">{assigned.length ? t("partners.stock.intro") : t("partners.stock.noSuppliers")}</p>
      <HeldSims tenantId={p.id} />
      <p className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("heldSims.bySupplier")}</p>
      {p.stock.length > 0 ? (
        <div className="-mx-6 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2 pl-6 pr-3">{t("partners.stock.supplier")}</th>
                <th className="px-3 py-2">{t("partners.stock.type")}</th>
                <th className="px-3 py-2 text-right">{t("partners.stock.inStock")}</th>
                <th className="px-3 py-2 text-right">{t("partners.stock.inUse")}</th>
                <th className="px-3 py-2 text-right">{t("partners.stock.gone")}</th>
                <th className="px-3 py-2 text-right">{t("partners.stock.total")}</th>
                <th className="px-3 py-2 pr-6 text-right">{t("partners.stock.pool")}</th>
              </tr>
            </thead>
            <tbody>
              {p.stock.map((r) => (
                <tr key={`${r.supplier_id}-${r.form_factor}-${r.service_type}`} className="border-b border-slate-100 last:border-0">
                  <td className="py-2.5 pl-6 pr-3 font-medium text-slate-900">{r.supplier_name}</td>
                  <td className="px-3 py-2.5 text-slate-600">{t(`inventory.form.${r.form_factor}`)} · {serviceName(r.service_type)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-emerald-700">{r.available.toLocaleString()}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{r.in_use.toLocaleString()}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-400">{r.gone.toLocaleString()}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-900">{r.total.toLocaleString()}</td>
                  <td className="px-3 py-2.5 pr-6 text-right tabular-nums text-slate-500">{r.free_pool.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{t("partners.stock.empty")}</p>}
      {dialog && <StockDialog p={p} mode={dialog} onClose={() => setDialog(null)} onDone={(x) => { onSaved(x); setDialog(null); }} />}
    </Card>
  );
}

function StockDialog({ p, mode, onClose, onDone }: { p: Partner; mode: "allocate" | "release"; onClose: () => void; onDone: (p: Partner) => void }) {
  const t = useT();
  const serviceName = useServiceName();
  const assigned = p.suppliers.filter((s) => s.assigned);
  const held = [...new Map(p.stock.filter((r) => r.available > 0).map((r) => [r.supplier_id, r.supplier_name])).entries()];
  const [how, setHow] = useState<"count" | "list">("count");
  const [f, setF] = useState({
    supplier_id: mode === "allocate" ? (assigned[0]?.id ?? "") : "", form_factor: mode === "allocate" ? (assigned[0]?.sim_types[0] ?? "esim") : "",
    service_type: "", quantity: "", iccids: "",
  });
  const set = (k: keyof typeof f, val: string) => setF((x) => ({ ...x, [k]: val }));
  const body = (apply: boolean) => ({
    supplier_id: f.supplier_id || null, form_factor: (f.form_factor || null) as "esim" | "psim" | null,
    ...(mode === "allocate" ? { service_type: (f.service_type || null) as "F" | "D" | null } : {}),
    quantity: how === "count" && f.quantity ? Number(f.quantity) : null,
    iccids: how === "list" ? f.iccids.split(/[\s,;]+/).filter(Boolean) : null, apply,
  });
  const run = useMutation({
    mutationFn: (apply: boolean) => mode === "allocate"
      ? call(api.POST("/api/v1/partners/{tenant_id}/stock/allocate", { params: { path: { tenant_id: p.id } }, body: body(apply) as never }))
      : call(api.POST("/api/v1/partners/{tenant_id}/stock/release", { params: { path: { tenant_id: p.id } }, body: body(apply) as never })),
    onSuccess: (r) => { if (r.applied && r.partner) onDone(r.partner); },
  });
  const check = run.data && !run.data.applied ? run.data : null;
  const ready = (how === "count" ? Number(f.quantity) > 0 : f.iccids.trim().length > 0) && (mode === "release" || !!f.supplier_id);
  const input = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

  return (
    <Modal title={mode === "allocate" ? t("partners.stock.allocateTitle", { name: p.name }) : t("partners.stock.releaseTitle", { name: p.name })} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">{mode === "allocate" ? t("partners.stock.allocateIntro") : t("partners.stock.releaseIntro")}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs font-medium text-slate-600">{t("partners.stock.supplier")}
            <select value={f.supplier_id} onChange={(e) => { setF((x) => ({ ...x, supplier_id: e.target.value, service_type: "" })); run.reset(); }} className={cx(input, "mt-1")}>
              {mode === "release" && <option value="">{t("partners.stock.anySupplier")}</option>}
              {(mode === "allocate" ? assigned.map((s) => [s.id, s.name] as const) : held).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600">{t("inventory.import.simType")}
            <select value={f.form_factor} onChange={(e) => { set("form_factor", e.target.value); run.reset(); }} className={cx(input, "mt-1")}>
              {mode === "release" && <option value="">{t("partners.stock.anyType")}</option>}
              <option value="esim">{t("inventory.form.esim")}</option><option value="psim">{t("inventory.form.psim")}</option>
            </select>
          </label>
          {mode === "allocate" && (
            <label className="block text-xs font-medium text-slate-600">{t("inventory.import.service")}
              <select value={f.service_type} onChange={(e) => { set("service_type", e.target.value); run.reset(); }} className={cx(input, "mt-1")}>
                <option value="">{t("partners.stock.anyService")}</option>
                {offeredServices(assigned.find((s) => s.id === f.supplier_id)).map((c) => <option key={c} value={c}>{serviceName(c)}</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
          {(["count", "list"] as const).map((x) => (
            <button key={x} type="button" onClick={() => { setHow(x); run.reset(); }}
              className={cx("rounded-md px-3 py-1.5 text-xs font-medium", how === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>
              {t(`partners.stock.by.${x}`)}
            </button>
          ))}
        </div>
        {how === "count" ? (
          <label className="block max-w-xs text-xs font-medium text-slate-600">{t("partners.stock.quantity")}
            <input value={f.quantity} inputMode="numeric" autoFocus onChange={(e) => { set("quantity", e.target.value.replace(/\D/g, "")); run.reset(); }}
              className={cx(input, "mt-1 text-lg tabular-nums")} placeholder="100" />
            <span className="mt-1 block font-normal text-slate-500">{mode === "allocate" ? t("partners.stock.fifo") : t("partners.stock.lifo")}</span>
          </label>
        ) : (
          <label className="block text-xs font-medium text-slate-600">{t("partners.stock.iccids")}
            <textarea rows={5} value={f.iccids} onChange={(e) => { set("iccids", e.target.value); run.reset(); }} className={cx(input, "mt-1 font-mono")}
              placeholder={"8901260123456789012\n8901260123456789020"} />
          </label>
        )}
        {check && (
          <div className={cx("rounded-xl px-4 py-3 text-sm ring-1", check.matched ? "bg-emerald-50 text-emerald-900 ring-emerald-200" : "bg-amber-50 text-amber-900 ring-amber-200")}>
            <p className="font-medium">{mode === "allocate" ? t("partners.stock.willAllocate", { count: check.matched, pool: check.pool }) : t("partners.stock.willRelease", { count: check.matched, pool: check.pool })}</p>
            {check.problems.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{check.problems.slice(0, 8).map((x) => <li key={x}>{x}</li>)}</ul>}
          </div>
        )}
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {!check ? (
            <Button disabled={!ready} busy={run.isPending} onClick={() => run.mutate(false)}>{t("partners.stock.check")}</Button>
          ) : (
            <Button disabled={!check.matched} busy={run.isPending} onClick={() => run.mutate(true)}>
              {mode === "allocate" ? t("partners.stock.confirmAllocate", { count: check.matched }) : t("partners.stock.confirmRelease", { count: check.matched })}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function NetworkTab({ p }: { p: Partner }) {
  const t = useT();
  const nav = useNavigate();
  const cat = useCatalog();
  void cat;
  // Partners below only; resellers are on the Resellers tab.
  const kids = p.children.filter((c) => c.type !== "reseller");
  return (
    <Card title={t("partners.tabs.network")}
      actions={p.rights.manage || p.depth === 0 ? (
        <div className="flex flex-wrap gap-2">
          {p.type !== "reseller" && <Button onClick={() => nav(`/network/new?parent=${p.id}`)}><Plus className="size-4" />{t("partners.page.addBelow")}</Button>}
        </div>
      ) : undefined}>
      {kids.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{t("partners.page.noPartnersBelow")}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {kids.map((c) => {
            const tier = p.type === "partner" ? "sub_partner" : "partner";
            return (
              <li key={c.id}>
                <Link to={`/network/${c.id}`} className="flex items-center gap-3 py-2.5 hover:bg-slate-50">
                  <PartnerLogo name={c.name} url={c.logo_url} tier={tier} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-900">{c.name}</span>
                    <span className="block text-xs text-slate-500">{t(`partners.tier.${tier}`)}{c.code && <> · <span className="font-mono">{c.code}</span></>}</span>
                  </span>
                  <PartnerStatus status={c.status} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/**
 * The resellers below this account (and below its resellers), apart from its partners: who they
 * are, their commission, the SIMs they hold, with a way to add one.
 */
function ResellersTab({ p }: { p: Partner }) {
  const t = useT();
  const nav = useNavigate();
  const list = useResellers();
  const canAdd = useCan("tenants.manage") && p.status === "active";
  const all = list.data?.items ?? [];
  // Everything below p: rows whose chain of parents reaches p.
  const parentOf = new Map(all.map((r) => [r.id, r.parent_id]));
  const under = (id: string | null | undefined): number => {
    let level = 1;
    for (let x = id; x; x = parentOf.get(x) ?? null, level += 1) if (x === p.id) return level;
    return 0;
  };
  const rows = all.map((r) => ({ r, level: under(r.parent_id) })).filter((x) => x.level > 0);
  return (
    <Card title={t("partners.tabs.resellers")}
      actions={canAdd ? <Button variant="secondary" data-testid="add-reseller-tab" onClick={() => nav(`/resellers?new=1&parent=${p.id}`)}><Handshake className="size-4" />{t("resellers.add")}</Button> : undefined}>
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.isPending ? <Spinner /> : rows.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{t("partners.page.noResellers")}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map(({ r, level }) => (
            <li key={r.id}>
              <Link to={`/network/${r.id}`} className="flex items-center gap-3 py-2.5 hover:bg-slate-50" style={{ paddingLeft: `${(level - 1) * 1.25}rem` }}>
                <PartnerLogo name={r.name} url={null} tier="reseller" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-slate-900">{r.name}</span>
                  <span className="block truncate text-xs text-slate-500">
                    {level > 1 ? t("resellers.under", { name: r.parent_name ?? "" }) : r.code}
                    {" · "}{commissionText(t, r)}
                  </span>
                </span>
                <span className="hidden text-right text-xs tabular-nums text-slate-500 sm:block">
                  <span className="block font-semibold text-slate-800">{r.stock.total.toLocaleString()}</span>{t("partners.page.resellerSims")}
                </span>
                <PartnerStatus status={r.status as Partner["status"]} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** A reseller's own edit form (name, contact, commission), not the partner wizard. */
function ResellerEdit({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["resellers", "one", id], queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}", { params: { path: { tenant_id: id } } })) });
  if (q.error) return <Modal onClose={onClose} title={t("resellers.edit")}><Alert>{q.error.message}</Alert></Modal>;
  if (!q.data) return null;
  return <EditReseller row={q.data} onClose={onClose} />;
}
