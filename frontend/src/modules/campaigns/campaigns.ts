import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";
import { DEFAULT_SETTINGS, type Block, type BlockType, type Design, type DesignSettings, type Props } from "./render";

export type CampaignAccount = Schemas["CampaignAccountOut"];
export type ContactRow = Schemas["ContactRow"];
export type ContactDetail = Schemas["ContactDetail"];
export type TemplateRow = Schemas["TemplateRow"];
export type TemplateOut = Schemas["CampaignTemplateOut"];
export type CampaignRow = Schemas["CampaignRow"];
export type CampaignOut = Schemas["CampaignOut"];
export type Audience = Required<Schemas["Audience"]>;
export type Report = Schemas["CampaignReport"];
export type Overview = Schemas["CampaignOverview"];

export const TEMPLATE_STATUSES = ["draft", "pending", "approved", "rejected", "archived"] as const;
export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "paused", "sent", "cancelled"] as const;
export const CATEGORIES = ["newsletter", "offer", "launch", "banner", "announcement", "other"] as const;

export const ckeys = {
  all: ["campaigns"] as const,
  accounts: ["campaigns", "accounts"] as const,
  overview: (tenant: string) => ["campaigns", "overview", tenant] as const,
  contacts: (f: Record<string, string | number>) => ["campaigns", "contacts", f] as const,
  contact: (id: string) => ["campaigns", "contact", id] as const,
  tags: ["campaigns", "tags"] as const,
  unsubscribes: (tenant: string) => ["campaigns", "unsubscribes", tenant] as const,
  templates: (tenant: string, status: string, q: string) => ["campaigns", "templates", tenant, status, q] as const,
  template: (id: string) => ["campaigns", "template", id] as const,
  assets: ["campaigns", "assets"] as const,
  list: (tenant: string, status: string, q: string) => ["campaigns", "list", tenant, status, q] as const,
  one: (id: string) => ["campaigns", "one", id] as const,
  report: (id: string) => ["campaigns", "report", id] as const,
  recipients: (id: string, status: string, q: string, page: number) => ["campaigns", "recipients", id, status, q, page] as const,
};

const tp = (tenant: string) => (tenant ? { tenant_id: tenant } : {});

export const useCampaignAccounts = () =>
  useQuery({ queryKey: ckeys.accounts, queryFn: () => call(api.GET("/api/v1/campaigns/accounts")) });

export const useOverview = (tenant: string) =>
  useQuery({ queryKey: ckeys.overview(tenant), queryFn: () => call(api.GET("/api/v1/campaigns/overview", { params: { query: tp(tenant) } })) });

export const useTags = () => useQuery({ queryKey: ckeys.tags, queryFn: () => call(api.GET("/api/v1/campaigns/tags")) });

export const useTemplates = (tenant: string, status: string, q: string) =>
  useQuery({
    queryKey: ckeys.templates(tenant, status, q),
    queryFn: () => call(api.GET("/api/v1/campaigns/templates", {
      params: { query: { ...tp(tenant), status: (status || undefined) as never, q: q || undefined } },
    })),
  });

export const useTemplate = (id: string) =>
  useQuery({
    queryKey: ckeys.template(id), enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/campaigns/templates/{template_id}", { params: { path: { template_id: id } } })),
  });

export const useAssets = () => useQuery({ queryKey: ckeys.assets, queryFn: () => call(api.GET("/api/v1/campaigns/assets")) });

export const useCampaigns = (tenant: string, status: string, q: string) =>
  useQuery({
    queryKey: ckeys.list(tenant, status, q),
    queryFn: () => call(api.GET("/api/v1/campaigns", { params: { query: { ...tp(tenant), status: status || undefined, q: q || undefined } } })),
  });

export const useCampaign = (id: string) =>
  useQuery({
    queryKey: ckeys.one(id), enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/campaigns/{campaign_id}", { params: { path: { campaign_id: id } } })),
  });

export const useReport = (id: string, live: boolean) =>
  useQuery({
    queryKey: ckeys.report(id), enabled: !!id, refetchInterval: live ? 10_000 : false,
    queryFn: () => call(api.GET("/api/v1/campaigns/{campaign_id}/report", { params: { path: { campaign_id: id } } })),
  });

export function useCampaignsChanged() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ckeys.all });
}

export function statusTone(s: string): "slate" | "green" | "red" | "amber" | "blue" {
  switch (s) {
    case "approved": case "sent": case "active": return "green";
    case "pending": case "scheduled": case "paused": return "amber";
    case "sending": return "blue";
    case "rejected": case "failed": case "cancelled": return "red";
    default: return "slate";
  }
}

export const pct = (v: number) => `${v.toFixed(v >= 10 || v === 0 ? 0 : 1)}%`;

/* ── Blocks: what a new block starts with ── */

let seq = 0;
export const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;

export const BLOCK_DEFAULTS: Record<BlockType, () => Props> = {
  header: () => ({ use_logo: true, text: "", align: "center" }),
  hero: () => ({
    eyebrow: "New", title: "Your big headline", subtitle: "One line that makes people want to read on.",
    button_label: "Discover now", button_url: "https://", background: "#1E1B4B", gradient: "#7C3AED", align: "center", min_height: 300,
  }),
  heading: () => ({ text: "A clear section title", level: 2, align: "left" }),
  text: () => ({ text: "Hi {{first_name|there}},\n\nWrite your message here. Use **bold**, *italic* and [links](https://example.com)." }),
  image: () => ({ image_url: "", alt: "", width: 100, align: "center", radius: 12, link: "" }),
  button: () => ({ label: "Shop now", url: "https://", align: "center", size: "md", radius: 10 }),
  columns: () => ({
    card_background: "#F8FAFC", radius: 14,
    items: [
      { title: "Europe 10 GB", text: "30 days in 40 countries.", price: "€19", old_price: "€25", button_label: "Buy", button_url: "https://" },
      { title: "World 5 GB", text: "15 days in 120 countries.", price: "€29", button_label: "Buy", button_url: "https://" },
    ],
  }),
  offer: () => ({
    eyebrow: "Limited time", title: "20% OFF", text: "Use this code at checkout.", code: "SAVE20", expires: "Valid until Sunday",
    button_label: "Use my code", button_url: "https://", background: "#FFF7ED", accent: "#EA580C",
  }),
  divider: () => ({ color: "#E2E8F0", thickness: 1, width: 100, style: "solid" }),
  spacer: () => ({ height: 24 }),
  social: () => ({ align: "center", links: [
    { network: "facebook", url: "https://facebook.com/" }, { network: "instagram", url: "https://instagram.com/" }, { network: "x", url: "https://x.com/" },
  ] }),
  video: () => ({ image_url: "", url: "https://youtube.com/", caption: "", radius: 12 }),
  html: () => ({ html: "<p style=\"text-align:center\">Your own HTML</p>" }),
  footer: () => ({ text: "{{account_name}} · Your address here\nQuestions? Reply to this email.", align: "center" }),
  motion: () => ({
    effect: "confetti", text_animation: "pop", badge: "Limited time", title: "BIG SALE", subtitle: "Up to 40% off every plan", font: "bold",
    color1: "#1E1B4B", color2: "#7C3AED", text_color: "#FFFFFF", accent: "#FACC15", height: 240, link: "",
  }),
};

export const BLOCK_GROUPS: { key: string; types: BlockType[] }[] = [
  { key: "layout", types: ["header", "hero", "motion", "columns", "divider", "spacer", "footer"] },
  { key: "content", types: ["heading", "text", "image", "button", "offer", "social", "video", "html"] },
];

export const block = (type: BlockType, props?: Props): Block => ({ id: newId(), type, props: { ...BLOCK_DEFAULTS[type](), ...props } });

/* ── Looks: one click sets the colours of the whole email ── */

export const THEMES: { key: string; settings: Partial<DesignSettings>; hero: [string, string] }[] = [
  { key: "indigo", hero: ["#1E1B4B", "#7C3AED"], settings: { background: "#EEF2FF", button_color: "#6D28D9", link_color: "#6D28D9", heading_color: "#1E1B4B", text_color: "#334155" } },
  { key: "coral", hero: ["#9F1239", "#FB7185"], settings: { background: "#FFF1F2", button_color: "#E11D48", link_color: "#E11D48", heading_color: "#4C0519", text_color: "#3F3F46" } },
  { key: "ocean", hero: ["#0C4A6E", "#06B6D4"], settings: { background: "#ECFEFF", button_color: "#0891B2", link_color: "#0E7490", heading_color: "#083344", text_color: "#334155" } },
  { key: "forest", hero: ["#14532D", "#22C55E"], settings: { background: "#F0FDF4", button_color: "#16A34A", link_color: "#15803D", heading_color: "#052E16", text_color: "#3F3F46" } },
  { key: "sunset", hero: ["#7C2D12", "#F59E0B"], settings: { background: "#FFFBEB", button_color: "#EA580C", link_color: "#C2410C", heading_color: "#431407", text_color: "#44403C" } },
  { key: "midnight", hero: ["#020617", "#334155"], settings: { background: "#0F172A", content_background: "#111827", button_color: "#F8FAFC", button_text_color: "#0F172A", link_color: "#93C5FD", heading_color: "#F8FAFC", text_color: "#CBD5E1" } },
  { key: "mono", hero: ["#111111", "#3F3F46"], settings: { background: "#F4F4F5", content_background: "#FFFFFF", button_color: "#111111", link_color: "#111111", heading_color: "#111111", text_color: "#3F3F46" } },
];

/* ── Starters: ready-made designs to begin from ── */

const S = (s: Partial<DesignSettings>): DesignSettings => ({ ...DEFAULT_SETTINGS, ...s });

export const STARTERS: { key: string; category: (typeof CATEGORIES)[number]; subject: string; preheader: string; design: () => Design }[] = [
  { key: "blank", category: "newsletter", subject: "", preheader: "", design: () => ({ settings: S({}), blocks: [block("header"), block("text"), block("footer")] }) },
  {
    key: "launch", category: "launch", subject: "{{first_name|Hello}}, meet our new World plan",
    preheader: "120 countries, one eSIM, no roaming fees.",
    design: () => ({
      settings: S({ background: "#EEF2FF", button_color: "#6D28D9", link_color: "#6D28D9", heading_color: "#1E1B4B", radius: 18 }),
      blocks: [
        block("header", { text: "" }),
        block("hero", { eyebrow: "Just launched", title: "One eSIM.\nThe whole world.", subtitle: "Data in 120 countries from the moment you land. No SIM swaps, no roaming bills.", button_label: "See the World plan", background: "#1E1B4B", gradient: "#7C3AED", min_height: 340 }),
        block("heading", { text: "Why travellers love it", align: "center" }),
        block("columns", { card_background: "#F5F3FF", items: [
          { badge: "Fast", title: "Online in minutes", text: "Scan the QR code before you fly and you're connected on arrival." },
          { badge: "Fair", title: "No surprises", text: "Pay once. No roaming charges, no contracts." },
          { badge: "Flexible", title: "Top up anytime", text: "Running low? Add data from your phone in seconds." },
        ] }),
        block("button", { label: "Get it now", url: "https://", size: "lg", radius: 999 }),
        block("divider", { width: 40 }),
        block("social"),
        block("footer"),
      ],
    }),
  },
  {
    key: "flash", category: "offer", subject: "⚡ 48 hours only: 25% off for you, {{first_name|friend}}",
    preheader: "Your code is inside. Ends Sunday at midnight.",
    design: () => ({
      settings: S({ background: "#FFF1F2", button_color: "#E11D48", link_color: "#E11D48", heading_color: "#4C0519", radius: 20 }),
      blocks: [
        block("header"),
        block("hero", { eyebrow: "Flash sale · 48 h", title: "25% off every plan", subtitle: "Book the trip, we'll cover the data.", button_label: "Shop the sale", background: "#9F1239", gradient: "#FB7185", min_height: 320 }),
        block("offer", { eyebrow: "Your personal code", title: "25% OFF", text: "Use it at checkout on any plan.", code: "FLASH25", expires: "Ends Sunday 23:59", button_label: "Use my code", background: "#FFF7ED", accent: "#E11D48" }),
        block("heading", { text: "Most popular right now", align: "center", level: 3 }),
        block("columns", { card_background: "#FFF1F2" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "newsletter", category: "newsletter", subject: "What's new this month at {{account_name}}",
    preheader: "New destinations, travel tips and an offer for you.",
    design: () => ({
      settings: S({ background: "#F1F5F9", button_color: "#0F766E", link_color: "#0F766E", heading_color: "#0F172A", radius: 14 }),
      blocks: [
        block("header", { align: "left" }),
        block("heading", { text: "Hi {{first_name|there}} 👋", level: 1 }),
        block("text", { text: "Here's what happened this month: three new destinations, a faster app and tips for your next trip." }),
        block("divider"),
        block("heading", { text: "New destinations", level: 3 }),
        block("text", { text: "- **Japan**: 5G in Tokyo and Osaka\n- **Morocco**: coverage across the country\n- **Iceland**: data even on the Ring Road" }),
        block("button", { label: "See all destinations", align: "left", size: "sm" }),
        block("divider"),
        block("heading", { text: "Travel tip", level: 3 }),
        block("text", { text: "Install your eSIM at home over Wi-Fi, then switch it on when you land. That's it." }),
        block("social", { style: "mono" }),
        block("footer"),
      ],
    }),
  },
  {
    key: "banner", category: "banner", subject: "Summer is calling, {{first_name|traveller}}",
    preheader: "Stay connected wherever the sun takes you.",
    design: () => ({
      settings: S({ background: "#FFFBEB", button_color: "#EA580C", link_color: "#C2410C", heading_color: "#431407", radius: 24, padding: 20 }),
      blocks: [
        block("hero", { eyebrow: "Summer 2027", title: "Sun, sea\nand signal.", subtitle: "Europe 10 GB for €19.", button_label: "Book my data", background: "#7C2D12", gradient: "#F59E0B", min_height: 380, title_size: 44, padding_top: 0, inset: 0 }),
        block("button", { label: "See every summer deal", size: "md", radius: 999 }),
        block("footer"),
      ],
    }),
  },
  {
    key: "announcement", category: "announcement", subject: "An update about your service",
    preheader: "Something you should know.",
    design: () => ({
      settings: S({ background: "#F8FAFC", button_color: "#2563EB", radius: 10 }),
      blocks: [
        block("header", { align: "left" }),
        block("heading", { text: "An update for you", level: 1 }),
        block("text", { text: "Hi {{first_name|there}},\n\nFrom **1 January** we are improving our network in Europe. You don't need to do anything: your eSIM keeps working as before.\n\nIf you have questions, just reply to this email." }),
        block("button", { label: "Read more", align: "left" }),
        block("footer"),
      ],
    }),
  },
];

export const defaultAudience = (): Audience => ({
  tenant_ids: [], status: "all", customer: [], countries: [], tags: [], exclude_tags: [], sources: [], languages: [], contact_ids: [],
});

/** A browser-side CSV reader: handles quotes, commas, semicolons and tabs. */
export function parseCsv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = [",", ";", "\t"].map((s) => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

export const IMPORT_FIELDS = ["email", "full_name", "first_name", "last_name", "phone", "country", "language", "tags", "subscribed", "extra"] as const;

/** Where a contact stands as a customer: never bought, a live plan, or plans that ended. */
export const CUSTOMER_STATES = ["active", "expired", "none"] as const;

/** A column header as the key of an extra detail ("Plan bought" -> "plan_bought"). */
export const attrKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

/** Largest file the import takes, and how many rows go to the server at a time. */
export const IMPORT_MAX = 100_000;
export const IMPORT_CHUNK = 5_000;

/** Guess which column is which from the header row. */
export function guessColumn(header: string): (typeof IMPORT_FIELDS)[number] | "" {
  const h = header.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const map: Record<string, (typeof IMPORT_FIELDS)[number]> = {
    email: "email", e_mail: "email", mail: "email", correo: "email",
    full_name: "full_name", fullname: "full_name", name: "full_name", contact_name: "full_name", customer_name: "full_name", nombre_completo: "full_name", display_name: "full_name",
    first_name: "first_name", firstname: "first_name", nombre: "first_name", given_name: "first_name",
    last_name: "last_name", lastname: "last_name", surname: "last_name", apellido: "last_name", apellidos: "last_name",
    phone: "phone", mobile: "phone", telefono: "phone", teléfono: "phone", msisdn: "phone",
    country: "country", pais: "country", país: "country", country_code: "country",
    language: "language", lang: "language", idioma: "language",
    tags: "tags", tag: "tags", etiquetas: "tags", segment: "tags",
    subscribed: "subscribed", opt_in: "subscribed", consent: "subscribed", marketing: "subscribed",
  };
  // Any other column is kept as an extra detail of the contact.
  return map[h] ?? (attrKey(header) ? "extra" : "");
}
