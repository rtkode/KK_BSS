import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, call, type Branding, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { FONTS, fontDef, loadFont, type FontDef } from "@/app/fonts";
import { keys, useMe } from "@/app/queries";
import { LOGIN_LAYOUTS, THEMES, loginLayoutFor, themeDef, useThemePreview, type LoginLayout, type LightThemeId, type ThemeDef } from "@/app/themes";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { DotGlobe, SignalDots, composed, customFor } from "@/modules/auth/TeleAuth";
import { LoginCustomizer, NO_CUSTOM, type LoginCustom } from "./LoginCustomizer";

/** Settings > Appearance: pick a theme, fonts and how the sign-in page is laid out. */
export function AppearancePage() {
  const t = useT();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const canEdit = !!me?.permissions.includes("branding.manage");
  const branding = useQuery({ queryKey: keys.branding, queryFn: () => call(api.GET("/api/v1/branding")) });
  const preview = useThemePreview();

  const [theme, setTheme] = useState<LightThemeId | null>(null);
  // null = follow the theme's own sign-in layout.
  const [layout, setLayout] = useState<LoginLayout | null | undefined>(undefined);
  // null = the theme's own font.
  const [fontBody, setFontBody] = useState<string | null>(null);
  const [fontHeading, setFontHeading] = useState<string | null>(null);
  // As picked; `fitted` below is what the chosen sign-in style takes of it.
  const [custom, setCustom] = useState<LoginCustom>(NO_CUSTOM);
  const reset = (b: Branding) => {
    setCustom(b.login_custom ?? NO_CUSTOM);
    setTheme(themeDef(b.theme).id as LightThemeId); // an account theme is always a light one
    setLayout(b.login_layout ?? null);
    setFontBody(b.font_body ?? null);
    setFontHeading(b.font_heading ?? null);
  };
  useEffect(() => {
    if (branding.data && theme === null) reset(branding.data);
  }, [branding.data, theme]);

  // Try the choice on the whole screen; drop the trial when leaving the page.
  useEffect(() => { if (theme) preview({ theme, font_body: fontBody, font_heading: fontHeading }); }, [theme, fontBody, fontHeading, preview]);
  useEffect(() => () => preview(null), [preview]);

  const save = useMutation({
    mutationFn: (body: Schemas["AppearanceUpdate"]) => call(api.PUT("/api/v1/branding/appearance", { body })),
    onSuccess: (b: Branding) => {
      qc.setQueryData(keys.branding, b);
      qc.setQueryData(keys.currentBranding, b);
      qc.invalidateQueries({ queryKey: keys.publicBranding });
    },
  });

  if (branding.isPending || theme === null || layout === undefined) return <Spinner />;
  if (branding.error) return <Alert>{branding.error.message}</Alert>;

  const effective = loginLayoutFor(theme, layout);
  const saved = branding.data;
  const fitted = customFor(custom, effective);
  const savedCustom = customFor(saved.login_custom ?? NO_CUSTOM, loginLayoutFor(saved.theme, saved.login_layout));
  const dirty = theme !== themeDef(saved.theme).id || layout !== (saved.login_layout ?? null)
    || fontBody !== (saved.font_body ?? null) || fontHeading !== (saved.font_heading ?? null)
    || JSON.stringify(fitted) !== JSON.stringify(savedCustom);
  const updateBranding = (b: Branding) => {
    // A new photo is saved straight away; keep any unsaved choices on screen.
    qc.setQueryData(keys.branding, b);
    qc.setQueryData(keys.currentBranding, b);
    qc.invalidateQueries({ queryKey: keys.publicBranding });
  };

  return (
    <>
      <PageHeader
        title={t("appearance.title")}
        subtitle={t("appearance.subtitle", { account: me?.tenant_name ?? t("branding.yourAccount") })}
        actions={canEdit ? (
          <>
            {dirty && <Button variant="secondary" onClick={() => reset(saved)}>{t("common.discard")}</Button>}
            <Button busy={save.isPending} disabled={!dirty} onClick={() => save.mutate({ theme, login_layout: layout, font_body: fontBody as Font | null, font_heading: fontHeading as Font | null, login_custom: fitted })}>{t("appearance.save")}</Button>
          </>
        ) : undefined}
      />
      {save.error && <div className="mb-4"><Alert>{save.error.message}</Alert></div>}
      {save.isSuccess && !dirty && <div className="mb-4"><Alert tone="success">{t("appearance.saved")}</Alert></div>}

      <Card title={t("appearance.theme")}>
        <div role="radiogroup" aria-label={t("appearance.theme")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {THEMES.map((th) => (
            <button key={th.id} type="button" role="radio" aria-checked={theme === th.id} disabled={!canEdit}
              onClick={() => setTheme(th.id)}
              className={cx(
                "group rounded-xl border bg-white p-3 text-left transition disabled:cursor-default",
                theme === th.id ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300",
              )}>
              <ThemeThumb t={th} />
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="font-medium text-slate-900">{t(`themes.${th.id}.name`)}</span>
                {themeDef(branding.data.theme).id === th.id && <span className="text-[0.7rem] font-medium uppercase tracking-wider text-slate-400">{t("appearance.current")}</span>}
              </div>
              <p className="mt-1 text-xs leading-snug text-slate-500">{t(`themes.${th.id}.description`)}</p>
            </button>
          ))}
        </div>
      </Card>

      <div className="mt-6">
        <Card title={t("appearance.fonts")}>
          <p className="-mt-1 mb-5 text-sm text-slate-500">
            {t("appearance.fontsIntro", { theme: t(`themes.${themeDef(theme).id}.name`), heading: fontDef(themeDef(theme).fonts.heading)?.name, body: fontDef(themeDef(theme).fonts.body)?.name })}
          </p>
          <FontSample body={fontBody ?? themeDef(theme).fonts.body} heading={fontHeading ?? themeDef(theme).fonts.heading} />
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <FontPicker label={t("appearance.headings")} value={fontHeading} themeFont={themeDef(theme).fonts.heading} disabled={!canEdit} onChange={setFontHeading} sample="Aa" />
            <FontPicker label={t("appearance.bodyText")} value={fontBody} themeFont={themeDef(theme).fonts.body} disabled={!canEdit} onChange={setFontBody} sample="Aa" />
          </div>
        </Card>
      </div>

      <div className="mt-6">
        <Card title={t("appearance.signInPage")}>
          <p className="-mt-1 mb-4 text-sm text-slate-500">
            {t("appearance.layoutIntro")}
          </p>
          <div role="radiogroup" aria-label={t("appearance.signInLayout")} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <LayoutOption selected={layout === null} disabled={!canEdit} onClick={() => setLayout(null)}
              name={t("appearance.themeDefault")} description={t("appearance.themeUses", { theme: t(`themes.${themeDef(theme).id}.name`), layout: t(`loginLayouts.${themeDef(theme).login}.name`) })}>
              <LayoutThumb layout={themeDef(theme).login} />
            </LayoutOption>
            {LOGIN_LAYOUTS.map((l) => (
              <LayoutOption key={l.id} selected={layout === l.id} disabled={!canEdit} onClick={() => setLayout(l.id)} name={t(`loginLayouts.${l.id}.name`)} description={t(`loginLayouts.${l.id}.description`)}>
                <LayoutThumb layout={l.id} />
              </LayoutOption>
            ))}
          </div>
          <p className="mt-4 text-xs text-slate-500">
            {t("appearance.inEffect")} <span className="font-medium text-slate-700">{t(`loginLayouts.${effective}.name`)}</span>.
            {" "}{t("appearance.headlineFrom")}
          </p>
        </Card>
      </div>

      <div className="mt-6">
        <LoginCustomizer branding={saved} layout={effective} custom={fitted}
          onChange={(c) => setCustom({ ...c, made_for: composed(effective) })} onBranding={updateBranding} canEdit={canEdit} />
      </div>
    </>
  );
}

type Font = NonNullable<Schemas["AppearanceUpdate"]["font_body"]>;

/** A short specimen of the chosen pair, as it will look on a page. */
export function FontSample({ body, heading }: { body: string; heading: string }) {
  const t = useT();
  const b = fontDef(body), h = fontDef(heading);
  useEffect(() => { void loadFont(body); void loadFont(heading); }, [body, heading]);
  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-gradient-to-br from-slate-50 to-white p-6">
      <div aria-hidden className="brand-tile absolute -right-10 -top-10 h-40 w-40 rounded-full opacity-[0.12] blur-2xl" />
      <p className="text-brand-ink text-[0.7rem] font-semibold uppercase tracking-[0.16em]" style={{ fontFamily: b?.stack }}>{t("common.preview")}</p>
      <p className="mt-2 text-[2rem] leading-tight text-slate-900" style={{ fontFamily: h?.stack, fontWeight: h?.category === "serif" ? 500 : 650, letterSpacing: "-0.02em" }}>
        {t("appearance.sampleHeading")}
      </p>
      <p className="mt-2 max-w-xl text-[0.95rem] leading-relaxed text-slate-600" style={{ fontFamily: b?.stack }}>
        {t("appearance.sampleText")} 0123456789
      </p>
      <p className="mt-4 text-xs text-slate-400" style={{ fontFamily: b?.stack }}>{h?.name} · {b?.name}</p>
    </div>
  );
}

/** A grid of fonts, each shown in its own face. `null` = the theme's font. */
export function FontPicker({ label, value, themeFont, disabled, onChange, sample }: {
  label: string; value: string | null; themeFont: string; disabled: boolean; onChange: (v: string | null) => void; sample: string;
}) {
  const t = useT();
  const [filter, setFilter] = useState<"all" | "sans" | "serif">("all");
  // Load every font's regular weight so each option previews in its own face.
  useEffect(() => { FONTS.forEach((f) => void loadFont(f.id, true)); }, []);
  const list = useMemo(() => FONTS.filter((f) => filter === "all" || f.category === filter), [filter]);
  const theme = fontDef(themeFont);
  const option = (id: string | null, f: FontDef | undefined, name: string, note: string) => {
    const selected = value === id;
    return (
      <button key={id ?? "theme"} type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={() => onChange(id)}
        className={cx(
          "group relative flex items-center gap-3 rounded-xl border bg-white p-2.5 text-left transition disabled:cursor-default",
          selected ? "border-brand ring-2 ring-brand/25" : "border-slate-200 hover:border-slate-300 hover:shadow-sm",
        )}>
        <span className={cx("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-xl text-slate-900", selected ? "brand-tile-soft" : "bg-slate-50")}
          style={{ fontFamily: f?.stack, fontWeight: 500 }}>{sample}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.95rem] text-slate-900" style={{ fontFamily: f?.stack, fontWeight: 500 }}>{name}</span>
          <span className="block truncate text-xs text-slate-500">{note}</span>
        </span>
        {selected && <span className="brand-tile flex h-5 w-5 items-center justify-center rounded-full text-white"><Check className="h-3 w-3" strokeWidth={3} /></span>}
      </button>
    );
  };
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-slate-800">{label}</h3>
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
          {(["all", "sans", "serif"] as const).map((k) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={cx("rounded-md px-2.5 py-1 transition", filter === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`appearance.filter.${k}`)}
            </button>
          ))}
        </div>
      </div>
      <div role="radiogroup" aria-label={t("appearance.fontOf", { label })} className="grid max-h-[420px] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
        {option(null, theme, t("appearance.themeFont"), t("appearance.fromTheme", { name: theme?.name ?? "" }))}
        {list.map((f) => option(f.id, f, f.name, t(`fonts.${f.id}`)))}
      </div>
    </div>
  );
}

function LayoutOption({ selected, disabled, onClick, name, description, children }: {
  selected: boolean; disabled: boolean; onClick: () => void; name: string; description: string; children: React.ReactNode;
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onClick}
      className={cx(
        "rounded-xl border bg-white p-3 text-left transition disabled:cursor-default",
        selected ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300",
      )}>
      {children}
      <p className="mt-3 text-sm font-medium text-slate-900">{name}</p>
      <p className="mt-0.5 text-xs leading-snug text-slate-500">{description}</p>
    </button>
  );
}

/** Black or white, whichever shows on this tile colour. */
const tileInk = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1), 16);
  const light = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 128;
  return light ? `rgba(0,0,0,${alpha})` : `rgba(255,255,255,${alpha})`;
};

/** A tiny drawing of the admin screen in a theme's own colours. */
export function ThemeThumb({ t }: { t: ThemeDef }) {
  const tr = useT();
  const p = t.preview;
  const r = Math.min(p.radius, 8);
  const bar = (w: string, c: string, h = 4) => <div style={{ width: w, height: h, background: c, borderRadius: 2 }} />;
  const content = (
    <div className="flex flex-1 flex-col gap-2 p-3">
      <div style={{ fontFamily: fontDef(t.fonts.heading)?.stack ?? p.font, color: p.ink, fontSize: 14, fontWeight: fontDef(t.fonts.heading)?.category === "serif" ? 500 : 650, lineHeight: 1 }}>
        {tr("layout.dashboard")}{t.signature && <span className="ml-px inline-block h-[4px] w-[4px] rounded-full bg-[#ef3938]" />}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ background: p.tiles?.[i] ?? p.surface, border: `1px solid ${p.tiles?.[i] ?? p.line}`, borderRadius: r, padding: 6 }} className="space-y-1">
            {bar("60%", p.tiles ? tileInk(p.tiles[i]!, 0.5) : p.muted, 3)}
            {bar("40%", p.tiles ? tileInk(p.tiles[i]!, 1) : p.ink, 5)}
          </div>
        ))}
      </div>
      <div style={{ background: p.surface, border: `1px solid ${p.line}`, borderRadius: r, padding: 6 }} className="space-y-1.5">
        {bar("80%", p.line)}{bar("65%", p.line)}{bar("72%", p.line)}
      </div>
    </div>
  );
  return (
    <div aria-hidden className="flex h-32 overflow-hidden rounded-lg border border-slate-200" style={{ background: p.gradient ?? p.paper }}>
      {t.nav === "topbar" ? (
        <div className="flex flex-1 flex-col">
          <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: `1px solid ${p.line}`, background: p.nav }}>
            <div style={{ width: 10, height: 10, borderRadius: 3, background: p.ink }} />
            {bar("18px", p.ink, 3)}{bar("16px", p.navInk, 3)}{bar("20px", p.navInk, 3)}{bar("14px", p.navInk, 3)}
          </div>
          {content}
        </div>
      ) : (
        <>
          <div className="flex w-14 shrink-0 flex-col gap-1.5 p-2" style={{ background: p.nav, borderRight: `1px solid ${t.nav === "sidebar-dark" ? p.nav : p.line}` }}>
            <div style={{ width: 12, height: 12, borderRadius: 3, background: t.nav === "sidebar-dark" ? p.navInk : p.ink }} className="mb-1" />
            {[70, 55, 80, 60, 50].map((w, i) => (
              <div key={i} style={{ width: `${w}%`, height: 3, borderRadius: 2, background: p.navInk, opacity: i === 0 ? 1 : 0.55 }} />
            ))}
          </div>
          {content}
        </>
      )}
    </div>
  );
}

function LayoutThumb({ layout }: { layout: LoginLayout }) {
  const lines = (dark = false, accent = "bg-brand") => (
    <div className="flex flex-1 flex-col justify-center gap-1 px-2">
      <div className={cx("h-1.5 w-8 rounded-sm", dark ? "bg-slate-200" : "bg-slate-700")} />
      <div className={cx("h-2.5 w-full rounded-sm border", dark ? "border-slate-600 bg-slate-800" : "border-slate-300 bg-white")} />
      <div className={cx("h-2.5 w-full rounded-sm border", dark ? "border-slate-600 bg-slate-800" : "border-slate-300 bg-white")} />
      <div className={cx("h-2.5 w-full rounded-sm", accent)} />
    </div>
  );
  const box = (cls: string, inner = lines()) => <div className={cx("w-16 py-2", cls)}>{inner}</div>;
  const panel = <div className="m-1 flex-1 rounded-md bg-ink" />;
  const base = "relative flex h-20 overflow-hidden rounded-lg border border-slate-200";
  const frame = `${base} items-center justify-center`;
  switch (layout) {
    case "split": return <div aria-hidden className={cx(base, "bg-paper")}>{lines()}{panel}</div>;
    case "split_reverse": return <div aria-hidden className={cx(base, "bg-paper")}>{panel}{lines()}</div>;
    case "centered": return <div aria-hidden className={cx(frame, "bg-slate-50")}>{box("rounded-md border border-slate-200 bg-white shadow-sm")}</div>;
    case "glass":
      return (
        <div aria-hidden className={frame} style={{ background: "radial-gradient(circle at 20% 20%, #c7d2fe, transparent 60%), radial-gradient(circle at 85% 80%, #fbcfe8, transparent 55%), #f5f5f7" }}>
          {box("rounded-xl border border-white/80 bg-white/60 shadow-md backdrop-blur")}
        </div>
      );
    case "paper":
      return (
        <div aria-hidden className={cx(frame, "flex-col gap-1")} style={{ background: "#f4f0e8" }}>
          <span className="h-2 w-2 rotate-45 rounded-[1px] bg-[#d97757]" />
          <div className="w-16">{lines(false, "bg-[#2b2722]")}</div>
        </div>
      );
    case "studio":
      return (
        <div aria-hidden className={frame} style={{ backgroundColor: "#0e1525", backgroundImage: "linear-gradient(rgba(255,255,255,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.06) 1px,transparent 1px)", backgroundSize: "8px 8px" }}>
          {box("rounded-md border border-white/10 bg-[#111a2e]", lines(true, "bg-[#f26207]"))}
        </div>
      );
    case "aurora":
      return (
        <div aria-hidden className={cx(frame, "bg-[#070a14]")}>
          <span className="absolute -left-3 top-0 h-12 w-12 rounded-full bg-blue-500/60 blur-lg" />
          <span className="absolute -right-2 top-4 h-12 w-12 rounded-full bg-purple-500/60 blur-lg" />
          <span className="absolute bottom-[-20px] left-8 h-12 w-12 rounded-full bg-teal-500/60 blur-lg" />
          <div className="relative">{box("rounded-lg bg-white shadow-lg")}</div>
        </div>
      );
    case "tele":
      return (
        <div aria-hidden className={cx(base, "bg-white")}>
          <div className="flex flex-1 flex-col justify-center gap-1 px-2">
            <div className="h-1.5 w-8 rounded-sm bg-black" />
            <div className="h-2.5 w-full rounded-full border border-[#e0e0da] bg-[#f5f5f3]" />
            <div className="h-2.5 w-full rounded-full border border-[#e0e0da] bg-[#f5f5f3]" />
            <div className="h-2.5 w-full rounded-full bg-black" />
          </div>
          <div className="m-1 flex flex-1 items-center justify-center overflow-hidden rounded-lg bg-[#febfff]"><DotGlobe className="h-12 w-12" /></div>
        </div>
      );
    case "telko":
      return (
        <div aria-hidden className={cx(base, "bg-white")}>
          <div className="flex flex-1 flex-col justify-center gap-1 px-2">
            <div className="h-1.5 w-8 rounded-sm bg-[#06100f]" />
            <div className="h-2.5 w-full rounded-sm border border-[#dde5e2] bg-[#f3f7f5]" />
            <div className="h-2.5 w-full rounded-sm border border-[#dde5e2] bg-[#f3f7f5]" />
            <div className="flex h-2.5 w-full items-center justify-end rounded-full bg-[#06100f] px-0.5"><span className="h-1.5 w-1.5 rounded-full bg-[#ef3938]" /></div>
          </div>
          <div className="m-1 flex flex-1 items-end justify-end overflow-hidden rounded-lg bg-[linear-gradient(150deg,#00786f,#06100f_75%)] p-2"><SignalDots className="h-8 w-11" /></div>
        </div>
      );
    case "horizon":
      return (
        <div aria-hidden className={cx(base, "items-end justify-center bg-slate-50")}>
          <div className="absolute inset-x-0 top-0 h-9 bg-brand" />
          <div className="relative mb-1">{box("rounded-md border border-slate-200 bg-white shadow-sm")}</div>
        </div>
      );
  }
}
