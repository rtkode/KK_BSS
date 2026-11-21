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

export function useApplyBranding(b: Branding | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--brand-primary", b?.primary_color ?? "#2563eb");
    root.style.setProperty("--brand-accent", b?.accent_color ?? "#0f172a");
    root.style.setProperty("--on-accent", readableOn(b?.accent_color ?? "#0f172a"));
    document.title = b?.platform_name ?? DEFAULT_NAME;
    const icon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (icon) icon.href = b?.favicon_url ?? "/favicon.svg";
  }, [b]);
}

/** White or near-black, whichever reads better on the given hex colour. */
function readableOn(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.4 ? "#1c1b18" : "#ffffff";
}

export function BrandMark({ branding, size = "md", tone = "dark" }: { branding?: Branding; size?: "md" | "lg"; tone?: "dark" | "light" }) {
  const name = branding?.platform_name ?? DEFAULT_NAME;
  const h = size === "lg" ? "h-10" : "h-8";
  if (branding?.logo_url) {
    const img = <img src={branding.logo_url} alt={name} className={`${h} w-auto max-w-[200px] object-contain`} />;
    // Uploaded logos are usually drawn for light backgrounds, so they get a light chip on dark panels.
    return tone === "light" ? <div className="inline-flex rounded-xl bg-white/95 px-3 py-2 shadow-sm">{img}</div> : img;
  }
  return (
    <div className="flex items-center gap-2.5">
      <div className={`${h} flex aspect-square items-center justify-center rounded-[10px] bg-brand text-[13px] font-semibold tracking-tight text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_1px_2px_rgb(0_0_0/0.15)]`}>
        {name.slice(0, 2).toUpperCase()}
      </div>
      <span className={`text-[15px] font-semibold tracking-tight ${tone === "light" ? "text-white" : "text-slate-900"}`}>{name}</span>
    </div>
  );
}
