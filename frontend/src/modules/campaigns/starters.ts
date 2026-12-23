/**
 * Ready-made email templates for marketing campaigns: sales, holidays, customer moments and
 * basics. Each is an ordinary design (the same blocks the designer edits), so a copy can be
 * changed freely.
 *
 * They follow the language of today's best product emails: lots of white space, one clean type
 * family (Inter, Figtree or Lora from My appearance), quiet neutral palettes with a single accent,
 * soft colour-mesh banners, pill buttons with a text link under them, receipt-style summaries
 * and soft cards. Five families: Studio (light, centred), Ledger (cool grey, left aligned, receipt
 * lines), Paper (warm off-white with a serif), Material (bright and friendly) and Night (black).
 *
 * Templates marked `animated` move: a "motion" block is an animated picture made by the server
 * (plays in every mail app, Gmail and Outlook included), and `animate` on a hero, button or coupon
 * adds CSS movement that Apple Mail and iOS play (others show it standing still).
 */
import { block, type CATEGORIES } from "./campaigns";
import { DEFAULT_SETTINGS, type Block, type Design, type DesignSettings, type Props } from "./render";
import { TELE_STARTERS } from "./teleStarters";

export type StarterGroup = "tele_premium" | "tele" | "tele_eoy" | "sale" | "holiday" | "customer" | "basic";

export type Starter = {
  key: string;
  group: StarterGroup;
  category: (typeof CATEGORIES)[number];
  animated: boolean;
  subject: string;
  preheader: string;
  design: () => Design;
};

/** A countdown's end: some days from now at 23:59 (UTC), so a fresh template never shows 00:00. */
export function inDays(n: number): string {
  const d = new Date(Date.now() + n * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T23:59`;
}

/* ── Families ── */

type Look = {
  s: Partial<DesignSettings>;
  align: "left" | "center";
  accent: string; // eyebrows, links, coupon tint
  soft: string; // soft panels: cards, coupon, summary box
  line: string; // hairlines
  muted: string; // secondary words
  foot: string; // footer words
  pill: number; // button corners
  bannerFont: "clean" | "warm";
  band: [string, string, string, string]; // banner: colour 1, colour 2, words, accent
  size: number; // headline size
};

const base = (s: Partial<DesignSettings>): Partial<DesignSettings> => ({
  radius: 0, padding: 44, font_size: 16, line_height: 1.65, heading_weight: 600, heading_spacing: -0.5, button_caps: false, content_width: 600, ...s,
});

const LOOKS = {
  studio: {
    s: base({ background: "#FFFFFF", content_background: "#FFFFFF", font: "inter", heading_font: "inter", heading_color: "#1D1D1F", text_color: "#424245", link_color: "#0066CC", button_color: "#0071E3", button_text_color: "#FFFFFF", heading_spacing: -1 }),
    align: "center", accent: "#0066CC", soft: "#F5F5F7", line: "#E8E8ED", muted: "#6E6E73", foot: "#86868B", pill: 999,
    bannerFont: "clean", band: ["#F5F5F7", "#E8E8ED", "#1D1D1F", "#D6E4FF"], size: 40,
  },
  ledger: {
    s: base({ background: "#F6F9FC", content_background: "#FFFFFF", radius: 10, padding: 40, font: "inter", heading_font: "inter", heading_color: "#0A2540", text_color: "#425466", link_color: "#635BFF", button_color: "#635BFF", button_text_color: "#FFFFFF", heading_spacing: -0.4, font_size: 15 }),
    align: "left", accent: "#635BFF", soft: "#F6F9FC", line: "#E3E8EE", muted: "#697386", foot: "#8792A2", pill: 6,
    bannerFont: "clean", band: ["#0A2540", "#635BFF", "#FFFFFF", "#00D4FF"], size: 30,
  },
  paper: {
    s: base({ background: "#F0EEE6", content_background: "#FAF9F5", radius: 14, font: "inter", heading_font: "lora", heading_color: "#141413", text_color: "#3D3D3A", link_color: "#C6613F", button_color: "#141413", button_text_color: "#FAF9F5", heading_weight: 500, heading_spacing: -0.3 }),
    align: "left", accent: "#C6613F", soft: "#F0EEE6", line: "#E5E1D6", muted: "#73726C", foot: "#8F8D85", pill: 8,
    bannerFont: "warm", band: ["#F0EEE6", "#E3DACC", "#141413", "#D97757"], size: 34,
  },
  material: {
    s: base({ background: "#F1F3F4", content_background: "#FFFFFF", radius: 24, font: "figtree", heading_font: "figtree", heading_color: "#202124", text_color: "#3C4043", link_color: "#1A73E8", button_color: "#1A73E8", button_text_color: "#FFFFFF", heading_spacing: -0.4 }),
    align: "center", accent: "#1A73E8", soft: "#F1F3F4", line: "#E8EAED", muted: "#5F6368", foot: "#80868B", pill: 999,
    bannerFont: "clean", band: ["#E8F0FE", "#D2E3FC", "#202124", "#1A73E8"], size: 36,
  },
  night: {
    s: base({ background: "#000000", content_background: "#000000", font: "inter", heading_font: "inter", heading_color: "#F5F5F7", text_color: "#A1A1A6", link_color: "#2997FF", button_color: "#F5F5F7", button_text_color: "#000000", heading_spacing: -1 }),
    align: "center", accent: "#2997FF", soft: "#1C1C1E", line: "#2C2C2E", muted: "#86868B", foot: "#6E6E73", pill: 999,
    bannerFont: "clean", band: ["#000000", "#1C1C3A", "#F5F5F7", "#2997FF"], size: 42,
  },
} satisfies Record<string, Look>;

type LookKey = keyof typeof LOOKS;

/* ── Building blocks ── */

const header = (l: Look, p: Props = {}) =>
  block("header", { align: l.align, color: l.s.heading_color, padding_top: 34, padding_bottom: 14, ...p });

/** The big headline, with an optional small coloured line above. */
const headline = (l: Look, text: string, eyebrow = "", p: Props = {}) =>
  block("heading", { text, eyebrow, eyebrow_color: l.accent, align: l.align, level: 1, size: l.size, padding_top: 34, padding_bottom: 8, ...p });

const sub = (l: Look, text: string, eyebrow = "", p: Props = {}) =>
  headline(l, text, eyebrow, { level: 2, size: Math.round(l.size * 0.62), padding_top: 26, padding_bottom: 4, ...p });

/** The larger, quieter paragraph under a headline. */
const lead = (l: Look, t: string, p: Props = {}) =>
  block("text", { text: t, align: l.align, size: 18, color: l.muted, padding_top: 4, padding_bottom: 8, ...p });

const text = (l: Look, t: string, p: Props = {}) => block("text", { text: t, align: l.align, padding_top: 6, padding_bottom: 8, ...p });

/** A pill button, and a quiet text link with an arrow under it. */
const actions = (l: Look, primary: string, secondary = "", p: Props = {}): Block[] => [
  block("button", { label: primary, url: "https://", radius: l.pill, size: "md", align: l.align, color: l.s.button_color, text_color: l.s.button_text_color, padding_top: 16, padding_bottom: secondary ? 4 : 30, ...p }),
  ...(secondary ? [block("button", { label: secondary, url: "https://", style: "link", align: l.align, color: l.accent, padding_top: 8, padding_bottom: 30 })] : []),
];

const hairline = (l: Look) => block("divider", { color: l.line, thickness: 1, width: 100, style: "solid", padding_top: 18, padding_bottom: 18 });

const cards = (l: Look, items: Props[], p: Props = {}) =>
  block("columns", { card_background: l.soft, radius: l.s.radius ? 14 : 18, button_radius: l.pill, items, padding_top: 12, padding_bottom: 16, ...p });

const coupon = (l: Look, p: Props) =>
  block("offer", { background: l.soft, accent: l.accent, code_style: "soft", radius: 16, button_radius: l.pill, title: "", text: "", expires: "", button_label: "", button_url: "https://", ...p });

const receipt = (l: Look, title: string, rows: string, total = "", p: Props = {}) =>
  block("summary", { title, rows, total, line_color: l.line, box_background: l.align === "left" ? null : l.soft, padding_top: 14, padding_bottom: 14, ...p });

const footer = (l: Look, p: Props = {}) =>
  block("footer", { color: l.foot, align: l.align, text: "{{account_name}} · Your address here\nYou're receiving this because you're a customer. Questions? Just reply.", padding_top: 30, padding_bottom: 34, ...p });

/** A soft colour-mesh banner in the family's colours. */
const banner = (l: Look, p: Props) => {
  const [c1, c2, tc, ac] = l.band;
  return block("motion", {
    effect: "none", text_animation: "rise", font: l.bannerFont, background_style: "mesh", badge: "", subtitle: "", until: "", link: "https://",
    color1: c1, color2: c2, text_color: tc, accent: ac, height: 280, radius: l.s.radius ? 14 : 0, inset: l.s.radius ? 24 : 0, ...p,
  });
};

/** A standing hero band: big words on a quiet colour. */
const hero = (l: Look, p: Props) =>
  block("hero", {
    background: l.soft, gradient: null, text_color: l.s.heading_color, button_color: l.s.button_color, button_text_color: l.s.button_text_color,
    button_radius: l.pill, button_url: "https://", min_height: 320, title_size: l.size + 6, align: "center", radius: l.s.radius ? 14 : 0, inset: l.s.radius ? 24 : 0, ...p,
  });

type Def = Omit<Starter, "design"> & { look: LookKey; blocks: (l: Look) => Block[]; settings?: Partial<DesignSettings> };

const make = (d: Def): Starter => {
  const { look, blocks, settings, ...rest } = d;
  const l = LOOKS[look];
  return { ...rest, design: () => ({ settings: { ...DEFAULT_SETTINGS, ...l.s, ...settings }, blocks: blocks(l) }) };
};

const PLANS = (cta = "Buy"): Props[] => [
  { title: "Europe", text: "20 GB · 30 days · 40 countries", price: "€14", old_price: "€28", button_label: cta, button_url: "https://" },
  { title: "World", text: "10 GB · 30 days · 120 countries", price: "€27", old_price: "€45", button_label: cta, button_url: "https://" },
  { title: "USA", text: "Unlimited · 15 days · coast to coast", price: "€21", old_price: "€30", button_label: cta, button_url: "https://" },
];

/* ── The templates ── */

export const READY_MADE: Starter[] = [
  /* Sales */
  make({
    key: "black_friday", group: "sale", category: "offer", animated: true, look: "night",
    subject: "Black Friday. Up to 50% off every plan.",
    preheader: "Our best prices of the year, this weekend only.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", badge: "This weekend", title: "Black Friday.", subtitle: "Up to 50% off every plan.", color2: "#26264A", accent: "#2997FF", height: 300 }),
      headline(l, "Our lowest prices.\nEvery destination.", "", { padding_top: 30 }),
      lead(l, "For three days only, every plan in every country is at its best price of the year."),
      ...actions(l, "Shop the sale", "See all plans"),
      cards(l, PLANS()),
      coupon(l, { eyebrow: "Extra 10% with code", code: "FRIDAY10", expires: "Ends Monday at midnight." }),
      footer(l),
    ],
  }),
  make({
    key: "cyber_monday", group: "sale", category: "offer", animated: true, look: "ledger",
    subject: "Cyber Monday: 40% off, today only",
    preheader: "Twenty-four hours. Every plan. Applied at checkout.",
    blocks: (l) => [
      header(l),
      banner(l, { title: "Cyber Monday", subtitle: "40% off every plan, for 24 hours", badge: "Today only", height: 260 }),
      headline(l, "40% off everything, until midnight", "Limited time"),
      text(l, "No code needed. The discount is applied automatically at checkout, on every plan and every destination."),
      receipt(l, "What you save", "Europe 20 GB | €28.00\nCyber Monday discount | −€11.20", "You pay | €16.80"),
      banner(l, { title: "Ends in", height: 200, until: inDays(1), link: "", color1: "#F6F9FC", color2: "#E3E8EE", text_color: "#0A2540", accent: "#635BFF" }),
      ...actions(l, "Shop Cyber Monday", "How it works"),
      footer(l),
    ],
  }),
  make({
    key: "last_chance", group: "sale", category: "offer", animated: true, look: "studio",
    subject: "Last chance: your 30% off ends tonight",
    preheader: "A quick reminder before your offer expires.",
    blocks: (l) => [
      header(l),
      headline(l, "Your offer ends soon.", "Last chance", { padding_top: 40 }),
      lead(l, "There's still time to save 30% on any plan. When the clock reaches zero, prices go back to normal."),
      banner(l, { title: "Time left", height: 210, until: inDays(2), color1: "#F5F5F7", color2: "#F5F5F7" }),
      coupon(l, { eyebrow: "Your code", code: "LAST30", expires: "Valid until the countdown ends." }),
      ...actions(l, "Use my 30% off", "Browse plans"),
      footer(l),
    ],
  }),
  make({
    key: "flash_sale", group: "sale", category: "offer", animated: true, look: "material",
    subject: "⚡ Flash sale: 25% off for 48 hours",
    preheader: "Two days only. Ends Sunday at midnight.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", badge: "48 hours", title: "Flash sale", subtitle: "25% off every plan" }),
      headline(l, "Quick. It's 25% off.", "", { padding_top: 28 }),
      lead(l, "From now until Sunday at midnight, every plan costs a quarter less. Use the code below at checkout."),
      coupon(l, { eyebrow: "Your code", code: "FLASH25", expires: "Ends Sunday, 23:59", button_label: "Use my code" }),
      sub(l, "Popular this week"),
      cards(l, PLANS().slice(0, 2)),
      footer(l),
    ],
  }),
  make({
    key: "private_sale", group: "sale", category: "offer", animated: false, look: "paper",
    subject: "{{first_name|You}}, you're invited to our private sale",
    preheader: "Three days, members only, 35% off.",
    blocks: (l) => [
      header(l),
      banner(l, { title: "The private sale", subtitle: "35% off, for members only", height: 270 }),
      headline(l, "A few days early, just for you", "By invitation"),
      text(l, "Before we open it to everyone, our private sale is yours for three days. Every plan is **35% off**, no code needed. The doors close on Sunday."),
      cards(l, PLANS("Reserve")),
      ...actions(l, "Enter the private sale", "Read the terms"),
      footer(l),
    ],
  }),
  make({
    key: "singles_day", group: "sale", category: "offer", animated: true, look: "night",
    subject: "11.11: eleven hours of our best prices",
    preheader: "Every hour, a new deal. Starting at 11:00.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", badge: "One day only", title: "11.11", subtitle: "Eleven hours. New prices every hour.", color1: "#140006", color2: "#5A0B26", accent: "#FF375F", height: 300 }),
      headline(l, "Every hour, a new price.", "", { padding_top: 30 }),
      lead(l, "From 11:00 to 22:00 today, our best plans are up to 60% off. Come back often."),
      cards(l, [
        { badge: "11:00", title: "Asia", text: "10 GB · 30 days", price: "€11", old_price: "€25", button_label: "Buy", button_url: "https://" },
        { badge: "15:00", title: "Europe", text: "20 GB · 30 days", price: "€15", old_price: "€29", button_label: "Buy", button_url: "https://" },
        { badge: "19:00", title: "World", text: "5 GB · 15 days", price: "€11", old_price: "€22", button_label: "Buy", button_url: "https://" },
      ]),
      ...actions(l, "Shop 11.11"),
      footer(l),
    ],
  }),
  make({
    key: "weekend_deal", group: "sale", category: "offer", animated: false, look: "studio",
    subject: "This weekend: buy one, give one",
    preheader: "Two eSIMs for the price of one, Friday to Sunday.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "This weekend", title: "Buy one.\nGive one.", subtitle: "Two eSIMs for two travellers, at one price.", button_label: "Get the offer", animate: "rise" }),
      sub(l, "Three simple steps", "", { padding_top: 34 }),
      cards(l, [
        { title: "Choose", text: "Any plan, any country." },
        { title: "Add a second", text: "It's free in your basket." },
        { title: "Share", text: "Send the QR code to your companion." },
      ]),
      ...actions(l, "Start now", "Offer details"),
      footer(l),
    ],
  }),
  make({
    key: "end_of_season", group: "sale", category: "offer", animated: false, look: "paper",
    subject: "End of season: up to 45% off",
    preheader: "The season's favourite plans, at their lowest.",
    blocks: (l) => [
      header(l),
      headline(l, "The end of season edit", "Up to 45% off", { size: 40, padding_top: 40 }),
      lead(l, "As the season turns, we're making room for what's next. These plans are at their lowest price until the end of the month."),
      hairline(l),
      cards(l, PLANS("Choose")),
      ...actions(l, "Shop the edit"),
      footer(l),
    ],
  }),
  make({
    key: "bundle_offer", group: "sale", category: "offer", animated: false, look: "ledger",
    subject: "The travel bundle: three regions, one price",
    preheader: "Europe, Asia and the Americas together, 40% less.",
    blocks: (l) => [
      header(l),
      headline(l, "Three regions. One price.", "New bundle", { padding_top: 36 }),
      text(l, "Europe, Asia and the Americas in one purchase, each one activated the moment you arrive. Made for long journeys and frequent flyers."),
      receipt(l, "Grand Tour bundle", "Europe · 20 GB · 30 days | €28.00\nAsia · 10 GB · 30 days | €25.00\nAmericas · 10 GB · 30 days | €46.00\nBundle saving | −€40.00", "Total | €59.00"),
      ...actions(l, "Get the bundle", "Compare plans"),
      footer(l),
    ],
  }),

  /* Holidays */
  make({
    key: "christmas", group: "holiday", category: "offer", animated: true, look: "paper",
    subject: "A gift for the season",
    preheader: "20% off your holiday travels, with our warmest wishes.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "snow", title: "Happy holidays", subtitle: "With our warmest wishes", color1: "#123A2C", color2: "#2D5E47", text_color: "#FAF9F5", accent: "#E9C46A", height: 280 }),
      headline(l, "Home for the holidays, connected", "A gift for you"),
      text(l, "Wherever the season takes you, stay close to the people who matter. Enjoy **20% off** every plan until the 26th."),
      coupon(l, { eyebrow: "Your gift code", code: "HOLIDAY20", expires: "Valid until 26 December", button_label: "Unwrap my gift" }),
      footer(l),
    ],
  }),
  make({
    key: "new_year", group: "holiday", category: "offer", animated: true, look: "night",
    subject: "Hello, new year.",
    preheader: "New places to go, and 25% off to begin.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "fireworks", title: "Hello, new year.", subtitle: "Begin it connected.", color2: "#1A1A40", accent: "#64D2FF", height: 300 }),
      headline(l, "New year. New places.", "", { padding_top: 30 }),
      lead(l, "Thank you for travelling with us. To welcome the new year, every plan is 25% off until 7 January."),
      coupon(l, { eyebrow: "Your code", code: "NEWYEAR25", expires: "Valid until 7 January" }),
      ...actions(l, "Plan my first trip", "See destinations"),
      footer(l),
    ],
  }),
  make({
    key: "valentines", group: "holiday", category: "offer", animated: true, look: "studio",
    subject: "Made for two",
    preheader: "Two eSIMs for the price of one, this Valentine's.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "hearts", title: "Made for two.", subtitle: "Two eSIMs, one price.", color1: "#FFF0F3", color2: "#FFD6DE", text_color: "#1D1D1F", accent: "#FF375F", height: 290 }),
      headline(l, "Better views, shared.", "", { padding_top: 30 }),
      lead(l, "Planning a getaway together? Until 15 February, the second plan is on us."),
      coupon(l, { eyebrow: "Code for two", code: "TOGETHER", expires: "Valid until 15 February", accent: "#E11D48" }),
      ...actions(l, "Plan our trip", "How it works"),
      footer(l),
    ],
  }),
  make({
    key: "spring", group: "holiday", category: "offer", animated: true, look: "material",
    subject: "🌷 Spring is here: 20% off fresh adventures",
    preheader: "Longer days, lighter bags, lower prices.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", badge: "New season", title: "Hello, spring", subtitle: "20% off the season's journeys", color1: "#E6F4EA", color2: "#CEEAD6", accent: "#188038" }),
      headline(l, "Where will spring take you?", "", { padding_top: 28 }),
      cards(l, [
        { title: "Kyoto", text: "Cherry blossoms · Japan 10 GB", price: "€16", old_price: "€20", button_label: "Choose", button_url: "https://" },
        { title: "Amsterdam", text: "Tulip season · Europe 10 GB", price: "€12", old_price: "€15", button_label: "Choose", button_url: "https://" },
        { title: "Marrakech", text: "Warm evenings · Morocco 5 GB", price: "€9", old_price: "€11", button_label: "Choose", button_url: "https://" },
      ]),
      ...actions(l, "Explore spring plans"),
      footer(l),
    ],
  }),
  make({
    key: "summer", group: "holiday", category: "offer", animated: false, look: "studio",
    subject: "Summer, sorted. 30% off coastal plans.",
    preheader: "Sun, sea and fast data along every coast.",
    blocks: (l) => [
      header(l),
      banner(l, { title: "Summer, sorted.", subtitle: "30% off every coastal plan.", color1: "#E8F4FD", color2: "#FFE8C7", accent: "#7CC4FA", height: 300 }),
      headline(l, "From the Riviera to the Aegean.", "", { padding_top: 30 }),
      cards(l, [
        { title: "France", text: "10 GB · 30 days", price: "€11", old_price: "€16", button_label: "Buy", button_url: "https://" },
        { title: "Italy", text: "10 GB · 30 days", price: "€11", old_price: "€16", button_label: "Buy", button_url: "https://" },
        { title: "Greece", text: "10 GB · 30 days", price: "€12", old_price: "€17", button_label: "Buy", button_url: "https://" },
      ]),
      ...actions(l, "Shop summer plans", "Find your destination"),
      footer(l),
    ],
  }),
  make({
    key: "diwali", group: "holiday", category: "offer", animated: true, look: "night",
    subject: "Happy Diwali: 21% off to light up your journeys",
    preheader: "Wishing you light, joy and good travels.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", font: "warm", title: "Happy Diwali", subtitle: "May your journeys be bright", color1: "#1A0B00", color2: "#5C2A00", text_color: "#FFF4E0", accent: "#FFB224", height: 300 }),
      headline(l, "Light, joy and the people you love.", "", { padding_top: 30, size: 34 }),
      lead(l, "Celebrate with family near and far. Every plan is 21% off throughout the festival."),
      coupon(l, { eyebrow: "Festival code", code: "DIWALI21", expires: "Valid for five days", accent: "#FFB224" }),
      ...actions(l, "Celebrate now"),
      footer(l),
    ],
  }),
  make({
    key: "eid", group: "holiday", category: "offer", animated: true, look: "paper",
    subject: "Eid Mubarak, {{first_name|dear friend}}",
    preheader: "Blessings to you and yours, with a gift for your travels.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", title: "Eid Mubarak", subtitle: "Peace, joy and safe travels", color1: "#0E3B33", color2: "#1F6B5C", text_color: "#FAF9F5", accent: "#E9C46A", height: 280 }),
      headline(l, "Closer to the ones you love", "With our blessings"),
      text(l, "May this Eid bring you peace and happiness. As a gift, enjoy **20% off** every plan for your visits home."),
      coupon(l, { eyebrow: "Your gift", code: "EID20", expires: "Valid for one week", button_label: "Plan my visit" }),
      footer(l),
    ],
  }),
  make({
    key: "lunar_new_year", group: "holiday", category: "offer", animated: true, look: "material",
    subject: "Happy Lunar New Year 🧧",
    preheader: "Good fortune for the year ahead, and 18% off Asia plans.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", font: "warm", title: "Happy Lunar New Year", subtitle: "Good fortune for the year ahead", color1: "#B3261E", color2: "#E8453C", text_color: "#FFFFFF", accent: "#FFD54F", height: 280 }),
      headline(l, "A lucky start to the year", "", { padding_top: 28 }),
      lead(l, "Celebrate reunions and new beginnings with 18% off every Asia plan. A lucky number for a lucky year."),
      coupon(l, { eyebrow: "Lucky code", code: "FORTUNE18", expires: "Valid for fifteen days", accent: "#B3261E", button_label: "Shop Asia plans" }),
      footer(l),
    ],
  }),
  make({
    key: "halloween", group: "holiday", category: "offer", animated: true, look: "night",
    subject: "A treat, not a trick: 31% off tonight",
    preheader: "Our Halloween offer disappears at midnight.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "bokeh", badge: "Tonight only", title: "Halloween.", subtitle: "A treat for you: 31% off.", color1: "#0A0603", color2: "#3D1D05", accent: "#FF9F0A", height: 290 }),
      headline(l, "All treats. No tricks.", "", { padding_top: 30 }),
      lead(l, "For one night, every plan is 31% off. The offer vanishes at midnight."),
      coupon(l, { eyebrow: "Treat code", code: "TREAT31", expires: "Until midnight", accent: "#FF9F0A" }),
      ...actions(l, "Claim my treat"),
      footer(l),
    ],
  }),
  make({
    key: "mothers_day", group: "holiday", category: "offer", animated: false, look: "paper",
    subject: "For the one who taught you to explore",
    preheader: "Send a travel plan as a gift for Mother's Day.",
    blocks: (l) => [
      header(l),
      headline(l, "For the one who taught you to explore", "Mother's Day", { size: 38, padding_top: 40 }),
      lead(l, "Choose a plan, add a personal note, and we'll deliver it on the day. She can start it whenever her next journey begins."),
      hairline(l),
      cards(l, [
        { title: "A weekend away", text: "Europe 5 GB · 15 days", price: "€9", button_label: "Gift it", button_url: "https://" },
        { title: "The big trip", text: "World 10 GB · 30 days", price: "€45", button_label: "Gift it", button_url: "https://" },
      ]),
      ...actions(l, "Send a gift", "How gifting works"),
      footer(l),
    ],
  }),

  /* Customer moments */
  make({
    key: "welcome", group: "customer", category: "offer", animated: false, look: "paper",
    subject: "Welcome, {{first_name|traveller}}",
    preheader: "Everything you need to get started, and 15% off your first plan.",
    blocks: (l) => [
      header(l),
      banner(l, { title: "Welcome aboard", subtitle: "We're glad you're here", height: 250 }),
      headline(l, "Your first trip, in three steps", "Getting started"),
      text(l, "**1. Choose a plan** for where you're going.\n\n**2. Scan the QR code** to install it. It takes a minute.\n\n**3. Land and connect.** Your data starts when you arrive."),
      coupon(l, { eyebrow: "A welcome gift", code: "WELCOME15", expires: "15% off your first plan", button_label: "Choose my first plan" }),
      footer(l),
    ],
  }),
  make({
    key: "birthday", group: "customer", category: "offer", animated: true, look: "material",
    subject: "🎂 Happy birthday, {{first_name|friend}}!",
    preheader: "We've added 3 GB of free data to your account.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", title: "Happy birthday!", subtitle: "A little gift from us", color1: "#FEF7E0", color2: "#FCE8B2", accent: "#F9AB00" }),
      headline(l, "3 GB, on us.", "", { padding_top: 28 }),
      lead(l, "Wherever you celebrate this year, we've added 3 GB of free data to your account. It's yours for 30 days."),
      ...actions(l, "Claim my gift", "See my account"),
      footer(l),
    ],
  }),
  make({
    key: "vip", group: "customer", category: "offer", animated: true, look: "night",
    subject: "Welcome to Members, {{first_name|traveller}}",
    preheader: "30% off every plan, priority support, early access.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "shine", badge: "Members", title: "You're in.", subtitle: "30% off every plan, every month.", color2: "#1C1C1E", accent: "#D4AF37", height: 290 }),
      headline(l, "Thank you for travelling with us.", "", { padding_top: 30, size: 34 }),
      receipt(l, "Your member benefits", "Every plan | 30% off\nSupport | Priority, 24/7\nNew destinations | Early access"),
      coupon(l, { eyebrow: "Member code", code: "MEMBER30", expires: "Renews every month", accent: "#D4AF37" }),
      ...actions(l, "Use my benefits"),
      footer(l),
    ],
  }),
  make({
    key: "winback", group: "customer", category: "offer", animated: false, look: "studio",
    subject: "We've missed you, {{first_name|traveller}}",
    preheader: "Come back to effortless travel, with 25% off.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "It's been a while", title: "We've missed you.", subtitle: "Come back to effortless travel, with 25% off your next plan.", button_label: "Welcome me back" }),
      sub(l, "What's new since your last trip", "", { padding_top: 34 }),
      cards(l, [
        { title: "40 new countries", text: "More places, one app." },
        { title: "Auto top-up", text: "Never run out mid-trip." },
        { title: "24/7 support", text: "In your language." },
      ]),
      coupon(l, { eyebrow: "Welcome back", code: "MISSYOU25", expires: "Valid for 14 days" }),
      footer(l),
    ],
  }),
  make({
    key: "refer", group: "customer", category: "offer", animated: false, look: "material",
    subject: "Give 5 GB, get 5 GB",
    preheader: "Share your link: you and your friends both get free data.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "Invite friends", title: "Give 5 GB.\nGet 5 GB.", subtitle: "Every friend who joins with your link gets 5 GB, and so do you.", button_label: "Share my link", background: "#E8F0FE" }),
      sub(l, "How it works", "", { padding_top: 32 }),
      cards(l, [
        { title: "1. Share", text: "Send your personal link." },
        { title: "2. They join", text: "Your friend buys any plan." },
        { title: "3. You both gain", text: "5 GB lands in both accounts." },
      ]),
      footer(l),
    ],
  }),
  make({
    key: "low_data", group: "customer", category: "announcement", animated: false, look: "ledger",
    subject: "You've used 90% of your data",
    preheader: "Top up in a moment and stay connected.",
    blocks: (l) => [
      header(l),
      headline(l, "Your data is running low", "Usage alert", { padding_top: 36 }),
      text(l, "Hi {{first_name|there}}, you've used **90%** of your plan. Top up now so your connection continues without a pause."),
      receipt(l, "Current plan", "Plan | Europe 10 GB\nUsed | 9.0 GB of 10 GB\nRenews | in 6 days", "Left | 1.0 GB"),
      cards(l, [
        { title: "1 GB", price: "€5", button_label: "Add", button_url: "https://" },
        { title: "3 GB", price: "€12", button_label: "Add", button_url: "https://" },
        { badge: "Best value", title: "10 GB", price: "€29", button_label: "Add", button_url: "https://" },
      ]),
      ...actions(l, "Top up now", "Turn on auto top-up"),
      footer(l),
    ],
  }),
  make({
    key: "anniversary", group: "customer", category: "offer", animated: false, look: "paper",
    subject: "One year of journeys, {{first_name|friend}}",
    preheader: "Thank you for a year together. Here's a gift.",
    blocks: (l) => [
      header(l),
      headline(l, "A year of journeys, together", "Happy anniversary", { size: 38, padding_top: 40 }),
      lead(l, "A year ago you took your first trip with us. Here's a look back, and a small thank-you."),
      receipt(l, "Your year", "Countries visited | 7\nData used | 48 GB\nTrips | 11", "", { box_background: "#F0EEE6" }),
      coupon(l, { eyebrow: "Anniversary gift", code: "ONEYEAR20", expires: "20% off, valid for 30 days", button_label: "Plan my next trip" }),
      footer(l),
    ],
  }),
  make({
    key: "feedback", group: "customer", category: "other", animated: false, look: "studio",
    subject: "How was your trip, {{first_name|traveller}}?",
    preheader: "Two minutes of your time, and 10% off as a thank-you.",
    blocks: (l) => [
      header(l),
      headline(l, "How was your trip?", "", { padding_top: 44 }),
      lead(l, "We hope your connection was as smooth as the journey. Tell us about it. It takes two minutes, and every answer helps."),
      ...actions(l, "Share my thoughts", "Not now"),
      hairline(l),
      text(l, "As a thank-you, you'll get **10% off** your next plan.", { color: l.muted, size: 14 }),
      footer(l),
    ],
  }),

  /* Basics */
  make({
    key: "blank", group: "basic", category: "newsletter", animated: false, look: "studio",
    subject: "", preheader: "",
    blocks: (l) => [header(l), text(l, "Hi {{first_name|there}},\n\nWrite your message here.", { align: "left" }), footer(l)],
  }),
  make({
    key: "launch", group: "basic", category: "launch", animated: true, look: "night",
    subject: "Introducing the World plan",
    preheader: "120 countries. One eSIM. No roaming fees.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", badge: "New", title: "One eSIM.\nEvery country.", color2: "#0B2A4A", accent: "#64D2FF", height: 320 }),
      headline(l, "The World plan.", "", { padding_top: 30 }),
      lead(l, "Data in 120 countries from the moment you land. No SIM swaps. No roaming bills."),
      ...actions(l, "Buy", "Learn more"),
      cards(l, [
        { title: "120 countries", text: "One plan for every stop." },
        { title: "Instant setup", text: "Install by QR in a minute." },
        { title: "One price", text: "No surprise bills." },
      ]),
      footer(l),
    ],
  }),
  make({
    key: "newsletter", group: "basic", category: "newsletter", animated: false, look: "paper",
    subject: "The Journal: where to go this month",
    preheader: "Destinations, travel notes and a few good ideas.",
    blocks: (l) => [
      header(l),
      headline(l, "The Journal", "Issue 12 · December", { size: 44, padding_top: 40 }),
      lead(l, "A few places worth the journey, notes from our travellers, and the small things that make a trip easier."),
      hairline(l),
      sub(l, "Three places for this month"),
      cards(l, [
        { title: "Lisbon", text: "Light, tiles and long lunches." },
        { title: "Seoul", text: "Night markets and quiet temples." },
        { title: "Mexico City", text: "Colour, food and history." },
      ]),
      sub(l, "From our travellers"),
      text(l, "*\"I landed in Tokyo, turned on my phone and was on the train map before passport control.\"*\n\nMaria, Madrid"),
      ...actions(l, "Read the full issue"),
      footer(l),
    ],
  }),
  make({
    key: "announcement", group: "basic", category: "announcement", animated: false, look: "ledger",
    subject: "An update to your service",
    preheader: "What's changing, and what it means for you.",
    blocks: (l) => [
      header(l),
      headline(l, "An update to your service", "Notice", { padding_top: 36 }),
      text(l, "Hi {{first_name|there}},\n\nWe're writing to let you know about a change to your service. Here's a summary."),
      receipt(l, "Summary", "What changes | Describe the change\nWhen | The date it takes effect\nWhat to do | Nothing, or the step to take"),
      ...actions(l, "Read more", "Contact support"),
      footer(l),
    ],
  }),
  make({
    key: "banner", group: "basic", category: "banner", animated: false, look: "studio",
    subject: "Something new is here",
    preheader: "One message, simply told.",
    blocks: (l) => [
      header(l),
      banner(l, { badge: "New", title: "Something new\nis here.", subtitle: "Be the first to see it.", height: 340 }),
      ...actions(l, "Discover", "Learn more", { padding_top: 26 }),
      footer(l),
    ],
  }),
];

export const STARTER_GROUPS: StarterGroup[] = ["tele_premium", "tele", "tele_eoy", "sale", "holiday", "customer", "basic"];

/** Every ready-made design, grouped: Tele.com brand, sales, holidays, customer moments, then the basics. */
export const ALL_STARTERS: Starter[] = [...TELE_STARTERS, ...READY_MADE];
