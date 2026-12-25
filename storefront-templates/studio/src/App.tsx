import { Fragment, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import { money, useRoute } from "@kit/shop";
import { OffersLookPreview } from "@kit/offers";
import "@kit/offers.css";
import "@kit/account.css";
import { offersLook, store } from "@kit/store";
import { inBuilder, measure, useBuilderState } from "./builder";
import { onAnchorClick } from "./data";
import { Section } from "./Section";
import { shopLayout, spec, themeValue, type Area, type Block, type Layout, type Page } from "./spec";
import { applyLayoutTheme } from "./theme";
import { EnvCtx, type BlockView } from "./blocks/common";
import { Announcement, Footer, Header } from "./blocks/frame";
import { Buttons, Heading, Hero, ImageText, Picture, Spacer, Text, Video } from "./blocks/basics";
import {
  AccountCta, Catalogues, Continents, CountryPlans, DestinationList, Destinations, Offers, Plans, SearchBlock, Wallet,
} from "./blocks/shop";
import { Contact, Countdown, Cta, Faq, Features, Logos, Stats, Steps, Testimonials } from "./blocks/trust";
import { Account, Arrival, Checkout, Mobile, MobileSection, NotFound, OrderPage } from "./pages";

const VIEWS: Record<string, BlockView> = {
  announcement: Announcement, header: Header, footer: Footer,
  hero: Hero, heading: Heading, text: Text, image: Picture, image_text: ImageText, video: Video, buttons: Buttons, spacer: Spacer,
  search: SearchBlock, destinations: Destinations, continents: Continents, plans: Plans, catalogues: Catalogues, offers: Offers,
  wallet: Wallet, account_cta: AccountCta, destination_list: DestinationList, country_plans: CountryPlans,
  features: Features, steps: Steps, stats: Stats, testimonials: Testimonials, faq: Faq, logos: Logos, cta: Cta, countdown: Countdown, contact: Contact,
};
/** Blocks drawn edge to edge (their own inner width). */
const FULL = new Set(["announcement", "header", "footer"]);
/** Blocks that list travel plans. */
const SELLS = new Set(["destinations", "continents", "plans", "catalogues", "destination_list", "country_plans"]);

const published = shopLayout();

export default function App() {
  const route = useRoute();
  const b = useBuilderState();
  const layout: Layout = (inBuilder && b.layout) || published;
  useLayoutEffect(() => applyLayoutTheme(layout), [layout.theme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (inBuilder) return;
    document.addEventListener("click", onAnchorClick);
    return () => document.removeEventListener("click", onAnchorClick);
  }, []);
  useEffect(() => { measure(); });

  const [first, a, c] = route;
  if (first === "offers-look") {
    return <OffersLookPreview money={money} currency={store.currency} classes={{ ghost: "btn second" }} initial={offersLook()} />;
  }
  const byKey = (k: string) => layout.pages.find((p) => p.key === k) ?? null;
  let page: Page | null = null;
  let country: string | null = null;
  let system: ReactNode = null;
  if (!inBuilder && store.mvno && (first === "mobile" || (!first && !store.mvno.travel))) system = <Mobile />;
  else if (!first) page = byKey("home");
  else if (first === "destinations") page = byKey("destinations");
  else if (first === "d" && a) { page = byKey("country"); country = a.toUpperCase() === "_" ? "_" : a.toUpperCase(); }
  else if (first === "p" && a) page = layout.pages.find((p) => p.key === "custom" && p.slug === a) ?? null;
  else if (first === "checkout" && a && c) system = <Checkout code={a} planId={c} />;
  else if (first === "order" && a && c) system = <OrderPage id={a} orderKey={c} cancelled={route[3] === "cancelled"} />;
  else if (first === "account" && store.accounts) system = <Account />;
  if (!page && !system) system = <NotFound />;

  return (
    <Shell layout={layout} page={page} country={country}>
      {page ? <Blocks layout={layout} area="page" blocks={page.blocks} page={page} country={country}
        after={!inBuilder && !first ? <MobileSection /> : null} /> : system}
      {!inBuilder && <Arrival />}
    </Shell>
  );
}

function Shell({ layout, page, country, children }: { layout: Layout; page: Page | null; country: string | null; children: ReactNode }) {
  useEffect(() => {
    const base = themeValue<string | undefined>(layout, "page_title") || `${store.name} · eSIM plans`;
    document.title = page?.key === "custom" && page.title ? `${page.title} · ${store.name}` : page?.title || base;
    const desc = page?.description || themeValue<string | undefined>(layout, "seo_description");
    let meta = document.querySelector<HTMLMetaElement>("meta[name=description]");
    if (desc) {
      if (!meta) { meta = document.createElement("meta"); meta.name = "description"; document.head.appendChild(meta); }
      meta.content = desc;
    }
  }, [layout, page]);
  const sticky = layout.top.find((x) => x.type === "header" && !x.hidden)?.props.sticky !== false;
  return (
    <div className={`shop${sticky ? " sticky-top" : ""}`}>
      <div className="top-area"><Blocks layout={layout} area="top" blocks={layout.top} page={page} country={country} /></div>
      <div className="page-area">{children}</div>
      <Blocks layout={layout} area="bottom" blocks={layout.bottom} page={page} country={country} />
    </div>
  );
}

function Blocks({ layout, area, blocks, page, country, after = null }: {
  layout: Layout; area: Area; blocks: Block[]; page: Page | null; country: string | null;
  /** Shown below the last block that sells travel plans, or at the end when there is none. */
  after?: ReactNode;
}) {
  const env = useMemo(() => ({ layout, area, page, country }), [layout, area, page, country]);
  const shown = blocks.filter((x) => inBuilder || !x.hidden);
  if (inBuilder && shown.length === 0) {
    return <div className={`kkb-empty-area area-${area}`} data-kk-block={`__empty-${area}`} data-kk-area={area} data-kk-type="">{area === "page" ? "Drag blocks here" : ""}</div>;
  }
  const lastShop = shown.map((x) => SELLS.has(x.type)).lastIndexOf(true);
  const sells = lastShop < 0 ? shown.length - 1 : lastShop;
  return (
    <EnvCtx.Provider value={env}>
      {shown.map((block, i) => {
        const View = VIEWS[block.type];
        const section = !View || !spec.blocks.some((s) => s.type === block.type) ? null : (
          <Section block={block} area={area} layout={layout} inner={!FULL.has(block.type)}
            as={block.type === "header" ? "header" : block.type === "footer" ? "footer" : "section"}
            extraClass={`blk-${block.type}${block.type === "header" && block.props.transparent ? " see-through" : ""}`}>
            {FULL.has(block.type) ? <div className="sec-in"><View b={block} /></div> : <View b={block} />}
          </Section>
        );
        return <Fragment key={block.id}>{section}{i === sells && after}</Fragment>;
      })}
      {shown.length === 0 && after}
    </EnvCtx.Provider>
  );
}
