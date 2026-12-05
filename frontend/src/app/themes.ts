import { createContext, useContext } from "react";

/**
 * The looks an account can pick in Settings > Appearance. Each theme remaps the app's neutral
 * palette, fonts and corner radius (see the [data-theme] blocks in index.css), picks how the
 * menu is laid out, and suggests a sign-in page layout that the account can override.
 */
export type LightThemeId = "standard" | "minimal" | "classic" | "elegant" | "classy" | "modern";
/** Dark themes are a personal choice only (Profile > My appearance), never an account's look. */
export type DarkThemeId = "midnight" | "obsidian" | "aurora" | "carbon" | "nebula" | "abyss";
export type ThemeId = LightThemeId | DarkThemeId;
export type ThemeMode = "light" | "dark";
export type LoginLayout = "split" | "split_reverse" | "centered" | "glass" | "paper" | "studio" | "aurora" | "horizon";
export type NavStyle = "sidebar" | "sidebar-dark" | "sidebar-floating" | "topbar";

export type ThemeDef<I extends ThemeId = ThemeId> = {
  id: I;
  mode?: ThemeMode;
  /** Dark themes: the colour used for buttons and highlights when the brand colour is too dark to see. */
  accent?: string;
  name: string;
  description: string;
  nav: NavStyle;
  login: LoginLayout;
  /** The theme's own fonts (ids from fonts.ts); an account can swap either one. */
  fonts: { body: string; heading: string };
  /** Fixed colours for the little preview card (the live palette is in index.css). */
  preview: { paper: string; surface: string; line: string; ink: string; muted: string; nav: string; navInk: string; font: string; radius: number };
};

export const THEMES: ThemeDef<LightThemeId>[] = [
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
];

/** Ultra-modern dark looks. Palettes are in index.css ([data-theme] blocks under "Dark themes"). */
export const DARK_THEMES: ThemeDef<DarkThemeId>[] = [
  {
    id: "midnight", mode: "dark", accent: "#3d6df5",
    name: "Midnight",
    description: "Deep navy with an electric blue glow and a floating glass menu.",
    nav: "sidebar-floating", login: "split",
    fonts: { body: "inter", heading: "sora" },
    preview: { paper: "#0a0f1e", surface: "#10172a", line: "#243050", ink: "#eef2fb", muted: "#5b6889", nav: "#151d33", navInk: "#a9b4cd", font: "system-ui, sans-serif", radius: 12 },
  },
  {
    id: "obsidian", mode: "dark", accent: "#ea580c",
    name: "Obsidian",
    description: "True black for OLED screens, sharp white type and an ember accent.",
    nav: "sidebar", login: "split",
    fonts: { body: "manrope", heading: "space-grotesk" },
    preview: { paper: "#050506", surface: "#0e0e10", line: "#28282c", ink: "#f3f3f5", muted: "#5e5e66", nav: "#121214", navInk: "#ababb3", font: "system-ui, sans-serif", radius: 6 },
  },
  {
    id: "aurora", mode: "dark", accent: "#7c4dff",
    name: "Aurora",
    description: "Indigo night with violet and teal light, soft rounded glass.",
    nav: "sidebar-floating", login: "aurora",
    fonts: { body: "outfit", heading: "outfit" },
    preview: { paper: "#0b0918", surface: "#120f24", line: "#2c2650", ink: "#f2f0fc", muted: "#655c8e", nav: "#1a1630", navInk: "#b2abd0", font: "system-ui, sans-serif", radius: 14 },
  },
  {
    id: "carbon", mode: "dark", accent: "#059669",
    name: "Carbon",
    description: "Graphite and terminal green. Tight corners, built for long sessions.",
    nav: "sidebar", login: "studio",
    fonts: { body: "work-sans", heading: "space-grotesk" },
    preview: { paper: "#070a09", surface: "#0e1311", line: "#252d29", ink: "#eff4f1", muted: "#5a6660", nav: "#121816", navInk: "#a8b3ad", font: "system-ui, sans-serif", radius: 4 },
  },
  {
    id: "nebula", mode: "dark", accent: "#db2777",
    name: "Nebula",
    description: "Plum-black with a magenta glow. Bold and a little playful.",
    nav: "sidebar-floating", login: "aurora",
    fonts: { body: "plus-jakarta-sans", heading: "urbanist" },
    preview: { paper: "#0f0912", surface: "#170e1b", line: "#34223b", ink: "#f7f1f9", muted: "#725b7c", nav: "#1f1424", navInk: "#bda9c5", font: "system-ui, sans-serif", radius: 12 },
  },
  {
    id: "abyss", mode: "dark", accent: "#0891b2",
    name: "Abyss",
    description: "Deep-sea teal with cyan highlights. Calm and cool on the eyes.",
    nav: "sidebar", login: "studio",
    fonts: { body: "figtree", heading: "lexend" },
    preview: { paper: "#041016", surface: "#08171e", line: "#1b333d", ink: "#edf5f8", muted: "#4d6c78", nav: "#0f1f26", navInk: "#9fb8c1", font: "system-ui, sans-serif", radius: 12 },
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

export const LOGIN_LAYOUTS: { id: LoginLayout; name: string; description: string }[] = [
  { id: "split", name: "Form left", description: "Sign-in form on the left, your headline panel on the right." },
  { id: "split_reverse", name: "Form right", description: "Headline panel on the left, sign-in form on the right." },
  { id: "centered", name: "Centered", description: "Just the sign-in box in the middle of the page." },
  { id: "glass", name: "Frosted glass", description: "A see-through card on a soft colour wash. Light and airy." },
  { id: "paper", name: "Warm paper", description: "Cream page, serif headline, no boxes. Calm and quiet." },
  { id: "studio", name: "Dark studio", description: "Dark console with a faint grid and a bright accent." },
  { id: "aurora", name: "Aurora", description: "Slowly drifting colour on a night sky behind a white card." },
  { id: "horizon", name: "Horizon", description: "A band in your brand colour with the card rising over it." },
];

export function themeDef(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? DARK_THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

/** The sign-in layout in effect: the account's choice, else the theme's own default. */
export function loginLayoutFor(theme: string | null | undefined, layout: string | null | undefined): LoginLayout {
  return LOGIN_LAYOUTS.some((l) => l.id === layout) ? (layout as LoginLayout) : themeDef(theme).login;
}

/** What the Appearance page is trying on before it is saved. */
export type AppearancePreview = { theme: ThemeId; font_body: string | null; font_heading: string | null; font_color?: string | null };

/** Lets the Appearance page try a theme and fonts on the whole admin screen before saving. */
export const ThemePreviewContext = createContext<(p: AppearancePreview | null) => void>(() => {});
export const useThemePreview = () => useContext(ThemePreviewContext);
