import { useEffect, type CSSProperties, type ReactNode } from "react";
import type { Branding, Schemas } from "@/api/client";
import { BrandMark, brandColors } from "@/app/BrandingProvider";
import { loadFont } from "@/app/fonts";
import { themeDef } from "@/app/themes";
import { useT } from "@/i18n";
import { cx } from "@/ui";

/**
 * "Tele login": the Tele.com look of the campaign templates as a sign-in page. The form sits on
 * plain white (or black), next to a round-cornered colour panel with a big Tele Display headline
 * and the brand's dot globe. The logo, name and wording stay the account's own.
 *
 * The page wears the Tele theme whatever theme the account uses, and takes the account's changes
 * from Settings > Appearance on both its light and dark side.
 */
export function TeleAuth({ branding, custom, name, H, form, trust, footer, contained, dark }: {
  branding?: Branding; custom: Schemas["LoginCustom"] | null; name: string; H: string;
  form: ReactNode; trust: ReactNode; footer: ReactNode; contained?: boolean; dark: boolean;
}) {
  const t = useT();
  const theme = themeDef(dark ? "tele_dark" : "tele");
  useEffect(() => { void loadFont("tele-display"); void loadFont("funnel-sans"); }, []);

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
      <h2 className={cx("auth-tele-title font-display", centered && "auth-tele-title-sm")}>{branding?.login_title ?? name}</h2>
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
      className={cx("auth-tele text-slate-900", H, !centered && "lg:grid lg:grid-cols-2 lg:p-3", !centered && (contained ? "lg:h-full" : "lg:h-screen"),
        centered && "relative overflow-hidden")}>
      {centered && (
        <div aria-hidden className={cx("auth-tele-page absolute inset-0", panel && "has-own")} style={panel}>
          {background === "tele" && <DotGlobe live className="absolute -right-[22vmin] -top-[16vmin] h-[74vmin] w-[74vmin]" />}
        </div>
      )}
      <div className={cx("relative flex flex-col px-6 py-8 sm:px-10", H, !centered && "lg:min-h-0 lg:overflow-y-auto lg:px-14", position === "right" && "lg:order-2")}>
        <header className={cx("flex min-h-12", logoAt === "top_center" && "justify-center")}>
          {(logoAt === "top_left" || logoAt === "top_center") && mark}
        </header>
        <main className="flex flex-1 flex-col items-center justify-center py-12">
          {centered && (panel ? <div className="text-white">{words}</div> : words)}
          <div className={cx("w-full max-w-[380px] pb-6", centered ? "hidden" : "lg:hidden")}><DotGlobe live className="h-24 w-24" /></div>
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
              <DotGlobe live white={background === "brand"} className="absolute bottom-0 right-0 h-full max-h-[34rem] w-full" />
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
