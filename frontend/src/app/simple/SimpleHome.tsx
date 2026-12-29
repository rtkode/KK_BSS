import { Signature } from "@/app/Signature";
import { OwnWallet } from "@/modules/wallets/WalletBand";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EsimAlarms } from "@/modules/dashboard/EsimAlarms";
import { ArrowLeft, ArrowRight, Grid2x2, Grid3x3, Palette, Search, Square, X } from "lucide-react";
import { api, call, type Schemas } from "@/api/client";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useI18n, useT } from "@/i18n";
import { cx } from "@/ui";
import { useNav, type NavEntry, type NavGroup, type NavItem } from "../nav";
import { keys, useMe } from "../queries";
import { CockpitHome } from "../cockpit/CockpitHome";
import { DASHBOARD_IN_SIMPLE, TILE_SIZES, byPriority, hueFor, useLayout, type Hue, type TileSize } from "./simple";

/** A tile's address: the dashboard moves off "/" in the simple view, since "/" is these tiles. */
const linkOf = (to: string) => (to === "/" ? DASHBOARD_IN_SIMPLE : to);


type Tile = { id: string; to: string; label: string; hint: string; icon: NavItem["icon"]; hue: Hue; count?: number };

function greetingKey(h: number) {
  return h < 12 ? "simple.morning" : h < 18 ? "simple.afternoon" : "simple.evening";
}

/**
 * The simple view's home page: a greeting, one search box and a big tile for every module
 * this person can open (the server already left out what they have no access to). A module
 * with several pages opens its own set of tiles (?open=<module>), with a big way back.
 */
export function SimpleHome() {
  const t = useT();
  const { lang } = useI18n();
  const { data: me } = useMe();
  const nav = useNav();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const openId = params.get("open");
  const [size, setSize] = useTileSize();
  // Opening a module (or going back) starts at the top, like a new page.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [openId]);

  const tiles = useMemo(() => byPriority(nav.tiles).map((e: NavEntry, n): Tile & { group?: NavGroup } => {
    if (e.kind === "link") {
      return { id: e.item.id, to: linkOf(e.item.to), label: e.item.label, hint: e.item.hint, icon: e.item.icon, hue: hueFor([e.item.to], n) };
    }
    const g = e.group;
    return {
      id: g.id, to: `/?open=${encodeURIComponent(g.id)}`, label: g.label, icon: g.icon, group: g, count: g.items.length,
      hint: g.items.slice(0, 3).map((i) => i.label).join(" · ") + (g.items.length > 3 ? " …" : ""),
      hue: hueFor(g.items.map((i) => i.to), n),
    };
  }), [nav.tiles]);
  const open = tiles.find((x) => x.group && x.id === openId);

  // Search looks through every page, inside modules too.
  const needle = q.trim().toLowerCase();
  const found = useMemo((): Tile[] => {
    if (!needle) return [];
    const all: Tile[] = tiles.flatMap((x) => (x.group
      ? x.group.items.map((i) => ({ id: i.id, to: linkOf(i.to), label: i.label, hint: x.label, icon: i.icon, hue: x.hue }))
      : [x]));
    const account: Tile[] = nav.account.flatMap((g) => g.items.map((i) => ({ id: i.id, to: i.to, label: i.label, hint: g.label, icon: i.icon, hue: "slate" as Hue })));
    return [...all, ...account].filter((x) => `${x.label} ${x.hint}`.toLowerCase().includes(needle));
  }, [needle, tiles, nav.account]);

  const now = new Date();
  const first = (me?.full_name ?? "").trim().split(/\s+/)[0] ?? "";
  const date = now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" });

  return (
    <div data-simple-home className="simple-home mx-auto w-full max-w-6xl pb-10">
      <OwnWallet className="mb-6" />
      {!open && me?.permissions.includes("customers.view") && <EsimAlarms onlyWhenOpen className="mb-6" />}
      {open ? (
        <section className="simple-hero simple-hero-module" style={{ "--hue": `var(--hue-${open.hue})` } as CSSProperties}>
          <button type="button" onClick={() => { params.delete("open"); setParams(params); }} className="simple-back">
            <ArrowLeft className="h-5 w-5" strokeWidth={2.4} /> {t("simple.backHome")}
          </button>
          <div className="mt-6 flex items-center gap-4 sm:gap-5">
            <span className="simple-badge h-16 w-16 rounded-[1.4rem] sm:h-20 sm:w-20 sm:rounded-[1.7rem]"><open.icon className="h-8 w-8 sm:h-10 sm:w-10" strokeWidth={1.8} /></span>
            <div className="min-w-0">
              <h1 className="font-display text-3xl leading-tight text-slate-900 sm:text-4xl"><Signature>{open.label}</Signature></h1>
              <p className="mt-1 text-base text-slate-500 sm:text-lg">{t("simple.pickOne")}</p>
            </div>
          </div>
        </section>
      ) : (
        <section className="simple-hero">
          <p className="simple-date">{date}</p>
          <h1 className="font-display mt-3 text-[2rem] leading-[1.1] text-slate-900 sm:text-5xl">
            <Signature>{t(greetingKey(now.getHours()), { name: first })}</Signature>
          </h1>
          <p className="mt-3 max-w-xl text-lg text-slate-500 sm:text-xl">{t("simple.intro")}</p>
          <label className="simple-search mt-7">
            <Search className="h-6 w-6 shrink-0 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("simple.searchPlaceholder")} aria-label={t("simple.search")}
              className="min-w-0 flex-1 bg-transparent text-lg text-slate-900 outline-none placeholder:text-slate-400" />
            {q && (
              <button type="button" onClick={() => setQ("")} aria-label={t("simple.clear")} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <X className="h-5 w-5" />
              </button>
            )}
          </label>
        </section>
      )}

      <div className="mt-8 flex justify-center sm:mt-10 sm:justify-end"><SizeSwitch size={size} onChange={setSize} /></div>
      {open ? (
        <TileGrid size={size} tiles={open.group!.items.map((i) => ({ id: i.id, to: linkOf(i.to), label: i.label, hint: i.hint, icon: i.icon, hue: open.hue }))} />
      ) : needle ? (
        found.length ? <TileGrid size={size} tiles={found} /> : (
          <p className="simple-empty">{t("simple.nothingFound", { q: q.trim() })}</p>
        )
      ) : (
        <>
          <TileGrid size={size} tiles={tiles} />
          {nav.account.length > 0 && (
            <section className="mt-12">
              <h2 className="mb-4 text-center text-sm font-semibold uppercase tracking-[0.16em] text-slate-400">{t("simple.accountAndSettings")}</h2>
              <div className="flex flex-wrap justify-center gap-3">
                {nav.account.flatMap((g) => g.items.slice(0, g.items.length > 1 ? 1 : undefined).map((i) => (
                  <Link key={i.id} to={i.to} className="simple-chip">
                    <g.icon className="h-5 w-5 text-slate-500" />
                    <span>{g.items.length > 1 ? g.label : i.label}</span>
                  </Link>
                )))}
                {!me?.hidden_screens?.includes("/me/appearance") && (
                  <Link to="/me/appearance" className="simple-chip">
                    <Palette className="h-5 w-5 text-slate-500" />
                    <span>{t("layout.myAppearance")}</span>
                  </Link>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function TileGrid({ tiles, size }: { tiles: Tile[]; size: TileSize }) {
  return (
    <ul role="list" data-tile-size={size} className={cx("simple-grid mt-6 sm:mt-8", `simple-grid-${size}`, size === "medium" && tiles.length <= 4 && "simple-grid-few")}>
      {tiles.map((x, n) => <li key={x.id} style={{ "--i": n } as CSSProperties}><BigTile tile={x} size={size} /></li>)}
    </ul>
  );
}

function BigTile({ tile, size }: { tile: Tile; size: TileSize }) {
  const t = useT();
  const Icon = tile.icon;
  if (size === "small") {
    // Small: icon and name only, many to a row, for people who know where things are.
    return (
      <Link to={tile.to} data-tile={tile.id} title={tile.hint || undefined} className="simple-tile simple-tile-small group" style={{ "--hue": `var(--hue-${tile.hue})` } as CSSProperties}>
        <span aria-hidden className="simple-glow" />
        <span className="simple-badge h-12 w-12 rounded-[1rem] sm:h-14 sm:w-14 sm:rounded-[1.15rem]">
          <Icon className="h-6 w-6 sm:h-7 sm:w-7" strokeWidth={1.8} />
        </span>
        <span className="mt-3 line-clamp-2 block text-[0.95rem] font-semibold leading-tight text-slate-900">{tile.label}</span>
      </Link>
    );
  }
  if (size === "large") {
    return (
      <Link to={tile.to} data-tile={tile.id} className="simple-tile simple-tile-large group" style={{ "--hue": `var(--hue-${tile.hue})` } as CSSProperties}>
        <span aria-hidden className="simple-glow" />
        <span className="simple-badge h-20 w-20 rounded-[1.6rem] sm:h-24 sm:w-24 sm:rounded-[1.9rem]">
          <Icon className="h-10 w-10 sm:h-12 sm:w-12" strokeWidth={1.7} />
        </span>
        <span className="mt-5 block text-2xl font-semibold leading-tight text-slate-900 sm:mt-6 sm:text-[1.7rem]">{tile.label}</span>
        {tile.hint && <span className="mt-2 line-clamp-3 block text-base leading-snug text-slate-500 sm:text-[1.05rem]">{tile.hint}</span>}
        <span className="simple-go text-base">
          {tile.count ? t("simple.pages", { count: tile.count }) : t("simple.open")}
          <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-0.5" strokeWidth={2.4} />
        </span>
      </Link>
    );
  }
  return (
    <Link to={tile.to} data-tile={tile.id} className="simple-tile group" style={{ "--hue": `var(--hue-${tile.hue})` } as CSSProperties}>
      <span aria-hidden className="simple-glow" />
      <span className="simple-badge h-16 w-16 rounded-[1.35rem] sm:h-[4.5rem] sm:w-[4.5rem] sm:rounded-[1.5rem]">
        <Icon className="h-8 w-8 sm:h-9 sm:w-9" strokeWidth={1.8} />
      </span>
      <span className="mt-4 block text-lg font-semibold leading-tight text-slate-900 sm:mt-5 sm:text-xl">{tile.label}</span>
      {tile.hint && <span className="mt-1.5 line-clamp-2 block text-sm leading-snug text-slate-500 sm:text-[0.95rem]">{tile.hint}</span>}
      <span className="simple-go">
        {tile.count ? t("simple.pages", { count: tile.count }) : t("simple.open")}
        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.4} />
      </span>
    </Link>
  );
}

/** Large, medium or small tiles: this person's choice, saved with their appearance. */
function useTileSize(): [TileSize, (s: TileSize) => void] {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const save = useMutation({
    mutationFn: (body: Schemas["MyAppearance"]) => call(api.PUT("/api/v1/auth/me/appearance", { body })),
    onSuccess: (m) => qc.setQueryData(keys.me, m),
  });
  const [mine, setMine] = useState<TileSize | null>(null);
  const size: TileSize = mine ?? me?.appearance?.tile_size ?? "medium";
  return [size, (next) => {
    setMine(next);
    if (me) save.mutate({ ...me.appearance, tile_size: next === "medium" ? null : next });
  }];
}

const SIZE_ICONS = { large: Square, medium: Grid2x2, small: Grid3x3 } as const;

/** Three big buttons above the tiles: Large, Medium, Small. */
export function SizeSwitch({ size, onChange }: { size: TileSize; onChange: (s: TileSize) => void }) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={t("simple.tileSize")} className="simple-sizes">
      {TILE_SIZES.map((id) => {
        const Icon = SIZE_ICONS[id];
        return (
          <button key={id} type="button" role="radio" aria-checked={size === id} data-size={id} onClick={() => onChange(id)}
            className={cx("simple-size", size === id && "simple-size-on")}>
            <Icon className="h-[18px] w-[18px]" strokeWidth={2} />{t(`simple.sizes.${id}`)}
          </button>
        );
      })}
    </div>
  );
}

/** The home route: the tiles in the simple view, the one-screen cockpit in the cockpit layout
 * (in both the dashboard opens at /?view=dashboard), the dashboard otherwise. */
export function HomeRoute({ dashboard }: { dashboard: React.ReactNode }) {
  const layout = useLayout();
  const [params] = useSearchParams();
  if (params.get("view") === "dashboard" || layout === "full") return <>{dashboard}</>;
  return layout === "cockpit" ? <CockpitHome /> : <SimpleHome />;
}
