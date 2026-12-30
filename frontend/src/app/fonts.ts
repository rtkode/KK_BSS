/**
 * Web fonts an account can pick in Settings > Appearance. They ship with the app (fontsource),
 * so nothing is fetched from Google. Each font loads only when it is in use.
 * The id list must match `Font` in backend/app/modules/branding/router.py.
 */
export type FontCategory = "sans" | "serif";
export type FontDef = { id: string; name: string; category: FontCategory; note: string; stack: string };

const SANS = "ui-sans-serif, system-ui, sans-serif";
const SERIF = "ui-serif, Georgia, serif";

export const FONTS: FontDef[] = [
  { id: "inter", name: "Inter", category: "sans", note: "Neutral and highly legible", stack: `"Inter", ${SANS}` },
  { id: "inter-display", name: "Inter Display", category: "sans", note: "telko.lab headline font", stack: `"Inter Variable", "Inter", ${SANS}` },
  { id: "poppins", name: "Poppins", category: "sans", note: "Geometric, friendly and bold", stack: `"Poppins", ${SANS}` },
  { id: "raleway", name: "Raleway", category: "sans", note: "Slim, stylish display sans", stack: `"Raleway", ${SANS}` },
  { id: "nunito", name: "Nunito", category: "sans", note: "Soft rounded strokes", stack: `"Nunito", ${SANS}` },
  { id: "montserrat", name: "Montserrat", category: "sans", note: "Wide urban geometric", stack: `"Montserrat", ${SANS}` },
  { id: "manrope", name: "Manrope", category: "sans", note: "Modern, compact, technical", stack: `"Manrope", ${SANS}` },
  { id: "plus-jakarta-sans", name: "Plus Jakarta Sans", category: "sans", note: "Crisp product-app sans", stack: `"Plus Jakarta Sans", ${SANS}` },
  { id: "dm-sans", name: "DM Sans", category: "sans", note: "Low-contrast and clean", stack: `"DM Sans", ${SANS}` },
  { id: "outfit", name: "Outfit", category: "sans", note: "Rounded geometric, airy", stack: `"Outfit", ${SANS}` },
  { id: "figtree", name: "Figtree", category: "sans", note: "Warm, clear and upbeat", stack: `"Figtree", ${SANS}` },
  { id: "urbanist", name: "Urbanist", category: "sans", note: "Sleek geometric", stack: `"Urbanist", ${SANS}` },
  { id: "lexend", name: "Lexend", category: "sans", note: "Designed for easy reading", stack: `"Lexend", ${SANS}` },
  { id: "space-grotesk", name: "Space Grotesk", category: "sans", note: "Techy with character", stack: `"Space Grotesk", ${SANS}` },
  { id: "sora", name: "Sora", category: "sans", note: "Futuristic, wide shapes", stack: `"Sora", ${SANS}` },
  { id: "work-sans", name: "Work Sans", category: "sans", note: "Sturdy and practical", stack: `"Work Sans", ${SANS}` },
  { id: "rubik", name: "Rubik", category: "sans", note: "Slightly rounded corners", stack: `"Rubik", ${SANS}` },
  { id: "quicksand", name: "Quicksand", category: "sans", note: "Light rounded display", stack: `"Quicksand", ${SANS}` },
  { id: "josefin-sans", name: "Josefin Sans", category: "sans", note: "Vintage, elegant geometric", stack: `"Josefin Sans", ${SANS}` },
  { id: "lato", name: "Lato", category: "sans", note: "Classic humanist sans", stack: `"Lato", ${SANS}` },
  { id: "open-sans", name: "Open Sans", category: "sans", note: "Familiar and dependable", stack: `"Open Sans", ${SANS}` },
  { id: "roboto", name: "Roboto", category: "sans", note: "The Android standard", stack: `"Roboto", ${SANS}` },
  { id: "noto-sans", name: "Noto Sans", category: "sans", note: "Covers almost every language", stack: `"Noto Sans", ${SANS}` },
  { id: "funnel-sans", name: "Funnel Sans", category: "sans", note: "Tele.com text font", stack: `"Funnel Sans", ${SANS}` },
  { id: "tele-display", name: "Tele Display", category: "sans", note: "Tele.com headline font", stack: `"Tele Display", "Funnel Sans", ${SANS}` },
  { id: "playfair-display", name: "Playfair Display", category: "serif", note: "High-contrast luxury serif", stack: `"Playfair Display", ${SERIF}` },
  { id: "dm-serif-display", name: "DM Serif Display", category: "serif", note: "Bold editorial headlines", stack: `"DM Serif Display", ${SERIF}` },
  { id: "fraunces", name: "Fraunces", category: "serif", note: "Soft, characterful old-style", stack: `"Fraunces", ${SERIF}` },
  { id: "cormorant-garamond", name: "Cormorant Garamond", category: "serif", note: "Refined, delicate Garamond", stack: `"Cormorant Garamond", ${SERIF}` },
  { id: "eb-garamond", name: "EB Garamond", category: "serif", note: "Timeless book serif", stack: `"EB Garamond", ${SERIF}` },
  { id: "libre-baskerville", name: "Libre Baskerville", category: "serif", note: "Stately and formal", stack: `"Libre Baskerville", ${SERIF}` },
  { id: "lora", name: "Lora", category: "serif", note: "Balanced contemporary serif", stack: `"Lora", ${SERIF}` },
  { id: "merriweather", name: "Merriweather", category: "serif", note: "Sturdy, readable serif", stack: `"Merriweather", ${SERIF}` },
]

const teleDisplay = () => import("@/modules/campaigns/render").then((m) => m.loadBrandFont("tele-display"));

/** [regular weight only (for previews), every weight the app uses]. */
const LOADERS: Record<string, [() => Promise<unknown>, () => Promise<unknown>]> = {
  "inter": [() => import("@fontsource/inter/400.css"), () => Promise.all([import("@fontsource/inter/400.css"), import("@fontsource/inter/500.css"), import("@fontsource/inter/600.css"), import("@fontsource/inter/700.css")])],
  "inter-display": [() => import("@fontsource-variable/inter/opsz.css"), () => import("@fontsource-variable/inter/opsz.css")],
  "poppins": [() => import("@fontsource/poppins/400.css"), () => Promise.all([import("@fontsource/poppins/400.css"), import("@fontsource/poppins/500.css"), import("@fontsource/poppins/600.css"), import("@fontsource/poppins/700.css")])],
  "raleway": [() => import("@fontsource/raleway/400.css"), () => Promise.all([import("@fontsource/raleway/400.css"), import("@fontsource/raleway/500.css"), import("@fontsource/raleway/600.css"), import("@fontsource/raleway/700.css")])],
  "nunito": [() => import("@fontsource/nunito/400.css"), () => Promise.all([import("@fontsource/nunito/400.css"), import("@fontsource/nunito/500.css"), import("@fontsource/nunito/600.css"), import("@fontsource/nunito/700.css")])],
  "montserrat": [() => import("@fontsource/montserrat/400.css"), () => Promise.all([import("@fontsource/montserrat/400.css"), import("@fontsource/montserrat/500.css"), import("@fontsource/montserrat/600.css"), import("@fontsource/montserrat/700.css")])],
  "manrope": [() => import("@fontsource/manrope/400.css"), () => Promise.all([import("@fontsource/manrope/400.css"), import("@fontsource/manrope/500.css"), import("@fontsource/manrope/600.css"), import("@fontsource/manrope/700.css")])],
  "plus-jakarta-sans": [() => import("@fontsource/plus-jakarta-sans/400.css"), () => Promise.all([import("@fontsource/plus-jakarta-sans/400.css"), import("@fontsource/plus-jakarta-sans/500.css"), import("@fontsource/plus-jakarta-sans/600.css"), import("@fontsource/plus-jakarta-sans/700.css")])],
  "dm-sans": [() => import("@fontsource/dm-sans/400.css"), () => Promise.all([import("@fontsource/dm-sans/400.css"), import("@fontsource/dm-sans/500.css"), import("@fontsource/dm-sans/600.css"), import("@fontsource/dm-sans/700.css")])],
  "outfit": [() => import("@fontsource/outfit/400.css"), () => Promise.all([import("@fontsource/outfit/400.css"), import("@fontsource/outfit/500.css"), import("@fontsource/outfit/600.css"), import("@fontsource/outfit/700.css")])],
  "figtree": [() => import("@fontsource/figtree/400.css"), () => Promise.all([import("@fontsource/figtree/400.css"), import("@fontsource/figtree/500.css"), import("@fontsource/figtree/600.css"), import("@fontsource/figtree/700.css")])],
  "urbanist": [() => import("@fontsource/urbanist/400.css"), () => Promise.all([import("@fontsource/urbanist/400.css"), import("@fontsource/urbanist/500.css"), import("@fontsource/urbanist/600.css"), import("@fontsource/urbanist/700.css")])],
  "lexend": [() => import("@fontsource/lexend/400.css"), () => Promise.all([import("@fontsource/lexend/400.css"), import("@fontsource/lexend/500.css"), import("@fontsource/lexend/600.css"), import("@fontsource/lexend/700.css")])],
  "space-grotesk": [() => import("@fontsource/space-grotesk/400.css"), () => Promise.all([import("@fontsource/space-grotesk/400.css"), import("@fontsource/space-grotesk/500.css"), import("@fontsource/space-grotesk/600.css"), import("@fontsource/space-grotesk/700.css")])],
  "sora": [() => import("@fontsource/sora/400.css"), () => Promise.all([import("@fontsource/sora/400.css"), import("@fontsource/sora/500.css"), import("@fontsource/sora/600.css"), import("@fontsource/sora/700.css")])],
  "work-sans": [() => import("@fontsource/work-sans/400.css"), () => Promise.all([import("@fontsource/work-sans/400.css"), import("@fontsource/work-sans/500.css"), import("@fontsource/work-sans/600.css"), import("@fontsource/work-sans/700.css")])],
  "rubik": [() => import("@fontsource/rubik/400.css"), () => Promise.all([import("@fontsource/rubik/400.css"), import("@fontsource/rubik/500.css"), import("@fontsource/rubik/600.css"), import("@fontsource/rubik/700.css")])],
  "quicksand": [() => import("@fontsource/quicksand/400.css"), () => Promise.all([import("@fontsource/quicksand/400.css"), import("@fontsource/quicksand/500.css"), import("@fontsource/quicksand/600.css"), import("@fontsource/quicksand/700.css")])],
  "josefin-sans": [() => import("@fontsource/josefin-sans/400.css"), () => Promise.all([import("@fontsource/josefin-sans/400.css"), import("@fontsource/josefin-sans/500.css"), import("@fontsource/josefin-sans/600.css"), import("@fontsource/josefin-sans/700.css")])],
  "lato": [() => import("@fontsource/lato/400.css"), () => Promise.all([import("@fontsource/lato/400.css"), import("@fontsource/lato/700.css")])],
  "open-sans": [() => import("@fontsource/open-sans/400.css"), () => Promise.all([import("@fontsource/open-sans/400.css"), import("@fontsource/open-sans/500.css"), import("@fontsource/open-sans/600.css"), import("@fontsource/open-sans/700.css")])],
  "roboto": [() => import("@fontsource/roboto/400.css"), () => Promise.all([import("@fontsource/roboto/400.css"), import("@fontsource/roboto/500.css"), import("@fontsource/roboto/600.css"), import("@fontsource/roboto/700.css")])],
  "noto-sans": [() => import("@fontsource/noto-sans/400.css"), () => Promise.all([import("@fontsource/noto-sans/400.css"), import("@fontsource/noto-sans/500.css"), import("@fontsource/noto-sans/600.css"), import("@fontsource/noto-sans/700.css")])],
  "funnel-sans": [() => import("@fontsource/funnel-sans/400.css"), () => Promise.all([import("@fontsource/funnel-sans/400.css"), import("@fontsource/funnel-sans/500.css"), import("@fontsource/funnel-sans/600.css"), import("@fontsource/funnel-sans/700.css")])],
  // Tele.com's own font isn't on npm: the app serves it, as for the campaign emails.
  "tele-display": [teleDisplay, () => Promise.all([teleDisplay(), import("@fontsource/funnel-sans/600.css")])],
  "playfair-display": [() => import("@fontsource/playfair-display/400.css"), () => Promise.all([import("@fontsource/playfair-display/400.css"), import("@fontsource/playfair-display/500.css"), import("@fontsource/playfair-display/600.css"), import("@fontsource/playfair-display/700.css")])],
  "dm-serif-display": [() => import("@fontsource/dm-serif-display/400.css"), () => Promise.all([import("@fontsource/dm-serif-display/400.css")])],
  "fraunces": [() => import("@fontsource/fraunces/400.css"), () => Promise.all([import("@fontsource/fraunces/400.css"), import("@fontsource/fraunces/500.css"), import("@fontsource/fraunces/600.css"), import("@fontsource/fraunces/700.css")])],
  "cormorant-garamond": [() => import("@fontsource/cormorant-garamond/400.css"), () => Promise.all([import("@fontsource/cormorant-garamond/400.css"), import("@fontsource/cormorant-garamond/500.css"), import("@fontsource/cormorant-garamond/600.css"), import("@fontsource/cormorant-garamond/700.css")])],
  "eb-garamond": [() => import("@fontsource/eb-garamond/400.css"), () => Promise.all([import("@fontsource/eb-garamond/400.css"), import("@fontsource/eb-garamond/500.css"), import("@fontsource/eb-garamond/600.css"), import("@fontsource/eb-garamond/700.css")])],
  "libre-baskerville": [() => import("@fontsource/libre-baskerville/400.css"), () => Promise.all([import("@fontsource/libre-baskerville/400.css"), import("@fontsource/libre-baskerville/500.css"), import("@fontsource/libre-baskerville/600.css"), import("@fontsource/libre-baskerville/700.css")])],
  "lora": [() => import("@fontsource/lora/400.css"), () => Promise.all([import("@fontsource/lora/400.css"), import("@fontsource/lora/500.css"), import("@fontsource/lora/600.css"), import("@fontsource/lora/700.css")])],
  "merriweather": [() => import("@fontsource/merriweather/400.css"), () => Promise.all([import("@fontsource/merriweather/400.css"), import("@fontsource/merriweather/500.css"), import("@fontsource/merriweather/600.css"), import("@fontsource/merriweather/700.css")])],
};

const loaded = new Map<string, Promise<unknown>>();

/** The italic serif of the telko.lab logo, for the soft words of a signature headline. */
export const loadSignatureSerif = () => import("@fontsource/instrument-serif/400-italic.css").catch(() => undefined);

/** Loads a font's files once. `previewOnly` fetches just the regular weight. */
export function loadFont(id: string | null | undefined, previewOnly = false): Promise<unknown> {
  const l = id ? LOADERS[id] : undefined;
  if (!l) return Promise.resolve();
  const key = `${id}:${previewOnly ? "p" : "all"}`;
  if (!loaded.has(key)) loaded.set(key, l[previewOnly ? 0 : 1]().catch(() => undefined));
  return loaded.get(key)!;
}

export function fontDef(id: string | null | undefined): FontDef | undefined {
  return FONTS.find((f) => f.id === id);
}

export const FONT_IDS = FONTS.map((f) => f.id);
