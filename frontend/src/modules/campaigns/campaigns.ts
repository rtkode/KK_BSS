import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";
import { type Block, type BlockType, type DesignSettings, type Props } from "./render";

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
  { key: "noir", hero: ["#0A0A0A", "#1C1917"], settings: { background: "#0B0B0C", content_background: "#121212", font: "montserrat", heading_font: "playfair-display", heading_weight: 600, button_caps: true, button_color: "#C9A45C", button_text_color: "#0B0B0C", link_color: "#C9A45C", heading_color: "#F5E6C8", text_color: "#BDB6A8", radius: 0 } },
  { key: "ivory", hero: ["#2B241C", "#4A3B2A"], settings: { background: "#EFE8DC", content_background: "#FFFDF8", font: "manrope", heading_font: "cormorant-garamond", heading_weight: 600, button_caps: true, button_color: "#1F1A14", button_text_color: "#F7F1E6", link_color: "#A07A3F", heading_color: "#1F1A14", text_color: "#5B5247", radius: 0 } },
  { key: "emerald", hero: ["#0B231D", "#174A3D"], settings: { background: "#0E2A23", content_background: "#FBF8F1", font: "dm-sans", heading_font: "fraunces", heading_weight: 600, button_caps: true, button_color: "#0E2A23", button_text_color: "#F3EAD7", link_color: "#9C7A3C", heading_color: "#0E2A23", text_color: "#4A524E", radius: 0 } },
  { key: "sapphire", hero: ["#081428", "#1D3461"], settings: { background: "#E9EDF3", content_background: "#FFFFFF", font: "inter", heading_font: "dm-serif-display", heading_weight: 400, button_caps: true, button_color: "#0B1A33", button_text_color: "#F1E6CF", link_color: "#A8874A", heading_color: "#0B1A33", text_color: "#4B5563", radius: 0 } },
  { key: "bordeaux", hero: ["#2E0712", "#6B1428"], settings: { background: "#F3E9E6", content_background: "#FFFBFA", font: "raleway", heading_font: "playfair-display", heading_weight: 500, button_caps: true, button_color: "#4A0E1C", button_text_color: "#FBEDEA", link_color: "#B76E79", heading_color: "#4A0E1C", text_color: "#5E4B4E", radius: 0 } },
  { key: "midnight", hero: ["#0B0B14", "#1E1B4B"], settings: { background: "#07070D", content_background: "#0F0F1A", font: "inter", heading_font: "sora", heading_weight: 700, button_caps: true, button_color: "#FFFFFF", button_text_color: "#0A0A14", link_color: "#A78BFA", heading_color: "#FFFFFF", text_color: "#A6A6BA", radius: 0 } },
  { key: "sand", hero: ["#3A322B", "#6B5B4B"], settings: { background: "#ECE6DD", content_background: "#FFFFFF", font: "work-sans", heading_font: "eb-garamond", heading_weight: 500, button_caps: true, button_color: "#2B2622", button_text_color: "#F4EFE8", link_color: "#8C6E4E", heading_color: "#2B2622", text_color: "#5C554E", radius: 0 } },
  { key: "riviera", hero: ["#0B3A52", "#1E7A93"], settings: { background: "#E6EEF0", content_background: "#FFFFFF", font: "montserrat", heading_font: "playfair-display", heading_weight: 600, button_caps: true, button_color: "#0E3445", button_text_color: "#FFF6EA", link_color: "#B5824A", heading_color: "#0E3445", text_color: "#4E626B", radius: 0 } },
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
