/** The builder's theme (colours, fonts, shapes, spacing) as CSS variables, and each block's own
 *  look (background, text colour, spacing, width) as classes. */
import type { CSSProperties } from "react";
import { imageUrl } from "./data";
import { style, themeValue, type Block, type Layout } from "./spec";

const FONTS: Record<string, string> = {
  jakarta: '"Plus Jakarta Sans Variable", system-ui, sans-serif',
  inter: '"Inter Variable", system-ui, sans-serif',
  outfit: '"Outfit Variable", system-ui, sans-serif',
  space: '"Space Grotesk Variable", system-ui, sans-serif',
  fraunces: '"Fraunces Variable", Georgia, serif',
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};
const GAP: Record<string, number> = { compact: 0.7, comfortable: 1, airy: 1.35 };
const SHADOW: Record<string, [string, string]> = {
  none: ["none", "none"],
  soft: ["0 1px 2px rgba(15,23,42,.06), 0 4px 14px -6px rgba(15,23,42,.12)", "0 18px 40px -18px rgba(15,23,42,.35)"],
  strong: ["0 2px 4px rgba(15,23,42,.08), 0 12px 28px -10px rgba(15,23,42,.3)", "0 30px 60px -20px rgba(15,23,42,.5)"],
};

/** Light (true) or dark colour, for text on top of it. */
export function isDark(hex: string | null | undefined): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

export function applyLayoutTheme(l: Layout) {
  const v = <T = string>(k: string) => themeValue<T>(l, k);
  const root = document.documentElement.style;
  const set = (k: string, val: string) => root.setProperty(k, val);
  const primary = v("color_primary");
  const accent = v("color_accent");
  set("--c-primary", primary);
  set("--c-accent", accent);
  set("--c-bg", v("color_bg"));
  set("--c-surface", v("color_surface"));
  set("--c-text", v("color_text"));
  set("--c-muted", v("color_muted"));
  set("--c-dark", v("color_dark"));
  set("--c-on-primary", isDark(primary) ? "#ffffff" : "#0b1220");
  set("--c-on-accent", isDark(accent) ? "#ffffff" : "#0b1220");
  set("--f-head", FONTS[v("font_heading")] ?? FONTS.jakarta);
  set("--f-body", FONTS[v("font_body")] ?? FONTS.inter);
  set("--w-head", String(v("heading_weight")));
  set("--case-head", v("heading_case") === "uppercase" ? "uppercase" : "none");
  set("--fs", `${Number(v<number>("base_size")) || 16}px`);
  const r = Number(v<number>("radius"));
  set("--r", `${Number.isFinite(r) ? r : 14}px`);
  const shape = v("button_shape");
  set("--r-btn", shape === "pill" ? "999px" : shape === "square" ? "0px" : `${Math.min(Number.isFinite(r) ? r : 14, 14)}px`);
  set("--w-page", `${Number(v<number>("content_width")) || 1180}px`);
  set("--gap", String(GAP[v("spacing")] ?? 1));
  const [sh, sh2] = SHADOW[v("shadow")] ?? SHADOW.soft;
  set("--shadow", sh);
  set("--shadow-lg", sh2);
  document.documentElement.dataset.btn = v("button_style");
  document.documentElement.dataset.motion = v<boolean>("motion") === false ? "off" : "on";
}

/** A block's section classes and inline style (background colour or picture). */
export function sectionLook(b: Block, l: Layout): { className: string; style: CSSProperties } {
  const bg = style(b, "bg");
  const color = style<string | undefined>(b, "bg_color");
  const pic = bg === "image" ? imageUrl(style(b, "bg_image")) : null;
  const css: CSSProperties = {};
  let dark = false;
  if (bg === "primary") dark = isDark(themeValue(l, "color_primary"));
  else if (bg === "accent") dark = isDark(themeValue(l, "color_accent"));
  else if (bg === "dark") dark = true;
  else if (bg === "gradient") {
    css.background = `linear-gradient(135deg, var(--c-primary), ${color || "var(--c-accent)"})`;
    dark = isDark(themeValue(l, "color_primary"));
  } else if (bg === "color" && color) {
    css.background = color;
    dark = isDark(color);
  } else if (bg === "image") {
    const shade = Math.max(0, Math.min(90, Number(style(b, "overlay")) || 0)) / 100;
    css.backgroundImage = `linear-gradient(rgba(5,10,20,${shade}), rgba(5,10,20,${shade}))${pic ? `, url("${pic}")` : ""}`;
    if (!pic) css.backgroundColor = "var(--c-dark)";
    dark = shade >= 0.25 || !pic;
  } else if (bg === "surface") dark = isDark(themeValue(l, "color_surface"));
  else dark = isDark(themeValue(l, "color_bg"));
  const text = style(b, "text");
  if (text === "light") dark = true;
  else if (text === "dark") dark = false;
  const cls = [
    "sec", `bg-${bg}`, dark ? "on-dark" : "on-light", `pt-${style(b, "pad_top")}`, `pb-${style(b, "pad_bottom")}`,
    `w-${style(b, "width")}`, `al-${style(b, "align")}`, `hide-${style(b, "hide_on")}`,
  ];
  return { className: cls.join(" "), style: css };
}
