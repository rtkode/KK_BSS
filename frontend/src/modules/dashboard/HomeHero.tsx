import { useQuery } from "@tanstack/react-query";
import { CardSim, CreditCard, Plus, ShoppingBag, Signal } from "lucide-react";
import { useState } from "react";
import { api, call, type Me } from "@/api/client";
import { useRefreshPage } from "@/app/RefreshButton";
import { useCurrentBranding } from "@/app/queries";
import { useI18n, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { invKeys } from "@/modules/inventory/inventory";
import { fmtMoney } from "@/modules/reports/reports";
import { NocHero, bannerOf, type Quick, type Station } from "./NocHero";
import { useFmt } from "./widgets";

/**
 * The opening panel for everyone who doesn't run the platform (partners, resellers, colleagues
 * with a narrow role): the same banner, in the look and size this person picked, with their own
 * account's figures. A figure they have no right to is left out.
 */
export function HomeHero({ me }: { me: Me }) {
  const t = useT();
  const fmt = useFmt();
  const { lang } = useI18n();
  const cat = useCatalog();
  const { data: branding } = useCurrentBranding();
  const can = (p: string) => me.permissions.includes(p);
  const reseller = me.tenant_type === "reseller";
  const commerce = useQuery({
    queryKey: ["dashboard", "commerce"],
    queryFn: () => call(api.GET("/api/v1/dashboard/commerce")),
    refetchInterval: 120_000,
    enabled: !reseller,
  });
  const stock = useQuery({ queryKey: invKeys.summary, queryFn: () => call(api.GET("/api/v1/inventory/summary")), enabled: can("inventory.view") });
  const refreshPage = useRefreshPage();
  const [refreshing, setRefreshing] = useState(false);

  const stations: Station[] = [];
  const sales = commerce.data?.sales;
  if (sales) {
    stations.push({ key: "sales", icon: ShoppingBag, to: "/reports", value: fmtMoney(sales.today_revenue, sales.currency, lang), label: t("dashboard.home.sales"),
      sub: t("dashboard.home.salesSub", { count: sales.today_orders }), tone: sales.today_orders ? "ok" : "off" });
  }
  if (stock.data) {
    const by = stock.data.by_status;
    const available = by.available ?? 0;
    const live = (by.active ?? 0) + (by.assigned ?? 0);
    stations.push(
      { key: "stock", icon: CardSim, to: "/inventory", value: fmt.compact(available), label: t("dashboard.home.stock"),
        sub: t("dashboard.home.stockSub", { total: fmt.compact(stock.data.total) }), tone: available ? "ok" : stock.data.total ? "warn" : "off" },
      { key: "service", icon: Signal, to: "/inventory", value: fmt.compact(live), label: t("dashboard.ops.station.service"),
        sub: t("dashboard.home.serviceSub"), tone: live ? "ok" : "off" },
    );
  }
  const pay = commerce.data?.payments;
  if (pay) {
    stations.push({ key: "shops", icon: CreditCard, to: "/payments", value: fmt.num(pay.shops_live), label: t("dashboard.home.shops"),
      sub: t("dashboard.home.shopsSub", { open: pay.shops_open }), tone: pay.shops_without || pay.attention ? "warn" : pay.shops_live ? "ok" : "off" });
  }

  const canAdd = can("tenants.manage") && !reseller && !me.view_as && !me.view_only_permissions?.includes("tenants.manage");
  const quick: Quick[] = canAdd ? [{ key: "partner", to: "/network/new", icon: Plus }] : [];
  const roles = me.roles.map((r) => cat.role(r)).join(", ");

  return (
    <NocHero {...bannerOf(me, branding?.theme)} eyebrow={me.tenant_name} status={roles || null} name={me.full_name.split(" ")[0] ?? ""}
      stations={stations} health={[]} quick={quick} caption={t("dashboard.home.caption")}
      updated={fmt.time(new Date(Math.max(commerce.dataUpdatedAt, stock.dataUpdatedAt) || Date.now()))}
      fetching={refreshing} onRefresh={() => { setRefreshing(true); void refreshPage().finally(() => setRefreshing(false)); }} />
  );
}
