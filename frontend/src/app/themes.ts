import { createContext, useContext } from "react";

/**
 * The looks an account can pick in Settings > Appearance. Each theme remaps the app's neutral
 * palette, fonts and corner radius (see the [data-theme] blocks in index.css), picks how the
 * menu is laid out, and suggests a sign-in page layout that the account can override.
 */
export type ThemeId = "standard" | "minimal" | "classic" | "elegant" | "classy" | "modern";
export type LoginLayout = "split" | "split_reverse" | "centered" | "glass" | "paper" | "studio" | "aurora" | "horizon";
export type NavStyle = "sidebar" | "sidebar-dark" | "sidebar-floating" | "topbar";

export type ThemeDef = {
  id: ThemeId;
  name: string;
  description: string;
  nav: NavStyle;
  login: LoginLayout;
  /** The theme's own fonts (ids from fonts.ts); an account can swap either one. */
  fonts: { body: string; heading: string };
  /** Fixed colours for the little preview card (the live palette is in index.css). */
  preview: { paper: string; surface: string; line: string; ink: string; muted: string; nav: string; navInk: string; font: string; radius: number };
};

export const THEMES: ThemeDef[] = [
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
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

/** The sign-in layout in effect: the account's choice, else the theme's own default. */
export function loginLayoutFor(theme: string | null | undefined, layout: string | null | undefined): LoginLayout {
  return LOGIN_LAYOUTS.some((l) => l.id === layout) ? (layout as LoginLayout) : themeDef(theme).login;
}

/** What the Appearance page is trying on before it is saved. */
export type AppearancePreview = { theme: ThemeId; font_body: string | null; font_heading: string | null };

/** Lets the Appearance page try a theme and fonts on the whole admin screen before saving. */
export const ThemePreviewContext = createContext<(p: AppearancePreview | null) => void>(() => {});
export const useThemePreview = () => useContext(ThemePreviewContext);
