import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { fontDef } from "@/app/fonts";
import { keys, useCurrentBranding, useMe } from "@/app/queries";
import { THEMES, themeDef, useThemePreview, type ThemeId } from "@/app/themes";
import { useT } from "@/i18n";
import { FontPicker, FontSample, ThemeThumb } from "@/modules/branding/AppearancePage";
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
  const reset = (m: Mine) => {
    setTheme(m.theme ? themeDef(m.theme).id : null);
    setFontBody(m.font_body ?? null);
    setFontHeading(m.font_heading ?? null);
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
    || fontBody !== (saved.font_body ?? null) || fontHeading !== (saved.font_heading ?? null);
  const following = theme === null && fontBody === null && fontHeading === null;
  const body: Mine = { theme: theme as Mine["theme"], font_body: fontBody as Font | null, font_heading: fontHeading as Font | null };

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
      {!following && (
        <p className="mt-4 text-sm text-slate-500">
          <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => { setTheme(null); setFontBody(null); setFontHeading(null); }}>
            {t("myAppearance.backToDefault")}
          </button>
        </p>
      )}
    </>
  );
}
