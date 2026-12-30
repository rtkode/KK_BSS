import { useEffect, type CSSProperties, type ReactNode } from "react";
import type { Branding, Schemas } from "@/api/client";
import { BrandMark, brandColors } from "@/app/BrandingProvider";
import { Signature } from "@/app/Signature";
import { loadFont, loadSignatureSerif } from "@/app/fonts";
import { themeDef, type LoginLayout } from "@/app/themes";
import { useT } from "@/i18n";
import { cx } from "@/ui";

type Custom = Schemas["LoginCustom"];
const OWN_ARRANGEMENT = { frame: "style", position: "style", background: "style", headline: "style", logo_position: "style", logo_size: "style" } as const;

/**
 * The account's changes that fit the sign-in style in use. Tele login and telko.lab login are
 * composed pages, so an arrangement picked for another style (say centered on plain white) would
 * wipe their look: each takes only the arrangement picked for it, and the others don't take theirs.
 * The wording always stays.
 */
export function customFor<C extends Custom | null>(custom: C, layout: LoginLayout): C {
  const own = composed(layout);
  if (!custom || (custom.made_for ?? null) === own) return custom;
  return { ...custom, ...OWN_ARRANGEMENT, made_for: own };
}

/** The sign-in styles that are a brand's own composed page (null: any other style). */
export const composed = (layout: LoginLayout) => (layout === "tele" || layout === "telko" ? layout : null);

/**
 * "Tele login" and "telko.lab login", two brands on one arrangement.
 *
 * Tele login: the Tele.com look of the campaign templates as a sign-in page. The form sits on
 * plain white (or black), next to a round-cornered colour panel with a big Tele Display headline
 * and the brand's dot globe. The logo, name and wording stay the account's own.
 *
 * telko.lab login: the look of telkolab.com. The panel is the site's night-teal silk, the headline
 * is written like the logo and ends in the red dot, over signal bars made of dots.
 *
 * The page wears its own theme whatever theme the account uses, and takes the account's changes
 * from Settings > Appearance on both its light and dark side.
 */
export function TeleAuth({ branding, custom, name, H, form, trust, footer, contained, dark, look }: {
  look: "tele" | "telko";
  branding?: Branding; custom: Custom | null; name: string; H: string;
  form: ReactNode; trust: ReactNode; footer: ReactNode; contained?: boolean; dark: boolean;
}) {
  const t = useT();
  const theme = themeDef(dark ? `${look}_dark` : look);
  const telko = look === "telko";
  const Art = telko ? SignalDots : DotGlobe;
  useEffect(() => {
    void loadFont(theme.fonts.heading); void loadFont(theme.fonts.body);
    if (theme.signature) void loadSignatureSerif();
  }, [theme]);
  const title = branding?.login_title ?? name;
  const headlineText = telko ? <Signature>{title}</Signature> : title;

  const pick = <V extends string>(v: V | "style" | undefined, own: V): V => (!v || v === "style" ? own : (v as V));
  const position = pick(custom?.position, "left");
  const frame = pick(custom?.frame, "none");
  const logoAt = pick(custom?.logo_position, "top_left");
  const size = ({ small: "sm", medium: "md", large: "lg", xlarge: "xl" } as const)[pick(custom?.logo_size, "large")];
  const headline = custom?.headline !== "hide";
  const background = pick<"plain" | "brand" | "image" | "tele">(custom?.background, "tele");
  const photo = background === "image" ? branding?.login_bg_url : null;
  const centered = position === "center";
  const mark = <BrandMark branding={branding} size={size} />;

  // The panel's colour: Tele's own, the account's brand colour, its photo, or none.
  const panel: CSSProperties | undefined = photo
    ? { backgroundImage: `linear-gradient(rgba(0,0,0,.3), rgba(0,0,0,.5)), url(${photo})`, backgroundSize: "cover", backgroundPosition: "center" }
    : background === "brand" ? { background: branding?.primary_color ?? "#000000" } : undefined;
  const words = headline && (
    <div className={cx("relative", centered ? "mb-10 max-w-xl text-center" : "max-w-xl")}>
      <h2 className={cx("auth-tele-title font-display", centered && "auth-tele-title-sm")}>{headlineText}</h2>
      <p className="mt-4 text-[1.06rem] leading-relaxed opacity-75">{branding?.login_subtitle ?? t("auth.tagline")}</p>
    </div>
  );
  const box = (
    <div className={cx("w-full", frame === "card" ? "max-w-[440px] rounded-[28px] border border-slate-200 bg-white p-8 sm:p-10" : "max-w-[380px]")}>
      {logoAt === "above_form" && <div className={cx("mb-8 flex", centered && "justify-center")}>{mark}</div>}
      {form}
      {trust}
    </div>
  );

  return (
    <div data-theme={theme.id} data-mode={theme.mode ?? "light"} style={brandColors(theme, branding) as CSSProperties}
      className={cx("auth-tele text-slate-900", telko && "auth-telko", H, !centered && "lg:grid lg:grid-cols-2 lg:p-3", !centered && (contained ? "lg:h-full" : "lg:h-screen"),
        centered && "relative overflow-hidden")}>
      {centered && (
        <div aria-hidden className={cx("auth-tele-page absolute inset-0", panel && "has-own")} style={panel}>
          {background === "tele" && <Art live className="absolute -right-[22vmin] -top-[16vmin] hidden h-[74vmin] w-[74vmin] lg:block" />}
        </div>
      )}
      <div className={cx("relative flex flex-col px-6 py-8 sm:px-10", H, !centered && "lg:min-h-0 lg:overflow-y-auto lg:px-14", position === "right" && "lg:order-2")}>
        <header className={cx("flex min-h-12", logoAt === "top_center" && "justify-center")}>
          {(logoAt === "top_left" || logoAt === "top_center") && mark}
        </header>
        {/* Phones and small tablets: the colour panel sits above the form instead of beside it. */}
        {!centered && (
          <div className={cx("auth-tele-panel relative -mx-3 mt-6 flex min-h-52 shrink-0 flex-col justify-center overflow-hidden rounded-[28px] p-6 sm:min-h-64 sm:p-10 lg:hidden",
            panel && "has-own", background === "plain" && "is-plain")} style={panel}>
            {!photo && <Art live white={background === "brand"} className="absolute -bottom-6 -right-14 h-48 w-48 sm:-bottom-12 sm:-right-6 sm:h-72 sm:w-72" />}
            {headline && (
              <div className={cx("relative", !photo && (telko ? "max-w-[78%]" : "max-w-[56%]"))}>
                <h2 className="auth-tele-title auth-tele-title-phone font-display">{headlineText}</h2>
                <p className="mt-3 text-[0.94rem] leading-snug opacity-75">{branding?.login_subtitle ?? t("auth.tagline")}</p>
              </div>
            )}
          </div>
        )}
        <main className={cx("flex flex-1 flex-col items-center justify-center", centered ? "py-12" : "py-8 lg:py-12")}>
          {centered && background === "tele" && <Art live className="mb-6 h-28 w-28 shrink-0 lg:hidden" />}
          {centered && (panel ? <div className="text-white">{words}</div> : words)}
          {box}
        </main>
        {footer}
      </div>
      {!centered && (
        <aside className={cx("auth-tele-panel relative hidden overflow-hidden rounded-[28px] lg:flex lg:flex-col lg:p-12 xl:p-14",
          panel && "has-own", background === "plain" && "is-plain", position === "right" && "lg:order-1")} style={panel}>
          {words}
          {!photo && (
            <div aria-hidden className="relative mt-10 min-h-0 flex-1">
              <Art live white={background === "brand"} className={cx("absolute bottom-0 right-0 h-full w-full", telko ? "max-h-52" : "max-h-[34rem]")} />
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

/* The brand's dot globe (backend/app/data/brand/tele/globe.png), dot for dot, so it stays sharp at
 * any size. b/g = base blue and green, B/G = dark, c/l = light, p = pink; "*" after a letter = a square. */
const GLOBE = [
  ". . . b b b* b b* . . .",
  ". . b b g b B g g . .",
  ". b g g* b b g g g b .",
  "g g g* l* b b g b g g l*",
  "b g G b . . . l g G g",
  "b B g g b* . g* g g b g",
  "b* b g g g . g G* g b g",
  "b b c* g b p g g* g b c",
  ". b B g b* b b* g B c .",
  ". . b b b b* b b b . .",
  ". . . b b b b b . . .",
].map((row) => row.split(" "));
const DOT: Record<string, string> = { b: "#65e0e0", B: "#189fcc", c: "#a2f2ee", g: "#02c473", G: "#02a881", l: "#9ffc8e", p: "#ff99f7" };

/** `live`: a few dots blink on and off, like the brand's animated globe (off for reduced motion).
 * `white`: white dots, for a panel in the account's own brand colour. */
export function DotGlobe({ className, live, white }: { className?: string; live?: boolean; white?: boolean }) {
  return (
    <svg viewBox="0 0 110 110" className={className} aria-hidden preserveAspectRatio="xMaxYMax meet">
      {GLOBE.flatMap((row, y) => row.map((cell, x) => {
        const dot = DOT[cell[0]!];
        if (!dot) return null;
        const fill = white ? `rgba(255,255,255,${"gGl".includes(cell[0]!) ? 0.9 : 0.45})` : dot;
        const n = (x * 7 + y * 13) % 11;
        const blink = live && n < 3 ? { className: "auth-tele-dot", style: { animationDelay: `${-((x * 5 + y * 3) % 17) * 0.4}s` } } : {};
        return cell[1] === "*"
          ? <rect key={`${x}.${y}`} x={x * 10} y={y * 10} width="10" height="10" fill={fill} {...blink} />
          : <circle key={`${x}.${y}`} cx={x * 10 + 5} cy={y * 10 + 5} r="5" fill={fill} {...blink} />;
      }))}
    </svg>
  );
}

/** telkolab.com's signal bars, drawn in dots. No red among them: a page has one red dot, the headline's. */
export function SignalDots({ className, live, white }: { className?: string; live?: boolean; white?: boolean }) {
  return (
    <svg viewBox="0 0 110 80" className={className} aria-hidden preserveAspectRatio="xMaxYMax meet">
      {[2, 4, 6, 8].flatMap((height, bar) => Array.from({ length: height * 2 }, (_, i) => {
        const blink = live && (bar * 7 + i * 5) % 11 < 3 ? { className: "auth-tele-dot", style: { animationDelay: `${-((bar * 5 + i * 3) % 17) * 0.4}s` } } : {};
        return <circle key={`${bar}.${i}`} cx={bar * 30 + (i % 2) * 10 + 5} cy={75 - Math.floor(i / 2) * 10} r={3}
          fill={white ? "#ffffff" : "#8ce9dc"} fillOpacity={0.35 + bar * 0.2} {...blink} />;
      }))}
    </svg>
  );
}
