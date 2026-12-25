import { useEffect, useMemo, useState } from "react";
import { CustomerArea, type AccountClient } from "@kit/account";
import { MobileArrival, MobilePlansPage, MobilePlansSection, mobileTab, sellsTravel, type MobileShelf } from "@kit/mvno";
import { href, type Ctx, type StoreInfo } from "../lib/store";

const CLASSES = { button: "btn", ghost: "btn ghost" };

class ApiError extends Error {
  constructor(public status: number, public detail: string | null) {
    super(detail ?? `Store API ${status}`);
  }
}

/** The Store API as the shop kit calls it (see storefront-templates/_kit/account.tsx). */
export function useClient(ctx: Ctx): AccountClient {
  return useMemo(() => ({
    live: true,
    slug: ctx.slug,
    status: (e: unknown) => (e instanceof ApiError ? e.status : null),
    async call<T>(path: string, init?: { method?: string; body?: unknown; token?: string | null }): Promise<T> {
      const url = new URL(ctx.api + path, window.location.href);
      if (ctx.preview) url.searchParams.set("preview", ctx.preview);
      const res = await fetch(url.toString(), {
        method: init?.method ?? "GET",
        headers: {
          ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        credentials: "omit",
      });
      if (!res.ok) {
        const d = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
        const said = Array.isArray(d) ? d[0] : d;
        throw new ApiError(res.status, typeof said === "string" && said.includes(" ") ? said : null);
      }
      return (await res.json()) as T;
    },
  }), [ctx.api, ctx.preview, ctx.slug]);
}

const toMyPlan = (ctx: Ctx) => window.location.assign(`${href(ctx, "account")}#/account/mobile`);

/** Mobile plans with a permanent number (MVNO): plans, roaming prices and subscribing. */
export function MobilePage({ ctx, store, shelf }: { ctx: Ctx; store: StoreInfo; shelf: MobileShelf | null }) {
  const client = useClient(ctx);
  return (
    <MobilePlansPage client={client} classes={CLASSES} initial={shelf}
      brand={{ name: store.name, support_email: store.support_email }} onAccount={() => toMyPlan(ctx)} />
  );
}

/** The same plans as a section on the home page, below the destinations. */
export function MobileSection({ ctx, store, shelf }: { ctx: Ctx; store: StoreInfo; shelf: MobileShelf | null }) {
  return <MobilePlansSection info={store.mvno} client={useClient(ctx)} href={href(ctx, "mobile")} className="btn" initial={shelf} />;
}

/** The customer area. Drawn in the browser: it depends on who is signed in there. */
export function AccountPage({ ctx, store }: { ctx: Ctx; store: StoreInfo }) {
  const client = useClient(ctx);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <section className="wrap empty" aria-busy="true" />;
  return (
    <CustomerArea client={client} classes={CLASSES} brand={{ name: store.name, support_email: store.support_email }}
      extra={mobileTab(store.mvno, client, CLASSES, () => window.location.assign(href(ctx, "mobile")))} travel={sellsTravel(store.mvno)}
      onBuy={() => window.location.assign(href(ctx, sellsTravel(store.mvno) ? "destinations" : "mobile"))}
      orderHref={(o) => `${href(ctx, "order")}${ctx.preview ? "&" : "?"}${new URLSearchParams({ order: o.id, key: o.key })}`} />
  );
}

/** Coming back from the payment page, over whichever page it was. */
export function Arrival({ ctx }: { ctx: Ctx }) {
  return <MobileArrival client={useClient(ctx)} classes={CLASSES} onAccount={() => toMyPlan(ctx)} />;
}
