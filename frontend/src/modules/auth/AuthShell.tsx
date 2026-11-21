import type { ReactNode } from "react";
import { BrandMark } from "@/app/BrandingProvider";
import { usePublicBranding } from "@/app/queries";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { data: branding } = usePublicBranding(true);
  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-1/2 flex-col justify-between bg-brand-accent p-12 text-white lg:flex">
        <div className="rounded-lg bg-white/95 p-3 self-start"><BrandMark branding={branding} /></div>
        <div>
          <h2 className="text-3xl font-semibold">{branding?.login_title ?? branding?.platform_name ?? "KK BSS"}</h2>
          {branding?.login_subtitle && <p className="mt-3 max-w-md text-white/80">{branding.login_subtitle}</p>}
        </div>
        <p className="text-xs text-white/60">
          {branding?.support_email ? <>Need help? <a className="underline" href={`mailto:${branding.support_email}`}>{branding.support_email}</a></> : " "}
        </p>
      </aside>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><BrandMark branding={branding} size="lg" /></div>
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </main>
    </div>
  );
}
