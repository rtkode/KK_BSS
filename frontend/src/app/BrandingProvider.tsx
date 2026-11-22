import { useEffect, type ReactNode } from "react";
import type { Branding } from "@/api/client";
import { fontDef, loadFont } from "./fonts";
import { usePublicBranding, useSetupStatus } from "./queries";
import { themeDef, type AppearancePreview } from "./themes";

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
  useEffect(() => {
    document.documentElement.dataset.theme = theme.id;
  }, [theme.id]);
  useEffect(() => {
    const root = document.documentElement.style;
    void loadFont(body?.id);
    void loadFont(heading?.id);
    if (body) root.setProperty("--font-sans", body.stack); else root.removeProperty("--font-sans");
    if (heading) root.setProperty("--font-display", heading.stack); else root.removeProperty("--font-display");
    // Serif headlines read best at a medium weight; sans-serif ones a little bolder.
    root.setProperty("--font-display-weight", heading?.category === "serif" ? "500" : "650");
  }, [body, heading]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--brand-primary", b?.primary_color ?? "#1f1e1b");
    root.style.setProperty("--brand-accent", b?.accent_color ?? "#0f172a");
    document.title = b?.platform_name ?? DEFAULT_NAME;
    const icon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (icon) icon.href = b?.favicon_url ?? "/favicon.svg";
  }, [b]);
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
  if (branding?.logo_url) {
    return <img src={branding.logo_url} alt={name} className={`${s.h} ${s.w} w-auto object-contain`} />;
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
