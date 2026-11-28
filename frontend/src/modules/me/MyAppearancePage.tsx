import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { fontDef } from "@/app/fonts";
import { keys, useCurrentBranding, useMe } from "@/app/queries";
import { THEMES, themeDef, useThemePreview, type ThemeId } from "@/app/themes";
import { useT } from "@/i18n";
import { FontPicker, FontSample, ThemeThumb } from "@/modules/branding/AppearancePage";
import { BANNER_SIZES, BANNER_STYLES, type BannerSize, type BannerStyle } from "@/modules/dashboard/NocHero";
import { Alert, Button, Card, Spinner, cx } from "@/ui";

type Mine = Schemas["MyAppearance"];
type Font = NonNullable<Mine["font_body"]>;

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
  const [look, setLook] = useState<BannerStyle | null>(null);
  const [size, setSize] = useState<BannerSize | null>(null);
  const reset = (m: Mine) => {
    setTheme(m.theme ? themeDef(m.theme).id : null);
    setFontBody(m.font_body ?? null);
    setFontHeading(m.font_heading ?? null);
    setLook((m.dashboard_style as BannerStyle | null | undefined) ?? null);
    setSize((m.dashboard_size as BannerSize | null | undefined) ?? null);
  };
  useEffect(() => { if (me && theme === undefined) reset(me.appearance ?? {}); }, [me, theme]);

  const accountTheme = themeDef(branding?.theme).id;
  const shownTheme = theme ?? accountTheme;
  // Fonts left on "theme font": the chosen theme's own, or the account's when following it.
  const baseBody = theme ? themeDef(theme).fonts.body : branding?.font_body ?? themeDef(accountTheme).fonts.body;
  const baseHeading = theme ? themeDef(theme).fonts.heading : branding?.font_heading ?? themeDef(accountTheme).fonts.heading;

  useEffect(() => {
    if (theme === undefined || !branding) return;
    preview({ theme: shownTheme, font_body: fontBody ?? baseBody, font_heading: fontHeading ?? baseHeading });
  }, [theme, shownTheme, fontBody, fontHeading, baseBody, baseHeading, branding, preview]);
  useEffect(() => () => preview(null), [preview]);

  const save = useMutation({
    mutationFn: (body: Mine) => call(api.PUT("/api/v1/auth/me/appearance", { body })),
    onSuccess: (m) => qc.setQueryData(keys.me, m),
  });

  if (!me || !branding || theme === undefined) return <Spinner />;
  const dirty = theme !== (saved.theme ? themeDef(saved.theme).id : null)
    || fontBody !== (saved.font_body ?? null) || fontHeading !== (saved.font_heading ?? null)
    || look !== (saved.dashboard_style ?? null) || size !== (saved.dashboard_size ?? null);
  const following = theme === null && fontBody === null && fontHeading === null && look === null && size === null;
  const body: Mine = { theme: theme as Mine["theme"], font_body: fontBody as Font | null, font_heading: fontHeading as Font | null, dashboard_style: look, dashboard_size: size };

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

      <Card title={t("appearance.theme")}>
        <div role="radiogroup" aria-label={t("appearance.theme")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <button type="button" role="radio" aria-checked={theme === null} onClick={() => setTheme(null)}
            className={cx("rounded-xl border bg-white p-3 text-left transition",
              theme === null ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
            <ThemeThumb t={themeDef(accountTheme)} />
            <div className="mt-3 font-medium text-slate-900">{t("myAppearance.accountDefault")}</div>
            <p className="mt-1 text-xs leading-snug text-slate-500">{t("myAppearance.accountDefaultText", { theme: t(`themes.${accountTheme}.name`) })}</p>
          </button>
          {THEMES.map((th) => (
            <button key={th.id} type="button" role="radio" aria-checked={theme === th.id} onClick={() => setTheme(th.id)}
              className={cx("rounded-xl border bg-white p-3 text-left transition",
                theme === th.id ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
              <ThemeThumb t={th} />
              <div className="mt-3 font-medium text-slate-900">{t(`themes.${th.id}.name`)}</div>
              <p className="mt-1 text-xs leading-snug text-slate-500">{t(`themes.${th.id}.description`)}</p>
            </button>
          ))}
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
        <Card title={t("myAppearance.banner")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">{t("myAppearance.bannerIntro")}</p>
          <div role="radiogroup" aria-label={t("myAppearance.banner")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            {BANNER_STYLES.map((id) => {
              const on = (look ?? "ivory") === id;
              return (
                <button key={id} type="button" role="radio" aria-checked={on} onClick={() => setLook(id === "ivory" ? null : id)}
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
                  <button key={id} type="button" role="radio" aria-checked={on} onClick={() => setSize(id === "full" ? null : id)}
                    className={cx("flex items-center gap-3 rounded-xl border bg-white p-3 text-left transition", on ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                    <SizeThumb size={id} look={look ?? "ivory"} />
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
          <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => { setTheme(null); setFontBody(null); setFontHeading(null); setLook(null); setSize(null); }}>
            {t("myAppearance.backToDefault")}
          </button>
        </p>
      )}
    </>
  );
}

/** A small painted preview of a dashboard banner look. */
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
