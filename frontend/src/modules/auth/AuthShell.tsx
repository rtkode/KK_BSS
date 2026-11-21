import type { ReactNode } from "react";
import { BrandMark } from "@/app/BrandingProvider";
import { usePublicBranding } from "@/app/queries";
import { loginLayoutFor } from "@/app/themes";
import { cx } from "@/ui";

const FEATURES = [
  { title: "Partner network", text: "Partners and resellers, each with their own branding and users.", icon: NetworkIcon },
  { title: "Roles and access", text: "Fine-grained permissions, two-factor sign-in and a full audit trail.", icon: ShieldIcon },
  { title: "Partner API", text: "Sandbox and live keys with scopes, IP allowlists and rotation.", icon: CodeIcon },
];

/**
 * Shared layout for every sign-in step. The account picks the arrangement in
 * Settings > Appearance: form left or right of a showcase panel, or a centered box on its own.
 */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { data: branding } = usePublicBranding(true);
  const name = branding?.platform_name ?? "KK BSS";
  const layout = loginLayoutFor(branding?.theme, branding?.login_layout);

  const form = (
    <>
      <h1 className="font-display text-[2rem] leading-tight tracking-tight text-slate-900">{title}</h1>
      {subtitle && <p className="mt-2 text-[0.94rem] leading-relaxed text-slate-500">{subtitle}</p>}
      <div className="mt-8">{children}</div>
    </>
  );
  const trust = (
    <div className="mt-8 flex items-center gap-2 border-t border-slate-200 pt-5 text-xs text-slate-500">
      <ShieldIcon className="h-4 w-4 text-slate-400" />
      Protected by two-factor sign-in
    </div>
  );
  const footer = (
    <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
      <span>© {new Date().getFullYear()} {name}</span>
      {branding?.support_email && (
        <a className="hover:text-slate-600" href={`mailto:${branding.support_email}`}>{branding.support_email}</a>
      )}
    </footer>
  );

  if (layout === "centered") {
    return (
      <div className="flex min-h-screen flex-col items-center bg-slate-50 px-4 py-10 sm:px-6">
        <main className="flex w-full flex-1 flex-col items-center justify-center">
          <div className="mb-8 flex justify-center"><BrandMark branding={branding} size="lg" /></div>
          <div className="w-full max-w-[420px] rounded-2xl border border-slate-200 bg-white p-8 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] sm:p-10">
            {form}
            {trust}
          </div>
          {branding?.login_subtitle && <p className="mt-6 max-w-sm text-center text-sm text-slate-500">{branding.login_subtitle}</p>}
        </main>
        <div className="w-full max-w-[420px] pt-8">{footer}</div>
      </div>
    );
  }

  const reverse = layout === "split_reverse";
  return (
    <div className={cx(
      "min-h-screen bg-paper lg:grid lg:h-screen lg:p-3",
      reverse ? "lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]",
    )}>
      {/* Form column */}
      <div className={cx("flex min-h-screen flex-col px-6 py-8 sm:px-10 lg:min-h-0 lg:overflow-y-auto lg:px-14", reverse && "lg:order-2")}>
        <header><BrandMark branding={branding} size="lg" /></header>
        <main className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-[380px]">
            {form}
            {trust}
          </div>
        </main>
        {footer}
      </div>
      <Showcase name={name} title={branding?.login_title} subtitle={branding?.login_subtitle} className={reverse ? "lg:order-1" : undefined} />
    </div>
  );
}

function Showcase({ name, title, subtitle, className }: { name: string; title?: string | null; subtitle?: string | null; className?: string }) {
  return (
    <aside className={cx("relative hidden overflow-hidden rounded-[28px] bg-ink text-white lg:flex lg:flex-col lg:justify-between lg:p-14", className)}>
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -right-32 -top-32 h-[520px] w-[520px] rounded-full opacity-40 blur-3xl"
          style={{ background: "radial-gradient(circle, #d97757 0%, transparent 65%)" }} />
        <div className="absolute -bottom-40 -left-24 h-[480px] w-[480px] rounded-full opacity-25 blur-3xl"
          style={{ background: "radial-gradient(circle, #6b8afd 0%, transparent 65%)" }} />
        <div className="absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage: "radial-gradient(rgba(255,255,255,0.6) 1px, transparent 1px)",
            backgroundSize: "22px 22px",
            maskImage: "radial-gradient(ellipse at 70% 25%, black 0%, transparent 70%)",
            WebkitMaskImage: "radial-gradient(ellipse at 70% 25%, black 0%, transparent 70%)",
          }} />
      </div>

      <span className="relative inline-flex items-center gap-2 self-start rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-white/80 backdrop-blur">
        <span className="h-1.5 w-1.5 rounded-full bg-[#d97757]" />
        Business support system
      </span>

      <div className="relative max-w-lg">
        <h2 className="font-display text-[2.6rem] leading-[1.1] tracking-tight">{title ?? name}</h2>
        <p className="mt-4 text-[1.02rem] leading-relaxed text-white/65">
          {subtitle ?? "Partners, people, access and APIs, managed in one calm place."}
        </p>

        <ul className="mt-10 space-y-3">
          {FEATURES.map(({ title: t, text, icon: Icon }) => (
            <li key={t} className="flex items-start gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-sm">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white/90">
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span>
                <span className="block text-sm font-medium text-white">{t}</span>
                <span className="mt-0.5 block text-[0.83rem] leading-snug text-white/55">{text}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <p className="relative text-xs text-white/40">Secure by default · Every change is audited</p>
    </aside>
  );
}

type IconProps = { className?: string };
const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function ShieldIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden {...stroke}>
      <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  );
}

function NetworkIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden {...stroke}>
      <circle cx="12" cy="5" r="2.2" /><circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="18" r="2.2" />
      <path d="M12 7.2v4.3M12 11.5l-5.6 4.6M12 11.5l5.6 4.6" />
    </svg>
  );
}

function CodeIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden {...stroke}>
      <path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
    </svg>
  );
}
