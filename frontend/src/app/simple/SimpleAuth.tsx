import type { CSSProperties, ReactNode } from "react";
import { ChartColumn, House, Package, Users, Wallet } from "lucide-react";
import type { Branding } from "@/api/client";
import { BrandMark, visibleOnDark } from "@/app/BrandingProvider";
import { AppVersion } from "@/app/version";
import { themeDef, type DarkThemeId } from "@/app/themes";
import { useT } from "@/i18n";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { cx } from "@/ui";

/** The little tiles above the sign-in box: the same coloured badges the simple home page has. */
const BADGES = [
  { icon: Users, hue: "violet" },
  { icon: Package, hue: "teal" },
  { icon: House, hue: "brand" },
  { icon: ChartColumn, hue: "orange" },
  { icon: Wallet, hue: "amber" },
] as const;

/**
 * The sign-in page of the simple view: the same calm canvas, coloured tile badges, big type and
 * big touch targets as the simple home page, so signing in and landing feel like one place.
 * Light, or the person's dark theme (the sun / moon switch, as on every sign-in page).
 */
export function SimpleAuthLayout({ branding, title, subtitle, children, dark }: {
  branding?: Branding; title?: string; subtitle?: string; children: ReactNode; dark?: DarkThemeId;
}) {
  const t = useT();
  const name = branding?.platform_name ?? "KK BSS";
  const th = dark ? themeDef(dark) : null;
  const brand = branding?.primary_color;
  const style = th && !(brand && visibleOnDark(brand)) ? ({ "--brand-primary": th.accent } as CSSProperties) : undefined;
  // The account's sign-in changes (Settings > Appearance) apply here too: no box, the logo's
  // place and size, and a heading or line left off (the form then passes none).
  const c = branding?.login_custom;
  const boxed = c?.frame !== "none";
  const logo = c?.logo_position ?? "style";
  const markSize = ({ style: "lg", small: "sm", medium: "md", large: "lg", xlarge: "xl" } as const)[c?.logo_size ?? "style"];
  const mark = <BrandMark branding={branding} size={markSize} />;
  return (
    <div data-theme={th?.id} data-mode={th ? "dark" : undefined} style={style} className="text-slate-900">
      <div data-simple-auth className="simple-auth app-canvas simple-canvas relative flex min-h-dvh flex-col items-center overflow-hidden px-4 pb-6 pt-8 sm:px-6">
        <header className={cx("flex min-h-[3rem] w-full pt-2 sm:pt-4", logo === "top_left" ? "max-w-6xl justify-start" : "max-w-[480px] justify-center")}>
          {logo !== "hidden" && logo !== "above_form" && mark}
        </header>
        <main className="flex w-full flex-1 flex-col items-center justify-center py-8">
          <div aria-hidden className="mb-7 flex items-end justify-center gap-2.5 sm:gap-3">
            {BADGES.map(({ icon: Icon, hue }, n) => (
              <span key={hue} style={{ "--hue": hue === "brand" ? "var(--brand-primary)" : `var(--hue-${hue})`, "--i": n } as CSSProperties}
                className={cx("simple-badge simple-auth-badge", n === 2 ? "h-16 w-16 rounded-[1.35rem]" : "h-11 w-11 rounded-[0.95rem]")}>
                <Icon className={n === 2 ? "h-8 w-8" : "h-5 w-5"} strokeWidth={1.9} />
              </span>
            ))}
          </div>
          {logo === "above_form" && <div className="mb-6 flex justify-center">{mark}</div>}
          {(title || subtitle) && (
            <div className="w-full max-w-[460px] text-center">
              {title && <h1 className="font-display text-[2.1rem] leading-tight tracking-tight text-slate-900 sm:text-[2.5rem]">{title}</h1>}
              {subtitle && <p className={cx("mx-auto max-w-sm text-lg leading-snug text-slate-500", title && "mt-2.5")}>{subtitle}</p>}
            </div>
          )}
          <div className={cx("w-full max-w-[460px]", (title || subtitle) && "mt-8", boxed ? "simple-auth-card p-6 sm:p-9" : "simple-auth-bare")}>
            {children}
            <p className="mt-7 flex items-center justify-center gap-2 text-sm text-slate-500">
              <span aria-hidden className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-emerald-500)_20%,transparent)]" />
              {t("simple.signinSafe")}
            </p>
          </div>
        </main>
        <footer className="flex w-full max-w-[460px] flex-wrap items-center justify-between gap-2 text-sm text-slate-400">
          <span>© {new Date().getFullYear()} {name} <span aria-hidden>·</span> <AppVersion className="tabular-nums" /></span>
          <span className="flex flex-wrap items-center gap-4">
            {branding?.support_email && <a className="hover:text-slate-600" href={`mailto:${branding.support_email}`}>{t("simple.needHelp")}</a>}
            <LanguagePicker compact />
          </span>
        </footer>
      </div>
    </div>
  );
}
