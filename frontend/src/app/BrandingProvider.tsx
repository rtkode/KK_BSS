import { useEffect, type ReactNode } from "react";
import type { Branding } from "@/api/client";
import { usePublicBranding, useSetupStatus } from "./queries";

const DEFAULT_NAME = "KK BSS";

/** Applies the platform's colours, name and favicon to the whole page. */
export function BrandingProvider({ children }: { children: ReactNode }) {
  const setup = useSetupStatus();
  const branding = usePublicBranding(setup.data?.configured === true);
  useApplyBranding(branding.data);
  return <>{children}</>;
}

/** `themeOverride` lets Settings > Appearance try a theme before it is saved. */
export function useApplyBranding(b: Branding | undefined, themeOverride?: string | null) {
  const theme = themeOverride ?? b?.theme ?? "standard";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--brand-primary", b?.primary_color ?? "#1f1e1b");
    root.style.setProperty("--brand-accent", b?.accent_color ?? "#0f172a");
    document.title = b?.platform_name ?? DEFAULT_NAME;
    const icon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (icon) icon.href = b?.favicon_url ?? "/favicon.svg";
  }, [b]);
}

export function BrandMark({ branding, size = "md" }: { branding?: Branding; size?: "md" | "lg" }) {
  const name = branding?.platform_name ?? DEFAULT_NAME;
  const h = size === "lg" ? "h-12" : "h-8";
  if (branding?.logo_url) {
    return <img src={branding.logo_url} alt={name} className={`${h} w-auto max-w-[200px] object-contain`} />;
  }
  return (
    <div className="flex items-center gap-2">
      <div className={`${h} flex aspect-square items-center justify-center rounded-lg bg-brand text-sm font-bold text-white`}>
        {name.slice(0, 2).toUpperCase()}
      </div>
      <span className="font-semibold text-slate-900">{name}</span>
    </div>
  );
}
