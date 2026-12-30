/**
 * Email designs: the same blocks the server renders (backend/app/services/campaign_render.py),
 * drawn here for the designer's canvas and the template thumbnails. Keep the two in step: a
 * block's props mean the same on both sides. The server's version is what is actually sent.
 */

export type BlockType =
  | "header" | "hero" | "heading" | "text" | "image" | "button" | "columns" | "offer"
  | "divider" | "spacer" | "social" | "video" | "html" | "footer" | "motion" | "summary" | "dots" | "chat" | "apps" | "stats" | "tags";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Props = Record<string, any>;
export type Block = { id: string; type: BlockType; props: Props };

export type DesignSettings = {
  background: string;
  content_background: string;
  content_width: number;
  font: string;
  heading_font: string | null;
  text_color: string;
  heading_color: string;
  link_color: string;
  button_color: string;
  button_text_color: string;
  radius: number;
  font_size: number;
  line_height: number;
  padding: number;
  heading_weight?: number;
  heading_spacing?: number;
  button_caps?: boolean;
  /** Keep the designed colours in Gmail's dark mode; not set = on for designs with colour boxes. */
  keep_colors?: boolean | null;
};

export type Design = { settings: DesignSettings; blocks: Block[] };

export const DEFAULT_SETTINGS: DesignSettings = {
  background: "#EEF2F7", content_background: "#FFFFFF", content_width: 600, font: "system", heading_font: null,
  text_color: "#1E293B", heading_color: "#0F172A", link_color: "#2563EB", button_color: "#2563EB",
  button_text_color: "#FFFFFF", radius: 12, font_size: 15, line_height: 1.6, padding: 28,
  heading_weight: 800, heading_spacing: 0, button_caps: false,
};

export const FONTS: Record<string, [string, string]> = {
  system: ["System", "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"],
  arial: ["Arial", "Arial,Helvetica,sans-serif"],
  helvetica: ["Helvetica", "Helvetica,Arial,sans-serif"],
  verdana: ["Verdana", "Verdana,Geneva,sans-serif"],
  tahoma: ["Tahoma", "Tahoma,Verdana,sans-serif"],
  trebuchet: ["Trebuchet MS", "'Trebuchet MS',Helvetica,sans-serif"],
  georgia: ["Georgia", "Georgia,'Times New Roman',serif"],
  times: ["Times New Roman", "'Times New Roman',Times,serif"],
  courier: ["Courier New", "'Courier New',Courier,monospace"],
};

/** The fonts of My appearance, for emails (campaign_render.WEB_FONTS on the server). Mail apps
 *  that load web fonts show them; Gmail and Outlook on Windows use the look-alike fallback. */
const SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',serif";
export const WEB_FONTS: Record<string, [string, string, string]> = {
  inter: ["Inter", "400;600;700;800", SANS], poppins: ["Poppins", "400;600;700;800", SANS], raleway: ["Raleway", "400;600;700;800", SANS],
  nunito: ["Nunito", "400;600;700;800", SANS], montserrat: ["Montserrat", "400;600;700;800", SANS], manrope: ["Manrope", "400;600;700;800", SANS],
  "plus-jakarta-sans": ["Plus Jakarta Sans", "400;600;700;800", SANS], "dm-sans": ["DM Sans", "400;600;700;800", SANS],
  outfit: ["Outfit", "400;600;700;800", SANS], figtree: ["Figtree", "400;600;700;800", SANS], urbanist: ["Urbanist", "400;600;700;800", SANS],
  lexend: ["Lexend", "400;600;700;800", SANS], "space-grotesk": ["Space Grotesk", "400;600;700", SANS], sora: ["Sora", "400;600;700;800", SANS],
  "work-sans": ["Work Sans", "400;600;700;800", SANS], rubik: ["Rubik", "400;600;700;800", SANS], quicksand: ["Quicksand", "400;600;700", SANS],
  "josefin-sans": ["Josefin Sans", "400;600;700", SANS], lato: ["Lato", "400;700;900", SANS], "open-sans": ["Open Sans", "400;600;700;800", SANS],
  roboto: ["Roboto", "400;500;700;900", SANS], "noto-sans": ["Noto Sans", "400;600;700;800", SANS],
  "playfair-display": ["Playfair Display", "400;500;600;700;800", SERIF], "dm-serif-display": ["DM Serif Display", "400", SERIF],
  fraunces: ["Fraunces", "400;500;600;700;800", SERIF], "cormorant-garamond": ["Cormorant Garamond", "400;500;600;700", SERIF],
  "eb-garamond": ["EB Garamond", "400;500;600;700;800", SERIF], "libre-baskerville": ["Libre Baskerville", "400;700", SERIF],
  lora: ["Lora", "400;500;600;700", SERIF], merriweather: ["Merriweather", "400;700;900", SERIF],
  "funnel-sans": ["Funnel Sans", "400;500;600;700", SANS],
};

/** Brand fonts served by this app (campaign_render.BRAND_FONTS): name, [weight, file], fallback. */
export const BRAND_FONTS: Record<string, [string, [number, string][], string]> = {
  "tele-display": ["Tele Display", [[500, "TeleDisplay-500"], [600, "TeleDisplay-600"]], `'Funnel Sans',${SANS}`],
};

export function fontStack(key: string | null | undefined): string | null {
  if (!key) return null;
  const b = BRAND_FONTS[key];
  if (b) return `'${b[0]}',${b[2]}`;
  const w = WEB_FONTS[key];
  if (w) return `'${w[0]}',${w[2]}`;
  return FONTS[key]?.[1] ?? null;
}

/** <link> tags for the web fonts a design uses (the same the server puts in the email). */
export function fontLinks(keys: (string | null | undefined)[], assetBase = ""): string {
  const brand = [...new Set(keys.filter((k): k is string => !!k && k in BRAND_FONTS))];
  const all = brand.length ? [...keys, "funnel-sans"] : keys;
  const links = [...new Set(all.filter((k): k is string => !!k && k in WEB_FONTS))].map((k) => {
    const [name, weights] = WEB_FONTS[k]!;
    return `<link href="https://fonts.googleapis.com/css2?family=${name.replace(/ /g, "+")}:wght@${weights}&amp;display=swap" rel="stylesheet">`;
  }).join("");
  return links + (brand.length ? `<style>${brandFontFaces(brand, assetBase)}</style>` : "");
}

/** @font-face rules for brand fonts (also put in the app page by loadBrandFont). */
export function brandFontFaces(keys: string[], assetBase = ""): string {
  const base = assetBase.replace(/\/$/, "");
  return keys.flatMap((k) => {
    const f = BRAND_FONTS[k];
    if (!f) return [];
    return f[1].map(([w, file]) => `@font-face{font-family:'${f[0]}';font-style:normal;font-weight:${w};font-display:swap;src:url('${base}/api/v1/c/f/${file}.woff2') format('woff2'),url('${base}/api/v1/c/f/${file}.ttf') format('truetype')}`);
  }).join("");
}

/** Puts a brand font in the app's own page (the designer canvas draws blocks there). */
export function loadBrandFont(key: string | null | undefined) {
  if (typeof document === "undefined" || !key || !BRAND_FONTS[key]) return;
  const id = `kk-brand-font-${key}`;
  if (document.getElementById(id)) return;
  const el = document.createElement("style");
  el.id = id;
  el.textContent = brandFontFaces([key], window.location.origin);
  document.head.appendChild(el);
}

export const DOT_SHAPES = ["globe", "pin", "heart", "palm", "signal", "sim", "chat", "gift", "sparkle", "percent"] as const;
export const DOT_PALETTES = ["mixed", "rainbow", "green", "pink", "brown", "blue", "red", "black", "white"] as const;

/** The dot picture's address settings (campaign_render.dots_query on the server). */
export function dotsQuery(p: Props): string {
  const shape = (DOT_SHAPES as readonly string[]).includes(p.shape) ? p.shape : "globe";
  const palette = (DOT_PALETTES as readonly string[]).includes(p.palette) ? p.palette : "mixed";
  const v = num(p, "variation", 1, 1, 99);
  return `s=${shape}&p=${palette}${v !== 1 ? `&v=${v}` : ""}`;
}

/** Chat bubbles, one per line: [sent by the reader, words]. ">" starts the reader's own. */
export function chatLines(v: unknown, limit = 12): [boolean, string][] {
  return String(v ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l): [boolean, string] => (l.startsWith(">") ? [true, l.slice(1).trim()] : [false, l])).slice(0, limit);
}

export const SOCIAL_NETWORKS = ["facebook", "instagram", "x", "linkedin", "youtube", "tiktok", "whatsapp", "telegram", "website"] as const;
const SOCIAL_COLORS: Record<string, string> = {
  facebook: "#1877F2", instagram: "#E1306C", x: "#0F172A", linkedin: "#0A66C2", youtube: "#FF0000",
  tiktok: "#111111", whatsapp: "#25D366", telegram: "#229ED9", website: "#475569",
};
const SOCIAL_LABELS: Record<string, string> = {
  facebook: "Facebook", instagram: "Instagram", x: "X", linkedin: "LinkedIn", youtube: "YouTube",
  tiktok: "TikTok", whatsapp: "WhatsApp", telegram: "Telegram", website: "Website",
};

const HEX = /^#[0-9A-Fa-f]{6}$/;
const SAFE_URL = /^(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+|tel:[+0-9 ()-]+|\{\{\s*[a-z_]+\s*\}\})$/;

export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const str = (p: Props, k: string, d = "", limit = 5000) => (p[k] == null ? d : String(p[k]).slice(0, limit));
const num = (p: Props, k: string, d: number, lo: number, hi: number) => {
  const v = Number(p[k] ?? d);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.trunc(v))) : d;
};
const col = (p: Props, k: string): string | null => (typeof p[k] === "string" && HEX.test(p[k]) ? p[k] : null);
const align = (p: Props, d = "left") => (["left", "center", "right"].includes(p.align) ? p.align : d);
export const safeUrl = (u: string) => {
  const v = (u || "").trim();
  return v && SAFE_URL.test(v) ? v : null;
};

function lum(c: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b;
}
const muted = (bg: string) => (lum(bg) > 140 ? "#64748B" : "#CBD5E1");
export const onColor = (bg: string) => (lum(bg) > 160 ? "#0F172A" : "#FFFFFF");

type Ctx = { st: DesignSettings; font: string; headingFont: string; brandName: string; logoUrl: string | null; logoDarkUrl: string | null; assetBase: string; storeUrls: Record<string, string>; socialUrls: Record<string, string> };

export const LOGO_THEMES = ["auto", "light", "dark"] as const;

/** App Store and Google Play badges (app/data/brand/stores): key, file, width at 40px high, alt. */
export const STORE_BADGES = [
  ["app_store", "app-store", 124, "Download on the App Store"],
  ["play_store", "google-play", 138, "Get it on Google Play"],
] as const;
export const BADGE_THEMES = ["auto", "black", "white"] as const;

/** The account's logo for a header: the dark-theme logo on a dark background, the light-theme one
 *  on a light background (logo_theme auto), or the one picked. Mirrors header_logo() on the server. */
function headerLogo(p: Props, ctx: Ctx): string {
  const light = ctx.logoUrl ?? "", dark = ctx.logoDarkUrl ?? "";
  let want = LOGO_THEMES.includes(p.logo_theme as never) ? String(p.logo_theme) : "auto";
  if (want === "auto") want = lum(col(p, "background") ?? ctx.st.content_background) < 128 ? "dark" : "light";
  return want === "dark" ? dark || light : light || dark;
}

/* ── Moving words (CSS): Apple Mail and iOS play them; Gmail and Outlook show them standing still. ── */

export const ANIMATIONS = ["none", "rise", "pop", "glow", "pulse", "wiggle"] as const;
export const ANIM_CSS =
  "@keyframes kk-rise{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}"
  + "@keyframes kk-pop{0%{opacity:0;transform:scale(.8)}60%{opacity:1;transform:scale(1.05)}100%{transform:scale(1)}}"
  + "@keyframes kk-glow{0%,100%{text-shadow:0 0 0 rgba(255,255,255,0)}50%{text-shadow:0 0 18px rgba(255,255,255,.75)}}"
  + "@keyframes kk-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}"
  + "@keyframes kk-wiggle{0%,80%,100%{transform:rotate(0)}85%{transform:rotate(-3deg)}90%{transform:rotate(3deg)}95%{transform:rotate(-2deg)}}"
  + ".kk-a-rise{animation:kk-rise .9s ease-out both}"
  + ".kk-a-rise2{animation:kk-rise .9s .25s ease-out both}"
  + ".kk-a-pop{animation:kk-pop .8s cubic-bezier(.2,.9,.3,1.3) both}"
  + ".kk-a-glow{animation:kk-glow 2.4s ease-in-out infinite}"
  + ".kk-a-pulse{animation:kk-pulse 1.6s ease-in-out infinite}"
  + ".kk-a-wiggle{animation:kk-wiggle 2.8s ease-in-out infinite}"
  + "@media (prefers-reduced-motion:reduce){[class*=kk-a-]{animation:none!important}}";

function animClass(p: Props, second = false): string {
  const a = p.animate;
  if (!(ANIMATIONS as readonly string[]).includes(a) || a === "none") return "";
  if (second) return a === "rise" || a === "pop" ? ' class="kk-a-rise2"' : "";
  return ` class="kk-a-${a}"`;
}

/* ── Motion banners: an animated GIF made by the server from these settings (campaign_motion.py). ── */

export const MOTION_EFFECTS = ["confetti", "sparkle", "snow", "fireworks", "hearts", "bubbles", "rays", "neon", "shine", "gold", "bokeh", "frame", "none"] as const;
export const MOTION_TEXT = ["pop", "rise", "slide", "fade", "type", "none"] as const;
export const MOTION_FONTS = ["clean", "warm", "bold", "condensed", "script", "serif", "luxe", "italic", "elegant", "modern", "tele"] as const;
export const BUTTON_STYLES = ["solid", "outline", "link"] as const;
const MOTION_FIELDS: [string, string][] = [
  ["effect", "fx"], ["text_animation", "ta"], ["title", "t"], ["subtitle", "s"], ["badge", "b"], ["font", "f"],
  ["color1", "c1"], ["color2", "c2"], ["text_color", "tc"], ["accent", "ac"], ["height", "h"], ["until", "u"], ["background_style", "g"],
];

/** The banner picture's address settings, in the same order as the server builds them. */
export function motionQuery(p: Props): string {
  const q = new URLSearchParams();
  for (const [prop, key] of MOTION_FIELDS) {
    const v = p[prop];
    if (v == null || v === "") continue;
    let s = String(v);
    if (["c1", "c2", "tc", "ac"].includes(key)) s = s.replace(/^#/, "").toUpperCase();
    q.append(key, s.slice(0, 120));
  }
  return q.toString();
}

export const motionSrc = (p: Props, base = "") => `${base.replace(/\/$/, "")}/api/v1/c/m.gif?${motionQuery(p)}`;

function href(url: string): string | null {
  const clean = safeUrl(url);
  return clean ? esc(clean) : null;
}

export function inline(text: string, ctx: Ctx, color?: string): string {
  let out = esc(text);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<![*\w])\*([^*\n]+)\*(?!\w)/g, "<em>$1</em>");
  const lc = color ?? ctx.st.link_color;
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
    const h = href(unesc(url));
    return h ? `<a href="${h}" style="color:${lc};text-decoration:underline">${label}</a>` : m;
  });
  return out.replace(/\n/g, "<br>");
}

/** An extra line of words inside a box (code box, colour panel): its own font, size, weight,
 *  colour and space above, and a link for the whole line (campaign_render._note). */
function note(p: Props, ctx: Ctx, c: string, space: number): string {
  const t = str(p, "note", "", 400);
  if (!t) return "";
  const nc = col(p, "note_color") ?? c;
  const font = p.note_font === "heading" ? ctx.headingFont : ctx.font;
  const h = p.note_link ? href(str(p, "note_link")) : null;
  const words = inline(t, ctx, nc);
  const body = h ? `<a href="${h}" style="color:${nc};text-decoration:${p.note_underline === false ? "none" : "underline"}">${words}</a>` : words;
  return `<div style="margin-top:${num(p, "note_space", space, 0, 60)}px;font-family:${font};font-size:${num(p, "note_size", 14, 10, 28)}px;font-weight:${p.note_weight === "bold" ? 700 : 400};line-height:1.5;color:${nc}">${body}</div>`;
}

const btnStyle = (v: unknown) => ((BUTTON_STYLES as readonly unknown[]).includes(v) ? String(v) : "solid");

function button(ctx: Ctx, label: string, url: string, o: { color: string; text: string; radius: number; align: string; full?: boolean; size?: string; anim?: string; style?: string }) {
  const h = href(url) ?? "#";
  const caps = ctx.st.button_caps;
  if (o.style === "link") {
    const lfs = ({ sm: 14, md: 16, lg: 18 } as Record<string, number>)[o.size ?? "md"] ?? 16;
    return `<div${o.anim ?? ""} style="text-align:${o.align}"><a href="${h}" style="font-family:${ctx.font};font-size:${lfs}px;font-weight:600;color:${o.color};text-decoration:none">${esc(label)}&nbsp;&rsaquo;</a></div>`;
  }
  const [fill, ink] = o.style === "outline" ? [`border:1px solid ${o.color};background:transparent`, o.color] : [`background:${o.color}`, o.text];
  const pad = ({ sm: "9px 18px", md: "13px 28px", lg: "16px 38px" } as Record<string, string>)[o.size ?? "md"] ?? "13px 28px";
  const fs = ({ sm: 13, md: 15, lg: 17 } as Record<string, number>)[o.size ?? "md"] ?? 15;
  return `<table role="presentation" cellpadding="0" cellspacing="0"${o.full ? ' width="100%"' : ""} align="${o.align}"${o.anim ?? ""} style="margin:${o.align === "center" ? "0 auto" : "0"}"><tr>`
    + `<td align="center" style="border-radius:${o.radius}px;${fill}">`
    + `<a href="${h}" style="display:${o.full ? "block" : "inline-block"};padding:${pad};font-family:${ctx.font};font-size:${fs - (caps ? 1 : 0)}px;font-weight:${o.style === "outline" ? 600 : 700};${caps ? "letter-spacing:2px;text-transform:uppercase;" : "letter-spacing:.2px;"}color:${ink};text-decoration:none;border-radius:${o.radius}px">${esc(label)}</a>`
    + "</td></tr></table>";
}

function wrap(inner: string, p: Props, ctx: Ctx, pad: [number, number] = [12, 12], side?: number) {
  const bg = col(p, "background");
  const top = num(p, "padding_top", pad[0], 0, 120);
  const bottom = num(p, "padding_bottom", pad[1], 0, 120);
  const s = side ?? ctx.st.padding;
  const box = col(p, "box_color");
  if (box) {
    // A rounded colour box around the block; blocks in a row with the same box (rounded at the top
    // of the first, the bottom of the last) read as one panel (campaign_render._wrap).
    const r = num(p, "box_radius", 28, 0, 48), round = BOX_ROUNDS.includes(p.box_round) ? p.box_round : "all";
    const corners = round === "all" ? `${r}px` : round === "top" ? `${r}px ${r}px 0 0` : round === "bottom" ? `0 0 ${r}px ${r}px` : "0";
    const inset = num(p, "box_inset", s, 0, 60), inside = num(p, "box_padding", 24, 0, 120);
    return `<tr><td class="kk-pad" style="${bg ? `background:${bg};` : ""}padding:0 ${inset}px"><div class="kk-box" style="background:${box};border-radius:${corners};overflow:hidden;padding:${top}px ${inside}px ${bottom}px ${inside}px">${inner}</div></td></tr>`;
  }
  return `<tr><td class="kk-pad" style="${bg ? `background:${bg};` : ""}padding:${top}px ${s}px ${bottom}px ${s}px">${inner}</td></tr>`;
}

/** Which corners of a block's colour box are round (one box alone, or the top/middle/bottom of a panel). */
export const BOX_ROUNDS = ["all", "top", "none", "bottom"];

const ASSET_NAME = /^[a-z0-9-]+\/[a-z0-9_-]+\.(png|gif|jpg)$/;

/** A ready-made template's own picture, served by the app (campaign_render.asset_url). */
export function assetUrl(p: Props, ctx: { assetBase: string }): string {
  const name = str(p, "asset", "", 120);
  return ASSET_NAME.test(name) ? `${ctx.assetBase.replace(/\/$/, "")}/api/v1/c/b/${name}` : "";
}

/** The copy icon after a promo code (campaign_render._copy_icon). In the sent email it links to a
 *  page that copies the code; here it is only drawn. */
function copyIcon(code: string, color: string, ctx: Ctx): string {
  const plain = code.trim().replace(/\{\{\s*[a-zA-Z_][a-zA-Z0-9_.]*\s*(?:\|[^}]*)?\}\}/g, "x");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(plain)) return "";
  return `<span style="display:inline-block;padding:4px 0 4px 10px;vertical-align:middle;line-height:0;letter-spacing:0"><img src="${ctx.assetBase.replace(/\/$/, "")}/api/v1/c/k.png?c=${color.slice(1)}" width="18" height="18" alt="" style="display:inline-block;width:18px;height:18px;border:0"></span>`;
}

/** Class and side padding of column i of n: the gap only between columns (campaign_render._gutter). */
function gutter(i: number, n: number, gap: number): string {
  const share = Math.round((gap * (n - 1)) / n), left = n > 1 ? Math.round((share * i) / (n - 1)) : 0;
  return `class="kk-col${i === n - 1 ? " kk-end" : ""}" style="padding:0 ${share - left}px 0 ${left}px`;
}

/** What changes on phones (campaign_render's media query), under the given selector. */
export const phoneCss = (at = "") =>
  `${at}.kk-col{display:block!important;width:100%!important;padding:0 0 16px 0!important}${at}.kk-col.kk-end{padding-bottom:0!important}`
  + `${at}.kk-pad{padding-left:18px!important;padding-right:18px!important}${at}.kk-box{padding-left:16px!important;padding-right:16px!important}`
  + `${at}.kk-code{letter-spacing:1px!important}`;

/** On when the design keeps its colours in Gmail's dark mode (campaign_render.keeps_colors). */
export const keepsColors = (d: Design): boolean =>
  d.settings.keep_colors ?? d.blocks.some((b) => /^#[0-9a-f]{6}$/i.test(String(b.props?.box_color ?? "")));

const R: Record<BlockType, (p: Props, ctx: Ctx) => string> = {
  header(p, ctx) {
    const a = align(p, "center");
    const img = str(p, "image_url") || assetUrl(p, ctx) || (p.use_logo !== false ? headerLogo(p, ctx) : "");
    const width = num(p, "width", 150, 40, 400);
    const title = str(p, "text", "", 150);
    const c = col(p, "color") ?? ctx.st.heading_color;
    const parts: string[] = [];
    if (img && safeUrl(img)) parts.push(`<img src="${esc(img)}" width="${width}" alt="${esc(ctx.brandName)}" style="display:inline-block;max-width:100%;height:auto;border:0">`);
    if (title || !parts.length) parts.push(`<div style="font-family:${ctx.headingFont};font-size:20px;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${c};margin-top:${parts.length ? 6 : 0}px">${esc(title || ctx.brandName)}</div>`);
    return wrap(`<div style="text-align:${a}">${parts.join("")}</div>`, p, ctx, [22, 14]);
  },
  hero(p, ctx) {
    const bg = col(p, "background") ?? ctx.st.button_color;
    const c = col(p, "text_color") ?? onColor(bg);
    const img = safeUrl(str(p, "image_url"));
    const a = align(p, "center");
    const height = num(p, "min_height", 280, 120, 600);
    const title = str(p, "title", "", 200), subtitle = str(p, "subtitle", "", 600), eyebrow = str(p, "eyebrow", "", 80);
    let inner = "";
    if (eyebrow) inner += `<div style="font-family:${ctx.font};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${c};opacity:.85;margin-bottom:10px">${esc(eyebrow)}</div>`;
    if (title) inner += `<h1${animClass(p)} style="margin:0 0 12px 0;font-family:${ctx.headingFont};font-size:${num(p, "title_size", 34, 18, 64)}px;line-height:1.15;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${c}">${inline(title, ctx, c)}</h1>`;
    if (subtitle) inner += `<p${animClass(p, true)} style="margin:0 0 22px 0;font-family:${ctx.font};font-size:17px;line-height:1.5;color:${c}">${inline(subtitle, ctx, c)}</p>`;
    const label = str(p, "button_label", "", 60), url = str(p, "button_url");
    if (label && url) {
      const bcol = col(p, "button_color") ?? (c === "#FFFFFF" ? "#FFFFFF" : ctx.st.button_color);
      inner += button(ctx, label, url, { color: bcol, text: col(p, "button_text_color") ?? onColor(bcol), radius: num(p, "button_radius", 999, 0, 999), align: a, anim: animClass({ animate: p.button_animate }), style: btnStyle(p.button_style) });
    }
    inner += note(p, ctx, c, 16);
    const side = ctx.st.padding + 8;
    const radius = num(p, "radius", 0, 0, 40);
    if (img && p.layout === "image_top") {
      const pic = `<img src="${esc(img)}" width="100%" alt="${esc(str(p, "alt", title, 200))}" style="display:block;width:100%;height:auto;border:0;border-radius:${radius}px ${radius}px 0 0">`;
      const body = `<div style="background:${bg};padding:32px ${side}px;text-align:${a};border-radius:0 0 ${radius}px ${radius}px">${inner}</div>`;
      return wrap(pic + body, { ...p, background: null }, ctx, [0, 0], 0);
    }
    const grad = col(p, "gradient");
    const bgImg = img ? `background-image:url('${esc(img)}');background-size:cover;background-position:center;` : grad ? `background-image:linear-gradient(135deg,${bg},${grad});` : "";
    const shade = img && p.overlay !== false ? "background-image:linear-gradient(rgba(15,23,42,.15),rgba(15,23,42,.55));" : "";
    return wrap(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};${bgImg}border-radius:${radius}px"><tr><td height="${height}" valign="middle" style="${shade}padding:44px ${side}px;text-align:${a};border-radius:${radius}px">${inner}</td></tr></table>`,
      { ...p, background: null }, ctx, [num(p, "padding_top", 0, 0, 60), num(p, "padding_bottom", 0, 0, 60)], num(p, "inset", 0, 0, 40),
    );
  },
  heading(p, ctx) {
    const level = num(p, "level", 2, 1, 3);
    const size = num(p, "size", ({ 1: 30, 2: 24, 3: 19 } as Record<number, number>)[level] ?? 24, 14, 60);
    const c = col(p, "color") ?? ctx.st.heading_color;
    const eyebrow = str(p, "eyebrow", "", 80);
    const top = eyebrow ? `<div style="font-family:${ctx.font};font-size:11px;font-weight:600;letter-spacing:3px;text-transform:uppercase;color:${col(p, "eyebrow_color") ?? ctx.st.link_color};text-align:${align(p)};margin:0 0 10px 0">${esc(eyebrow)}</div>` : "";
    return wrap(top + `<h${level} style="margin:0;font-family:${ctx.headingFont};font-size:${size}px;line-height:1.25;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${c};text-align:${align(p)}">${inline(str(p, "text", "", 300), ctx)}</h${level}>`, p, ctx, [16, 6]);
  },
  text(p, ctx) {
    const c = col(p, "color") ?? ctx.st.text_color;
    const size = num(p, "size", ctx.st.font_size, 11, 24);
    const paras = str(p, "text").trim().split(/\n\s*\n/).filter((x) => x.trim());
    const out = paras.map((para) => {
      const lines = para.split("\n");
      if (lines.every((l) => /^\s*(- |• )/.test(l))) {
        return `<ul style="margin:0 0 14px 0;padding-left:22px">${lines.map((li) => `<li style="margin:0 0 6px 0">${inline(li.trimStart().slice(2), ctx)}</li>`).join("")}</ul>`;
      }
      return `<p style="margin:0 0 14px 0">${inline(para, ctx)}</p>`;
    });
    return wrap(`<div style="font-family:${ctx.font};font-size:${size}px;line-height:${ctx.st.line_height};color:${c};text-align:${align(p)}">${out.join("")}</div>`, p, ctx, [6, 6]);
  },
  image(p, ctx) {
    const src = safeUrl(str(p, "image_url") || str(p, "url") || assetUrl(p, ctx));
    if (!src || src.startsWith("{{")) return wrap(placeholder("image"), p, ctx, [8, 8]);
    const width = num(p, "width", 100, 10, 100);
    const radius = num(p, "radius", 0, 0, 40);
    const full = width === 100 && p.full_bleed;
    let img = `<img src="${esc(src)}" alt="${esc(str(p, "alt", "", 200))}" width="${width}%" style="display:inline-block;width:${width}%;max-width:100%;height:auto;border:0;border-radius:${radius}px">`;
    const h = p.link ? href(str(p, "link")) : null;
    if (h) img = `<a href="${h}" style="text-decoration:none">${img}</a>`;
    const caption = str(p, "caption", "", 300);
    const cap = caption ? `<div style="font-family:${ctx.font};font-size:13px;color:${muted(ctx.st.content_background)};margin-top:8px">${inline(caption, ctx)}</div>` : "";
    return wrap(`<div style="text-align:${align(p, "center")};line-height:0">${img}</div>${cap}`, p, ctx, [8, 8], full ? 0 : undefined);
  },
  button(p, ctx) {
    const c = col(p, "color") ?? ctx.st.button_color;
    return wrap(button(ctx, str(p, "label", "Shop now", 60), str(p, "url"), {
      color: c, text: col(p, "text_color") ?? ctx.st.button_text_color, radius: num(p, "radius", 10, 0, 999),
      align: align(p, "center"), full: !!p.full_width, size: str(p, "size", "md"), anim: animClass(p), style: btnStyle(p.style),
    }), p, ctx, [12, 14]);
  },
  columns(p, ctx) {
    const items = ((p.items ?? []) as Props[]).filter((x) => x && typeof x === "object").slice(0, 3);
    if (!items.length) return wrap(placeholder("columns"), p, ctx);
    const width = Math.trunc(100 / items.length);
    const cardBg = col(p, "card_background");
    const radius = num(p, "radius", 12, 0, 40);
    const border = col(p, "card_border");
    const btnRadius = num(p, "button_radius", 8, 0, 999);
    const m = muted(ctx.st.content_background);
    // Own colours for words and buttons (cards on a dark box), the text size, and room around the picture.
    const titleC = col(p, "title_color") ?? ctx.st.heading_color, textC = col(p, "text_color") ?? ctx.st.text_color;
    const btnC = col(p, "button_color") ?? ctx.st.button_color, btnInk = col(p, "button_text_color") ?? (col(p, "button_color") ? onColor(btnC) : ctx.st.button_text_color);
    const textSize = num(p, "text_size", 14, 11, 22), imgPad = num(p, "image_pad", 0, 0, 40);
    const valign = ["top", "middle", "bottom"].includes(p.valign) ? p.valign : "top";
    const cells = items.map((it, i) => {
      const parts: string[] = [];
      const src = safeUrl(str(it, "image_url") || assetUrl(it, ctx));
      const itemBg = col(it, "background") ?? cardBg;
      if (src && !src.startsWith("{{")) {
        const r = imgPad ? 0 : radius, low = itemBg || border ? 0 : r;
        const img = `<img src="${esc(src)}" width="100%" alt="${esc(str(it, "alt", "", 200) || str(it, "title", "", 120))}" style="display:block;width:100%;height:auto;border:0;border-radius:${r}px ${r}px ${low}px ${low}px">`;
        parts.push(imgPad ? `<div style="padding:${imgPad}px ${imgPad}px 0 ${imgPad}px">${img}</div>` : img);
      }
      let inner = "";
      const badgeBg = col(it, "badge_color") ?? ctx.st.button_color;
      const badgeInk = col(it, "badge_color") ? onColor(badgeBg) : ctx.st.button_text_color;
      if (it.badge) inner += `<div style="display:inline-block;font-family:${ctx.font};font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;padding:3px 8px;border-radius:${radius ? 99 : 2}px;background:${badgeBg};color:${badgeInk};margin-bottom:8px">${esc(str(it, "badge", "", 30))}</div>`;
      if (it.title) inner += `<div style="font-family:${ctx.headingFont};font-size:17px;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${titleC};margin:0 0 6px 0">${inline(str(it, "title", "", 120), ctx, titleC)}</div>`;
      if (it.price) inner += `<div style="font-family:${ctx.font};font-size:20px;font-weight:800;color:${ctx.st.button_color};margin:0 0 6px 0">${esc(str(it, "price", "", 40))}${it.old_price ? ` <span style="font-size:13px;color:${m};text-decoration:line-through;font-weight:400">${esc(str(it, "old_price", "", 40))}</span>` : ""}</div>`;
      if (it.text) inner += `<div style="font-family:${ctx.font};font-size:${textSize}px;line-height:1.5;color:${textC};margin:0 0 12px 0">${inline(str(it, "text", "", 600), ctx, textC)}</div>`;
      if (it.button_label && it.button_url) inner += button(ctx, str(it, "button_label", "", 40), str(it, "button_url"), { color: btnC, text: btnInk, radius: btnRadius, align: "left", size: "sm" });
      const side = imgPad || 14;
      if (inner) parts.push(`<div style="padding:${itemBg || border ? `${imgPad ? 4 : 14}px ${side}px ${imgPad ? side : 16}px ${side}px` : "12px 0 0 0"}">${inner}</div>`);
      const bg = (itemBg ? `background:${itemBg};border-radius:${radius}px;` : "") + (border ? `border:1px solid ${border};border-radius:${radius}px;` : "");
      return `<td ${gutter(i, items.length, 14)};vertical-align:${valign}" width="${width}%" valign="${valign}"><div style="${bg}overflow:hidden">${parts.join("")}</div></td>`;
    });
    return wrap(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%"><tr>${cells.join("")}</tr></table>`, p, ctx, [10, 10]);
  },
  offer(p, ctx) {
    // copy_icon off: the code alone; it is selected whole by a long-press or double-click either way.
    const icon = p.copy_icon === false ? "" : copyIcon(str(p, "code", "", 40), col(p, "accent") ?? "#EA580C", ctx);
    const codeText = `<span class="kk-code" style="user-select:all;-webkit-user-select:all">${esc(str(p, "code", "", 40))}</span>`;
    const bg = col(p, "background") ?? "#FFF7ED";
    const accent = col(p, "accent") ?? "#EA580C";
    const c = onColor(bg);
    const parts: string[] = [];
    if (p.eyebrow) parts.push(`<div style="font-size:12px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:${accent}">${esc(str(p, "eyebrow", "", 60))}</div>`);
    if (p.title) parts.push(`<div style="font-family:${ctx.headingFont};font-size:${num(p, "title_size", 30, 16, 60)}px;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${c};margin:6px 0">${inline(str(p, "title", "", 120), ctx)}</div>`);
    if (p.text) parts.push(`<div style="font-size:15px;line-height:1.5;color:${c};opacity:.85;margin-bottom:14px">${inline(str(p, "text", "", 400), ctx)}</div>`);
    const codeSpace = num(p, "code_space", 0, 0, 60);
    if (p.code && codeSpace) parts.push(`<div style="height:${codeSpace}px"></div>`);
    if (p.code && p.code_style === "line") parts.push(`<div${animClass(p)} style="display:inline-block;border:1px solid ${accent};border-radius:2px;padding:13px 30px;font-family:${ctx.font};font-size:19px;font-weight:600;letter-spacing:6px;color:${accent};background:transparent">${codeText}${icon}</div>`);
    else if (p.code && p.code_style === "soft") parts.push(`<div${animClass(p)} style="display:inline-block;border-radius:8px;padding:12px 24px;font-family:${ctx.font};font-size:18px;font-weight:600;letter-spacing:3px;color:${accent};background:${accent}14">${codeText}${icon}</div>`);
    else if (p.code) parts.push(`<div${animClass(p)} style="display:inline-block;border:2px dashed ${accent};border-radius:10px;padding:12px 26px;font-family:${ctx.font};font-size:21px;font-weight:700;letter-spacing:4px;color:${accent};background:${c !== "#FFFFFF" ? "#FFFFFF" : "transparent"}">${codeText}${icon}</div>`);
    if (p.expires) {
      // The "Valid until" line: its own font (body or heading), size, weight and colour.
      const xc = col(p, "expires_color");
      const xf = p.expires_font === "heading" ? `font-family:${ctx.headingFont};` : "";
      const xw = p.expires_weight === "bold" ? "font-weight:700;" : "";
      parts.push(`<div style="${xf}${xw}font-size:${num(p, "expires_size", 12, 10, 24)}px;color:${xc ?? c};${xc ? "" : "opacity:.7;"}margin-top:${num(p, "expires_space", 10, 0, 60)}px">${esc(str(p, "expires", "", 120))}</div>`);
    }
    parts.push(note(p, ctx, c, 14));
    if (p.button_label && p.button_url) parts.push(`<div style="height:${num(p, "button_space", 14, 0, 60)}px"></div>` + button(ctx, str(p, "button_label", "", 60), str(p, "button_url"), { color: accent, text: onColor(accent), radius: num(p, "button_radius", 999, 0, 999), align: "center" }));
    const radius = num(p, "radius", 16, 0, 40);
    const border = col(p, "border");
    return wrap(`<div style="background:${bg};${border ? `border:1px solid ${border};` : ""}border-radius:${radius}px;padding:28px 24px;text-align:center;font-family:${ctx.font}">${parts.join("")}</div>`, { ...p, background: null }, ctx);
  },
  divider(p, ctx) {
    const c = col(p, "color") ?? "#E2E8F0";
    const style = ["solid", "dashed", "dotted"].includes(p.style) ? p.style : "solid";
    return wrap(`<div style="border-top:${num(p, "thickness", 1, 1, 8)}px ${style} ${c};width:${num(p, "width", 100, 10, 100)}%;margin:0 auto;font-size:0;line-height:0">&nbsp;</div>`, p, ctx);
  },
  spacer(p, ctx) {
    const h = num(p, "height", 24, 4, 160);
    return wrap(`<div style="height:${h}px;line-height:${h}px;font-size:0">&nbsp;</div>`, p, ctx, [0, 0]);
  },
  social(p, ctx) {
    const links = ((p.links ?? []) as Props[]).filter((x) => x && typeof x === "object").slice(0, 9);
    const chips = links.map((x) => {
      const net = (SOCIAL_NETWORKS as readonly string[]).includes(x.network) ? x.network : "website";
      const h = href(str(x, "url")) ?? href(ctx.socialUrls[net] ?? "");
      if (!h) return "";
      const bg = p.style === "mono" ? ctx.st.heading_color : SOCIAL_COLORS[net];
      return `<a href="${h}" style="display:inline-block;margin:3px;padding:7px 14px;border-radius:99px;background:${bg};color:#FFFFFF;font-family:${ctx.font};font-size:12px;font-weight:700;text-decoration:none">${SOCIAL_LABELS[net]}</a>`;
    }).join("");
    return wrap(chips ? `<div style="text-align:${align(p, "center")}">${chips}</div>` : placeholder("social"), p, ctx, [10, 10]);
  },
  video(p, ctx) {
    const thumb = safeUrl(str(p, "image_url"));
    if (!thumb) return wrap(placeholder("video"), p, ctx, [10, 10]);
    const radius = num(p, "radius", 12, 0, 40);
    const play = `<div style="display:inline-block;width:64px;height:64px;line-height:64px;border-radius:50%;background:rgba(15,23,42,.72);color:#FFFFFF;font-size:26px;text-align:center">&#9654;</div>`;
    let cell = `<a href="${href(str(p, "url")) ?? "#"}" style="text-decoration:none"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-image:url('${esc(thumb)}');background-size:cover;background-position:center;border-radius:${radius}px"><tr><td height="${num(p, "height", 300, 120, 500)}" align="center" valign="middle">${play}</td></tr></table></a>`;
    const caption = str(p, "caption", "", 200);
    if (caption) cell += `<div style="font-family:${ctx.font};font-size:13px;margin-top:8px;color:${muted(ctx.st.content_background)};text-align:center">${inline(caption, ctx)}</div>`;
    return wrap(cell, p, ctx, [10, 10]);
  },
  html(p, ctx) {
    // Drawn in a sandboxed frame by the designer; thumbnails show a label only.
    return wrap(`<div style="font-family:${ctx.font};font-size:12px;color:#64748B;text-align:center;border:1px dashed #CBD5E1;border-radius:8px;padding:12px">&lt;/&gt; HTML</div>`, p, ctx, [8, 8]);
  },
  motion(p, ctx) {
    const radius = num(p, "radius", 0, 0, 40);
    const alt = str(p, "alt", "", 200) || [str(p, "title", "", 60).replace(/\n/g, " "), str(p, "subtitle", "", 90)].filter(Boolean).join(" - ");
    let img = `<img src="${esc(motionSrc(p, ctx.assetBase))}" width="600" alt="${esc(alt)}" style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:${radius}px">`;
    const h = p.link ? href(str(p, "link")) : null;
    if (h) img = `<a href="${h}" style="text-decoration:none;display:block">${img}</a>`;
    return wrap(`<div style="line-height:0">${img}</div>`, p, ctx, [0, 0], num(p, "inset", 0, 0, 40));
  },
  dots(p, ctx) {
    const src = `${ctx.assetBase.replace(/\/$/, "")}/api/v1/c/d.png?${dotsQuery(p)}`;
    const width = num(p, "width", 160, 40, 560);
    let img = `<img src="${esc(src)}" width="${width}" alt="${esc(str(p, "alt", "", 200))}" style="display:inline-block;width:${width}px;max-width:100%;height:auto;border:0">`;
    const h = p.link ? href(str(p, "link")) : null;
    if (h) img = `<a href="${h}" style="text-decoration:none">${img}</a>`;
    return wrap(`<div style="text-align:${align(p, "center")};line-height:0">${img}</div>`, p, ctx, [16, 16]);
  },
  chat(p, ctx) {
    const left = col(p, "left_color") ?? "#FF6661", right = col(p, "right_color") ?? "#FF99F7";
    const leftInk = col(p, "left_text_color") ?? "#000000", rightInk = col(p, "right_text_color") ?? "#000000";
    const size = num(p, "size", 22, 14, 36), r = num(p, "radius", 22, 0, 40);
    const rows = chatLines(p.messages).map(([mine, words]) => {
      const [bg, ink] = mine ? [right, rightInk] : [left, leftInk];
      const corners = mine ? `${r}px ${r}px ${Math.min(r, 6)}px ${r}px` : `${r}px ${r}px ${r}px ${Math.min(r, 6)}px`;
      let body: string, pad: string;
      if (words === "...") {
        body = `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${ink};margin:0 3px"></span>`.repeat(3);
        pad = "16px 18px";
      } else {
        body = inline(words.slice(0, 300), ctx, ink);
        pad = `${Math.round(size * 0.55)}px ${Math.round(size * 0.85)}px`;
      }
      return `<div style="text-align:${mine ? "right" : "left"};margin:0 0 10px 0"><div style="display:inline-block;max-width:82%;text-align:left;background:${bg};color:${ink};border-radius:${corners};padding:${pad};font-family:${ctx.headingFont};font-size:${size}px;line-height:1.2;font-weight:${ctx.st.heading_weight ?? 800}">${body}</div></div>`;
    });
    if (!rows.length) return wrap(placeholder("chat"), p, ctx, [16, 12]);
    return wrap(rows.join(""), p, ctx, [16, 12]);
  },
  stats(p, ctx) {
    const rows = summaryRows(p.stats, 4);
    if (!rows.length) return wrap(placeholder("stats"), p, ctx);
    const width = Math.trunc(100 / rows.length);
    const size = num(p, "size", 44, 20, 80), box = col(p, "box_background"), radius = num(p, "radius", 20, 0, 40);
    const number = col(p, "number_color") ?? ctx.st.heading_color, label = col(p, "label_color") ?? ctx.st.text_color;
    const al = align(p, "left");
    const cells = rows.map(([value, words], i) => {
      let inner = `<div style="font-family:${ctx.headingFont};font-size:${size}px;line-height:1.05;font-weight:${ctx.st.heading_weight ?? 800};letter-spacing:${ctx.st.heading_spacing ?? 0}px;color:${number}">${esc(value)}</div>`;
      if (words) inner += `<div style="font-family:${ctx.font};font-size:14px;line-height:1.4;color:${label};margin-top:6px">${esc(words)}</div>`;
      const style = box ? `background:${box};border-radius:${radius}px;padding:18px 16px;` : "";
      return `<td ${gutter(i, rows.length, 12)}" width="${width}%" valign="top"><div style="${style}text-align:${al}">${inner}</div></td>`;
    });
    return wrap(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%"><tr>${cells.join("")}</tr></table>`, p, ctx, [12, 12]);
  },
  tags(p, ctx) {
    const tags = tagList(p.tags);
    if (!tags.length) return wrap(placeholder("tags"), p, ctx);
    const bg = col(p, "pill_color") ?? ctx.st.button_color, ink = col(p, "pill_text_color") ?? onColor(bg);
    const border = col(p, "pill_border"), size = num(p, "size", 14, 11, 22);
    const edge = border ? `border:1px solid ${border};` : "";
    const pills = tags.map((t) => `<span style="display:inline-block;margin:0 6px 8px 0;padding:${Math.trunc(size / 2)}px ${size}px;border-radius:999px;background:${bg};${edge}color:${ink};font-family:${ctx.font};font-size:${size}px;font-weight:600;line-height:1.2">${esc(t)}</span>`).join("");
    return wrap(`<div style="text-align:${align(p, "left")}">${pills}</div>`, p, ctx, [10, 6]);
  },
  apps(p, ctx) {
    let theme = BADGE_THEMES.includes(p.theme as never) ? String(p.theme) : "auto";
    if (theme === "auto") theme = lum(col(p, "background") ?? ctx.st.content_background) < 128 ? "white" : "black";
    const height = num(p, "height", 40, 28, 64), base = ctx.assetBase.replace(/\/$/, "");
    const badges = STORE_BADGES.filter(([key]) => p[`show_${key}`] !== false).map(([key, file, w, alt]) => {
      const width = Math.round((w * height) / 40);
      let img = `<img src="${base}/api/v1/c/b/stores/${file}-${theme}.png" width="${width}" height="${height}" alt="${alt}" style="display:inline-block;width:${width}px;height:${height}px;border:0">`;
      const h = href(str(p, `${key}_url`)) ?? href(ctx.storeUrls[key] ?? "");
      if (h) img = `<a href="${h}" style="text-decoration:none">${img}</a>`;
      return `<span style="display:inline-block;margin:4px 5px">${img}</span>`;
    });
    if (!badges.length) return "";
    return wrap(`<div style="text-align:${align(p, "center")};line-height:0">${badges.join("")}</div>`, p, ctx, [12, 12]);
  },
  summary(p, ctx) {
    const rows = summaryRows(p.rows), total = summaryRows(p.total, 1);
    const line = col(p, "line_color") ?? "#E6E8EB";
    const bg = col(p, "box_background");
    const m = muted(bg ?? ctx.st.content_background);
    const cell = `font-family:${ctx.font};font-size:14px;line-height:1.5;padding:11px 0;`;
    let trs = rows.map(([l, v]) => `<tr><td style="${cell}color:${m};border-top:1px solid ${line}">${inline(l, ctx)}</td>`
      + `<td align="right" style="${cell}color:${ctx.st.text_color};border-top:1px solid ${line};text-align:right;white-space:nowrap">${inline(v, ctx)}</td></tr>`).join("");
    if (total[0]) {
      const [l, v] = total[0], hc = ctx.st.heading_color;
      trs += `<tr><td style="${cell}font-weight:700;color:${hc};border-top:1px solid ${hc}">${inline(l, ctx)}</td>`
        + `<td align="right" style="${cell}font-weight:700;color:${hc};border-top:1px solid ${hc};text-align:right;white-space:nowrap">${inline(v, ctx)}</td></tr>`;
    }
    const title = str(p, "title", "", 120);
    const head = title ? `<div style="font-family:${ctx.font};font-size:12px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:${m};margin:0 0 6px 0">${esc(title)}</div>` : "";
    const box = bg ? `background:${bg};border-radius:${num(p, "radius", 8, 0, 40)}px;padding:18px 22px;` : "";
    return wrap(`<div style="${box}">${head}<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${trs}</table></div>`, p, ctx, [10, 10]);
  },
  footer(p, ctx) {
    const c = col(p, "color") ?? muted(ctx.st.content_background);
    return wrap(`<div style="font-family:${ctx.font};font-size:12px;line-height:1.6;color:${c};text-align:${align(p, "center")}">${inline(str(p, "text", "", 1000), ctx, c)}</div>`, p, ctx, [18, 18]);
  },
};

/** Lines "Label | Value" as pairs (campaign_render.summary_rows). */
/** Tags, one per line or separated by commas. Mirrors tag_list() on the server. */
export const tagList = (v: unknown, limit = 24): string[] =>
  String(v ?? "").split(/[\n,]/).map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, limit);

export function summaryRows(v: unknown, limit = 20): [string, string][] {
  return String(v ?? "").split("\n").slice(0, limit).filter((l) => l.trim()).map((l) => {
    const i = l.indexOf("|");
    return i < 0 ? [l.trim().slice(0, 120), ""] : [l.slice(0, i).trim().slice(0, 120), l.slice(i + 1).trim().slice(0, 60)];
  });
}

function placeholder(kind: string) {
  const label = ({ image: "🖼", video: "▶", columns: "▥", social: "@" } as Record<string, string>)[kind] ?? "+";
  return `<div style="height:110px;border:2px dashed #CBD5E1;border-radius:12px;background:#F8FAFC;display:flex;align-items:center;justify-content:center;font-size:28px;color:#94A3B8">${label}</div>`;
}

/** storeUrls: the account's App Store / Google Play links (Marketing > Mail settings), for badges without their own.
 *  socialUrls: its social pages (Settings > Social accounts), for buttons without their own link. */
export type RenderOpts = { brandName?: string; logoUrl?: string | null; logoDarkUrl?: string | null; values?: Record<string, string>; assetBase?: string; still?: boolean; storeUrls?: Record<string, string>; socialUrls?: Record<string, string> };

const SYSTEM_FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function ctxFor(st: DesignSettings, o: RenderOpts): Ctx {
  const font = fontStack(st.font) ?? SYSTEM_FONT;
  const assetBase = o.assetBase ?? (typeof window !== "undefined" ? window.location.origin : "");
  return { st, font, headingFont: fontStack(st.heading_font ?? st.font) ?? font, brandName: o.brandName ?? "", logoUrl: o.logoUrl ?? null, logoDarkUrl: o.logoDarkUrl ?? null, assetBase, storeUrls: o.storeUrls ?? {}, socialUrls: o.socialUrls ?? {} };
}

/** One block as table rows (for the designer canvas). */
export function blockHtml(b: Block, st: DesignSettings, o: RenderOpts = {}): string {
  const html = (R[b.type] ?? (() => ""))(b.props ?? {}, ctxFor(st, o));
  return fill(html || "", o.values ?? {});
}

/** Put merge values in ({{tag|fallback}}). */
export function fill(markup: string, values: Record<string, string>): string {
  return markup.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:\|([^}]*))?\}\}/g, (m, key: string, fb?: string) => {
    if (key === "unsubscribe_url" || key === "view_url") return "#";
    const v = values[key] || (fb ?? "").trim();
    if (v) return esc(v);
    // A tag with no sample value and no fallback stays visible, so the designer sees it.
    return key in values || fb !== undefined ? "" : m;
  });
}

/** The whole email (for thumbnails and quick previews). */
export function pageHtml(d: Design, o: RenderOpts = {}): string {
  const st = { ...DEFAULT_SETTINGS, ...d.settings };
  const ctx = ctxFor(st, o);
  const rows = d.blocks.map((b) => (R[b.type] ?? (() => ""))(b.props ?? {}, ctx)).join("");
  const m = muted(st.background);
  return fill(`<!doctype html><html><head><meta charset="utf-8">${fontLinks([st.font, st.heading_font], ctx.assetBase)}<style>body{margin:0;background:${st.background}}a{color:${st.link_color}}${o.still ? "" : ANIM_CSS}</style></head><body>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${st.background}"><tr><td align="center" style="padding:24px 10px">`
    + `<table role="presentation" width="${st.content_width}" cellpadding="0" cellspacing="0" style="width:${st.content_width}px;max-width:100%;background:${st.content_background};border-radius:${st.radius}px;overflow:hidden">${rows}</table>`
    + `<div style="font-family:${ctx.font};font-size:12px;color:${m};padding:16px">Unsubscribe</div></td></tr></table></body></html>`, o.values ?? {});
}

export const SAMPLE_VALUES: Record<string, string> = {
  first_name: "Alex", last_name: "Morgan", name: "Alex Morgan", email: "alex@example.com", country: "ES", year: String(new Date().getFullYear()),
};

export const MERGE_TAGS = ["first_name", "last_name", "name", "email", "country", "account_name", "support_email", "year", "unsubscribe_url", "view_url"] as const;
