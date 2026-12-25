import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { fontDef } from "@/app/fonts";
import { keys, useCurrentBranding, useMe } from "@/app/queries";
import { DARK_THEMES, MENU_WEIGHTS, THEMES, fontColorFor, fontColorsFor, menuMode, themeDef, themeMode, useThemePreview, type MenuWeight, type ThemeDef, type ThemeId, type ThemeMode } from "@/app/themes";
import { useT } from "@/i18n";
import { FontPicker, FontSample, ThemeThumb } from "@/modules/branding/AppearancePage";
import { dashViewOf, opsDashboard } from "@/modules/dashboard/dashView";
import { BANNER_SIZES, BANNER_STYLES, defaultBanner, type BannerSize, type BannerStyle } from "@/modules/dashboard/NocHero";
import { Check, LayoutDashboard, Moon, ShoppingBag, Sun, Users } from "lucide-react";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { LayoutThumb } from "@/app/simple/LayoutThumb";
import { LAYOUTS, type Layout, type TileSize } from "@/app/simple/simple";
import { SizeSwitch } from "@/app/simple/SimpleHome";

type Mine = Schemas["MyAppearance"];
type Font = NonNullable<Mine["font_body"]>;
type FontColor = NonNullable<Mine["font_color"]>;
type DashView = NonNullable<Mine["dashboard_view"]>;

/** Profile > My appearance: this person's own theme and fonts. Nobody else sees them. */
export function MyAppearancePage() {
  const t = useT();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  const preview = useThemePreview();
  const saved: Mine = me?.appearance ?? {};
  // null = follow the account.
  const [theme, setTheme] = useState<ThemeId | null | undefined>(undefined);
  const [fontBody, setFontBody] = useState<string | null>(null);
  const [fontHeading, setFontHeading] = useState<string | null>(null);
  const [fontColor, setFontColor] = useState<string | null>(null);
  const [menuColor, setMenuColor] = useState<string | null>(null);
  const [menuWeight, setMenuWeight] = useState<MenuWeight | null>(null);
  // Which set of themes is on show (light or dark); follows the chosen theme.
  const [tab, setTab] = useState<ThemeMode>("light");
  const [look, setLook] = useState<BannerStyle | null>(null);
  const [size, setSize] = useState<BannerSize | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [tileSize, setTileSize] = useState<TileSize | null>(null);
  const [dashView, setDashView] = useState<DashView | null>(null);
  const reset = (m: Mine) => {
    setTheme(m.theme ? themeDef(m.theme).id : null);
    setFontBody(m.font_body ?? null);
    setFontHeading(m.font_heading ?? null);
    setFontColor(m.font_color ?? null);
    setMenuColor(m.menu_color ?? null);
    setMenuWeight(m.menu_weight ?? null);
    setTab(themeMode(themeDef(m.theme)));
    setLook((m.dashboard_style as BannerStyle | null | undefined) ?? null);
    setSize((m.dashboard_size as BannerSize | null | undefined) ?? null);
    setLayout(m.layout ?? null);
    setTileSize(m.tile_size ?? null);
    setDashView(m.dashboard_view ?? null);
  };
  useEffect(() => { if (me && theme === undefined) reset(me.appearance ?? {}); }, [me, theme]);

  const accountTheme = themeDef(branding?.theme).id;
  const shownTheme = theme ?? accountTheme;
  const mode = themeMode(themeDef(shownTheme));
  const navMode = menuMode(themeDef(shownTheme));
  // A text colour made for the other mode is dropped when the theme switches between light and dark.
  const pickTheme = (id: ThemeId | null) => {
    setTheme(id);
    const m = themeMode(themeDef(id ?? accountTheme));
    if (fontColor && !fontColorFor(fontColor, m)) setFontColor(null);
    if (menuColor && !fontColorFor(menuColor, menuMode(themeDef(id ?? accountTheme)))) setMenuColor(null);
  };
  // Fonts left on "theme font": the chosen theme's own, or the account's when following it.
  const baseBody = theme ? themeDef(theme).fonts.body : branding?.font_body ?? themeDef(accountTheme).fonts.body;
  const baseHeading = theme ? themeDef(theme).fonts.heading : branding?.font_heading ?? themeDef(accountTheme).fonts.heading;

  useEffect(() => {
    if (theme === undefined || !branding) return;
    preview({ theme: shownTheme, font_body: fontBody ?? baseBody, font_heading: fontHeading ?? baseHeading, font_color: fontColor, menu_color: menuColor, menu_weight: menuWeight });
  }, [theme, shownTheme, fontBody, fontHeading, fontColor, menuColor, menuWeight, baseBody, baseHeading, branding, preview]);
  useEffect(() => () => preview(null), [preview]);

  const save = useMutation({
    mutationFn: (body: Mine) => call(api.PUT("/api/v1/auth/me/appearance", { body })),
    onSuccess: (m) => qc.setQueryData(keys.me, m),
  });

  if (!me || !branding || theme === undefined) return <Spinner />;
  const dirty = theme !== (saved.theme ? themeDef(saved.theme).id : null)
    || fontBody !== (saved.font_body ?? null) || fontHeading !== (saved.font_heading ?? null)
    || fontColor !== (saved.font_color ?? null)
    || menuColor !== (saved.menu_color ?? null) || menuWeight !== (saved.menu_weight ?? null)
    || look !== (saved.dashboard_style ?? null) || size !== (saved.dashboard_size ?? null)
    || layout !== (saved.layout ?? null) || tileSize !== (saved.tile_size ?? null)
    || dashView !== (saved.dashboard_view ?? null);
  const following = theme === null && fontBody === null && fontHeading === null && fontColor === null && menuColor === null && menuWeight === null && look === null && size === null && layout === null && tileSize === null && dashView === null;
  const body: Mine = { theme: theme as Mine["theme"], font_body: fontBody as Font | null, font_heading: fontHeading as Font | null, font_color: fontColor as FontColor | null, menu_color: menuColor as FontColor | null, menu_weight: menuWeight, dashboard_style: look, dashboard_size: size, layout, tile_size: tileSize, dashboard_view: dashView, dashboard_hidden: saved.dashboard_hidden ?? null };
  const bannerDefault = defaultBanner(shownTheme);
  // The key view has no banner: picking one opens the dashboard that shows it.
  const hasViews = opsDashboard(me);
  const showBanner = () => { if (hasViews) setDashView("full"); };
  const themeCard = (th: ThemeDef) => (
    <button key={th.id} type="button" role="radio" aria-checked={theme === th.id} onClick={() => pickTheme(th.id)}
      className={cx("rounded-xl border bg-white p-3 text-left transition",
        theme === th.id ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
      <ThemeThumb t={th} />
      <div className="mt-3 font-medium text-slate-900">{t(`themes.${th.id}.name`)}</div>
      <p className="mt-1 text-xs leading-snug text-slate-500">{t(`themes.${th.id}.description`)}</p>
    </button>
  );

  return (
    <>
      <PageHeader
        title={t("myAppearance.title")}
        subtitle={t("myAppearance.subtitle")}
        actions={
          <>
            {dirty && <Button variant="secondary" onClick={() => reset(saved)}>{t("common.discard")}</Button>}
            <Button busy={save.isPending} disabled={!dirty} onClick={() => save.mutate(body)}>{t("myAppearance.save")}</Button>
          </>
        }
      />
      {save.error && <div className="mb-4"><Alert>{save.error.message}</Alert></div>}
      {save.isSuccess && !dirty && <div className="mb-4"><Alert tone="success">{t("myAppearance.saved")}</Alert></div>}

      <div className="mb-6">
        <LayoutPicker value={layout} onChange={setLayout} accountView={me.home_view ?? "full"} locked={!!me.home_view_locked}
          tileSize={tileSize ?? "medium"} onTileSize={(v) => setTileSize(v === "medium" ? null : v)} />
      </div>

      <Card title={t("appearance.theme")}>
        <div className="-mt-1 mb-5 flex flex-wrap items-center gap-x-5 gap-y-3">
          <div role="tablist" aria-label={t("appearance.theme")} className="inline-flex rounded-xl bg-slate-100 p-1 ring-1 ring-slate-200">
            {(["light", "dark"] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={tab === m} onClick={() => setTab(m)}
                className={cx("inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-medium transition",
                  tab === m ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800")}>
                {m === "light" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                {t(m === "light" ? "myAppearance.modeLight" : "myAppearance.modeDark")}
                {mode === m && <span className="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />}
              </button>
            ))}
          </div>
          <p className="min-w-0 flex-1 text-sm text-slate-500">{t(tab === "dark" ? "myAppearance.darkNote" : "myAppearance.modeIntro")}</p>
        </div>
        <div role="radiogroup" aria-label={t("appearance.theme")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tab === "light" ? (
            <>
              <button type="button" role="radio" aria-checked={theme === null} onClick={() => pickTheme(null)}
                className={cx("rounded-xl border bg-white p-3 text-left transition",
                  theme === null ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                <ThemeThumb t={themeDef(accountTheme)} />
                <div className="mt-3 font-medium text-slate-900">{t("myAppearance.accountDefault")}</div>
                <p className="mt-1 text-xs leading-snug text-slate-500">{t("myAppearance.accountDefaultText", { theme: t(`themes.${accountTheme}.name`) })}</p>
              </button>
              {THEMES.map(themeCard)}
            </>
          ) : DARK_THEMES.map(themeCard)}
        </div>
      </Card>

      <div className="mt-6">
        <Card title={t("appearance.fonts")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">
            {t("myAppearance.fontsIntro", { heading: fontDef(baseHeading)?.name, body: fontDef(baseBody)?.name })}
          </p>
          <FontSample body={fontBody ?? baseBody} heading={fontHeading ?? baseHeading} />
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <FontPicker label={t("appearance.headings")} value={fontHeading} themeFont={baseHeading} disabled={false} onChange={setFontHeading} sample="Aa" />
            <FontPicker label={t("appearance.bodyText")} value={fontBody} themeFont={baseBody} disabled={false} onChange={setFontBody} sample="Aa" />
          </div>
        </Card>
      </div>
      <div className="mt-6">
        <Card title={t("myAppearance.textColour")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">
            {t("myAppearance.textColourIntro", { mode: t(mode === "dark" ? "myAppearance.textColourDark" : "myAppearance.textColourLight") })}
          </p>
          <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,22rem)]">
            <div role="radiogroup" aria-label={t("myAppearance.textColour")} className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
              <InkSwatch on={fontColor === null} onClick={() => setFontColor(null)} label={t("myAppearance.themeInk")}
                color={themeDef(shownTheme).preview.ink} paper={themeDef(shownTheme).preview.surface} />
              {fontColorsFor(mode).map((c) => (
                <InkSwatch key={c.id} on={fontColor === c.id} onClick={() => setFontColor(c.id)} label={t(`myAppearance.colours.${c.id}`)}
                  color={c.color} paper={themeDef(shownTheme).preview.surface} />
              ))}
            </div>
            <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
              <div className="font-display text-lg leading-tight text-slate-900">{t("myAppearance.sample")}</div>
              <p className="mt-1.5 text-sm text-slate-700">{t("myAppearance.sampleText")}</p>
              <p className="mt-2 text-xs text-slate-400">{fontDef(fontBody ?? baseBody)?.name} · {fontDef(fontHeading ?? baseHeading)?.name}</p>
            </div>
          </div>
        </Card>
      </div>
      <div className="mt-6">
        <Card title={t("myAppearance.menu")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">
            {t("myAppearance.menuIntro", { mode: t(navMode === "dark" ? "myAppearance.textColourDark" : "myAppearance.textColourLight") })}
          </p>
          <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,22rem)]">
            <div className="min-w-0 space-y-5">
              <div>
                <div className="mb-3 text-sm font-medium text-slate-800">{t("myAppearance.menuColour")}</div>
                <div role="radiogroup" aria-label={t("myAppearance.menuColour")} className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
                  <InkSwatch on={menuColor === null} onClick={() => setMenuColor(null)} label={t("myAppearance.themeInk")}
                    color={themeDef(shownTheme).preview.navInk} paper={themeDef(shownTheme).preview.nav} />
                  {fontColorsFor(navMode).map((c) => (
                    <InkSwatch key={c.id} on={menuColor === c.id} onClick={() => setMenuColor(c.id)} label={t(`myAppearance.colours.${c.id}`)}
                      color={c.color} paper={themeDef(shownTheme).preview.nav} />
                  ))}
                </div>
              </div>
              <div className="border-t border-slate-100 pt-5">
                <div className="mb-3 text-sm font-medium text-slate-800">{t("myAppearance.menuWeight")}</div>
                <div role="radiogroup" aria-label={t("myAppearance.menuWeight")} className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:max-w-2xl">
                  {MENU_WEIGHTS.map((w) => {
                    const on = (menuWeight ?? "medium") === w.id;
                    return (
                      <button key={w.id} type="button" role="radio" aria-checked={on} onClick={() => setMenuWeight(w.id === "medium" ? null : w.id)}
                        className={cx("flex flex-col items-start rounded-xl border bg-white px-3 py-2.5 text-left transition", on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                        <span className="text-base leading-tight text-slate-900" style={{ fontWeight: w.weight }}>{t("layout.dashboard")}</span>
                        <span className="mt-1 text-xs text-slate-500">{t(`myAppearance.weights.${w.id}`)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <MenuSample theme={themeDef(shownTheme)} ink={fontColorFor(menuColor, navMode)?.color}
              weight={MENU_WEIGHTS.find((w) => w.id === (menuWeight ?? "medium"))!.weight}
              labels={[t("layout.dashboard"), t("myAppearance.menuSampleCustomers"), t("myAppearance.menuSampleOrders")]} />
          </div>
        </Card>
      </div>
      {hasViews && (
        <div className="mt-6">
          <Card title={t("myAppearance.dashView.title")}>
            <p className="-mt-1 mb-5 text-sm text-slate-500">{t("myAppearance.dashView.intro")}</p>
            <div role="radiogroup" aria-label={t("myAppearance.dashView.title")} className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
              {(["key", "full"] as const).map((id) => {
                const on = (dashView ?? dashViewOf({ ...me, appearance: { ...me.appearance, dashboard_view: null } })) === id;
                return (
                  <button key={id} type="button" role="radio" aria-checked={on} onClick={() => setDashView(id)}
                    className={cx("flex items-center gap-3 rounded-xl border bg-white p-3 text-left transition", on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                    <DashThumb view={id} />
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-900">{t(`myAppearance.dashView.${id}.name`)}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-slate-500">{t(`myAppearance.dashView.${id}.text`)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>
        </div>
      )}
      <div className="mt-6">
        <Card title={t("myAppearance.banner")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">{t("myAppearance.bannerIntro")}{hasViews && ` ${t("myAppearance.bannerFull")}`}</p>
          <div role="radiogroup" aria-label={t("myAppearance.banner")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            {BANNER_STYLES.map((id) => {
              const on = (look ?? bannerDefault) === id;
              return (
                <button key={id} type="button" role="radio" aria-checked={on} onClick={() => { setLook(id === bannerDefault ? null : id); showBanner(); }}
                  className={cx("flex flex-col rounded-xl border bg-white p-2.5 text-left transition", on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                  <BannerThumb look={id} />
                  <div className="mt-2.5 px-0.5 font-medium text-slate-900">{t(`myAppearance.looks.${id}.name`)}</div>
                  <p className="mt-0.5 px-0.5 text-xs leading-snug text-slate-500">{t(`myAppearance.looks.${id}.text`)}</p>
                </button>
              );
            })}
          </div>
          <div className="mt-6 border-t border-slate-100 pt-5">
            <div className="mb-3 text-sm font-medium text-slate-800">{t("myAppearance.bannerSize")}</div>
            <div role="radiogroup" aria-label={t("myAppearance.bannerSize")} className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
              {BANNER_SIZES.map((id) => {
                const on = (size ?? "full") === id;
                return (
                  <button key={id} type="button" role="radio" aria-checked={on} onClick={() => { setSize(id === "full" ? null : id); showBanner(); }}
                    className={cx("flex items-center gap-3 rounded-xl border bg-white p-3 text-left transition", on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                    <SizeThumb size={id} look={look ?? bannerDefault} />
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-900">{t(`myAppearance.sizes.${id}.name`)}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-slate-500">{t(`myAppearance.sizes.${id}.text`)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </Card>
      </div>
      {!following && (
        <p className="mt-4 text-sm text-slate-500">
          <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => { setTheme(null); setFontBody(null); setFontHeading(null); setFontColor(null); setMenuColor(null); setMenuWeight(null); setTab("light"); setLook(null); setSize(null); setLayout(null); setTileSize(null); setDashView(null); }}>
            {t("myAppearance.backToDefault")}
          </button>
        </p>
      )}
    </>
  );
}

/** Full menu or simple view (big tiles, no menu). Locked by the account above: shown, not changeable. */
function LayoutPicker({ value, onChange, accountView, locked, tileSize, onTileSize }: {
  value: Layout | null; onChange: (v: Layout | null) => void; accountView: Layout; locked: boolean; tileSize: TileSize; onTileSize: (v: TileSize) => void;
}) {
  const t = useT();
  const shown: Layout = locked ? accountView : value ?? accountView;
  return (
    <Card title={t("myAppearance.layout")}>
      <p className="-mt-1 mb-5 text-sm text-slate-500">
        {locked ? t("myAppearance.layoutLocked", { view: t(`myAppearance.layouts.${accountView}.name`) }) : t("myAppearance.layoutIntro")}
      </p>
      <div role="radiogroup" aria-label={t("myAppearance.layout")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:max-w-5xl">
        {LAYOUTS.map((id) => {
          const on = shown === id;
          return (
            <button key={id} type="button" role="radio" aria-checked={on} disabled={locked} data-layout-choice={id}
              onClick={() => onChange(id === accountView ? null : id)}
              className={cx("rounded-xl border bg-white p-3 text-left transition disabled:cursor-not-allowed",
                on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300", locked && !on && "opacity-50")}>
              <LayoutThumb layout={id} />
              <div className="mt-3 flex items-center gap-2 font-medium text-slate-900">
                {t(`myAppearance.layouts.${id}.name`)}
                {id === accountView && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[0.7rem] font-medium text-slate-500">{t("myAppearance.layoutAccount")}</span>}
              </div>
              <p className="mt-1 text-xs leading-snug text-slate-500">{t(`myAppearance.layouts.${id}.text`)}</p>
            </button>
          );
        })}
      </div>
      {shown === "simple" && (
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-5" data-tile-size-choice>
          <span className="text-sm font-medium text-slate-800">{t("simple.tileSize")}</span>
          <SizeSwitch size={tileSize} onChange={onTileSize} />
        </div>
      )}
    </Card>
  );
}

/** A small painted preview of a dashboard banner look. */
/** A tiny picture of each dashboard view: one screen of tiles, or a long page. */
function DashThumb({ view }: { view: DashView }) {
  return (
    <span aria-hidden className="flex h-14 w-20 shrink-0 flex-col gap-[3px] overflow-hidden rounded-lg bg-slate-100 p-1.5 ring-1 ring-slate-200">
      {view === "key" ? (
        <>
          <span className="grid h-3.5 grid-cols-5 gap-[3px]">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="rounded-[2px] bg-white" />)}</span>
          <span className="grid flex-1 grid-cols-3 gap-[3px]">{[0, 1, 2].map((i) => <span key={i} className="rounded-[2px] bg-white" />)}</span>
        </>
      ) : (
        <>
          <span className="h-4 shrink-0 rounded-[2px] bg-brand/60" />
          <span className="grid h-2.5 shrink-0 grid-cols-6 gap-[2px]">{[0, 1, 2, 3, 4, 5].map((i) => <span key={i} className="rounded-[2px] bg-white" />)}</span>
          <span className="h-3 shrink-0 rounded-[2px] bg-white" />
          <span className="h-3 shrink-0 rounded-[2px] bg-white" />
        </>
      )}
    </span>
  );
}

function BannerThumb({ look }: { look: BannerStyle }) {
  return (
    <div data-look={look} className="salon relative h-24 overflow-hidden rounded-lg">
      <div className="absolute inset-[4px] rounded-md ring-1 ring-[var(--s-frame)]" />
      <div className="relative p-3">
        <div className="h-1 w-8 rounded-full bg-[var(--s-accent)]" />
        <div className="font-display mt-1.5 text-sm leading-none text-[var(--s-text)]">Good evening</div>
        <div className="mt-3 flex items-center gap-1.5">
          {[0, 1, 2].map((i) => (
            <span key={i} className="flex items-center gap-1.5">
              <span className="salon-medal h-4 w-4 rounded-full" />
              {i < 2 && <span className="h-px w-4 bg-[var(--s-accent)] opacity-60" />}
            </span>
          ))}
        </div>
        <div className="mt-2.5 flex gap-1">
          <span className="salon-gold h-2.5 w-9 rounded-full" />
          <span className="salon-ghost h-2.5 w-7 rounded-full" />
        </div>
      </div>
    </div>
  );
}

/** The banner's height at a glance, painted in the chosen look. */
function SizeThumb({ size, look }: { size: BannerSize; look: BannerStyle }) {
  return (
    <div className="flex h-14 w-20 shrink-0 flex-col gap-1 rounded-md bg-slate-50 p-1.5 ring-1 ring-slate-200">
      <div data-look={look} className={cx("salon rounded", size === "full" ? "h-7" : "h-3")} />
      <div className="h-1.5 rounded-sm bg-slate-200" />
      <div className="h-1.5 w-2/3 rounded-sm bg-slate-200" />
    </div>
  );
}

/** A small menu painted in the theme's menu colours, with this person's colour and weight. */
function MenuSample({ theme, ink, weight, labels }: { theme: ThemeDef; ink?: string; weight: number; labels: string[] }) {
  const p = theme.preview;
  const color = ink ?? p.navInk;
  const icons = [LayoutDashboard, Users, ShoppingBag];
  return (
    <div className="self-start rounded-xl p-3 ring-1 ring-slate-200" style={{ background: p.nav }} aria-hidden>
      {labels.map((label, n) => {
        const Icon = icons[n]!;
        return (
          <div key={label} className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[0.875rem]"
            style={{ color, fontWeight: weight, background: n === 0 ? "color-mix(in srgb, currentColor 9%, transparent)" : undefined }}>
            <Icon className="h-[18px] w-[18px] shrink-0" style={{ opacity: n === 0 ? 1 : 0.62 }} />
            <span className="truncate">{label}</span>
          </div>
        );
      })}
    </div>
  );
}

/** One text colour: an "Aa" in that colour on the theme's own card colour. */
function InkSwatch({ on, onClick, label, color, paper }: { on: boolean; onClick: () => void; label: string; color: string; paper: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onClick}
      className={cx("group flex flex-col items-center gap-2 rounded-xl border bg-white p-2.5 text-center transition",
        on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
      <span className="relative flex h-12 w-full items-center justify-center rounded-lg ring-1 ring-black/10" style={{ background: paper }}>
        <span className="font-display text-xl font-semibold" style={{ color }}>Aa</span>
        <span className="absolute bottom-1.5 right-1.5 h-2.5 w-2.5 rounded-full ring-1 ring-black/15" style={{ background: color }} />
        {on && <Check className="absolute left-1.5 top-1.5 h-3.5 w-3.5 text-brand" />}
      </span>
      <span className="text-xs font-medium leading-tight text-slate-700">{label}</span>
    </button>
  );
}
