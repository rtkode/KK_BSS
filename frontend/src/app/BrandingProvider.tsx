import { useEffect, type ReactNode } from "react";
import type { Branding } from "@/api/client";
import { fontDef, loadFont, loadSignatureSerif } from "./fonts";
import { usePublicBranding, useSetupStatus } from "./queries";
import { MENU_WEIGHTS, fontColorFor, menuMode, themeDef, themeMode, type AppearancePreview, type ThemeDef } from "./themes";

const DEFAULT_NAME = "KK BSS";

/** Applies the platform's colours, name and favicon to the whole page. */
export function BrandingProvider({ children }: { children: ReactNode }) {
  const setup = useSetupStatus();
  const branding = usePublicBranding(setup.data?.configured === true);
  useApplyBranding(branding.data);
  return <>{children}</>;
}

/** `override` lets Settings > Appearance try a theme and fonts before they are saved. */
export function useApplyBranding(b: Branding | undefined, override?: AppearancePreview | null) {
  const theme = themeDef(override ? override.theme : b?.theme);
  const body = fontDef((override ? override.font_body : b?.font_body) ?? theme.fonts.body);
  const heading = fontDef((override ? override.font_heading : b?.font_heading) ?? theme.fonts.heading);
  const mode = themeMode(theme);
  const ink = fontColorFor(override?.font_color, mode)?.color ?? null;
  const menuInk = fontColorFor(override?.menu_color, menuMode(theme))?.color ?? null;
  const menuWeight = MENU_WEIGHTS.find((w) => w.id === override?.menu_weight)?.weight ?? null;
  useEffect(() => {
    document.documentElement.dataset.theme = theme.id;
    document.documentElement.dataset.mode = mode;
  }, [theme.id, mode]);
  useEffect(() => {
    // A chosen text colour replaces the strongest inks; the next steps down blend it towards the
    // theme's muted grey, so secondary text keeps its place below headings.
    const root = document.documentElement.style;
    const names = ["--color-slate-950", "--color-slate-900", "--color-slate-800", "--color-slate-700", "--color-ink"];
    if (!ink) { names.forEach((n) => root.removeProperty(n)); return; }
    root.setProperty("--color-slate-950", ink);
    root.setProperty("--color-slate-900", ink);
    root.setProperty("--color-ink", ink);
    root.setProperty("--color-slate-800", `color-mix(in oklab, ${ink} 86%, var(--color-slate-500))`);
    root.setProperty("--color-slate-700", `color-mix(in oklab, ${ink} 66%, var(--color-slate-500))`);
  }, [ink]);
  useEffect(() => {
    // The menu's own colour and weight: index.css paints the menu labels from these when set.
    const el = document.documentElement;
    if (menuInk) { el.dataset.menuInk = ""; el.style.setProperty("--menu-ink", menuInk); }
    else { delete el.dataset.menuInk; el.style.removeProperty("--menu-ink"); }
    if (menuWeight) { el.dataset.menuWeight = ""; el.style.setProperty("--menu-weight", String(menuWeight)); }
    else { delete el.dataset.menuWeight; el.style.removeProperty("--menu-weight"); }
  }, [menuInk, menuWeight]);
  useEffect(() => {
    const root = document.documentElement.style;
    void loadFont(body?.id);
    void loadFont(heading?.id);
    if (theme.signature) void loadSignatureSerif();
    if (body) root.setProperty("--font-sans", body.stack); else root.removeProperty("--font-sans");
    if (heading) root.setProperty("--font-display", heading.stack); else root.removeProperty("--font-display");
    // Serif headlines read best at a medium weight; sans-serif ones a little bolder.
    root.setProperty("--font-display-weight", heading?.category === "serif" ? "500" : "650");
  }, [body, heading, theme.signature]);
  useEffect(() => {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(brandColors(theme, b))) root.style.setProperty(k, v);
    document.title = b?.platform_name ?? DEFAULT_NAME;
    const icon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (icon) icon.href = b?.favicon_url ?? "/favicon.svg";
  }, [b, theme]);
}

/** The brand colours to paint with. A theme that is a brand's own look (Tele, telko.lab) brings its colours;
 * otherwise they are the account's, except that a colour too dark to see on a dark theme gives way
 * to that theme's accent. */
export function brandColors(theme: ThemeDef, b: Branding | undefined): { "--brand-primary": string; "--brand-accent": string } {
  const primary = b?.primary_color ?? "#1f1e1b";
  const usable = themeMode(theme) === "light" || visibleOnDark(primary);
  return {
    "--brand-primary": theme.brand?.primary ?? (usable ? primary : theme.accent ?? "#3d6df5"),
    "--brand-accent": theme.brand?.accent ?? b?.accent_color ?? "#0f172a",
  };
}

/** True when a colour is light enough to stand out on a near-black page and still dark enough
 * to carry white button text (relative luminance roughly 0.07 to 0.45). */
export function visibleOnDark(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = parseInt(m[1]!, 16);
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l >= 0.07 && l <= 0.45;
}

const MARK_SIZES = {
  sm: { h: "h-7", w: "max-w-[140px]", text: "text-sm", tile: "text-xs" },
  md: { h: "h-8", w: "max-w-[200px]", text: "text-base", tile: "text-sm" },
  lg: { h: "h-12", w: "max-w-[260px]", text: "text-lg", tile: "text-base" },
  xl: { h: "h-16", w: "max-w-[320px]", text: "text-2xl", tile: "text-xl" },
} as const;

export function BrandMark({ branding, size = "md" }: { branding?: Branding; size?: keyof typeof MARK_SIZES }) {
  const name = branding?.platform_name ?? DEFAULT_NAME;
  const s = MARK_SIZES[size];
  if (branding?.logo_url || branding?.logo_dark_url) {
    const cls = `${s.h} ${s.w} w-auto object-contain`;
    // Both logos are in the page; CSS shows the one that suits the background (index.css, "logo-on").
    return (
      <>
        {branding.logo_url && <img src={branding.logo_url} alt={name} className={`${cls} logo-on-light${branding.logo_dark_url ? " has-dark" : ""}`} />}
        {branding.logo_dark_url && <img src={branding.logo_dark_url} alt={name} className={`${cls} logo-on-dark${branding.logo_url ? "" : " only"}`} />}
      </>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <div className={`${s.h} ${s.tile} flex aspect-square items-center justify-center rounded-lg bg-brand font-bold text-white`}>
        {name.slice(0, 2).toUpperCase()}
      </div>
      <span className={`${s.text} font-semibold text-slate-900`}>{name}</span>
    </div>
  );
}
