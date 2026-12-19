/**
 * Ready-made email templates for marketing campaigns: sales, holidays and customer moments.
 * Each is an ordinary design (the same blocks the designer edits), so a copy can be changed freely.
 *
 * Templates marked `animated` move: a "motion" block is an animated picture made by the server
 * (plays in every mail app, Gmail and Outlook included), and `animate` on a hero, button or coupon
 * adds CSS movement that Apple Mail and iOS play (others show it standing still).
 */
import { STARTERS, block, type CATEGORIES } from "./campaigns";
import { DEFAULT_SETTINGS, type Design, type DesignSettings } from "./render";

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

const S = (s: Partial<DesignSettings>): DesignSettings => ({ ...DEFAULT_SETTINGS, ...s });

/** An animated banner with only the words given (the block's own sample words left out). */
const motion = (props: Record<string, unknown>) => block("motion", { badge: "", subtitle: "", until: "", link: "", ...props });

/** A countdown's end: some days from now at 23:59 (UTC), so a fresh template never shows 00:00. */
export function inDays(n: number): string {
  const d = new Date(Date.now() + n * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T23:59`;
}

export const NEW_STARTERS: Starter[] = [
  /* ── Sales ── */
  {
    key: "black_friday", group: "sale", category: "offer", animated: true,
    subject: "🖤 Black Friday is here: up to 50% off, {{first_name|friend}}",
    preheader: "Our biggest sale of the year. This weekend only.",
    design: () => ({
      settings: S({ background: "#0A0A0A", content_background: "#111111", heading_color: "#FFFFFF", text_color: "#D4D4D8", link_color: "#FACC15", button_color: "#FACC15", button_text_color: "#0A0A0A", radius: 16, font: "helvetica" }),
      blocks: [
        block("header", { color: "#FFFFFF" }),
        motion({ effect: "sparkle", text_animation: "pop", badge: "This weekend only", title: "BLACK FRIDAY", subtitle: "Up to 50% off every eSIM plan", font: "condensed", color1: "#000000", color2: "#262626", text_color: "#FFFFFF", accent: "#FACC15", height: 270, link: "https://" }),
        block("text", { text: "Hi {{first_name|there}},\n\nOnce a year we cut prices on **every plan**, in every country. Stock up for your next trips before Monday.", align: "center", color: "#D4D4D8" }),
        block("offer", { eyebrow: "Extra 10% with code", title: "BLACK FRIDAY", text: "On top of the sale prices, at checkout.", code: "BF2026", expires: "Ends Monday 23:59", button_label: "Shop the sale", button_url: "https://", background: "#1C1917", accent: "#FACC15", animate: "pulse" }),
        block("columns", { card_background: "#1C1917", items: [
          { badge: "-50%", title: "Europe 20 GB", text: "30 days, 40 countries.", price: "€14", old_price: "€28", button_label: "Grab it", button_url: "https://" },
          { badge: "-40%", title: "World 10 GB", text: "30 days, 120 countries.", price: "€27", old_price: "€45", button_label: "Grab it", button_url: "https://" },
          { badge: "-30%", title: "USA unlimited", text: "15 days, no limits.", price: "€21", old_price: "€30", button_label: "Grab it", button_url: "https://" },
        ] }),
        block("button", { label: "See every deal", url: "https://", size: "lg", radius: 999, animate: "pulse" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "cyber_monday", group: "sale", category: "offer", animated: true,
    subject: "⚡ Cyber Monday: 40% off for 24 hours",
    preheader: "One day. Every plan. 40% off.",
    design: () => ({
      settings: S({ background: "#0B0221", content_background: "#140533", heading_color: "#F0ABFC", text_color: "#E9D5FF", link_color: "#22D3EE", button_color: "#22D3EE", button_text_color: "#0B0221", radius: 18 }),
      blocks: [
        block("header", { color: "#F0ABFC" }),
        motion({ effect: "neon", text_animation: "fade", title: "CYBER MONDAY", subtitle: "24 hours. 40% off everything.", font: "condensed", color1: "#0B0221", color2: "#3B0764", text_color: "#F5D0FE", accent: "#22D3EE", height: 250, link: "https://" }),
        block("heading", { text: "Online deals for people who live online", align: "center", color: "#F0ABFC" }),
        block("text", { text: "From midnight to midnight, every plan is **40% off**. No code needed: the price drops in your cart.", align: "center", color: "#E9D5FF" }),
        motion({ effect: "none", text_animation: "none", title: "Deal ends in", font: "bold", color1: "#140533", color2: "#140533", text_color: "#F5D0FE", accent: "#22D3EE", height: 190, until: inDays(1) }),
        block("button", { label: "Unlock 40% off", url: "https://", size: "lg", radius: 999, animate: "pulse" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "last_chance", group: "sale", category: "offer", animated: true,
    subject: "⏰ Last chance, {{first_name|friend}}: your discount ends soon",
    preheader: "The clock is ticking on 30% off.",
    design: () => ({
      settings: S({ background: "#FEF2F2", button_color: "#DC2626", link_color: "#DC2626", heading_color: "#450A0A", text_color: "#3F3F46", radius: 18 }),
      blocks: [
        block("header"),
        motion({ effect: "none", text_animation: "none", title: "Hurry! Sale ends in", font: "bold", color1: "#7F1D1D", color2: "#DC2626", text_color: "#FFFFFF", accent: "#FDE047", height: 210, until: inDays(3), link: "https://" }),
        block("heading", { text: "30% off ends when the clock hits zero", align: "center" }),
        block("text", { text: "You still have time to get any plan at 30% off. After that, prices go back to normal.", align: "center" }),
        block("offer", { eyebrow: "Your code", title: "30% OFF", code: "LASTCALL30", expires: "Valid until the countdown ends", button_label: "Use it now", button_url: "https://", background: "#FFFFFF", accent: "#DC2626", animate: "wiggle" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "flash_rays", group: "sale", category: "offer", animated: true,
    subject: "⚡ Flash sale: 25% off for 48 hours",
    preheader: "Quick! It's gone on Sunday night.",
    design: () => ({
      settings: S({ background: "#FFF1F2", button_color: "#E11D48", link_color: "#E11D48", heading_color: "#4C0519", radius: 20 }),
      blocks: [
        block("header"),
        motion({ effect: "rays", text_animation: "pop", badge: "48 hours only", title: "FLASH SALE", subtitle: "25% off every plan", font: "bold", color1: "#9F1239", color2: "#FB7185", text_color: "#FFFFFF", accent: "#FDE047", height: 250, link: "https://" }),
        block("offer", { eyebrow: "Your personal code", title: "25% OFF", text: "Use it at checkout on any plan.", code: "FLASH25", expires: "Ends Sunday 23:59", button_label: "Use my code", button_url: "https://", background: "#FFF7ED", accent: "#E11D48", animate: "pulse" }),
        block("heading", { text: "Most popular right now", align: "center", level: 3 }),
        block("columns", { card_background: "#FFF1F2" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "singles_day", group: "sale", category: "offer", animated: true,
    subject: "11.11 mega sale: 11 hours of crazy prices",
    preheader: "The world's biggest shopping day starts now.",
    design: () => ({
      settings: S({ background: "#FFF7ED", button_color: "#EA580C", link_color: "#C2410C", heading_color: "#431407", text_color: "#44403C", radius: 18 }),
      blocks: [
        block("header"),
        motion({ effect: "confetti", text_animation: "slide", badge: "Mega sale", title: "11.11", subtitle: "11 hours. Prices you won't see again.", font: "condensed", color1: "#B91C1C", color2: "#F97316", text_color: "#FFFFFF", accent: "#FDE047", height: 270, link: "https://" }),
        block("text", { text: "From 11:00 to 22:00 today, the best plans are **up to 60% off**. Set a reminder, prices change every hour.", align: "center" }),
        block("columns", { card_background: "#FFEDD5", items: [
          { badge: "11:00", title: "Asia 10 GB", price: "€11", old_price: "€25", button_label: "Buy", button_url: "https://" },
          { badge: "15:00", title: "Europe 20 GB", price: "€15", old_price: "€29", button_label: "Buy", button_url: "https://" },
          { badge: "19:00", title: "World 5 GB", price: "€11", old_price: "€22", button_label: "Buy", button_url: "https://" },
        ] }),
        block("button", { label: "Shop 11.11", url: "https://", size: "lg", radius: 999, animate: "wiggle" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "weekend_deal", group: "sale", category: "offer", animated: false,
    subject: "This weekend only: 2 plans for the price of 1",
    preheader: "Bring someone along. Their data is on us.",
    design: () => ({
      settings: S({ background: "#ECFDF5", button_color: "#059669", link_color: "#047857", heading_color: "#022C22", text_color: "#334155", radius: 22 }),
      blocks: [
        block("header"),
        block("hero", { eyebrow: "Weekend deal", title: "Buy one,\nget one free", subtitle: "Two eSIMs for two travellers, one price. Friday to Sunday.", button_label: "Claim the deal", button_url: "https://", background: "#064E3B", gradient: "#10B981", min_height: 320, animate: "pop", button_animate: "pulse" }),
        block("columns", { card_background: "#F0FDF4", items: [
          { title: "1. Pick a plan", text: "Any country, any size." },
          { title: "2. Add a second", text: "It's free in your cart." },
          { title: "3. Share the QR", text: "Send it to your travel buddy." },
        ] }),
        block("footer"),
      ],
    }),
  },

  /* ── Holidays ── */
  {
    key: "christmas", group: "holiday", category: "banner", animated: true,
    subject: "🎄 A little gift for your holiday trip, {{first_name|friend}}",
    preheader: "Merry Christmas from all of us. There's a present inside.",
    design: () => ({
      settings: S({ background: "#FEF2F2", button_color: "#B91C1C", link_color: "#B91C1C", heading_color: "#14532D", text_color: "#3F3F46", radius: 20, heading_font: "georgia" }),
      blocks: [
        block("header"),
        motion({ effect: "snow", text_animation: "rise", badge: "Season's greetings", title: "Merry Christmas", subtitle: "A gift of data for your holiday trip", font: "script", color1: "#7F1D1D", color2: "#DC2626", text_color: "#FFFFFF", accent: "#FDE68A", height: 270, link: "https://" }),
        block("text", { text: "Hi {{first_name|there}},\n\nThank you for travelling with us this year. Whether you're flying home or far away, here's **1 GB free** on your next plan.", align: "center" }),
        block("offer", { eyebrow: "Under the tree", title: "1 GB FREE", text: "Add the code to any plan.", code: "XMAS1GB", expires: "Until 31 December", button_label: "Unwrap my gift", button_url: "https://", background: "#F0FDF4", accent: "#15803D", animate: "wiggle" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "new_year", group: "holiday", category: "banner", animated: true,
    subject: "✨ Happy New Year! Start 2027 connected",
    preheader: "New year, new places. 20% off your first trip of the year.",
    design: () => ({
      settings: S({ background: "#020617", content_background: "#0F172A", heading_color: "#F8FAFC", text_color: "#CBD5E1", link_color: "#FBBF24", button_color: "#FBBF24", button_text_color: "#0F172A", radius: 18, heading_font: "georgia" }),
      blocks: [
        block("header", { color: "#F8FAFC" }),
        motion({ effect: "fireworks", text_animation: "pop", title: "Happy New Year", subtitle: "Start the year connected", font: "serif", color1: "#020617", color2: "#312E81", text_color: "#FFFFFF", accent: "#FBBF24", height: 270, link: "https://" }),
        block("heading", { text: "Where are you going this year?", align: "center", color: "#F8FAFC" }),
        block("text", { text: "Plan your first trip of the year with **20% off** any plan. Our gift to start the year right.", align: "center", color: "#CBD5E1" }),
        block("offer", { eyebrow: "New year code", title: "20% OFF", code: "HELLO2027", expires: "Until 15 January", button_label: "Plan my trip", button_url: "https://", background: "#1E1B4B", accent: "#FBBF24", animate: "glow" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "valentines", group: "holiday", category: "offer", animated: true,
    subject: "💘 Travel together: 2 eSIMs, 1 price",
    preheader: "For Valentine's Day, your plus-one's data is on us.",
    design: () => ({
      settings: S({ background: "#FFF1F2", button_color: "#DB2777", link_color: "#BE185D", heading_color: "#500724", text_color: "#3F3F46", radius: 24 }),
      blocks: [
        block("header"),
        motion({ effect: "hearts", text_animation: "pop", title: "Love to travel", subtitle: "Two eSIMs, one price", font: "script", color1: "#BE185D", color2: "#F472B6", text_color: "#FFFFFF", accent: "#FFE4E6", height: 260, link: "https://" }),
        block("text", { text: "Planning a romantic getaway? Buy any plan this week and get a **second one free** for your favourite travel partner.", align: "center" }),
        block("button", { label: "Get our two eSIMs", url: "https://", size: "lg", radius: 999, animate: "pulse" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "summer", group: "holiday", category: "offer", animated: true,
    subject: "☀️ Summer sale: Europe 10 GB for €19",
    preheader: "Sun, sea and signal. Deals for every beach.",
    design: () => ({
      settings: S({ background: "#ECFEFF", button_color: "#0891B2", link_color: "#0E7490", heading_color: "#083344", text_color: "#334155", radius: 22 }),
      blocks: [
        block("header"),
        motion({ effect: "bubbles", text_animation: "rise", badge: "Summer 2027", title: "SUMMER SALE", subtitle: "Europe 10 GB for €19", font: "condensed", color1: "#0369A1", color2: "#22D3EE", text_color: "#FFFFFF", accent: "#FDE047", height: 260, link: "https://" }),
        block("heading", { text: "Top beach destinations", align: "center" }),
        block("columns", { card_background: "#F0F9FF", items: [
          { badge: "Hot", title: "Greece", text: "10 GB · 30 days", price: "€15", button_label: "Buy", button_url: "https://" },
          { title: "Spain", text: "10 GB · 30 days", price: "€15", button_label: "Buy", button_url: "https://" },
          { title: "Thailand", text: "10 GB · 30 days", price: "€18", button_label: "Buy", button_url: "https://" },
        ] }),
        block("button", { label: "See every summer deal", url: "https://", radius: 999 }),
        block("footer"),
      ],
    }),
  },
  {
    key: "diwali", group: "holiday", category: "banner", animated: true,
    subject: "🪔 Happy Diwali! Light up your trip with 20% off",
    preheader: "Celebrate the festival of lights with family near and far.",
    design: () => ({
      settings: S({ background: "#FFFBEB", button_color: "#D97706", link_color: "#B45309", heading_color: "#431407", text_color: "#44403C", radius: 20, heading_font: "georgia" }),
      blocks: [
        block("header"),
        motion({ effect: "sparkle", text_animation: "rise", badge: "Festival of lights", title: "Happy Diwali", subtitle: "Stay close to the ones you love", font: "serif", color1: "#4C1D95", color2: "#C2410C", text_color: "#FEF3C7", accent: "#FBBF24", height: 260, link: "https://" }),
        block("text", { text: "Travelling home for the celebrations? Call, share and video-chat with family without roaming bills. **20% off** all Asia plans this week.", align: "center" }),
        block("offer", { eyebrow: "Festive code", title: "20% OFF", code: "DIWALI20", expires: "Valid for 7 days", button_label: "Shop Asia plans", button_url: "https://", background: "#FEF3C7", accent: "#C2410C", animate: "glow" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "spring", group: "holiday", category: "offer", animated: true,
    subject: "🌸 Spring is here: fresh deals for fresh trips",
    preheader: "15% off every plan to welcome the new season.",
    design: () => ({
      settings: S({ background: "#F7FEE7", button_color: "#65A30D", link_color: "#4D7C0F", heading_color: "#1A2E05", text_color: "#3F3F46", radius: 22 }),
      blocks: [
        block("header"),
        motion({ effect: "sparkle", text_animation: "slide", title: "Spring Sale", subtitle: "15% off every plan", font: "script", color1: "#15803D", color2: "#A3E635", text_color: "#FFFFFF", accent: "#FDF2F8", height: 240, link: "https://" }),
        block("text", { text: "Longer days, cheaper data. Use code **SPRING15** on any plan until the end of the month.", align: "center" }),
        block("button", { label: "Plan a spring trip", url: "https://", radius: 999, animate: "wiggle" }),
        block("footer"),
      ],
    }),
  },

  /* ── Customer moments ── */
  {
    key: "welcome", group: "customer", category: "other", animated: true,
    subject: "Welcome aboard, {{first_name|traveller}}! Here's 15% off",
    preheader: "Thanks for joining. Your first-trip discount is inside.",
    design: () => ({
      settings: S({ background: "#F0F9FF", button_color: "#0284C7", link_color: "#0369A1", heading_color: "#0C4A6E", text_color: "#334155", radius: 20 }),
      blocks: [
        block("header"),
        motion({ effect: "confetti", text_animation: "pop", title: "Welcome aboard!", subtitle: "Here's 15% off your first plan", font: "bold", color1: "#0C4A6E", color2: "#06B6D4", text_color: "#FFFFFF", accent: "#FDE047", height: 240, link: "https://" }),
        block("text", { text: "Hi {{first_name|there}},\n\nGreat to have you with us. With one eSIM you get data in **190+ countries**, set up in minutes, no roaming bills.", align: "center" }),
        block("columns", { card_background: "#E0F2FE", items: [
          { badge: "1", title: "Choose", text: "Pick where you're going." },
          { badge: "2", title: "Scan", text: "Scan the QR code at home." },
          { badge: "3", title: "Land", text: "Switch it on. You're online." },
        ] }),
        block("offer", { eyebrow: "Welcome gift", title: "15% OFF", text: "Your first plan, any destination.", code: "WELCOME15", expires: "Valid for 30 days", button_label: "Choose my plan", button_url: "https://", background: "#FFFFFF", accent: "#0284C7", animate: "pulse" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "birthday", group: "customer", category: "other", animated: true,
    subject: "🎂 Happy birthday, {{first_name|friend}}! A gift for you",
    preheader: "Celebrate somewhere new. Your birthday data is on us.",
    design: () => ({
      settings: S({ background: "#FAF5FF", button_color: "#9333EA", link_color: "#7E22CE", heading_color: "#3B0764", text_color: "#3F3F46", radius: 24 }),
      blocks: [
        block("header"),
        motion({ effect: "confetti", text_animation: "pop", badge: "It's your day", title: "Happy Birthday!", subtitle: "Celebrate somewhere new", font: "script", color1: "#7E22CE", color2: "#EC4899", text_color: "#FFFFFF", accent: "#FDE047", height: 250, link: "https://" }),
        block("heading", { text: "Happy birthday, {{first_name|friend}} 🎉", align: "center" }),
        block("text", { text: "To celebrate, here's **3 GB free** on any plan. Treat yourself to a trip.", align: "center" }),
        block("offer", { eyebrow: "Birthday present", title: "3 GB FREE", code: "BDAY3GB", expires: "Valid for 14 days", button_label: "Claim my gift", button_url: "https://", background: "#FDF4FF", accent: "#9333EA", animate: "wiggle" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "vip", group: "customer", category: "offer", animated: true,
    subject: "You're a VIP, {{first_name|friend}}. Members-only prices inside",
    preheader: "30% off for our most loyal travellers.",
    design: () => ({
      settings: S({ background: "#0C0A09", content_background: "#1C1917", heading_color: "#FDE68A", text_color: "#D6D3D1", link_color: "#FBBF24", button_color: "#FBBF24", button_text_color: "#1C1917", radius: 14, font: "georgia", heading_font: "georgia" }),
      blocks: [
        block("header", { color: "#FDE68A" }),
        motion({ effect: "shine", text_animation: "rise", badge: "Members only", title: "VIP ACCESS", subtitle: "30% off, just for you", font: "serif", color1: "#1C1917", color2: "#44403C", text_color: "#FDE68A", accent: "#FBBF24", height: 240, link: "https://" }),
        block("text", { text: "Dear {{first_name|traveller}},\n\nYou've been with us on many trips. As a thank-you, you get **members-only prices** and priority support, always.", align: "center", color: "#D6D3D1" }),
        block("divider", { color: "#57534E", width: 30 }),
        block("offer", { eyebrow: "Your VIP code", title: "30% OFF", code: "VIP30", expires: "No expiry for members", button_label: "Shop as a VIP", button_url: "https://", background: "#292524", accent: "#FBBF24", animate: "glow" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "winback", group: "customer", category: "offer", animated: false,
    subject: "We miss you, {{first_name|friend}}. Come back for 20% off",
    preheader: "It's been a while. Here's a reason to travel again.",
    design: () => ({
      settings: S({ background: "#F5F3FF", button_color: "#7C3AED", link_color: "#6D28D9", heading_color: "#2E1065", text_color: "#3F3F46", radius: 20 }),
      blocks: [
        block("header"),
        block("hero", { eyebrow: "It's been a while", title: "We miss you,\n{{first_name|friend}}", subtitle: "Your next adventure is waiting. Come back for 20% off.", button_label: "Come back for 20% off", button_url: "https://", background: "#2E1065", gradient: "#8B5CF6", min_height: 320, animate: "rise", button_animate: "pulse" }),
        block("text", { text: "Since your last trip we've added **30 new countries**, faster 5G networks and top-ups in one tap.", align: "center" }),
        block("offer", { eyebrow: "Welcome back", title: "20% OFF", code: "COMEBACK20", expires: "Valid for 14 days", background: "#EDE9FE", accent: "#7C3AED" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "refer", group: "customer", category: "other", animated: false,
    subject: "Give 5 GB, get 5 GB 🎁",
    preheader: "Share your link. You both get free data.",
    design: () => ({
      settings: S({ background: "#FFFBEB", button_color: "#F59E0B", button_text_color: "#1C1917", link_color: "#B45309", heading_color: "#422006", text_color: "#44403C", radius: 22 }),
      blocks: [
        block("header"),
        block("hero", { eyebrow: "Refer a friend", title: "Give 5 GB,\nget 5 GB", subtitle: "Share your link with a friend. When they buy, you both get 5 GB free.", button_label: "Share my link", button_url: "https://", background: "#78350F", gradient: "#F59E0B", min_height: 320, animate: "pop", button_animate: "wiggle" }),
        block("columns", { card_background: "#FEF3C7", items: [
          { badge: "Share", title: "Send your link", text: "By message, email or social." },
          { badge: "Buy", title: "They get a plan", text: "Plus 5 GB extra, free." },
          { badge: "Enjoy", title: "You get 5 GB", text: "Added to your next plan." },
        ] }),
        block("footer"),
      ],
    }),
  },
  {
    key: "low_data", group: "customer", category: "announcement", animated: false,
    subject: "Running low on data, {{first_name|friend}}?",
    preheader: "Top up in one tap and keep browsing.",
    design: () => ({
      settings: S({ background: "#F8FAFC", button_color: "#2563EB", link_color: "#2563EB", heading_color: "#0F172A", text_color: "#334155", radius: 16 }),
      blocks: [
        block("header", { align: "left" }),
        block("heading", { text: "Your data is almost gone", level: 1 }),
        block("text", { text: "Hi {{first_name|there}},\n\nYou've used **90%** of your plan. Top up now so you don't lose your connection halfway through your trip." }),
        block("button", { label: "Top up now", url: "https://", align: "left", size: "lg", animate: "pulse" }),
        block("columns", { card_background: "#EFF6FF", items: [
          { title: "1 GB", price: "€5", button_label: "Add", button_url: "https://" },
          { title: "3 GB", price: "€12", button_label: "Add", button_url: "https://" },
          { badge: "Best value", title: "10 GB", price: "€29", button_label: "Add", button_url: "https://" },
        ] }),
        block("footer"),
      ],
    }),
  },
];

export const STARTER_GROUPS: StarterGroup[] = ["sale", "holiday", "customer", "basic"];

/** Every ready-made design: the marketing ones first, then the basics. */
export const ALL_STARTERS: Starter[] = [
  ...NEW_STARTERS,
  ...STARTERS.map((s) => ({ ...s, group: "basic" as const, animated: false })),
];
