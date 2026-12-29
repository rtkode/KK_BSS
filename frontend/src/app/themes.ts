import { createContext, useContext } from "react";

/**
 * The looks an account can pick in Settings > Appearance. Each theme remaps the app's neutral
 * palette, fonts and corner radius (see the [data-theme] blocks in index.css), picks how the
 * menu is laid out, and suggests a sign-in page layout that the account can override.
 */
export type LightThemeId = "standard" | "minimal" | "classic" | "elegant" | "classy" | "modern" | "tele" | "telko";
/** Dark themes are a personal choice only (Profile > My appearance), never an account's look. */
export type DarkThemeId = "navy" | "royal" | "graphite" | "obsidian" | "forest" | "teal" | "plum" | "wine" | "aurora" | "tele_dark" | "telko_dark";
export type ThemeId = LightThemeId | DarkThemeId;
export type ThemeMode = "light" | "dark";
export type LoginLayout = "split" | "split_reverse" | "centered" | "glass" | "paper" | "studio" | "aurora" | "horizon" | "tele" | "telko";
export type NavStyle = "sidebar" | "sidebar-dark" | "sidebar-floating" | "topbar";

export type ThemeDef<I extends ThemeId = ThemeId> = {
  id: I;
  mode?: ThemeMode;
  /** Dark themes: the colour used for buttons and highlights when the brand colour is too dark to see. */
  accent?: string;
  /** telko.lab: headlines are written like its logo (Signature.tsx), with the red dot. */
  signature?: boolean;
  /** Themes that are a brand's own look (Tele, telko.lab): used instead of the account's brand colours. */
  brand?: { primary: string; accent: string };
  name: string;
  description: string;
  nav: NavStyle;
  login: LoginLayout;
  /** The theme's own fonts (ids from fonts.ts); an account can swap either one. */
  fonts: { body: string; heading: string };
  /** Fixed colours for the little preview card (the live palette is in index.css). */
  preview: { paper: string; gradient?: string; surface: string; line: string; ink: string; muted: string; nav: string; navInk: string; font: string; radius: number; tiles?: [string, string, string] };
};

export const THEMES: ThemeDef<LightThemeId>[] = [
  {
    // The application's own identity, as on telkolab.com.
    id: "telko", signature: true,
    brand: { primary: "#00786f", accent: "#8ce9dc" },
    name: "telko.lab",
    description: "The signature look, as on telkolab.com: ink on white, deep teal, and headlines that end in the red dot.",
    nav: "sidebar",
    login: "telko",
    fonts: { body: "inter", heading: "inter-display" },
    preview: { paper: "#f3f7f5", surface: "#ffffff", line: "#dde5e2", ink: "#06100f", muted: "#8a9995", nav: "#ffffff", navInk: "#4c5b58", font: "system-ui, sans-serif", radius: 16, tiles: ["#06100f", "#bfe8e1", "#00786f"] },
  },
  {
    id: "standard",
    name: "Standard",
    description: "Warm paper tones with a serif headline. The default look.",
    nav: "sidebar",
    login: "split",
    fonts: { body: "plus-jakarta-sans", heading: "fraunces" },
    preview: { paper: "#faf9f5", surface: "#ffffff", line: "#e6e3db", ink: "#1f1e1b", muted: "#a9a498", nav: "#f1efea", navInk: "#5f5b52", font: "Georgia, serif", radius: 8 },
  },
  {
    id: "minimal",
    name: "Minimal",
    description: "No sidebar: a slim top menu, plain white and a centered sign-in box.",
    nav: "topbar",
    login: "centered",
    fonts: { body: "inter", heading: "inter" },
    preview: { paper: "#ffffff", surface: "#ffffff", line: "#ececec", ink: "#111111", muted: "#a3a3a3", nav: "#ffffff", navInk: "#525252", font: "system-ui, sans-serif", radius: 4 },
  },
  {
    id: "classic",
    name: "Classic",
    description: "Cool blue-greys and a traditional serif, like a well-kept ledger.",
    nav: "sidebar",
    login: "split",
    fonts: { body: "lato", heading: "libre-baskerville" },
    preview: { paper: "#f8fafc", surface: "#ffffff", line: "#e2e8f0", ink: "#0f172a", muted: "#94a3b8", nav: "#f1f5f9", navInk: "#475569", font: "Georgia, serif", radius: 6 },
  },
  {
    id: "elegant",
    name: "Elegant",
    description: "Soft ivory, taupe accents and a fine high-contrast serif.",
    nav: "sidebar",
    login: "split_reverse",
    fonts: { body: "dm-sans", heading: "cormorant-garamond" },
    preview: { paper: "#fbf8f3", surface: "#fffdf9", line: "#ebe3d6", ink: "#2b2420", muted: "#b0a491", nav: "#f4eee4", navInk: "#6b5f52", font: "Didot, 'Bodoni 72', Georgia, serif", radius: 2 },
  },
  {
    id: "classy",
    name: "Classy",
    description: "A deep charcoal menu with gilded details. Formal and confident.",
    nav: "sidebar-dark",
    login: "split",
    fonts: { body: "manrope", heading: "dm-serif-display" },
    preview: { paper: "#f7f6f3", surface: "#ffffff", line: "#e4e1da", ink: "#16161a", muted: "#a19d94", nav: "#18181c", navInk: "#c9b37e", font: "'Iowan Old Style', Georgia, serif", radius: 6 },
  },
  {
    id: "modern",
    name: "Modern",
    description: "Crisp neutrals, bold sans-serif headings and a floating glass menu.",
    nav: "sidebar-floating",
    login: "split",
    fonts: { body: "figtree", heading: "sora" },
    preview: { paper: "#f6f7f9", surface: "#ffffff", line: "#e3e6eb", ink: "#0b0d12", muted: "#9aa1ad", nav: "#ffffff", navInk: "#4b5262", font: "system-ui, sans-serif", radius: 14 },
  },
  {
    id: "tele",
    brand: { primary: "#000000", accent: "#ff99f7" },
    name: "Tele theme (light)",
    description: "The Tele.com look: black on white and beach grey, Tele Display headings and the five brand colours.",
    nav: "sidebar",
    login: "tele",
    fonts: { body: "funnel-sans", heading: "tele-display" },
    preview: { paper: "#f5f5f3", surface: "#ffffff", line: "#e0e0da", ink: "#000000", muted: "#9a9a92", nav: "#ffffff", navInk: "#56564f", font: "system-ui, sans-serif", radius: 16, tiles: ["#9ffc8e", "#febfff", "#a2f2ee"] },
  },
];

/** Ultra-modern dark looks, each on its own gradient. Palettes are in index.css ([data-theme] blocks under "Dark themes"). */
export const DARK_THEMES: ThemeDef<DarkThemeId>[] = [
  {
    id: "telko_dark", mode: "dark", accent: "#8ce9dc", signature: true,
    brand: { primary: "#8ce9dc", accent: "#00968f" },
    name: "telko.lab (dark)",
    description: "The signature look at night: telkolab.com's ink and mint, with the same red dot.",
    nav: "sidebar", login: "telko",
    fonts: { body: "inter", heading: "inter-display" },
    preview: { paper: "#06100f", surface: "#0f1c1a", line: "#233633", ink: "#ffffff", muted: "#6f8580", nav: "#06100f", navInk: "#b3c2be", font: "system-ui, sans-serif", radius: 16, tiles: ["#bfe8e1", "#00786f", "#8ce9dc"] },
  },
  {
    id: "navy", mode: "dark", accent: "#3b82f6",
    name: "Navy",
    description: "Deep navy fading into midnight, with a bright blue accent.",
    nav: "sidebar-floating", login: "split",
    fonts: { body: "inter", heading: "sora" },
    preview: { paper: "#050b1e", gradient: "linear-gradient(160deg, #132a5c 0%, #0a1838 55%, #050b1e 100%)", surface: "#152241", line: "#4c5770", ink: "#e9eef7", muted: "#727b91", nav: "#213766", navInk: "#b2b9c8", font: "system-ui, sans-serif", radius: 12 },
  },
  {
    id: "royal", mode: "dark", accent: "#2563eb",
    name: "Dark blue",
    description: "Rich cobalt blue that deepens down the page. Vivid and confident.",
    nav: "sidebar-floating", login: "split",
    fonts: { body: "plus-jakarta-sans", heading: "plus-jakarta-sans" },
    preview: { paper: "#06143a", gradient: "linear-gradient(160deg, #0f3f9e 0%, #0a2766 55%, #06143a 100%)", surface: "#15316d", line: "#4c6292", ink: "#e9eef9", muted: "#7284aa", nav: "#1d4ba4", navInk: "#b2bdd5", font: "system-ui, sans-serif", radius: 14 },
  },
  {
    id: "graphite", mode: "dark", accent: "#6366f1",
    name: "Graphite",
    description: "Cool grey steel shading to charcoal. Neutral and easy on the eyes.",
    nav: "sidebar", login: "split",
    fonts: { body: "inter", heading: "inter" },
    preview: { paper: "#16181c", gradient: "linear-gradient(160deg, #3d434d 0%, #272b32 55%, #16181c 100%)", surface: "#31353b", line: "#63666b", ink: "#f1f2f3", muted: "#85888c", nav: "#494e58", navInk: "#bfc1c3", font: "system-ui, sans-serif", radius: 8 },
  },
  {
    id: "obsidian", mode: "dark", accent: "#ea580c",
    name: "Black",
    description: "Pure black with a faint sheen. Sharp white text, made for OLED.",
    nav: "sidebar", login: "split",
    fonts: { body: "manrope", heading: "space-grotesk" },
    preview: { paper: "#000000", gradient: "linear-gradient(160deg, #1a1a1c 0%, #0a0a0b 55%, #000000 100%)", surface: "#151516", line: "#4e4e4f", ink: "#f1f1f1", muted: "#757576", nav: "#28282a", navInk: "#b8b8b8", font: "system-ui, sans-serif", radius: 6 },
  },
  {
    id: "forest", mode: "dark", accent: "#059669",
    name: "Forest",
    description: "Deep green running into black, with an emerald accent.",
    nav: "sidebar", login: "studio",
    fonts: { body: "work-sans", heading: "space-grotesk" },
    preview: { paper: "#03120c", gradient: "linear-gradient(160deg, #0f4430 0%, #08281c 55%, #03120c 100%)", surface: "#133226", line: "#4b645a", ink: "#e9f2ee", muted: "#71867d", nav: "#1d4f3c", navInk: "#b1c0ba", font: "system-ui, sans-serif", radius: 6 },
  },
  {
    id: "teal", mode: "dark", accent: "#0891b2",
    name: "Deep teal",
    description: "Ocean teal sinking into the deep. Calm and cool.",
    nav: "sidebar-floating", login: "split",
    fonts: { body: "figtree", heading: "lexend" },
    preview: { paper: "#021418", gradient: "linear-gradient(160deg, #0b4f5c 0%, #062e36 55%, #021418 100%)", surface: "#11373f", line: "#49686e", ink: "#e8f2f3", muted: "#6f898e", nav: "#1a5a66", navInk: "#b0c1c4", font: "system-ui, sans-serif", radius: 12 },
  },
  {
    id: "plum", mode: "dark", accent: "#9333ea",
    name: "Plum",
    description: "Velvet purple fading to near-black, with a violet glow.",
    nav: "sidebar-floating", login: "aurora",
    fonts: { body: "outfit", heading: "outfit" },
    preview: { paper: "#10051c", gradient: "linear-gradient(160deg, #43186a 0%, #260d3e 55%, #10051c 100%)", surface: "#301847", line: "#624f75", ink: "#f1ebf8", muted: "#847494", nav: "#4e2673", navInk: "#bfb4ca", font: "system-ui, sans-serif", radius: 14 },
  },
  {
    id: "wine", mode: "dark", accent: "#e11d48",
    name: "Wine",
    description: "Burgundy red shading into black. Warm and formal.",
    nav: "sidebar", login: "split",
    fonts: { body: "dm-sans", heading: "dm-sans" },
    preview: { paper: "#14040a", gradient: "linear-gradient(160deg, #5a1229 0%, #330a18 55%, #14040a 100%)", surface: "#3c1522", line: "#6d4d57", ink: "#f7ebee", muted: "#8e737b", nav: "#642036", navInk: "#c6b3b9", font: "system-ui, sans-serif", radius: 8 },
  },
  {
    id: "aurora", mode: "dark", accent: "#7c3aed",
    name: "Aurora",
    description: "Indigo, teal and magenta light blended across the night.",
    nav: "sidebar-floating", login: "aurora",
    fonts: { body: "urbanist", heading: "urbanist" },
    preview: { paper: "#3d1048", gradient: "linear-gradient(135deg, #2a2470 0%, #0f3d55 55%, #3d1048 100%)", surface: "#1a465d", line: "#517286", ink: "#edeef9", muted: "#7690a1", nav: "#373179", navInk: "#b6c2d0", font: "system-ui, sans-serif", radius: 14 },
  },
  {
    id: "tele_dark", mode: "dark", accent: "#ff99f7",
    brand: { primary: "#ff99f7", accent: "#02c473" },
    name: "Tele theme (dark)",
    description: "The Tele.com look on black, with Tele pink buttons and the five brand colours.",
    nav: "sidebar", login: "tele",
    fonts: { body: "funnel-sans", heading: "tele-display" },
    preview: { paper: "#000000", surface: "#191a17", line: "#32322e", ink: "#ffffff", muted: "#75756d", nav: "#000000", navInk: "#b4b4ab", font: "system-ui, sans-serif", radius: 16, tiles: ["#02c473", "#ff99f7", "#55e0e0"] },
  },
];

/**
 * Text colours a person can pick. Each belongs to one mode so text always stays readable:
 * dark inks for light themes, light inks for dark themes. `null` keeps the theme's own ink.
 */
export type FontColorDef = { id: string; mode: ThemeMode; color: string };
export const FONT_COLORS: FontColorDef[] = [
  { id: "graphite", mode: "light", color: "#1f2933" },
  { id: "jet", mode: "light", color: "#000000" },
  { id: "navy", mode: "light", color: "#14284b" },
  { id: "forest", mode: "light", color: "#173a2a" },
  { id: "plum", mode: "light", color: "#3d1d42" },
  { id: "espresso", mode: "light", color: "#3b2a1d" },
  { id: "snow", mode: "dark", color: "#ffffff" },
  { id: "silver", mode: "dark", color: "#d5d9e2" },
  { id: "ice", mode: "dark", color: "#d3e4ff" },
  { id: "mint", mode: "dark", color: "#c8f3df" },
  { id: "lavender", mode: "dark", color: "#e3dafe" },
  { id: "sand", mode: "dark", color: "#f2e5c9" },
];
export const fontColorsFor = (mode: ThemeMode) => FONT_COLORS.filter((c) => c.mode === mode);
/** The colour to use: only one made for the theme's mode counts; any other falls back to the theme's ink. */
export function fontColorFor(id: string | null | undefined, mode: ThemeMode): FontColorDef | undefined {
  return FONT_COLORS.find((c) => c.id === id && c.mode === mode);
}
export const themeMode = (t: ThemeDef): ThemeMode => t.mode ?? "light";
/** Whether the menu is a dark panel (every dark theme, and light themes with a dark sidebar).
 * The menu's text colour choices follow this, not the page, so menu labels always stay readable. */
export const menuMode = (t: ThemeDef): ThemeMode => (themeMode(t) === "dark" || t.nav === "sidebar-dark" ? "dark" : "light");

/** How heavy the menu's labels are. `null` keeps the theme's own (medium). */
export type MenuWeight = "regular" | "medium" | "semibold" | "bold";
export const MENU_WEIGHTS: { id: MenuWeight; weight: number }[] = [
  { id: "regular", weight: 400 },
  { id: "medium", weight: 500 },
  { id: "semibold", weight: 600 },
  { id: "bold", weight: 700 },
];

export const LOGIN_LAYOUTS: { id: LoginLayout; name: string; description: string }[] = [
  { id: "split", name: "Form left", description: "Sign-in form on the left, your headline panel on the right." },
  { id: "split_reverse", name: "Form right", description: "Headline panel on the left, sign-in form on the right." },
  { id: "centered", name: "Centered", description: "Just the sign-in box in the middle of the page." },
  { id: "glass", name: "Frosted glass", description: "A see-through card on a soft colour wash. Light and airy." },
  { id: "paper", name: "Warm paper", description: "Cream page, serif headline, no boxes. Calm and quiet." },
  { id: "studio", name: "Dark studio", description: "Dark console with a faint grid and a bright accent." },
  { id: "aurora", name: "Aurora", description: "Slowly drifting colour on a night sky behind a white card." },
  { id: "horizon", name: "Horizon", description: "A band in your brand colour with the card rising over it." },
  { id: "tele", name: "Tele login", description: "The Tele.com look: big headline and the dot globe. Has a light and a dark side." },
  { id: "telko", name: "telko.lab login", description: "The signature look: the form beside a night-teal panel with your headline and the red dot. Has a light and a dark side." },
];

export function themeDef(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? DARK_THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === "standard")!;
}

/** The sign-in layout in effect: the account's choice, else the theme's own default. */
export function loginLayoutFor(theme: string | null | undefined, layout: string | null | undefined): LoginLayout {
  return LOGIN_LAYOUTS.some((l) => l.id === layout) ? (layout as LoginLayout) : themeDef(theme).login;
}

/** What the Appearance page is trying on before it is saved. */
export type AppearancePreview = {
  theme: ThemeId; font_body: string | null; font_heading: string | null; font_color?: string | null;
  menu_color?: string | null; menu_weight?: string | null;
};

/** Lets the Appearance page try a theme and fonts on the whole admin screen before saving. */
export const ThemePreviewContext = createContext<(p: AppearancePreview | null) => void>(() => {});
export const useThemePreview = () => useContext(ThemePreviewContext);
