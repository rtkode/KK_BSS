/**
 * Ready-made Tele.com email templates, following the Tele.com brand identity (Figma "Tele"):
 *
 * - Type: Tele Display (500 / 600) for headlines and short intros, Funnel Sans for longer text.
 * - Colour: black and white always, plus one brand colour (green, pink, brown, blue, red), each
 *   with a light, base and dark tone. Text stays black or white; colours are for backgrounds
 *   and elements.
 * - Visual language: the brand's own pictures (logo, animated dot globe and palm, heart, the T
 *   loader and splash; app/data/brand/tele, served by the app), dot space illustrations made by
 *   the app (a "dots" block) for the rest, the message interface (a "chat" block), soft rounded
 *   panels, pill buttons.
 *
 * Ten templates are one per brand colour in light and dark; five more follow the marketing
 * references in the Figma file (chat bubbles, sales deck cover, side-by-side comparison,
 * ecosystem steps and the stacked colour billboard).
 */
import { block } from "./campaigns";
import { DEFAULT_SETTINGS, type Block, type Design, type DesignSettings, type Props } from "./render";
import type { Starter } from "./starters";

/* ── Brand ── */

export const TELE = {
  green: { light: "#9FFC8E", base: "#02C473", dark: "#02A881" },
  pink: { light: "#FEBFFF", base: "#FF99F7", dark: "#CD67CD" },
  brown: { light: "#FFA78A", base: "#CE9067", dark: "#A8724C" },
  blue: { light: "#A2F2EE", base: "#55E0E0", dark: "#189FCC" },
  red: { light: "#FF8C96", base: "#FF6661", dark: "#D95677" },
} as const;
export type TeleColour = keyof typeof TELE;

/** Black, white and the beach greys of the interface palette. */
const B = { white: "#FFFFFF", beach1: "#F5F5F3", beach2: "#EAEBE6", beach3: "#E0E0DA", beach4: "#C4C4BC", beach6: "#65655E", beach7: "#32322E", beach9: "#191A17", beach10: "#141413", black: "#000000" };

type Mode = "light" | "dark";

/** Everything a template needs to know about its colour and mode. */
type Kit = {
  c: (typeof TELE)[TeleColour];
  name: TeleColour;
  mode: Mode;
  ink: string; // headings
  body: string; // paragraphs
  muted: string;
  panel: string; // soft panels and cards
  line: string;
  btn: string;
  btnInk: string;
  eyebrow: string;
};

const kit = (name: TeleColour, mode: Mode): Kit => {
  const c = TELE[name];
  return mode === "light"
    ? { c, name, mode, ink: B.black, body: B.beach7, muted: B.beach6, panel: B.beach1, line: B.beach3, btn: B.black, btnInk: B.white, eyebrow: B.black }
    : { c, name, mode, ink: B.white, body: B.beach4, muted: "#8B8B84", panel: B.beach9, line: B.beach7, btn: c.base, btnInk: B.black, eyebrow: c.base };
};

const settings = (k: Kit, s: Partial<DesignSettings> = {}): DesignSettings => ({
  ...DEFAULT_SETTINGS,
  background: k.mode === "light" ? B.beach1 : B.black,
  content_background: k.mode === "light" ? B.white : B.black,
  content_width: 600, radius: k.mode === "light" ? 24 : 0, padding: 40,
  font: "funnel-sans", heading_font: "tele-display", heading_weight: 600, heading_spacing: -0.6,
  font_size: 16, line_height: 1.6,
  heading_color: k.ink, text_color: k.body, link_color: k.mode === "light" ? B.black : k.c.base,
  button_color: k.btn, button_text_color: k.btnInk, button_caps: false,
  ...s,
});

/* ── Blocks ── */

/** The Tele.com logo (black on light, white on dark), shipped with the app. Picking another picture replaces it. */
const header = (k: Kit, p: Props = {}) =>
  block("header", { asset: k.mode === "light" ? "tele/logo-black.png" : "tele/logo-pink.png", width: 124, align: "left", color: k.ink, padding_top: 32, padding_bottom: 8, ...p });

/** App Store and Google Play badges above the footer; the links are added per campaign. */
const stores = (k: Kit, p: Props = {}) =>
  block("apps", { app_store_url: "", play_store_url: "", theme: k.mode === "light" ? "black" : "white", height: 40, align: "left", padding_top: 22, padding_bottom: 0, ...p });

/** One of the brand's own pictures (animated globe, palm, heart, T loader...), width in % of the email. */
const pic = (asset: string, width: number, p: Props = {}) =>
  block("image", { asset, alt: "", width, align: "center", radius: 0, link: "", padding_top: 28, padding_bottom: 8, ...p });

const dots = (shape: string, palette: string, p: Props = {}) => block("dots", { shape, palette, width: 170, align: "center", alt: "", padding_top: 28, padding_bottom: 8, ...p });

/** A big colour panel: words on a brand colour, black text and a black pill (or white on dark tones). */
const panel = (k: Kit, p: Props) =>
  block("hero", {
    background: k.c.base, gradient: null, text_color: B.black, button_color: B.black, button_text_color: B.white, button_radius: 999,
    button_url: "https://", min_height: 300, title_size: 52, align: "left", radius: 28, inset: 20, padding_top: 8, padding_bottom: 8, ...p,
  });

const headline = (k: Kit, text: string, eyebrow = "", p: Props = {}) =>
  block("heading", { text, eyebrow, eyebrow_color: k.eyebrow, align: "left", level: 1, size: 40, color: k.ink, padding_top: 34, padding_bottom: 6, ...p });

const sub = (k: Kit, text: string, p: Props = {}) => headline(k, text, "", { level: 2, size: 26, padding_top: 26, padding_bottom: 2, ...p });

const lead = (k: Kit, t: string, p: Props = {}) => block("text", { text: t, size: 18, color: k.body, padding_top: 4, padding_bottom: 8, ...p });

const text = (k: Kit, t: string, p: Props = {}) => block("text", { text: t, color: k.body, padding_top: 6, padding_bottom: 8, ...p });

const actions = (k: Kit, primary: string, secondary = "", p: Props = {}): Block[] => [
  block("button", { label: primary, url: "https://", radius: 999, size: "lg", align: "left", color: k.btn, text_color: k.btnInk, padding_top: 16, padding_bottom: secondary ? 2 : 30, ...p }),
  ...(secondary ? [block("button", { label: secondary, url: "https://", style: "link", align: "left", color: k.ink, padding_top: 6, padding_bottom: 30 })] : []),
];

const cards = (k: Kit, items: Props[], p: Props = {}) =>
  block("columns", { card_background: k.mode === "light" ? k.c.light : B.beach9, radius: 20, button_radius: 999, items, padding_top: 12, padding_bottom: 16, ...p });

const code = (k: Kit, p: Props) =>
  block("offer", {
    background: k.mode === "light" ? k.c.light : B.beach9, accent: k.mode === "light" ? B.black : k.c.base, code_style: "soft", radius: 24, button_radius: 999,
    title: "", text: "", expires: "", button_label: "", button_url: "https://", padding_top: 14, padding_bottom: 14, ...p,
  });

const receipt = (k: Kit, title: string, rows: string, total = "", p: Props = {}) =>
  block("summary", { title, rows, total, line_color: k.line, box_background: k.panel, radius: 20, padding_top: 14, padding_bottom: 14, ...p });

const footer = (k: Kit, p: Props = {}) =>
  block("footer", { color: k.muted, align: "left", text: "{{account_name}} · Made for your world\nYou're receiving this because you're a Tele.com customer. Questions? Just reply.", padding_top: 30, padding_bottom: 34, ...p });

/** An animated holiday banner (falling snow) in Tele.com lettering, white words on the brand colour. */
const snowBand = (k: Kit, p: Props) =>
  block("motion", {
    effect: "snow", text_animation: "rise", font: "tele", background_style: "mesh", title: "Happy holidays", subtitle: "With our warmest wishes",
    badge: "", until: "", link: "https://", text_color: B.white, height: 280, radius: k.mode === "light" ? 28 : 0, inset: k.mode === "light" ? 20 : 0, ...p,
  });

const PLANS = (cta = "Buy"): Props[] => [
  { title: "Europe", text: "20 GB · 30 days · 40 countries", price: "€14", old_price: "€28", button_label: cta, button_url: "https://" },
  { title: "World", text: "10 GB · 30 days · 120 countries", price: "€27", old_price: "€45", button_label: cta, button_url: "https://" },
  { title: "USA", text: "Unlimited · 15 days", price: "€21", old_price: "€30", button_label: cta, button_url: "https://" },
];

type Def = Omit<Starter, "design" | "group"> & { group?: Starter["group"]; colour: TeleColour; mode: Mode; s?: Partial<DesignSettings>; blocks: (k: Kit) => Block[] };

const make = (d: Def): Starter => {
  const { colour, mode, s, blocks, group, ...rest } = d;
  const k = kit(colour, mode);
  return { ...rest, group: group ?? "tele", design: () => ({ settings: settings(k, s), blocks: blocks(k) }) };
};

/* ── The templates ── */

/* ── End of Year Reactivation (rajivt's campaign brief): one template per cohort record ── */

type Eoy = {
  key: string; colour: TeleColour; mode: Mode; off: string; subject: string; preheader: string;
  message: string; cta: string; code: string; eyebrow: string; title: string; visual: (k: Kit) => Block[];
};

const EOY: Eoy[] = [
  // Last 60 days
  { key: "eoy60_first", colour: "green", mode: "light", off: "50% OFF", code: "EOY-FIRST50", eyebrow: "End of year offer", title: "50% off\nyour first eSIM.",
    subject: "50% OFF your first eSIM — your next adventure starts here 🌍", preheader: "Say goodbye to expensive roaming and airport SIM hunting.",
    message: "You've signed up, but your travel adventures haven't started yet! Let's change that. Get 50% OFF your first Tele.com eSIM and say goodbye to expensive roaming and airport SIM hunting. Your next adventure deserves better connectivity.",
    cta: "Get 50% OFF", visual: () => [pic("tele/globe.gif", 36, { padding_top: 26 })] },
  { key: "eoy60_install", colour: "blue", mode: "dark", off: "30% OFF", code: "EOY-INSTALL30", eyebrow: "End of year · 30% off", title: "Out of the\ndigital drawer.",
    subject: "Get 30% OFF — install your Tele.com eSIM today", preheader: "Your eSIM is ready. Install it in a minute.",
    message: "You already have your Tele.com eSIM. Now let's get it out of the digital drawer! Install your eSIM and get ready to connect wherever your travels take you. Here's 30% OFF to make your next trip even better.",
    cta: "Install My eSIM", visual: (k) => [pic("tele/splash.gif", 60, { padding_top: 0, padding_bottom: 0 }), steps(k, ["Open the app", "Or the email with your QR code."], ["Scan or tap", "Install takes about a minute."], ["Ready to go", "Data switches on when you land."])] },
  { key: "eoy60_activate", colour: "pink", mode: "light", off: "30% OFF", code: "EOY-ACTIVATE30", eyebrow: "End of year · 30% off", title: "One tap and\nyou're online.",
    subject: "Your 30% OFF is waiting — activate your eSIM!", preheader: "It's installed. One tap and you're online.",
    message: "Your eSIM is installed, but the adventure hasn't started yet. Activate your Tele.com eSIM and enjoy connectivity wherever you go. Here's 30% OFF your next purchase to get you moving!",
    cta: "Activate My eSIM", visual: () => [block("chat", { messages: "Is my eSIM ready?\n> Installed ✅ Just activate it!\nAny end of year treat?\n> 30% OFF is waiting 🎉", left_color: B.beach2, left_text_color: B.black, right_color: TELE.pink.base, right_text_color: B.black, size: 20, padding_top: 26 })] },
  { key: "eoy60_return", colour: "brown", mode: "dark", off: "25% OFF", code: "EOY-NEXT25", eyebrow: "End of year · 25% off", title: "Remember your\nlast trip?",
    subject: "Get 25% OFF your next eSIM, traveller ✈️", preheader: "Another city or another continent? We're coming with you.",
    message: "Remember your last trip with Tele.com? We'd love to be part of your next one too. Whether it's another city or another continent, stay connected without the roaming surprises. Enjoy 25% OFF your next eSIM.",
    cta: "Get My Next eSIM", visual: () => [pic("tele/palm.gif", 30, { padding_top: 26 }), block("tags", { tags: "🇯🇵 Japan, 🇹🇭 Thailand, 🇦🇪 UAE, 🇺🇸 USA, 🇮🇹 Italy, 🇲🇽 Mexico", pill_color: B.beach9, pill_text_color: B.white, padding_top: 6 })] },
  { key: "eoy60_club", colour: "red", mode: "light", off: "25% OFF", code: "EOY-CLUB25", eyebrow: "Tele.com travel club", title: "Where to\nnext?",
    subject: "25% OFF your next eSIM — where are you off to next?", preheader: "A thank-you for the Tele.com travel club.",
    message: "You're already part of the Tele.com travel club! So why stop now? Wherever the next adventure takes you, we've got your connectivity covered. Enjoy 25% OFF your next eSIM.",
    cta: "Buy My Next eSIM", visual: () => [block("stats", { stats: "25% | off your next eSIM\n200+ | destinations\n24/7 | real-people support", box_background: TELE.red.light, number_color: B.black, label_color: B.black, size: 34, padding_top: 26 })] },
  // 60–120 days
  { key: "eoy120_first", colour: "blue", mode: "light", off: "30% OFF", code: "EOY-BACK30", eyebrow: "Still dreaming of a getaway?", title: "30% off\nyour first eSIM.",
    subject: "Come back for 30% OFF your first eSIM 🌍", preheader: "A weekend escape or a trip around the world, we'll keep you connected.",
    message: "Hey! It's been a while since you joined Tele.com. Still dreaming about your next getaway? Whether it's a weekend escape or a trip around the world, we're here to keep you connected. Come back and experience hassle-free travel connectivity.",
    cta: "Explore eSIM Plans", visual: (k) => [pic("tele/globe.gif", 32, { padding_top: 26 }), cards(k, PLANS("Buy"), { padding_top: 4 })] },
  { key: "eoy120_activate", colour: "pink", mode: "dark", off: "25% OFF", code: "EOY-CONNECT25", eyebrow: "Your eSIM is ready 👀", title: "Don't let it\ncollect dust.",
    subject: "25% OFF to get you connected — your eSIM is ready 👀", preheader: "Install and activate it before your next trip.",
    message: "You got your Tele.com eSIM, but we haven't seen you connect yet. Don't let your eSIM collect digital dust! Install and activate it before your next trip and enjoy connectivity without the roaming headaches.",
    cta: "Activate My eSIM", visual: (k) => [dots("signal", "pink", { width: 150, padding_top: 30 }), steps(k, ["Install", "Scan the QR code in a minute."], ["Activate", "Switch it on in your phone's settings."], ["Travel", "Land and you're online."])] },
  { key: "eoy120_club", colour: "green", mode: "dark", off: "20% OFF", code: "EOY-MISSYOU20", eyebrow: "We miss you", title: "Your next\nadventure?",
    subject: "We saved you 20% OFF your next eSIM ✈️", preheader: "New destinations, new experiences. We're ready to go with you.",
    message: "We miss being part of your adventures! New destinations, new experiences and plenty of pictures to share. Wherever you're heading next, Tele.com is ready to go with you. Here's a reason to come back.",
    cta: "Shop eSIM Plans", visual: () => [pic("tele/palm.gif", 28, { padding_top: 26 }), block("tags", { tags: "🇵🇹 Portugal, 🇬🇷 Greece, 🇮🇩 Bali, 🇿🇦 South Africa, 🇰🇷 Korea", pill_color: B.beach9, pill_text_color: B.white, padding_top: 6 })] },
  // 120 days+
  { key: "eoy120p_first", colour: "red", mode: "dark", off: "50% OFF", code: "EOY-WELCOME50", eyebrow: "A welcome-back gift", title: "Hey stranger.\n50% off.",
    subject: "A welcome-back gift: 50% OFF your first eSIM 🌍", preheader: "The world is still waiting to be explored.",
    message: "Hey stranger! It's been a while since you joined Tele.com. The world is still waiting to be explored, and we've got your connectivity covered. Whether you're planning a beach escape, a city break or an adventure somewhere new, let's get you connected again. Come back with 50% OFF your first eSIM. Your next adventure starts here!",
    cta: "Come Back & Get 50% OFF", visual: () => [pic("tele/globe.gif", 36, { padding_top: 26 }), pic("tele/heart.png", 12, { padding_top: 8, padding_bottom: 0 })] },
];

function steps(k: Kit, ...items: [string, string][]): Block {
  return cards(k, items.map(([title, text], i) => ({ badge: `0${i + 1}`, badge_color: k.c.base, title, text })), { padding_top: 4 });
}

function eoyStarters(): Starter[] {
  return EOY.map((e) => make({
    key: `tele_${e.key}`, group: "tele_eoy", colour: e.colour, mode: e.mode, category: "offer", animated: false,
    subject: e.subject, preheader: e.preheader,
    blocks: (k) => {
      const light = k.mode === "light";
      const top = light
        ? [panel(k, { eyebrow: e.eyebrow, title: e.title, subtitle: `${e.off} with your code below.`, button_label: e.cta, title_size: 54 }), ...e.visual(k)]
        : [...e.visual(k).slice(0, 1), headline(k, e.title, e.eyebrow, { size: 50, padding_top: 14 })];
      return [
        header(k),
        ...top,
        headline(k, "Hi {{first_name|traveller}},", "", { size: 28, padding_top: light ? 14 : 4, padding_bottom: 0 }),
        lead(k, e.message),
        ...(light ? [] : e.visual(k).slice(1)),
        code(k, { eyebrow: "Your code", code: `{{attr_offer_code|${e.code}}}`, title: e.off, expires: "Valid until 31 December", button_label: e.cta }),
        stores(k),
        footer(k),
      ];
    },
  }));
}

export const TELE_STARTERS: Starter[] = [
  /* Green */
  make({
    key: "tele_green_light", colour: "green", mode: "light", category: "offer", animated: false,
    subject: "Welcome to Tele.com, {{first_name|traveller}}",
    preheader: "Instant eSIMs, zero roaming stress. And 15% off your first plan.",
    blocks: (k) => [
      header(k),
      panel(k, { eyebrow: "Welcome", title: "Made for\nyour world.", subtitle: "Stay connected wherever life takes you. Instant eSIMs, zero roaming stress.", button_label: "Choose my first plan" }),
      pic("tele/globe.gif", 40, { padding_top: 30 }),
      headline(k, "Your first trip, in three steps", "Getting started", { padding_top: 10 }),
      cards(k, [
        { badge: "01", badge_color: TELE.green.base, title: "Pick a plan", text: "Where are you going? Choose a country, region or the world." },
        { badge: "02", badge_color: TELE.green.base, title: "Scan the code", text: "Install your eSIM in a minute, before you fly." },
        { badge: "03", badge_color: TELE.green.base, title: "Land online", text: "Your data starts the moment you arrive." },
      ]),
      code(k, { eyebrow: "A welcome gift", code: "WELCOME15", expires: "15% off your first plan", button_label: "Use my code", accent: B.black, background: TELE.green.light }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_green_dark", colour: "green", mode: "dark", category: "launch", animated: false,
    subject: "One eSIM. Every country.",
    preheader: "Meet the World plan: 120 countries, no SIM swaps, no roaming bills.",
    blocks: (k) => [
      header(k),
      pic("tele/globe.gif", 46, { padding_top: 36 }),
      headline(k, "One eSIM.\nEvery country.", "New · The World plan", { size: 48, padding_top: 18 }),
      lead(k, "Data in 120 countries from the moment you land. No SIM swaps. No roaming bills. Just you and the world."),
      ...actions(k, "Get the World plan", "See every country"),
      cards(k, [
        { title: "120 countries", text: "One plan for every stop on the map." },
        { title: "Instant setup", text: "Install by QR code in a minute." },
        { title: "One price", text: "No surprise bills when you're home." },
      ]),
      stores(k),
      footer(k),
    ],
  }),

  /* Pink */
  make({
    key: "tele_pink_light", colour: "pink", mode: "light", category: "offer", animated: false,
    subject: "Give 5 GB, get 5 GB",
    preheader: "Share your link: you and your friends both get free data.",
    blocks: (k) => [
      header(k),
      pic("tele/heart.png", 16, { padding_top: 30, padding_bottom: 4 }),
      panel(k, { eyebrow: "Invite friends", title: "Give 5 GB.\nGet 5 GB.", subtitle: "Every friend who joins with your link gets 5 GB, and so do you.", button_label: "Share my link", align: "center", padding_top: 20 }),
      sub(k, "How it works", { align: "center" }),
      cards(k, [
        { title: "Share", text: "Send your personal link to a friend." },
        { title: "They join", text: "Your friend buys any Tele.com plan." },
        { title: "You both gain", text: "5 GB lands in both accounts." },
      ]),
      text(k, "No limit. Invite ten friends, travel with 50 GB.", { align: "center", color: k.muted, size: 14 }),
      stores(k, { align: "center" }),
      footer(k, { align: "center" }),
    ],
  }),
  make({
    key: "tele_pink_dark", colour: "pink", mode: "dark", category: "offer", animated: false,
    subject: "Black Friday. Up to 50% off every plan.",
    preheader: "Our best prices of the year, this weekend only.",
    blocks: (k) => [
      header(k),
      dots("percent", "pink", { width: 200, padding_top: 36 }),
      headline(k, "Black Friday.\nUp to 50% off.", "This weekend only", { size: 50, padding_top: 18 }),
      lead(k, "For three days, every plan in every country is at its best price of the year."),
      ...actions(k, "Shop the sale", "See all plans"),
      cards(k, PLANS()),
      code(k, { eyebrow: "Extra 10% with code", code: "FRIDAY10", expires: "Ends Monday at midnight." }),
      stores(k),
      footer(k),
    ],
  }),

  /* Brown */
  make({
    key: "tele_brown_light", colour: "brown", mode: "light", category: "offer", animated: false,
    subject: "Summer, sorted. 30% off coastal plans.",
    preheader: "Sun, sea and fast data along every coast.",
    blocks: (k) => [
      header(k),
      panel(k, { eyebrow: "Summer", title: "Summer,\nsorted.", subtitle: "30% off every coastal plan, from the Riviera to the Aegean.", button_label: "Shop summer plans" }),
      pic("tele/palm.gif", 30),
      headline(k, "Where's the sun taking you?", "", { padding_top: 8, size: 34 }),
      cards(k, [
        { title: "France", text: "10 GB · 30 days", price: "€11", old_price: "€16", button_label: "Buy", button_url: "https://" },
        { title: "Italy", text: "10 GB · 30 days", price: "€11", old_price: "€16", button_label: "Buy", button_url: "https://" },
        { title: "Greece", text: "10 GB · 30 days", price: "€12", old_price: "€17", button_label: "Buy", button_url: "https://" },
      ]),
      ...actions(k, "Find your destination"),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_brown_dark", colour: "brown", mode: "dark", category: "offer", animated: false,
    subject: "Welcome to Members, {{first_name|traveller}}",
    preheader: "30% off every plan, priority support, early access.",
    blocks: (k) => [
      header(k),
      pic("tele/splash.gif", 100, { padding_top: 0, padding_bottom: 0, full_bleed: true }),
      headline(k, "You're in.", "Tele.com Members", { size: 54, padding_top: 18 }),
      lead(k, "Thank you for travelling with us. From today, every plan is 30% off, every month."),
      receipt(k, "Your member benefits", "Every plan | 30% off\nSupport | Priority, 24/7\nNew destinations | Early access\nData rollover | Up to 5 GB"),
      code(k, { eyebrow: "Member code", code: "MEMBER30", expires: "Renews every month" }),
      ...actions(k, "Use my benefits"),
      stores(k),
      footer(k),
    ],
  }),

  /* Blue */
  make({
    key: "tele_blue_light", colour: "blue", mode: "light", category: "announcement", animated: false,
    subject: "You've used 90% of your data",
    preheader: "Top up in a moment and stay connected.",
    blocks: (k) => [
      header(k),
      dots("signal", "blue", { width: 140, align: "left", padding_top: 30 }),
      headline(k, "Your data is running low", "Usage alert", { padding_top: 14 }),
      text(k, "Hi {{first_name|there}}, you've used **90%** of your plan. Top up now so your connection carries on without a pause."),
      receipt(k, "Current plan", "Plan | Europe 10 GB\nUsed | 9.0 GB of 10 GB\nRenews | in 6 days", "Left | 1.0 GB", { box_background: TELE.blue.light }),
      cards(k, [
        { title: "1 GB", price: "€5", button_label: "Add", button_url: "https://" },
        { title: "3 GB", price: "€12", button_label: "Add", button_url: "https://" },
        { badge: "Best value", badge_color: TELE.blue.base, title: "10 GB", price: "€29", button_label: "Add", button_url: "https://" },
      ], { card_background: B.beach1 }),
      ...actions(k, "Top up now", "Turn on auto top-up"),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_blue_dark", colour: "blue", mode: "dark", category: "offer", animated: false,
    subject: "Hello, new year.",
    preheader: "New places to go, and 25% off to begin.",
    blocks: (k) => [
      header(k),
      pic("tele/globe.gif", 44, { padding_top: 36 }),
      headline(k, "Hello,\nnew year.", "", { size: 56, padding_top: 18, align: "center" }),
      lead(k, "New places to go. To welcome the year, every plan is 25% off until 7 January.", { align: "center" }),
      code(k, { eyebrow: "Your code", code: "NEWYEAR25", expires: "Valid until 7 January", button_label: "Plan my first trip" }),
      stores(k, { align: "center" }),
      footer(k, { align: "center" }),
    ],
  }),

  /* Red */
  make({
    key: "tele_red_light", colour: "red", mode: "light", category: "offer", animated: false,
    subject: "Flash sale: 25% off for 48 hours",
    preheader: "Two days only. Ends Sunday at midnight.",
    blocks: (k) => [
      header(k),
      panel(k, { eyebrow: "48 hours only", title: "Quick.\nIt's 25% off.", subtitle: "Every plan, every country, until Sunday at midnight.", button_label: "Shop the flash sale" }),
      dots("percent", "red", { width: 150 }),
      code(k, { eyebrow: "Your code", code: "FLASH25", expires: "Ends Sunday, 23:59", button_label: "Use my code" }),
      sub(k, "Popular this week"),
      cards(k, PLANS().slice(0, 2), { card_background: B.beach1 }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_red_dark", colour: "red", mode: "dark", category: "offer", animated: false,
    subject: "Last chance: your gift ends tonight",
    preheader: "A quick reminder before your 30% off expires.",
    blocks: (k) => [
      header(k),
      dots("gift", "red", { width: 160, padding_top: 36 }),
      headline(k, "Your gift ends tonight.", "Last chance", { size: 46, padding_top: 18 }),
      lead(k, "There's still time to save 30% on any plan. At midnight, prices go back to normal."),
      code(k, { eyebrow: "Your code", code: "LAST30", expires: "Valid until midnight tonight" }),
      ...actions(k, "Use my 30% off", "Browse plans"),
      stores(k),
      footer(k),
    ],
  }),

  /* From the marketing references */
  make({
    key: "tele_messages", colour: "red", mode: "light", category: "newsletter", animated: false,
    subject: "Hey, where you at now?",
    preheader: "Wherever it is, you're online. Instant eSIMs in 200+ destinations.",
    s: { background: B.beach2, content_background: B.beach1 },
    blocks: (k) => [
      header(k),
      block("chat", {
        messages: "Hey, where you at now?\n> Kyoto 🌸 Just landed\nWhat time are you back?\n> Maybe never 😎\n...",
        left_color: TELE.red.base, right_color: TELE.pink.base, size: 26, padding_top: 30, padding_bottom: 18,
      }),
      headline(k, "Stay connected wherever life takes you.", "", { size: 34, padding_top: 18 }),
      lead(k, "Instant eSIMs in 200+ destinations. Install before you fly, land online, and keep the conversation going."),
      ...actions(k, "Find my destination", "How eSIM works"),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_deck", colour: "blue", mode: "dark", category: "announcement", animated: false,
    subject: "The next revenue layer for your customers",
    preheader: "Connectivity as a benefit: white-label eSIM, powered by Tele.com.",
    blocks: (k) => [
      header(k, { align: "right" }),
      pic("tele/globe.gif", 42, { align: "right", padding_top: 20, padding_bottom: 0 }),
      headline(k, "The next\nrevenue layer\nfor your brand.", "Partnerships", { size: 52, padding_top: 8 }),
      lead(k, "A global connectivity platform built to power cardholder and member benefits: affluent, premium and mass, across every market you serve."),
      receipt(k, "At a glance", "Destinations | 200+\nTime to market | Weeks, not months\nRevenue share | On top-ups and repeats\nBranding | Co-branded or fully white label"),
      ...actions(k, "Book a call", "Download the deck"),
      footer(k, { text: "{{account_name}} · Partnerships\nYou're receiving this because you asked to hear about Tele.com partnerships." }),
    ],
  }),
  make({
    key: "tele_compare", colour: "blue", mode: "light", category: "offer", animated: false,
    subject: "Side by side: which plan fits your trip?",
    preheader: "Regional or World. Here's the difference, in one look.",
    s: { background: B.beach1, content_background: B.beach1 },
    blocks: (k) => [
      header(k),
      headline(k, "Side-by-side comparison", "", { size: 40, padding_top: 26 }),
      lead(k, "Two ways to travel connected. Pick the one that fits your trip, or mix them."),
      block("columns", {
        radius: 22, button_radius: 999, padding_top: 14, padding_bottom: 14,
        items: [
          { badge: "01", badge_color: TELE.blue.base, background: "#DDF3F2", title: "Regional plan", text: "**Coverage:** one region, up to 40 countries\n\n**Best for:** a trip through Europe or Asia\n\n**From:** €9 for 5 GB", button_label: "Choose regional", button_url: "https://" },
          { badge: "02", badge_color: TELE.brown.light, background: "#F7E7E1", title: "World plan", text: "**Coverage:** 120 countries, one eSIM\n\n**Best for:** long journeys and many stops\n\n**From:** €27 for 10 GB", button_label: "Choose World", button_url: "https://" },
        ],
      }),
      text(k, "Not sure? Start regional. You can add the World plan any time from the app.", { color: k.muted, size: 14 }),
      ...actions(k, "Compare all plans"),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_steps", colour: "blue", mode: "light", category: "announcement", animated: false,
    subject: "How Tele.com works, in three steps",
    preheader: "From choosing a plan to landing online.",
    blocks: (k) => [
      header(k),
      headline(k, "Global connectivity,", "", { size: 40, padding_top: 26, padding_bottom: 0 }),
      headline(k, "powered by Tele.com", "", { size: 40, color: TELE.blue.dark, padding_top: 0 }),
      lead(k, "Travelling to one country or twenty, it works the same simple way."),
      block("columns", {
        radius: 20, button_radius: 999, padding_top: 14, padding_bottom: 8,
        items: [
          { badge: "Step 01", badge_color: B.beach3, background: B.beach2, title: "Choose", text: "Country, regional or global plans, every tier." },
          { badge: "Step 02", badge_color: B.white, background: TELE.blue.base, title: "Install", text: "Scan the QR code. Your eSIM is ready in a minute." },
          { badge: "Step 03", badge_color: B.beach3, background: B.beach2, title: "Top up", text: "Add data any time in the app, wherever you are." },
        ],
      }),
      sub(k, "What you get"),
      block("columns", {
        card_border: B.beach3, radius: 20, padding_top: 10, padding_bottom: 10,
        items: [
          { title: "Universal eSIM", text: "One eSIM for the world. No reinstall per country." },
          { title: "One-click activation", text: "Instant onboarding, no paperwork." },
          { title: "24/7 support", text: "Real people, in your language." },
        ],
      }),
      ...actions(k, "Get started"),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_stack", colour: "green", mode: "light", category: "banner", animated: false,
    subject: "Made for your world",
    preheader: "Instant eSIMs, zero roaming stress. Where do you need one?",
    s: { background: B.white, content_background: B.white },
    blocks: (k) => {
      const band = (title: string, bg: string, last = false) =>
        panel(k, { title, title_size: 58, min_height: 120, background: bg, eyebrow: "", subtitle: "", button_label: "", padding_top: 0, padding_bottom: last ? 10 : 0 });
      return [
        header(k, { align: "center" }),
        band("Made", TELE.red.base),
        band("for", TELE.pink.base),
        band("your", TELE.brown.base),
        band("world.", TELE.blue.base),
        band("Tele.com", TELE.green.base, true),
        pic("tele/loader.gif", 18, { padding_top: 18, padding_bottom: 0 }),
        lead(k, "Stay connected wherever life takes you. Instant eSIMs, zero roaming stress.", { align: "center", padding_top: 6 }),
        block("button", { label: "🔍  Where do you need an eSIM?", url: "https://", style: "outline", radius: 999, size: "lg", align: "center", full_width: true, color: B.black, padding_top: 12, padding_bottom: 34 }),
        stores(k, { align: "center" }),
        footer(k, { align: "center" }),
      ];
    },
  }),

  /* New Year promo codes, one per stage of the customer's journey. The code comes from the
     contact's campaign data ({{attr_offer_code}}), with a fallback for previews and tests. */
  make({
    key: "tele_ny_first", colour: "green", mode: "light", category: "offer", animated: false,
    subject: "50% OFF your first eSIM — your next adventure starts here 🌍",
    preheader: "Your New Year gift: half price on your first Tele.com eSIM.",
    blocks: (k) => [
      header(k),
      panel(k, { eyebrow: "New Year offer", title: "50% off\nyour first eSIM.", subtitle: "Your next adventure starts here.", button_label: "Buy your first eSIM", title_size: 54 }),
      pic("tele/globe.gif", 36, { padding_top: 26 }),
      headline(k, "Hi {{first_name|traveller}}, let's get you going.", "", { size: 30, padding_top: 14 }),
      lead(k, "You've signed up, but your travel adventures haven't started yet! Let's change that. Get 50% OFF your first Tele.com eSIM and say goodbye to expensive roaming and airport SIM hunting. Your next adventure deserves better connectivity."),
      code(k, { eyebrow: "Your New Year code", code: "{{attr_offer_code|NEWYEAR50}}", title: "50% OFF", expires: "Valid until 15 January", button_label: "Buy your first eSIM" }),
      block("stats", { stats: "200+ | destinations\n1 min | to install\n0 | roaming bills", box_background: B.beach1, number_color: B.black, label_color: B.beach7, size: 34, padding_top: 18 }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_ny_install", colour: "blue", mode: "dark", category: "offer", animated: false,
    subject: "Get 30% OFF — install your Tele.com eSIM today",
    preheader: "Your eSIM is ready and waiting. Install it in a minute.",
    blocks: (k) => [
      header(k),
      pic("tele/splash.gif", 60, { padding_top: 0, padding_bottom: 0 }),
      headline(k, "Out of the\ndigital drawer.", "New Year · 30% off", { size: 50, padding_top: 14 }),
      lead(k, "You already have your Tele.com eSIM. Now let's get it out of the digital drawer! Install your eSIM and get ready to connect wherever your travels take you. Here's 30% OFF to make your next trip even better."),
      ...actions(k, "Install your eSIM", "How to install"),
      cards(k, [
        { badge: "01", badge_color: TELE.blue.base, title: "Open the app", text: "Or the email with your QR code." },
        { badge: "02", badge_color: TELE.blue.base, title: "Scan or tap", text: "Install takes about a minute." },
        { badge: "03", badge_color: TELE.blue.base, title: "Ready to go", text: "Data switches on when you land." },
      ], { padding_top: 0 }),
      code(k, { eyebrow: "Your New Year code", code: "{{attr_offer_code|INSTALL30}}", title: "30% OFF", expires: "On your next purchase · valid until 15 January", button_label: "Install your eSIM" }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_ny_activate", colour: "pink", mode: "light", category: "offer", animated: false,
    subject: "Your 30% OFF is waiting — activate your eSIM!",
    preheader: "It's installed. One tap and you're online.",
    blocks: (k) => [
      header(k),
      block("chat", { messages: "Is my eSIM ready?\n> Installed ✅ Just activate it!\nAnd my New Year gift?\n> 30% OFF is waiting 🎉", left_color: B.beach2, left_text_color: B.black, right_color: TELE.pink.base, right_text_color: B.black, size: 20, padding_top: 26 }),
      headline(k, "One tap and\nyou're online.", "New Year · 30% off", { size: 46, padding_top: 22 }),
      lead(k, "Your eSIM is installed, but the adventure hasn't started yet. Activate your Tele.com eSIM and enjoy connectivity wherever you go. Here's 30% OFF your next purchase to get you moving!"),
      ...actions(k, "Activate your eSIM"),
      code(k, { eyebrow: "Your New Year code", code: "{{attr_offer_code|ACTIVATE30}}", title: "30% OFF", expires: "On your next purchase · valid until 15 January", button_label: "Activate your eSIM" }),
      pic("tele/heart.png", 14, { padding_top: 24, padding_bottom: 0 }),
      stores(k, { align: "center" }),
      footer(k, { align: "center" }),
    ],
  }),
  make({
    key: "tele_ny_return", colour: "brown", mode: "dark", category: "offer", animated: false,
    subject: "Get 25% OFF your next eSIM, traveller ✈",
    preheader: "Another city or another continent? We're coming with you.",
    blocks: (k) => [
      header(k),
      pic("tele/palm.gif", 30, { padding_top: 26 }),
      headline(k, "Remember your\nlast trip?", "New Year · 25% off", { size: 50, padding_top: 10 }),
      lead(k, "Remember your last trip with Tele.com? We'd love to be part of your next one too. Whether it's another city or another continent, stay connected without the roaming surprises. Enjoy 25% OFF your next eSIM."),
      block("tags", { tags: "🇯🇵 Japan, 🇹🇭 Thailand, 🇦🇪 UAE, 🇺🇸 USA, 🇮🇹 Italy, 🇲🇽 Mexico", pill_color: B.beach9, pill_text_color: B.white, padding_top: 8 }),
      cards(k, PLANS("Buy"), { padding_top: 10 }),
      code(k, { eyebrow: "Your New Year code", code: "{{attr_offer_code|NEXT25}}", title: "25% OFF", expires: "Valid until 15 January", button_label: "Buy your next eSIM" }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_ny_club", colour: "red", mode: "light", category: "offer", animated: false,
    subject: "25% OFF your next eSIM — where are you off to next?",
    preheader: "A New Year thank-you for the Tele.com travel club.",
    blocks: (k) => [
      header(k),
      panel(k, { eyebrow: "Tele.com travel club", title: "Where to\nnext?", subtitle: "A New Year thank-you: 25% off your next eSIM.", button_label: "Buy your next eSIM", title_size: 56 }),
      lead(k, "You're already part of the Tele.com travel club! So why stop now? Wherever the next adventure takes you, we've got your connectivity covered. Enjoy 25% OFF your next eSIM.", { padding_top: 24 }),
      block("stats", { stats: "25% | off your next eSIM\n200+ | destinations\n24/7 | real-people support", box_background: TELE.red.light, number_color: B.black, label_color: B.black, size: 34 }),
      code(k, { eyebrow: "Your New Year code", code: "{{attr_offer_code|CLUB25}}", title: "25% OFF", expires: "Valid until 15 January", button_label: "Buy your next eSIM" }),
      pic("tele/globe.gif", 30, { padding_top: 20, padding_bottom: 0 }),
      stores(k, { align: "center" }),
      footer(k, { align: "center" }),
    ],
  }),
  /* Happy holidays: the holiday banner (falling snow) in Tele.com colours and lettering. */
  make({
    key: "tele_holidays", colour: "green", mode: "light", category: "offer", animated: true,
    subject: "A gift for the season",
    preheader: "20% off your holiday travels, with our warmest wishes.",
    blocks: (k) => [
      header(k),
      snowBand(k, { color1: k.c.dark, color2: k.c.base, accent: k.c.light }),
      headline(k, "Home for the holidays, connected", "A gift for you"),
      text(k, "Wherever the season takes you, stay close to the people who matter. Enjoy **20% off** every plan until the 26th."),
      code(k, { eyebrow: "Your gift code", code: "{{attr_offer_code|HOLIDAY20}}", expires: "Valid until 26 December", button_label: "Unwrap my gift" }),
      stores(k),
      footer(k),
    ],
  }),
  make({
    key: "tele_holidays_dark", colour: "red", mode: "dark", category: "offer", animated: true,
    subject: "A gift for the season",
    preheader: "20% off your holiday travels, with our warmest wishes.",
    blocks: (k) => [
      header(k),
      snowBand(k, { color1: B.black, color2: k.c.dark, accent: k.c.base }),
      headline(k, "Home for the holidays, connected", "A gift for you"),
      text(k, "Wherever the season takes you, stay close to the people who matter. Enjoy **20% off** every plan until the 26th."),
      code(k, { eyebrow: "Your gift code", code: "{{attr_offer_code|HOLIDAY20}}", expires: "Valid until 26 December", button_label: "Unwrap my gift" }),
      stores(k),
      footer(k),
    ],
  }),
  ...eoyStarters(),
  wrapup(),
];

/* ── Premium: the 2026 travel wrap-up (rajivt's own design and pictures, data/brand/tele/wrapup-*) ── */

function wrapup(): Starter {
  const black = B.black, grey = "#C4C4BC", muted = "#65665E";
  // The black panel at the top is three blocks sharing one box: rounded on top, plain, rounded below.
  const hero = { box_color: black, box_radius: 28 };
  const tile = (asset: string, alt: string, label: string, background: string) => ({ asset, alt, text: label, background });
  const tiles = (items: Props[], p: Props = {}) =>
    block("columns", { card_background: null, card_border: null, radius: 28, image_pad: 16, text_size: 16, text_color: muted, items, padding_top: 0, padding_bottom: 12, ...p });
  return {
    key: "tele_wrapup", group: "tele_premium", category: "announcement", animated: true,
    subject: "A more connected world in 2026",
    preheader: "200,000 SIMs, 1,000,000 GB of data and 190+ countries. Thank you for travelling with us.",
    design: () => ({
      settings: {
        ...DEFAULT_SETTINGS,
        background: B.beach2, content_background: B.white, content_width: 600, radius: 32, padding: 16,
        font: "funnel-sans", heading_font: "tele-display", heading_weight: 600, heading_spacing: -0.6,
        font_size: 16, line_height: 1.5, heading_color: black, text_color: muted, link_color: black,
        button_color: black, button_text_color: B.white, button_caps: false,
      },
      blocks: [
        block("header", { asset: "tele/wrapup-logo.png", width: 160, align: "center", padding_top: 34, padding_bottom: 26 }),
        block("image", { ...hero, box_round: "top", box_padding: 34, asset: "tele/wrapup-title.png", alt: "Our 2026 travel wrap-up. A more connected world in 2026", width: 100, link: "", padding_top: 44, padding_bottom: 4 }),
        block("text", { ...hero, box_round: "none", box_padding: 104, text: "As 2026 comes to a close, a big thank you for travelling, exploring and staying connected with Tele.com around the world.", size: 17, color: grey, align: "center", padding_top: 16, padding_bottom: 0 }),
        block("image", { ...hero, box_round: "bottom", box_padding: 2, asset: "tele/wrapup-2026.gif", alt: "2026", width: 100, link: "", padding_top: 0, padding_bottom: 24 }),
        block("spacer", { height: 12 }),
        tiles([tile("tele/wrapup-stat-sims.gif", "200,000", "SIMs", "#FFE9FE"), tile("tele/wrapup-stat-data.gif", "1,000,000", "GB of data", "#E0F8F8")]),
        tiles([tile("tele/wrapup-stat-savings.gif", "$2,000,000", "USD in data cost savings for our customers", "#E9FFE5"), tile("tele/wrapup-stat-countries.gif", "190+", "countries connected", "#FFEEE8")]),
        block("columns", {
          box_color: black, box_radius: 28, box_padding: 24, valign: "middle", card_background: null, card_border: null, radius: 0, text_size: 17, text_color: grey,
          button_color: B.white, button_text_color: black, button_radius: 999, padding_top: 24, padding_bottom: 0,
          items: [
            { asset: "tele/wrapup-ready.png", alt: "Ready for 2027?", text: "New destinations, new adventures and more ways to stay connected.", button_label: "Explore our plans", button_url: "https://" },
            { asset: "tele/wrapup-suitcase.gif", alt: "A packed pink suitcase" },
          ],
        }),
        block("image", { asset: "tele/wrapup-thanks.png", alt: "Thank you for being part of the Tele.com journey.", width: 72, link: "", padding_top: 56, padding_bottom: 4 }),
        block("text", { text: "Wishing you a wonderful holiday season and a 2027 filled with new places, big plans and always-on connectivity.", size: 17, color: muted, align: "center", box_color: B.white, box_radius: 0, box_padding: 60, padding_top: 12, padding_bottom: 44 }),
      ],
    }),
  };
}

/* ── Brand kit in the designer: ready-styled components and switching a design's colour ── */

const HEX = /^#[0-9A-F]{6}$/i;
const TIERS = ["light", "base", "dark"] as const;
export const TELE_COLOURS = Object.keys(TELE) as TeleColour[];

/** Every Tele.com colour for the designer's colour pickers: black, white, the greys, then each brand colour light to dark. */
export const TELE_SWATCHES: string[] = [
  B.black, B.white, B.beach1, B.beach2, B.beach3, B.beach4, B.beach6, B.beach7, B.beach9,
  ...TELE_COLOURS.flatMap((c) => [TELE[c].light, TELE[c].base, TELE[c].dark]),
];

/** Which brand colour and mode a design is in: its most used brand colour (green when none),
 *  dark when the email's background is dark. */
export function teleKitOf(design: Design): { colour: TeleColour; mode: Mode } {
  const count: Record<string, number> = {};
  const walk = (v: unknown) => {
    if (typeof v === "string" && HEX.test(v)) {
      for (const name of TELE_COLOURS) if (TIERS.some((t) => TELE[name][t] === v.toUpperCase())) count[name] = (count[name] ?? 0) + 1;
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  design.blocks.forEach((b) => walk(b.props));
  walk([design.settings.button_color, design.settings.link_color]);
  const colour = (Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] as TeleColour) ?? "green";
  const bg = design.settings.content_background.replace("#", "");
  const lum = 0.299 * parseInt(bg.slice(0, 2), 16) + 0.587 * parseInt(bg.slice(2, 4), 16) + 0.114 * parseInt(bg.slice(4, 6), 16);
  return { colour, mode: lum < 128 ? "dark" : "light" };
}

/** Ready-styled Brand components, in the design's current brand colour and mode. */
export const BRAND_PRESETS: { key: string; make: (k: Kit) => Block[] }[] = [
  { key: "logo", make: (k) => [header(k)] },
  { key: "picture", make: () => [pic("tele/globe.gif", 40)] },
  { key: "panel", make: (k) => [panel(k, { eyebrow: "New", title: "Made for your world.", subtitle: "Stay connected wherever life takes you. Instant eSIMs, zero roaming stress.", button_label: "Get started" })] },
  { key: "headline", make: (k) => [headline(k, "One eSIM.\nEvery country.", "The World plan"), lead(k, "Data in 120 countries from the moment you land.")] },
  { key: "cards", make: (k) => [cards(k, [
    { title: "Pick a plan", text: "Country, regional or global, every tier.", badge: "01" },
    { title: "Scan the code", text: "Install your eSIM in a minute.", badge: "02" },
    { title: "Land online", text: "Your data starts the moment you arrive.", badge: "03" },
  ])] },
  { key: "plans", make: (k) => [cards(k, PLANS())] },
  { key: "code", make: (k) => [code(k, { eyebrow: "Your code", code: "TELE20", expires: "Valid for 7 days", button_label: "Use my code" })] },
  { key: "receipt", make: (k) => [receipt(k, "Your plan", "Plan | Europe 10 GB\nValid | 30 days\nCountries | 40", "Total | €14")] },
  { key: "numbers", make: (k) => [block("stats", { stats: "200+ | destinations\n1 min | to install\n24/7 | support", box_background: k.mode === "light" ? k.c.light : B.beach9, number_color: k.ink, label_color: k.mode === "light" ? B.beach7 : B.beach4, size: 36 })] },
  { key: "countries", make: (k) => [block("tags", { tags: "🇫🇷 France, 🇮🇹 Italy, 🇪🇸 Spain, 🇬🇷 Greece, 🇯🇵 Japan, 🇺🇸 USA", pill_color: k.mode === "light" ? k.c.light : B.beach9, pill_text_color: k.ink })] },
  { key: "bands", make: (k) => TELE_COLOURS.map((name, i) => panel(k, { title: ["Made", "for", "your", "world.", "Tele.com"][i], title_size: 52, min_height: 110, background: TELE[name].base, eyebrow: "", subtitle: "", button_label: "", padding_top: 0, padding_bottom: i === 4 ? 10 : 0 })) },
  { key: "stores", make: (k) => [stores(k)] },
  { key: "footer", make: (k) => [footer(k)] },
];

export const brandBlocks = (key: string, design: Design): Block[] => {
  const { colour, mode } = teleKitOf(design);
  return BRAND_PRESETS.find((p) => p.key === key)?.make(kit(colour, mode)) ?? [];
};

/* Colours that change role between light and dark (light value, dark value), per kind of prop. */
const TEXT_KEYS = new Set(["color", "eyebrow_color", "number_color", "label_color", "pill_text_color", "accent"]);
const BOX_KEYS = new Set(["card_background", "box_background", "pill_color", "line_color", "background"]);

/** The design in another brand colour and/or mode: the brand colour's tones swap for the new
 *  colour's (other brand colours, like a rainbow of bands, stay), and in a mode change black/white,
 *  the greys, panels, logos and buttons swap too. Big colour panels keep black text. */
export function rebrand(design: Design, colour: TeleColour, mode: Mode): Design {
  const from = teleKitOf(design);
  const a = kit(from.colour, from.mode), z = kit(colour, mode);
  const tone = new Map<string, string>(TIERS.map((t) => [a.c[t], z.c[t]]));
  const flip = from.mode !== mode;
  const pairs = (light: Kit, dark: Kit) => ({
    text: [[B.black, B.white], [B.beach7, B.beach4], [B.beach6, "#8B8B84"], [light.c.dark, dark.c.base]],
    box: [[light.c.light, B.beach9], [B.beach1, B.beach9], [B.beach3, B.beach7], [B.white, B.black], [B.beach2, B.beach10]],
  });
  const lightKit = from.mode === "light" ? a : z, darkKit = from.mode === "light" ? z : a;
  const pr = pairs(lightKit, darkKit);
  const swap = (list: string[][], v: string) => {
    const hit = list.find(([l, d]) => (from.mode === "light" ? l : d) === v);
    return hit ? (from.mode === "light" ? hit[1] : hit[0]) : null;
  };
  const one = (type: string, key: string, v: unknown): unknown => {
    if (typeof v !== "string") return v;
    if (type === "dots" && key === "palette" && v === from.colour) return colour;
    const up = v.toUpperCase();
    if (flip) {
      if (key === "asset" && v.startsWith("tele/logo-")) return mode === "light" ? "tele/logo-black.png" : "tele/logo-pink.png";
      if (type === "apps" && key === "theme" && v !== "auto") return mode === "light" ? "black" : "white";
      if (type !== "hero" && HEX.test(v)) {
        if (type === "button" && key === "color") return up === a.btn ? z.btn : tone.get(up) ?? v;
        if (type === "button" && key === "text_color") return up === a.btnInk ? z.btnInk : v;
        if (type === "offer" && key === "accent") return mode === "dark" ? (up === B.black ? z.c.base : v) : (up === a.c.base ? B.black : v);
        if (TEXT_KEYS.has(key)) { if (up === a.eyebrow && key === "eyebrow_color") return z.eyebrow; const s = swap(pr.text, up); if (s) return s; }
        if (BOX_KEYS.has(key) && !(type === "offer" && key === "background" && up !== a.panel && up !== a.c.light && up !== B.beach9)) { const s = swap(pr.box, up); if (s) return s; }
      }
    }
    return HEX.test(v) ? tone.get(up) ?? v : v;
  };
  const props = (type: string, p: Props): Props =>
    Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.map((it) => (it && typeof it === "object" ? props(type, it as Props) : it)) : one(type, k, v)]));
  const keep = design.settings;
  return {
    settings: { ...keep, ...settings(z, { content_width: keep.content_width, padding: keep.padding, radius: flip ? (mode === "light" ? 24 : 0) : keep.radius }) },
    blocks: design.blocks.map((b) => ({ ...b, props: props(b.type, b.props) })),
  };
}

