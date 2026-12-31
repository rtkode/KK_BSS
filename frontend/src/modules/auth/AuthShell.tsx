import type { CSSProperties, ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { BrandMark, brandColors, useApplyBranding } from "@/app/BrandingProvider";
import type { Branding, Schemas } from "@/api/client";
import { usePublicBranding } from "@/app/queries";
import { signinIsSimple, useSigninLook } from "@/app/signinLook";
import { SimpleAuthLayout } from "@/app/simple/SimpleAuth";
import { loginLayoutFor, themeDef, type DarkThemeId, type LoginLayout } from "@/app/themes";
import { useT } from "@/i18n";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { cx } from "@/ui";
import { AppVersion } from "@/app/version";
import { useLocation } from "react-router-dom";
import { useCancelSignIn } from "./cancelSignIn";
import { TeleAuth, customFor } from "./TeleAuth";

const FEATURES = [
  { key: "network", icon: NetworkIcon },
  { key: "access", icon: ShieldIcon },
  { key: "api", icon: CodeIcon },
];

type Custom = Schemas["LoginCustom"];

/**
 * Shared layout for every sign-in step. The account picks the style in Settings > Appearance:
 * form beside a showcase panel, a centered box, or one of the styled pages (glass, paper,
 * studio, aurora, horizon, Tele login), and can change the frame, position, background and headline.
 */
export function AuthShell({ title, subtitle, children: body }: { title?: string; subtitle?: string; children: ReactNode }) {
  const { data: branding } = usePublicBranding(true);
  // When a session ends in the app, the page still wears the person's own theme: put the account's
  // back, or a dark one shows through the light sign-in page (white logo, black selected tab).
  useApplyBranding(branding);
  // The later sign-in steps (new password, two-step setup or code) can be left at any time.
  const step = useLocation().pathname.startsWith("/login/");
  const children = step ? <>{body}<CancelLink /></> : body;
  const [look, setDark] = useSigninLook();
  const dark = look === "light" ? undefined : look;
  if (branding && signinIsSimple(branding.home_view)) {
    return (
      <>
        <SimpleAuthLayout branding={branding} title={title} subtitle={subtitle} dark={dark}>{children}</SimpleAuthLayout>
        <ModeSwitch dark={!!dark} onChange={setDark} />
      </>
    );
  }
  const layout = loginLayoutFor(branding?.theme, branding?.login_layout);
  return (
    <>
      <AuthLayout branding={branding} layout={layout} custom={customFor(branding?.login_custom ?? null, layout)}
        title={title} subtitle={subtitle} dark={dark}>
        {children}
      </AuthLayout>
      <ModeSwitch dark={!!dark} onChange={setDark} />
    </>
  );
}

/** "Cancel and go back to sign in" under a sign-in step: ends the half-made session. */
function CancelLink() {
  const t = useT();
  const cancel = useCancelSignIn();
  return (
    <p className="mt-6 text-center text-sm">
      <button type="button" onClick={() => void cancel()} className="font-medium text-slate-500 underline-offset-4 hover:text-slate-800 hover:underline">
        {t("auth.cancelSignIn")}
      </button>
    </p>
  );
}

/** Sun / moon in the top corner: switches the sign-in page between light and dark. */
function ModeSwitch({ dark, onChange }: { dark: boolean; onChange: (dark: boolean) => void }) {
  const t = useT();
  const label = t(dark ? "auth.lightMode" : "auth.darkMode");
  return (
    <button type="button" onClick={() => onChange(!dark)} aria-label={label} title={label}
      className={cx("fixed right-4 top-4 z-50 inline-flex h-10 items-center gap-2 rounded-full px-3.5 text-sm font-medium shadow-sm ring-1 backdrop-blur-md transition sm:right-6 sm:top-6",
        dark ? "bg-white/10 text-white ring-white/20 hover:bg-white/20" : "bg-white/85 text-[#1f1e1b] ring-black/10 hover:bg-white")}>
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

/** The sign-in page itself; `contained` fits it in a box (the Appearance preview). */
export function AuthLayout({ branding, layout, custom, title, subtitle, children, contained, dark }: {
  branding?: Branding; layout: LoginLayout; custom: Custom | null; title?: string; subtitle?: string; children: ReactNode; contained?: boolean;
  /** Show the dark sign-in page in this dark theme instead of the account's own page. */
  dark?: DarkThemeId;
}) {
  const t = useT();
  const name = branding?.platform_name ?? "KK BSS";
  const H = contained ? "min-h-full" : "min-h-screen";
  const form = (
    <>
      {title && <h1 className="font-display text-[2rem] leading-tight tracking-tight text-slate-900">{title}</h1>}
      {subtitle && <p className={cx("text-[0.94rem] leading-relaxed text-slate-500", title && "mt-2")}>{subtitle}</p>}
      <div className={title || subtitle ? "mt-8" : undefined}>{children}</div>
    </>
  );
  const trust = (
    <div className="mt-8 flex items-center gap-2 border-t border-slate-200 pt-5 text-xs text-slate-500">
      <ShieldIcon className="h-4 w-4 text-slate-400" />
      {t("auth.protected")}
    </div>
  );
  const footer = (
    <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
      <span>© {new Date().getFullYear()} {name} <span aria-hidden>·</span> <AppVersion className="tabular-nums" /></span>
      <span className="flex flex-wrap items-center gap-4">
        {branding?.support_email && (
          <a className="hover:text-slate-600" href={`mailto:${branding.support_email}`}>{branding.support_email}</a>
        )}
        {!contained && <LanguagePicker compact />}
      </span>
    </footer>
  );

  // Tele login and telko.lab login have their own light and dark sides, and take the account's changes themselves.
  if (layout === "tele" || layout === "telko") {
    return <TeleAuth look={layout} {...{ branding, custom, name, H, form, trust, footer, contained }} dark={!!dark} />;
  }

  if (dark) {
    // The account's look in the person's dark theme: its gradient, a glass card, the dark logo.
    const th = themeDef(dark);
    const style = brandColors(th, branding) as CSSProperties;
    return (
      <div data-theme={th.id} data-mode="dark" style={style} className="text-slate-900">
        <div className={`app-canvas relative flex ${H} flex-col items-center overflow-hidden px-4 py-10 sm:px-6`}>
          <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 h-[28rem] w-[56rem] -translate-x-1/2 rounded-full opacity-40 blur-3xl"
            style={{ background: "radial-gradient(closest-side, var(--dark-glow), transparent)" }} />
          <main className="relative flex w-full flex-1 flex-col items-center justify-center">
            <div className="mb-8 flex justify-center"><BrandMark branding={branding} size="lg" /></div>
            <div className="w-full max-w-[420px] rounded-2xl border border-slate-200 bg-white/80 p-8 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.75)] backdrop-blur-xl sm:p-10">
              {form}
              {trust}
            </div>
            {branding?.login_subtitle && <p className="mt-6 max-w-sm text-center text-sm text-slate-500">{branding.login_subtitle}</p>}
          </main>
          <div className="relative w-full max-w-[420px] pt-8">{footer}</div>
        </div>
      </div>
    );
  }

  if (custom) {
    return <CustomLayout {...{ branding, layout, custom, name, H, form, trust, footer }} />;
  }

  if (layout === "glass") {
    return (
      <div className={`auth-glass flex ${H} flex-col items-center px-4 py-10 sm:px-6`}>
        <main className="flex w-full flex-1 flex-col items-center justify-center">
          <div className="glass-card w-full max-w-[440px] rounded-[2rem] p-8 sm:p-11">
            <div className="mb-8 flex justify-center"><BrandMark branding={branding} size="lg" /></div>
            <div className="text-center [&_form]:text-left">{form}</div>
          </div>
          {branding?.login_subtitle && <p className="mt-6 max-w-sm text-center text-sm text-slate-500">{branding.login_subtitle}</p>}
        </main>
        <div className="w-full max-w-[440px] pt-8">{footer}</div>
      </div>
    );
  }

  if (layout === "paper") {
    return (
      <div className={`auth-paper flex ${H} flex-col px-6 py-8 sm:px-10`}>
        <header className="flex justify-center"><BrandMark branding={branding} /></header>
        <main className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-[400px]">
            <Spark className="mx-auto mb-6 h-9 w-9 text-[#d97757]" />
            <div className="text-center [&_form]:text-left [&_h1]:text-[2.4rem]">{form}</div>
          </div>
        </main>
        <div className="mx-auto w-full max-w-[400px] border-t border-[#ddd5c7] pt-5">{footer}</div>
      </div>
    );
  }

  if (layout === "studio") {
    return (
      <div className={`auth-studio auth-dark flex ${H} flex-col px-5 py-8 sm:px-10`}>
        <header className="flex items-center justify-between">
          <BrandMark branding={branding} />
          <span className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 font-mono text-[0.7rem] text-slate-400 sm:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-[#f26207] shadow-[0_0_8px_#f26207]" />
            {branding?.login_subtitle ?? t("auth.adminConsole")}
          </span>
        </header>
        <main className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-[420px] rounded-2xl border border-white/10 bg-[#111a2e]/90 p-8 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.8)] sm:p-10">
            {form}
          </div>
        </main>
        {footer}
      </div>
    );
  }

  if (layout === "aurora") {
    return (
      <div className={`auth-aurora relative flex ${H} flex-col items-center overflow-hidden px-4 py-10 sm:px-6`}>
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="aurora-blob -left-[10%] top-[5%] h-[55vh] w-[55vh]" style={{ background: "#3b82f6" }} />
          <div className="aurora-blob right-[-5%] top-[20%] h-[50vh] w-[50vh] [animation-delay:-7s]" style={{ background: "#a855f7" }} />
          <div className="aurora-blob bottom-[-15%] left-[30%] h-[55vh] w-[55vh] [animation-delay:-14s]" style={{ background: "#14b8a6" }} />
        </div>
        <main className="relative flex w-full flex-1 flex-col items-center justify-center">
          <p className="font-display mb-8 text-center text-[2.2rem] leading-tight text-white">{branding?.login_title ?? name}</p>
          <div className="w-full max-w-[420px] rounded-3xl bg-white/95 p-8 shadow-[0_40px_120px_-30px_rgba(0,0,0,0.7)] sm:p-10">
            <div className="mb-6"><BrandMark branding={branding} /></div>
            {form}
          </div>
        </main>
        <div className="relative w-full max-w-[420px] pt-8 [&_*]:text-white/50">{footer}</div>
      </div>
    );
  }

  if (layout === "horizon") {
    return (
      <div className={`flex ${H} flex-col bg-slate-50`}>
        <div className="relative h-[38vh] min-h-[220px] overflow-hidden" style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--brand-primary) 80%, white), var(--brand-primary) 55%, color-mix(in srgb, var(--brand-primary) 70%, black))" }}>
          <div aria-hidden className="absolute inset-0 opacity-25" style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.7) 1px, transparent 1px)", backgroundSize: "18px 18px" }} />
          <div aria-hidden className="absolute -bottom-24 left-1/2 h-48 w-[140%] -translate-x-1/2 rounded-[100%] bg-slate-50" />
          <div className="relative mx-auto flex max-w-5xl items-start justify-between px-6 pt-8 text-white sm:px-10">
            <span className="font-display text-xl">{name}</span>
            <span className="hidden text-sm text-white/75 sm:block">{branding?.login_subtitle}</span>
          </div>
        </div>
        <main className="relative -mt-[16vh] flex flex-1 justify-center px-4 pb-10 sm:px-6">
          <div className="h-fit w-full max-w-[440px] rounded-2xl border border-slate-200 bg-white p-8 shadow-[0_20px_60px_-25px_rgba(15,23,42,0.35)] sm:p-10">
            <div className="mb-6"><BrandMark branding={branding} /></div>
            {form}
            {trust}
          </div>
        </main>
        <div className="mx-auto w-full max-w-[440px] px-4 pb-8">{footer}</div>
      </div>
    );
  }

  if (layout === "centered") {
    return (
      <div className={`flex ${H} flex-col items-center bg-slate-50 px-4 py-10 sm:px-6`}>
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
      cx(H, "bg-paper lg:grid lg:p-3", contained ? "lg:h-full" : "lg:h-screen"),
      reverse ? "lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]",
    )}>
      {/* Form column */}
      <div className={cx("flex flex-col px-6 py-8 sm:px-10 lg:min-h-0", H, " lg:overflow-y-auto lg:px-14", reverse && "lg:order-2")}>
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

// ---------------------------------------------------------------- customized sign-in page

type Skin = {
  page: string; // page class when the background follows the style
  card: string; // the box around the form
  darkPage: boolean;
  darkCard?: boolean;
  frame: "card" | "none"; // what the style does
  position: "left" | "center" | "right";
  headline: boolean;
  logo: "top_left" | "top_center" | "above_form";
  logoSize: "small" | "medium" | "large" | "xlarge";
  decor?: ReactNode;
};

const AURORA_DECOR = (
  <div aria-hidden className="pointer-events-none absolute inset-0">
    <div className="aurora-blob -left-[10%] top-[5%] h-[55vh] w-[55vh]" style={{ background: "#3b82f6" }} />
    <div className="aurora-blob right-[-5%] top-[20%] h-[50vh] w-[50vh] [animation-delay:-7s]" style={{ background: "#a855f7" }} />
    <div className="aurora-blob bottom-[-15%] left-[30%] h-[55vh] w-[55vh] [animation-delay:-14s]" style={{ background: "#14b8a6" }} />
  </div>
);
const BRAND_GRADIENT = "linear-gradient(135deg, color-mix(in srgb, var(--brand-primary) 80%, white), var(--brand-primary) 55%, color-mix(in srgb, var(--brand-primary) 65%, black))";
const WHITE_CARD = "rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)]";

const SKINS: Record<Exclude<LoginLayout, "tele" | "telko">, Skin> = {
  split: { logo: "top_left", logoSize: "large", page: "bg-paper", card: WHITE_CARD, darkPage: false, frame: "none", position: "left", headline: true },
  split_reverse: { logo: "top_left", logoSize: "large", page: "bg-paper", card: WHITE_CARD, darkPage: false, frame: "none", position: "right", headline: true },
  centered: { logo: "above_form", logoSize: "large", page: "bg-slate-50", card: WHITE_CARD, darkPage: false, frame: "card", position: "center", headline: false },
  glass: { logo: "above_form", logoSize: "large", page: "auth-glass", card: "glass-card rounded-[2rem]", darkPage: false, frame: "card", position: "center", headline: false },
  paper: { logo: "top_center", logoSize: "medium", page: "auth-paper", card: "rounded-2xl border border-[#ddd5c7] bg-[#fbf8f2]", darkPage: false, frame: "none", position: "center", headline: false },
  studio: { logo: "top_left", logoSize: "medium", page: "auth-studio", card: "rounded-2xl border border-white/10 bg-[#111a2e]/90 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.8)]", darkPage: true, darkCard: true, frame: "card", position: "center", headline: false },
  aurora: { logo: "above_form", logoSize: "medium", page: "auth-aurora", card: "rounded-3xl bg-white/95 shadow-[0_40px_120px_-30px_rgba(0,0,0,0.7)]", darkPage: true, frame: "card", position: "center", headline: true, decor: AURORA_DECOR },
  horizon: { logo: "above_form", logoSize: "medium", page: "bg-slate-50", card: WHITE_CARD, darkPage: false, frame: "card", position: "center", headline: false,
    decor: <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[38%]" style={{ background: BRAND_GRADIENT }} /> },
};

function CustomLayout({ branding, layout, custom, name, H, form, trust, footer }: {
  branding?: Branding; layout: Exclude<LoginLayout, "tele" | "telko">; custom: Custom; name: string; H: string; form: ReactNode; trust: ReactNode; footer: ReactNode;
}) {
  const t = useT();
  const skin = SKINS[layout];
  const frame = custom.frame === "style" ? skin.frame : custom.frame;
  const position = custom.position === "style" ? skin.position : custom.position;
  const headline = custom.headline === "style" ? skin.headline : custom.headline === "show";
  const logoAt = custom.logo_position === "style" ? skin.logo : custom.logo_position;
  const markSize = ({ small: "sm", medium: "md", large: "lg", xlarge: "xl" } as const)[custom.logo_size === "style" ? skin.logoSize : custom.logo_size];
  const mark = <BrandMark branding={branding} size={markSize} />;
  const image = custom.background === "image" ? branding?.login_bg_url : null;
  const background = custom.background === "image" && !image ? "brand" : custom.background;

  let pageClass = skin.page, decor = skin.decor, onDark = skin.darkPage;
  let style: CSSProperties | undefined;
  if (background === "plain") {
    pageClass = skin.darkPage ? "bg-[#0e1525]" : skin.page.includes("paper") ? "auth-paper" : "bg-paper";
    decor = undefined;
  } else if (background === "brand") {
    pageClass = ""; decor = undefined; onDark = true; style = { background: BRAND_GRADIENT };
  } else if (image) {
    pageClass = "bg-slate-900"; onDark = true;
    style = { backgroundImage: `linear-gradient(rgba(5,8,15,.45), rgba(5,8,15,.55)), url(${image})`, backgroundSize: "cover", backgroundPosition: "center" };
    decor = undefined;
  }
  // Keep the style's fonts and form look, but not its background, when the background changes.
  const fontClass = background === "style" ? "" : ({ glass: "auth-glass-font", paper: "auth-paper-font", studio: "auth-studio-font" } as Record<string, string>)[layout] ?? "";
  const formDark = frame === "none" ? onDark : !!skin.darkCard;
  const cardClass = frame === "card" ? cx(skin.card, onDark && !skin.darkCard && !skin.card.includes("bg-white") && "bg-white/90") : "";
  const accent = layout === "studio" ? "auth-studio-accent" : "";

  const box = (
    <div className={cx("w-full max-w-[420px]", frame === "card" && "p-8 sm:p-10", cardClass, formDark && "auth-dark", formDark && frame === "none" && background !== "style" && "auth-on-color")}>
      {logoAt === "above_form" && <div className={cx("mb-7 flex", position === "center" && frame === "card" ? "justify-center" : "")}>{mark}</div>}
      {form}
      {frame === "card" && trust}
    </div>
  );
  const head = headline && (
    <div className={cx("max-w-lg", onDark ? "text-white" : "text-slate-900", position === "center" ? "mb-8 text-center" : "hidden lg:block")}>
      <h2 className="font-display text-[2.4rem] leading-[1.1] tracking-tight">{branding?.login_title ?? name}</h2>
      {(branding?.login_subtitle || position !== "center") && (
        <p className={cx("mt-4 text-[1.02rem] leading-relaxed", onDark ? "text-white/70" : "text-slate-500")}>
          {branding?.login_subtitle ?? t("auth.tagline")}
        </p>
      )}
    </div>
  );
  return (
    <div className={cx("relative flex flex-col overflow-hidden", H, pageClass, fontClass, accent)} style={style}>
      {decor}
      <header className={cx("relative z-10 flex min-h-[3.5rem] px-6 pt-7 sm:px-10", logoAt === "top_center" && "justify-center", onDark && "auth-dark")}>
        {(logoAt === "top_left" || logoAt === "top_center") && mark}
      </header>
      <main className={cx("relative z-10 flex flex-1 items-center px-4 py-10 sm:px-10 lg:px-16",
        position === "center" ? "flex-col justify-center" : "justify-between gap-12",
        position === "right" && "flex-row-reverse")}>
        {position === "center" ? <>{head}{box}</> : <>{box}{head}</>}
      </main>
      <div className={cx("relative z-10 px-6 pb-7 sm:px-10", onDark && "[&_*]:text-white/60")}>{footer}</div>
    </div>
  );
}

function Showcase({ name, title, subtitle, className }: { name: string; title?: string | null; subtitle?: string | null; className?: string }) {
  const t = useT();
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
        {t("auth.bss")}
      </span>

      <div className="relative max-w-lg">
        <h2 className="font-display text-[2.6rem] leading-[1.1] tracking-tight">{title ?? name}</h2>
        <p className="mt-4 text-[1.02rem] leading-relaxed text-white/65">
          {subtitle ?? t("auth.tagline")}
        </p>

        <ul className="mt-10 space-y-3">
          {FEATURES.map(({ key, icon: Icon }) => (
            <li key={key} className="flex items-start gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-sm">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white/90">
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span>
                <span className="block text-sm font-medium text-white">{t(`auth.features.${key}.title`)}</span>
                <span className="mt-0.5 block text-[0.83rem] leading-snug text-white/55">{t(`auth.features.${key}.text`)}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <p className="relative text-xs text-white/40">{t("auth.secure")}</p>
    </aside>
  );
}

type IconProps = { className?: string };
const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function Spark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden fill="currentColor">
      {[0, 30, 60, 90, 120, 150].map((a) => (
        <rect key={a} x="11.1" y="2" width="1.8" height="20" rx="0.9" transform={`rotate(${a} 12 12)`} />
      ))}
    </svg>
  );
}

export function ShieldIcon({ className }: IconProps) {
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
