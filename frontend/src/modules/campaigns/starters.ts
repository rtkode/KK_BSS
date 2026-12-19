/**
 * Ready-made email templates for marketing campaigns: sales, holidays, customer moments and
 * basics. Each is an ordinary design (the same blocks the designer edits), so a copy can be
 * changed freely.
 *
 * They share a small set of premium "looks": a display serif or modern sans from My appearance
 * for headings, a clean sans for text, a jewel or ivory palette with a gold accent, fine
 * outlines, square buttons in spaced capitals and generous spacing.
 *
 * Templates marked `animated` move: a "motion" block is an animated picture made by the server
 * (plays in every mail app, Gmail and Outlook included), and `animate` on a hero, button or coupon
 * adds CSS movement that Apple Mail and iOS play (others show it standing still).
 */
import { block, type CATEGORIES } from "./campaigns";
import { DEFAULT_SETTINGS, type Block, type Design, type DesignSettings, type Props } from "./render";

export type StarterGroup = "sale" | "holiday" | "customer" | "basic";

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

/* ── Looks ── */

type Look = {
  s: Partial<DesignSettings>;
  gold: string; // accent: rules, eyebrows, coupon line
  band: [string, string]; // banner / hero background
  ink: string; // words on the band
  card: string; // card and coupon background
  line: string; // fine outlines
  foot: string; // footer words
};

const base = (s: Partial<DesignSettings>): Partial<DesignSettings> => ({
  radius: 0, padding: 40, font_size: 15, line_height: 1.75, heading_weight: 600, heading_spacing: 0, button_caps: true, content_width: 600, ...s,
});

const LOOKS = {
  noir: {
    s: base({ background: "#0B0B0C", content_background: "#121212", font: "montserrat", heading_font: "playfair-display", heading_color: "#F5E6C8", text_color: "#BDB6A8", link_color: "#C9A45C", button_color: "#C9A45C", button_text_color: "#0B0B0C" }),
    gold: "#C9A45C", band: ["#0A0A0A", "#1C1917"], ink: "#F5E6C8", card: "#181715", line: "#3A3226", foot: "#7D766B",
  },
  ivory: {
    s: base({ background: "#EFE8DC", content_background: "#FFFDF8", font: "manrope", heading_font: "cormorant-garamond", heading_color: "#1F1A14", text_color: "#5B5247", link_color: "#A07A3F", button_color: "#1F1A14", button_text_color: "#F7F1E6", heading_weight: 600 }),
    gold: "#A07A3F", band: ["#2B241C", "#4A3B2A"], ink: "#F7EBD8", card: "#F7F1E6", line: "#E3D6C1", foot: "#9A8F80",
  },
  emerald: {
    s: base({ background: "#0E2A23", content_background: "#FBF8F1", font: "dm-sans", heading_font: "fraunces", heading_color: "#0E2A23", text_color: "#4A524E", link_color: "#9C7A3C", button_color: "#0E2A23", button_text_color: "#F3EAD7" }),
    gold: "#B8955A", band: ["#0B231D", "#174A3D"], ink: "#F3EAD7", card: "#F3EEE2", line: "#E0D6C0", foot: "#8A938E",
  },
  sapphire: {
    s: base({ background: "#E9EDF3", content_background: "#FFFFFF", font: "inter", heading_font: "dm-serif-display", heading_color: "#0B1A33", text_color: "#4B5563", link_color: "#A8874A", button_color: "#0B1A33", button_text_color: "#F1E6CF", heading_weight: 400 }),
    gold: "#C8A96A", band: ["#081428", "#1D3461"], ink: "#FFFFFF", card: "#F5F2EA", line: "#E6DDC8", foot: "#8D96A5",
  },
  bordeaux: {
    s: base({ background: "#F3E9E6", content_background: "#FFFBFA", font: "raleway", heading_font: "playfair-display", heading_color: "#4A0E1C", text_color: "#5E4B4E", link_color: "#B76E79", button_color: "#4A0E1C", button_text_color: "#FBEDEA", heading_weight: 500 }),
    gold: "#B76E79", band: ["#2E0712", "#6B1428"], ink: "#FBE9E4", card: "#FAF0ED", line: "#EBD3CE", foot: "#A08A8D",
  },
  blush: {
    s: base({ background: "#F8ECEE", content_background: "#FFFFFF", font: "nunito", heading_font: "playfair-display", heading_color: "#3D1B26", text_color: "#6B5359", link_color: "#C0697F", button_color: "#3D1B26", button_text_color: "#FFF1F4", heading_weight: 500 }),
    gold: "#C99A6B", band: ["#5B1A2E", "#B24A66"], ink: "#FFF4F6", card: "#FCF3F5", line: "#F0D9DF", foot: "#A8939A",
  },
  midnight: {
    s: base({ background: "#07070D", content_background: "#0F0F1A", font: "inter", heading_font: "sora", heading_color: "#FFFFFF", text_color: "#A6A6BA", link_color: "#A78BFA", button_color: "#FFFFFF", button_text_color: "#0A0A14", heading_weight: 700, heading_spacing: -0.5 }),
    gold: "#A78BFA", band: ["#0B0B14", "#1E1B4B"], ink: "#FFFFFF", card: "#151524", line: "#2A2742", foot: "#6E6E86",
  },
  sand: {
    s: base({ background: "#ECE6DD", content_background: "#FFFFFF", font: "work-sans", heading_font: "eb-garamond", heading_color: "#2B2622", text_color: "#5C554E", link_color: "#8C6E4E", button_color: "#2B2622", button_text_color: "#F4EFE8", heading_weight: 500 }),
    gold: "#8C6E4E", band: ["#3A322B", "#6B5B4B"], ink: "#F6EFE6", card: "#F7F3EE", line: "#E5DCD1", foot: "#9C948B",
  },
  lacquer: {
    s: base({ background: "#1A0505", content_background: "#FFFAF3", font: "lato", heading_font: "cormorant-garamond", heading_color: "#5C0A0A", text_color: "#5A4A44", link_color: "#B0883E", button_color: "#8E1414", button_text_color: "#FCEFD9", heading_weight: 700 }),
    gold: "#D4AF37", band: ["#4A0606", "#9B1C1C"], ink: "#FCEBC6", card: "#FBF1E2", line: "#EAD9BC", foot: "#9C8A80",
  },
  frost: {
    s: base({ background: "#0F2A1E", content_background: "#FBF7EF", font: "lato", heading_font: "playfair-display", heading_color: "#123524", text_color: "#4E5A53", link_color: "#9C7A2E", button_color: "#7A1F2B", button_text_color: "#FBF1E1", heading_weight: 600 }),
    gold: "#C9A24B", band: ["#0B2418", "#1F4A35"], ink: "#FBF3E2", card: "#F4EEE1", line: "#E4D8BF", foot: "#8C978F",
  },
  riviera: {
    s: base({ background: "#E6EEF0", content_background: "#FFFFFF", font: "montserrat", heading_font: "playfair-display", heading_color: "#0E3445", text_color: "#4E626B", link_color: "#B5824A", button_color: "#0E3445", button_text_color: "#FFF6EA", heading_weight: 600 }),
    gold: "#D6A866", band: ["#0B3A52", "#1E7A93"], ink: "#FFFFFF", card: "#F4F8F9", line: "#DCE7EA", foot: "#8A9AA1",
  },
  sage: {
    s: base({ background: "#E9EDE4", content_background: "#FCFCF7", font: "outfit", heading_font: "fraunces", heading_color: "#2F3D2C", text_color: "#59624F", link_color: "#7C8A4E", button_color: "#2F3D2C", button_text_color: "#F4F1E6", heading_weight: 500 }),
    gold: "#A98F4E", band: ["#26341F", "#55704A"], ink: "#FAF6E8", card: "#F2F4EC", line: "#DFE4D4", foot: "#959C8C",
  },
  saffron: {
    s: base({ background: "#1C0B03", content_background: "#FFF9F0", font: "poppins", heading_font: "cormorant-garamond", heading_color: "#5A1E02", text_color: "#5E4C3F", link_color: "#B7791F", button_color: "#7C2D12", button_text_color: "#FFF3DC", heading_weight: 700 }),
    gold: "#E0A73A", band: ["#2A0D02", "#6B2408"], ink: "#FFEFD0", card: "#FDF2E1", line: "#EFDCBE", foot: "#A18F80",
  },
  pumpkin: {
    s: base({ background: "#0C0A09", content_background: "#141110", font: "outfit", heading_font: "fraunces", heading_color: "#F6E7D2", text_color: "#B7AA9A", link_color: "#E8833A", button_color: "#E8833A", button_text_color: "#120D0A", heading_weight: 600 }),
    gold: "#E8833A", band: ["#0C0A09", "#2B1A10"], ink: "#F6E7D2", card: "#1B1714", line: "#3A2C22", foot: "#7D7268",
  },
} satisfies Record<string, Look>;

type LookKey = keyof typeof LOOKS;

/* ── Building blocks in the premium style ── */

const S = (l: Look, s: Partial<DesignSettings> = {}): DesignSettings => ({ ...DEFAULT_SETTINGS, ...l.s, ...s });

const header = (l: Look, p: Props = {}) => block("header", { color: l.s.heading_color, padding_top: 30, padding_bottom: 18, ...p });

const heading = (l: Look, text: string, eyebrow = "", p: Props = {}) =>
  block("heading", { text, eyebrow, eyebrow_color: l.gold, align: "center", level: 1, size: 32, padding_top: 30, padding_bottom: 8, ...p });

const sub = (l: Look, text: string, eyebrow = "", p: Props = {}) => heading(l, text, eyebrow, { level: 2, size: 24, padding_top: 24, ...p });

const text = (t: string, p: Props = {}) => block("text", { text: t, align: "center", padding_top: 6, padding_bottom: 10, ...p });

const rule = (l: Look, p: Props = {}) => block("divider", { color: l.gold, thickness: 1, width: 14, style: "solid", padding_top: 14, padding_bottom: 14, ...p });

const cta = (l: Look, label: string, p: Props = {}) =>
  block("button", { label, url: "https://", radius: 0, size: "lg", align: "center", color: l.s.button_color, text_color: l.s.button_text_color, padding_top: 14, padding_bottom: 28, ...p });

const cards = (l: Look, items: Props[], p: Props = {}) =>
  block("columns", { card_background: l.card, card_border: l.line, radius: 0, button_radius: 0, items, padding_top: 14, padding_bottom: 18, ...p });

const coupon = (l: Look, p: Props) =>
  block("offer", { background: l.card, border: l.line, accent: l.gold, code_style: "line", radius: 0, button_radius: 0, text: "", expires: "", button_label: "", button_url: "https://", ...p });

const footer = (l: Look, p: Props = {}) =>
  block("footer", { color: l.foot, text: "{{account_name}} · Your address here\nYou receive this because you are a customer. Questions? Just reply.", padding_top: 26, padding_bottom: 30, ...p });


/** An animated banner in the look's colours, with only the words given. */
const banner = (l: Look, p: Props) =>
  block("motion", {
    effect: "gold", text_animation: "rise", font: "luxe", badge: "", subtitle: "", until: "", link: "https://",
    color1: l.band[0], color2: l.band[1], text_color: l.ink, accent: l.gold, height: 280, ...p,
  });

/** A standing hero in the look's colours. */
const hero = (l: Look, p: Props) =>
  block("hero", {
    background: l.band[0], gradient: l.band[1], text_color: l.ink, button_color: l.gold, button_text_color: "#111111",
    button_radius: 0, button_url: "https://", min_height: 340, title_size: 40, align: "center", ...p,
  });

type Def = Omit<Starter, "design"> & { look: LookKey; blocks: (l: Look) => Block[]; settings?: Partial<DesignSettings> };

const make = (d: Def): Starter => {
  const { look, blocks, settings, ...rest } = d;
  const l = LOOKS[look];
  return { ...rest, design: () => ({ settings: S(l, settings), blocks: blocks(l) }) };
};

const PLANS = (cta1 = "Choose"): Props[] => [
  { badge: "-50%", title: "Europe 20 GB", text: "30 days across 40 countries.", price: "€14", old_price: "€28", button_label: cta1, button_url: "https://" },
  { badge: "-40%", title: "World 10 GB", text: "30 days in 120 countries.", price: "€27", old_price: "€45", button_label: cta1, button_url: "https://" },
  { badge: "-30%", title: "USA Unlimited", text: "15 days of unlimited data.", price: "€21", old_price: "€30", button_label: cta1, button_url: "https://" },
];

/* ── The templates ── */

export const READY_MADE: Starter[] = [
  /* Sales */
  make({
    key: "black_friday", group: "sale", category: "offer", animated: true, look: "noir",
    subject: "Black Friday, {{first_name|for you}}: up to 50% off every plan",
    preheader: "The private sale of the year. This weekend only.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "gold", font: "luxe", badge: "The private sale", title: "Black Friday", subtitle: "Up to 50% off every plan", height: 300 }),
      heading(l, "Once a year, everything is reduced", "This weekend only"),
      rule(l),
      text("Dear {{first_name|traveller}},\n\nFor three days, every plan in every country is offered at its lowest price of the year. Stock up for the journeys ahead before Monday at midnight."),
      cards(l, PLANS()),
      coupon(l, { eyebrow: "Your private code", title: "An extra 10% off", code: "BF-GOLD", text: "", expires: "Valid until Monday, 23:59", button_label: "Shop the sale" }),
      cta(l, "See every offer", { animate: "pulse" }),
      footer(l),
    ],
  }),
  make({
    key: "cyber_monday", group: "sale", category: "offer", animated: true, look: "midnight",
    subject: "Cyber Monday: 40% off, for 24 hours only",
    preheader: "One day. Every plan. 40% off, applied at checkout.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "bokeh", font: "modern", text_animation: "pop", badge: "Online only", title: "CYBER MONDAY", subtitle: "40% off. Twenty-four hours.", height: 280 }),
      heading(l, "Made for people who live online", "Midnight to midnight"),
      text("Every plan is **40% off** today. No code needed: the price drops in your basket."),
      banner(l, { effect: "none", text_animation: "none", font: "modern", title: "The offer ends in", color1: l.s.content_background, color2: l.s.content_background, height: 200, until: inDays(1), link: "" }),
      cta(l, "Unlock 40% off", { animate: "pulse" }),
      footer(l),
    ],
  }),
  make({
    key: "last_chance", group: "sale", category: "offer", animated: true, look: "bordeaux",
    subject: "Last chance, {{first_name|friend}}: your 30% ends tonight",
    preheader: "The clock is running on your private offer.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "frame", font: "luxe", text_animation: "none", title: "Your offer ends in", height: 250, until: inDays(2) }),
      heading(l, "A final reminder, kindly sent", "Last chance"),
      rule(l),
      text("Your 30% saving on every plan is still waiting. When the clock reaches zero, prices return to normal."),
      coupon(l, { eyebrow: "Your private code", title: "30% off", code: "LASTCALL30", expires: "Valid until the countdown ends", button_label: "Use it now", animate: "glow" }),
      footer(l),
    ],
  }),
  make({
    key: "flash_sale", group: "sale", category: "offer", animated: true, look: "ivory",
    subject: "A flash sale, for 48 hours: 25% off",
    preheader: "Quietly announced. Gone by Sunday night.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "shine", font: "italic", text_animation: "rise", badge: "48 hours", title: "The Flash Sale", subtitle: "Twenty-five percent off every plan", height: 280 }),
      heading(l, "Two days. Every destination.", "Now on"),
      rule(l),
      text("From today until Sunday at midnight, every plan is a quarter less. Your code is below."),
      coupon(l, { eyebrow: "Your code", title: "25% off", code: "FLASH25", expires: "Ends Sunday, 23:59", button_label: "Use my code" }),
      sub(l, "Most chosen this week", "Popular"),
      cards(l, PLANS("Select").slice(0, 2)),
      footer(l),
    ],
  }),
  make({
    key: "private_sale", group: "sale", category: "offer", animated: true, look: "sapphire",
    subject: "{{first_name|You}}, you're invited to our private sale",
    preheader: "Members only, for three days. 35% off by invitation.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "frame", font: "elegant", text_animation: "fade", badge: "By invitation", title: "The Private Sale", subtitle: "Thirty-five percent off for members", height: 290 }),
      heading(l, "Reserved for our best travellers", "Members only"),
      rule(l),
      text("Before anyone else, and for three days only, every plan is **35% off** for you. The doors close on Sunday."),
      cards(l, PLANS("Reserve")),
      cta(l, "Enter the private sale"),
      footer(l),
    ],
  }),
  make({
    key: "singles_day", group: "sale", category: "offer", animated: true, look: "lacquer",
    subject: "11.11: eleven hours of our best prices",
    preheader: "The world's biggest shopping day starts now.",
    blocks: (l) => [
      header(l, { color: l.s.heading_color }),
      banner(l, { effect: "gold", font: "modern", text_animation: "pop", badge: "One day only", title: "11.11", subtitle: "Eleven hours. Prices you won't see again.", height: 300 }),
      heading(l, "Every hour, a new price", "Mega sale"),
      text("From 11:00 to 22:00 today, our best plans are **up to 60% off**. Prices change every hour, so come back often."),
      cards(l, [
        { badge: "11:00", title: "Asia 10 GB", price: "€11", old_price: "€25", button_label: "Buy", button_url: "https://" },
        { badge: "15:00", title: "Europe 20 GB", price: "€15", old_price: "€29", button_label: "Buy", button_url: "https://" },
        { badge: "19:00", title: "World 5 GB", price: "€11", old_price: "€22", button_label: "Buy", button_url: "https://" },
      ]),
      cta(l, "Shop 11.11", { animate: "wiggle" }),
      footer(l),
    ],
  }),
  make({
    key: "weekend_deal", group: "sale", category: "offer", animated: false, look: "emerald",
    subject: "This weekend: two plans for the price of one",
    preheader: "Bring someone along. Their data is on us.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "The weekend offer", title: "Buy one,\ngive one", subtitle: "Two eSIMs for two travellers, at one price. Friday to Sunday.", button_label: "Claim the offer", animate: "rise" }),
      heading(l, "Travel is better together", "How it works"),
      rule(l),
      cards(l, [
        { title: "Choose", text: "Any plan, in any country." },
        { title: "Add a second", text: "It's free in your basket." },
        { title: "Share", text: "Send the QR code to your companion." },
      ]),
      cta(l, "Start now"),
      footer(l),
    ],
  }),
  make({
    key: "end_of_season", group: "sale", category: "offer", animated: false, look: "sand",
    subject: "End of season: the last plans at their lowest",
    preheader: "Up to 45% off while the season closes.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "End of season", title: "The Final Edit", subtitle: "Up to 45% off the season's favourite plans.", button_label: "Discover the edit", animate: "rise" }),
      heading(l, "Quietly reduced, for a little while", "Up to 45% off"),
      rule(l),
      text("As the season turns, we're making room for what comes next. These plans are at their lowest price until the end of the month."),
      cards(l, PLANS("Select")),
      footer(l),
    ],
  }),
  make({
    key: "bundle_offer", group: "sale", category: "offer", animated: true, look: "noir",
    subject: "The travel bundle: three regions, one price",
    preheader: "Europe, Asia and the Americas, together for less.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "shine", font: "luxe", text_animation: "rise", badge: "New bundle", title: "Three regions.\nOne price.", height: 300 }),
      heading(l, "The Grand Tour bundle", "Save 40%"),
      rule(l),
      text("Europe, Asia and the Americas in one purchase, each activated the moment you arrive. Ideal for long journeys and frequent flyers."),
      coupon(l, { eyebrow: "Bundle price", title: "€59 instead of €99", code: "GRANDTOUR", expires: "While the offer lasts", button_label: "Get the bundle" }),
      footer(l),
    ],
  }),

  /* Holidays */
  make({
    key: "christmas", group: "holiday", category: "offer", animated: true, look: "frost",
    subject: "A gift for the season, {{first_name|dear friend}}",
    preheader: "20% off for your holiday travels, with our warmest wishes.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "snow", font: "italic", text_animation: "fade", badge: "Season's greetings", title: "Merry Christmas", subtitle: "With our warmest wishes", height: 300 }),
      heading(l, "Home for the holidays, connected", "A gift for you"),
      rule(l),
      text("Wherever the season takes you, stay close to the people who matter. Enjoy **20% off** every plan until the 26th."),
      coupon(l, { eyebrow: "Your gift code", title: "20% off", code: "NOEL20", expires: "Valid until 26 December", button_label: "Unwrap my gift", animate: "glow" }),
      footer(l),
    ],
  }),
  make({
    key: "new_year", group: "holiday", category: "offer", animated: true, look: "sapphire",
    subject: "A new year awaits: begin it connected",
    preheader: "Fresh plans and 25% off to welcome the new year.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "bokeh", font: "italic", text_animation: "fade", title: "A New Year\nawaits", subtitle: "Begin it beautifully connected", color1: "#0B1026", color2: "#2A1B4A", accent: "#E8C27A", height: 300 }),
      heading(l, "New journeys, new horizons", "Happy New Year"),
      rule(l),
      text("Thank you for travelling with us this year. To welcome the next, every plan is **25% off** until the 7th of January."),
      coupon(l, { eyebrow: "Your code", title: "25% off", code: "NEWYEAR25", expires: "Valid until 7 January", button_label: "Plan my first trip" }),
      footer(l),
    ],
  }),
  make({
    key: "valentines", group: "holiday", category: "offer", animated: true, look: "blush",
    subject: "For two: one price, from our hearts",
    preheader: "Two eSIMs for the price of one this Valentine's.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "hearts", font: "italic", text_animation: "rise", title: "Love to travel", subtitle: "Two eSIMs, one price", height: 280 }),
      heading(l, "Made for journeys à deux", "Valentine's Day"),
      rule(l),
      text("Planning a getaway together? Until the 15th, the second plan is on us. Because the best views are shared."),
      coupon(l, { eyebrow: "Code for two", title: "2 for 1", code: "AMOUR", expires: "Valid until 15 February", button_label: "Plan our trip" }),
      footer(l),
    ],
  }),
  make({
    key: "spring", group: "holiday", category: "offer", animated: true, look: "sage",
    subject: "Spring has arrived: 20% off fresh adventures",
    preheader: "Longer days, lighter bags, lower prices.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", font: "elegant", text_animation: "rise", badge: "New season", title: "Spring Awakening", subtitle: "Twenty percent off the season's journeys", height: 280 }),
      heading(l, "Where will spring take you?", "The spring edit"),
      rule(l),
      cards(l, [
        { title: "Kyoto", text: "Cherry blossoms. Japan 10 GB.", price: "€16", old_price: "€20", button_label: "Choose", button_url: "https://" },
        { title: "Amsterdam", text: "Tulip season. Europe 10 GB.", price: "€12", old_price: "€15", button_label: "Choose", button_url: "https://" },
        { title: "Marrakech", text: "Warm evenings. Morocco 5 GB.", price: "€9", old_price: "€11", button_label: "Choose", button_url: "https://" },
      ]),
      cta(l, "Explore spring plans"),
      footer(l),
    ],
  }),
  make({
    key: "summer", group: "holiday", category: "offer", animated: true, look: "riviera",
    subject: "The summer edit: 30% off coastal escapes",
    preheader: "Sun, sea and seamless data along every coast.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "shine", font: "luxe", text_animation: "rise", badge: "The summer edit", title: "Summer on the Coast", subtitle: "Thirty percent off seaside plans", height: 290 }),
      heading(l, "From the Riviera to the Aegean", "Coastal escapes"),
      rule(l),
      cards(l, [
        { title: "Côte d'Azur", text: "France 10 GB, 30 days.", price: "€11", old_price: "€16", button_label: "Choose", button_url: "https://" },
        { title: "Amalfi", text: "Italy 10 GB, 30 days.", price: "€11", old_price: "€16", button_label: "Choose", button_url: "https://" },
        { title: "Santorini", text: "Greece 10 GB, 30 days.", price: "€12", old_price: "€17", button_label: "Choose", button_url: "https://" },
      ]),
      cta(l, "See all summer plans"),
      footer(l),
    ],
  }),
  make({
    key: "diwali", group: "holiday", category: "offer", animated: true, look: "saffron",
    subject: "Happy Diwali: light up your journeys with 21% off",
    preheader: "Wishing you light, joy and good travels.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "gold", font: "elegant", text_animation: "fade", badge: "Festival of lights", title: "Happy Diwali", subtitle: "May your journeys be bright", height: 300 }),
      heading(l, "Light, joy and the people you love", "Season of light"),
      rule(l),
      text("Celebrate with family near and far. Enjoy **21% off** every plan throughout the festival."),
      coupon(l, { eyebrow: "Festival code", title: "21% off", code: "DIWALI21", expires: "Valid for five days", button_label: "Celebrate now", animate: "glow" }),
      footer(l),
    ],
  }),
  make({
    key: "eid", group: "holiday", category: "offer", animated: true, look: "emerald",
    subject: "Eid Mubarak, {{first_name|dear friend}}",
    preheader: "Blessings to you and yours, with a gift for your travels.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "sparkle", font: "elegant", text_animation: "fade", title: "Eid Mubarak", subtitle: "Peace, joy and safe travels", height: 290 }),
      heading(l, "Closer to the ones you love", "With our blessings"),
      rule(l),
      text("May this Eid bring you peace and happiness. As a gift, enjoy **20% off** every plan for your visits home."),
      coupon(l, { eyebrow: "Your gift", title: "20% off", code: "EID20", expires: "Valid for one week", button_label: "Plan my visit" }),
      footer(l),
    ],
  }),
  make({
    key: "lunar_new_year", group: "holiday", category: "offer", animated: true, look: "lacquer",
    subject: "Happy Lunar New Year: prosperity and 18% off",
    preheader: "Welcoming the new year with good fortune for your travels.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "gold", font: "luxe", text_animation: "rise", badge: "Good fortune", title: "Lunar New Year", subtitle: "Prosperity for the year ahead", height: 300 }),
      heading(l, "A lucky start to the new year", "Happy New Year"),
      rule(l),
      text("Celebrate reunions and new beginnings. Enjoy **18% off** every Asia plan, a lucky number for a lucky year."),
      coupon(l, { eyebrow: "Lucky code", title: "18% off", code: "FORTUNE18", expires: "Valid for fifteen days", button_label: "Shop Asia plans" }),
      footer(l),
    ],
  }),
  make({
    key: "halloween", group: "holiday", category: "offer", animated: true, look: "pumpkin",
    subject: "A treat, not a trick: 31% off tonight",
    preheader: "Our Halloween offer disappears at midnight.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "bokeh", font: "modern", text_animation: "pop", badge: "Tonight only", title: "HALLOWEEN", subtitle: "A treat for you: 31% off", height: 280 }),
      heading(l, "All treats, no tricks", "October 31st"),
      text("For one night, every plan is **31% off**. The offer vanishes at midnight."),
      coupon(l, { eyebrow: "Treat code", title: "31% off", code: "TREAT31", expires: "Until midnight", button_label: "Claim my treat", animate: "wiggle" }),
      footer(l),
    ],
  }),
  make({
    key: "mothers_day", group: "holiday", category: "offer", animated: false, look: "blush",
    subject: "For the one who taught you to explore",
    preheader: "Gift a plan for Mother's Day, beautifully delivered.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "Mother's Day", title: "For the one who\ntaught you to explore", subtitle: "Send a travel plan as a gift, with a personal note.", button_label: "Send a gift", animate: "rise" }),
      heading(l, "A gift that travels with her", "Thoughtful gifts"),
      rule(l),
      text("Choose a plan, add a message, and we'll deliver it on the day. She'll activate it whenever her next journey begins."),
      cta(l, "Choose a gift plan"),
      footer(l),
    ],
  }),

  /* Customer moments */
  make({
    key: "welcome", group: "customer", category: "offer", animated: true, look: "ivory",
    subject: "Welcome, {{first_name|traveller}}. A gift to begin.",
    preheader: "15% off your first plan, and everything you need to know.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "frame", font: "elegant", text_animation: "fade", title: "Welcome", subtitle: "We're delighted you're here", height: 260 }),
      heading(l, "Your journey begins here", "Getting started"),
      rule(l),
      cards(l, [
        { title: "I. Choose", text: "Pick a plan for where you're going." },
        { title: "II. Scan", text: "Install with one QR code." },
        { title: "III. Arrive", text: "You're online the moment you land." },
      ]),
      coupon(l, { eyebrow: "A welcome gift", title: "15% off", code: "WELCOME15", expires: "On your first plan", button_label: "Choose my first plan" }),
      footer(l),
    ],
  }),
  make({
    key: "birthday", group: "customer", category: "offer", animated: true, look: "blush",
    subject: "Happy birthday, {{first_name|friend}}: a gift from us",
    preheader: "3 GB of free data to celebrate your day.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "confetti", font: "italic", text_animation: "pop", title: "Happy Birthday", subtitle: "A little gift, with love", height: 280 }),
      heading(l, "3 GB, on us", "To celebrate you"),
      rule(l),
      text("Wherever you celebrate this year, we've added **3 GB of free data** to your account. It's yours for the next 30 days."),
      cta(l, "Claim my gift", { animate: "pulse" }),
      footer(l),
    ],
  }),
  make({
    key: "vip", group: "customer", category: "offer", animated: true, look: "noir",
    subject: "{{first_name|You}}, welcome to the Members' Edit",
    preheader: "30% off every plan, reserved for our members.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "shine", font: "luxe", text_animation: "rise", badge: "VIP", title: "The Members' Edit", subtitle: "Thirty percent off, by invitation", height: 280 }),
      heading(l, "Thank you for travelling with us", "Members only"),
      rule(l),
      text("As one of our most loyal travellers, you now enjoy **30% off** every plan, priority support and early access to new destinations."),
      coupon(l, { eyebrow: "Your member code", title: "30% off", code: "MEMBER30", expires: "Renews every month", button_label: "Use my privilege" }),
      footer(l),
    ],
  }),
  make({
    key: "winback", group: "customer", category: "offer", animated: false, look: "sand",
    subject: "We've missed you, {{first_name|traveller}}",
    preheader: "Here's 25% off to welcome you back.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "It's been a while", title: "We've missed you", subtitle: "Come back to effortless travel, with 25% off your next plan.", button_label: "Welcome me back", animate: "rise" }),
      heading(l, "A few things have changed", "What's new"),
      rule(l),
      text("40 new destinations\nPlans that renew themselves\nSupport in your language, day and night"),
      coupon(l, { eyebrow: "Welcome back", title: "25% off", code: "MISSYOU25", expires: "Valid for 14 days", button_label: "Choose a plan" }),
      footer(l),
    ],
  }),
  make({
    key: "refer", group: "customer", category: "offer", animated: false, look: "emerald",
    subject: "Give 5 GB, get 5 GB",
    preheader: "Share your link: you and your friends both receive free data.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "Invite friends", title: "Give 5 GB.\nGet 5 GB.", subtitle: "Every friend who joins with your link receives 5 GB, and so do you.", button_label: "Share my link", animate: "rise" }),
      heading(l, "Good travel is meant to be shared", "How it works"),
      rule(l),
      cards(l, [
        { title: "Share", text: "Send your personal link." },
        { title: "They join", text: "Your friend buys any plan." },
        { title: "You both gain", text: "5 GB lands in both accounts." },
      ]),
      footer(l),
    ],
  }),
  make({
    key: "low_data", group: "customer", category: "announcement", animated: false, look: "sapphire",
    subject: "{{first_name|Traveller}}, your data is running low",
    preheader: "Top up in a moment and stay connected.",
    blocks: (l) => [
      header(l),
      heading(l, "Your data is almost gone", "A gentle reminder", { size: 34, padding_top: 36 }),
      rule(l),
      text("You've used **90%** of your plan. Top up now so your connection continues without interruption."),
      cards(l, [
        { title: "1 GB", price: "€5", button_label: "Add", button_url: "https://" },
        { title: "3 GB", price: "€12", button_label: "Add", button_url: "https://" },
        { badge: "Best value", title: "10 GB", price: "€29", button_label: "Add", button_url: "https://" },
      ]),
      cta(l, "Top up now"),
      footer(l),
    ],
  }),
  make({
    key: "anniversary", group: "customer", category: "offer", animated: true, look: "bordeaux",
    subject: "One year together, {{first_name|friend}}",
    preheader: "Thank you for a year of journeys. Here's a gift.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "bokeh", font: "italic", text_animation: "fade", badge: "One year", title: "Happy Anniversary", subtitle: "Thank you for a year of journeys", height: 280 }),
      heading(l, "A year of journeys, together", "With gratitude"),
      rule(l),
      text("A year ago you took your first trip with us. To celebrate, here is **20% off** your next plan."),
      coupon(l, { eyebrow: "Anniversary gift", title: "20% off", code: "ONEYEAR20", expires: "Valid for 30 days", button_label: "Plan my next trip" }),
      footer(l),
    ],
  }),
  make({
    key: "feedback", group: "customer", category: "other", animated: false, look: "ivory",
    subject: "How was your trip, {{first_name|traveller}}?",
    preheader: "Two minutes of your time, and 10% off as our thanks.",
    blocks: (l) => [
      header(l),
      heading(l, "How was your journey?", "Your opinion matters", { size: 36, padding_top: 40 }),
      rule(l),
      text("We hope your connection was as smooth as the trip itself. Would you tell us about it? It takes two minutes, and every answer helps us improve."),
      cta(l, "Share my thoughts"),
      coupon(l, { eyebrow: "As our thanks", title: "10% off", code: "THANKYOU10", expires: "Sent after your answer", button_label: "" }),
      footer(l),
    ],
  }),

  /* Basics */
  make({
    key: "blank", group: "basic", category: "newsletter", animated: false, look: "ivory",
    subject: "", preheader: "",
    blocks: (l) => [header(l), text("Dear {{first_name|traveller}},\n\nWrite your message here.", { align: "left" }), footer(l)],
  }),
  make({
    key: "launch", group: "basic", category: "launch", animated: false, look: "midnight",
    subject: "Introducing the World plan",
    preheader: "120 countries, one eSIM, no roaming fees.",
    blocks: (l) => [
      header(l),
      hero(l, { eyebrow: "Just launched", title: "One eSIM.\nThe whole world.", subtitle: "Data in 120 countries from the moment you land.", button_label: "Discover the World plan", button_color: "#FFFFFF", button_text_color: "#0A0A14", animate: "rise" }),
      heading(l, "Why travellers choose it", "Introducing"),
      cards(l, [
        { title: "120 countries", text: "One plan for every stop." },
        { title: "Instant setup", text: "Install by QR in a minute." },
        { title: "No surprises", text: "One price, no roaming bills." },
      ]),
      cta(l, "Get the World plan"),
      footer(l),
    ],
  }),
  make({
    key: "newsletter", group: "basic", category: "newsletter", animated: false, look: "ivory",
    subject: "The Journal: where to go this month",
    preheader: "Destinations, travel notes and a few good ideas.",
    blocks: (l) => [
      header(l),
      heading(l, "The Journal", "Issue no. 12", { size: 44, padding_top: 36 }),
      rule(l),
      text("Each month, a few places worth the journey, notes from our travellers and the small things that make a trip easier."),
      sub(l, "Three places for this month", "Destinations"),
      cards(l, [
        { title: "Lisbon", text: "Light, tiles and long lunches." },
        { title: "Seoul", text: "Night markets and quiet temples." },
        { title: "Mexico City", text: "Colour, food and history." },
      ]),
      sub(l, "Travel note", "From our travellers"),
      text("*\"I landed in Tokyo, turned on my phone and was on the train map before passport control.\"* Maria, Madrid"),
      cta(l, "Read more"),
      footer(l),
    ],
  }),
  make({
    key: "announcement", group: "basic", category: "announcement", animated: false, look: "sand",
    subject: "An update about your service",
    preheader: "What's changing, and what it means for you.",
    blocks: (l) => [
      header(l),
      heading(l, "An update about your service", "Notice", { size: 32, padding_top: 36 }),
      rule(l),
      text("Dear {{first_name|customer}},\n\nWe're writing to let you know about a change to your service. Here is what you need to know.", { align: "left" }),
      text("- **What changes:** describe the change\n- **When:** the date it takes effect\n- **What to do:** nothing, or the step to take", { align: "left" }),
      cta(l, "Learn more", { align: "left" }),
      footer(l),
    ],
  }),
  make({
    key: "banner", group: "basic", category: "banner", animated: true, look: "noir",
    subject: "Something new has arrived",
    preheader: "One message, beautifully told.",
    blocks: (l) => [
      header(l),
      banner(l, { effect: "gold", font: "luxe", text_animation: "rise", badge: "New", title: "Something new\nhas arrived", subtitle: "Discover it first", height: 340 }),
      cta(l, "Discover"),
      footer(l),
    ],
  }),
];

export const STARTER_GROUPS: StarterGroup[] = ["sale", "holiday", "customer", "basic"];

/** Every ready-made design, grouped: sales, holidays, customer moments, then the basics. */
export const ALL_STARTERS: Starter[] = READY_MADE;
