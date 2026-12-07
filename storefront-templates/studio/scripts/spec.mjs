/**
 * Studio's builder spec: the blocks, theme, block style, pages and starter layouts that KK BSS's
 * drag-and-drop builder offers for this template. `npm run manifest` writes it into
 * public/storefront.json (the "builder" section); the template reads the same file for defaults.
 */

const f = (type) => (key, label, def, extra = {}) => ({ key, label, type, ...(def !== undefined ? { default: def } : {}), ...extra });
const text = f("text");
const area = f("textarea");
const url = f("url");
const color = f("color");
const bool = f("boolean");
const num = f("number");
const image = f("image");
const pick = (key, label, options, def, extra = {}) => ({ key, label, type: "select", options, default: def, ...extra });
const icon = (key, label, def) => ({ key, label, type: "icon", options: ICONS, default: def });
const list = (key, label, fields, extra = {}) => ({ key, label, type: "list", fields, max_items: 12, ...extra });

export const ICONS = [
  "bolt", "check", "globe", "shield", "phone", "wifi", "clock", "star", "heart", "gift", "tag", "lock",
  "support", "plane", "map", "card", "leaf", "sparkles", "chat", "qr", "signal", "infinity", "coins", "smile",
];
const CONTINENTS = ["Europe", "Asia", "North America", "South America", "Africa", "Oceania"];

const theme = [
  color("color_primary", "Main colour", "#2563EB", { group: "Colours" }),
  color("color_accent", "Accent colour", "#F59E0B", { group: "Colours" }),
  color("color_bg", "Page background", "#FFFFFF", { group: "Colours" }),
  color("color_surface", "Panels and cards", "#F4F6FB", { group: "Colours" }),
  color("color_text", "Text", "#0F172A", { group: "Colours" }),
  color("color_muted", "Quiet text", "#5B6479", { group: "Colours" }),
  color("color_dark", "Dark sections", "#0B1220", { group: "Colours" }),
  pick("font_heading", "Headings font", ["jakarta", "inter", "outfit", "space", "fraunces", "system"], "jakarta", { group: "Text" }),
  pick("font_body", "Body font", ["jakarta", "inter", "outfit", "space", "fraunces", "system"], "inter", { group: "Text" }),
  pick("heading_weight", "Headings weight", ["500", "600", "700", "800"], "700", { group: "Text" }),
  num("base_size", "Text size", 16, { group: "Text", min: 14, max: 19, step: 1, unit: "px" }),
  pick("heading_case", "Headings case", ["normal", "uppercase"], "normal", { group: "Text" }),
  num("radius", "Corner rounding", 14, { group: "Shapes", min: 0, max: 32, step: 1, unit: "px" }),
  pick("button_shape", "Button shape", ["rounded", "pill", "square"], "rounded", { group: "Shapes" }),
  pick("button_style", "Button look", ["solid", "gradient", "outline"], "solid", { group: "Shapes" }),
  pick("shadow", "Shadows", ["none", "soft", "strong"], "soft", { group: "Shapes" }),
  num("content_width", "Page width", 1180, { group: "Layout", min: 960, max: 1440, step: 20, unit: "px" }),
  pick("spacing", "Space between sections", ["compact", "comfortable", "airy"], "comfortable", { group: "Layout" }),
  bool("motion", "Animate sections as they scroll in", true, { group: "Layout" }),
  text("page_title", "Browser tab title", undefined, { group: "Shop", help: "Empty: the shop's name and “eSIM plans”." }),
  area("seo_description", "Search engine description", undefined, { group: "Shop", max_length: 300 }),
];

const style = [
  pick("bg", "Background", ["none", "surface", "primary", "accent", "dark", "gradient", "color", "image"], "none"),
  color("bg_color", "Background colour", undefined, { help: "With the background set to Colour or Gradient." }),
  image("bg_image", "Background picture", undefined, { help: "With the background set to Picture." }),
  num("overlay", "Darken the picture", 40, { min: 0, max: 90, step: 5, unit: "%" }),
  pick("text", "Text colour", ["auto", "light", "dark"], "auto"),
  pick("pad_top", "Space above", ["none", "s", "m", "l", "xl"], "m"),
  pick("pad_bottom", "Space below", ["none", "s", "m", "l", "xl"], "m"),
  pick("width", "Width", ["narrow", "normal", "wide", "full"], "normal"),
  pick("align", "Alignment", ["left", "center"], "left"),
  pick("animate", "Entrance", ["none", "fade", "rise", "zoom", "slide"], "rise"),
  pick("hide_on", "Hide on", ["none", "phone", "desktop"], "none"),
  text("anchor", "Link name", undefined, { help: "Lets a button or menu link jump here with #name.", max_length: 40 }),
];

const btn = (p, label, def, link) => [text(`${p}label`, label, def), url(`${p}url`, `${label} link`, link)];

const blocks = [
  // ---------------------------------------------------------------- header and footer
  {
    type: "announcement", label: "Announcement bar", group: "Header and footer", icon: "megaphone", places: ["top"], max: 1,
    description: "A slim bar above the header for a promo code, news or a phone number.",
    fields: [
      icon("icon", "Icon", "gift"), text("text", "Text", "New here? Take 10% off your first eSIM with code WELCOME10", { max_length: 160 }),
      ...btn("link_", "Link", "Shop now", "#/destinations"), bool("closable", "Visitors can close it", true),
    ],
  },
  {
    type: "header", label: "Header and menu", group: "Header and footer", icon: "panel-top", places: ["top"], max: 1,
    description: "Your logo, menu links, sign-in and a button. Stays on every page.",
    fields: [
      pick("layout", "Layout", ["logo_left", "logo_center", "menu_right"], "logo_left"),
      bool("show_name", "Show the shop's name next to the logo", false),
      num("logo_height", "Logo height", 36, { min: 20, max: 80, unit: "px" }),
      list("links", "Menu links", [text("label", "Label"), url("url", "Link")], {
        default: [{ label: "Destinations", url: "#/destinations" }, { label: "How it works", url: "#how" }, { label: "Help", url: "#help" }],
      }),
      bool("show_pages", "Add my own pages to the menu", true),
      bool("show_account", "Show Sign in / My account", true),
      ...btn("button_", "Button", "Shop plans", "#/destinations"),
      bool("sticky", "Stays at the top when scrolling", true),
      bool("transparent", "See-through over the first section", false),
    ],
  },
  {
    type: "footer", label: "Footer", group: "Header and footer", icon: "panel-bottom", places: ["bottom"], max: 1,
    description: "Logo, a few words about you, link columns, social links and the legal line.",
    fields: [
      area("about", "About the shop", "Travel eSIMs with fair prices and real people on support, in more than a hundred countries.", { max_length: 400 }),
      list("links", "Links", [text("column", "Column"), text("label", "Label"), url("url", "Link")], {
        max_items: 24,
        default: [
          { column: "Shop", label: "All destinations", url: "#/destinations" }, { column: "Shop", label: "My account", url: "#/account" },
          { column: "Help", label: "Questions", url: "#help" }, { column: "Legal", label: "Terms", url: "https://example.com/terms" },
          { column: "Legal", label: "Privacy", url: "https://example.com/privacy" },
        ],
      }),
      list("social", "Social links", [{ key: "network", label: "Network", type: "select", options: ["instagram", "facebook", "x", "tiktok", "youtube", "linkedin", "whatsapp"] }, url("url", "Link")]),
      bool("show_contact", "Show the support email", true),
      text("legal", "Legal name", undefined, { help: "Empty: the shop's name." }),
      bool("show_payments", "Show “Secure payments” line", true),
    ],
  },
  // ---------------------------------------------------------------- basics
  {
    type: "hero", label: "Hero", group: "Basics", icon: "sparkles", places: ["page"],
    description: "The big first section: headline, text, buttons, a picture and the plan finder.",
    fields: [
      text("eyebrow", "Small line above", "Travel eSIM", { max_length: 60 }),
      area("title", "Headline", "Land, switch on, stay connected.", { max_length: 140 }),
      area("subtitle", "Text under the headline", "Data plans in 190+ destinations. Delivered by email in seconds, no roaming bills.", { max_length: 300 }),
      ...btn("button_", "Button", "Find your plan", "#/destinations"), ...btn("button2_", "Second button", "How it works", "#how"),
      bool("show_search", "Show the plan finder", true),
      list("ticks", "Tick lines", [text("text", "Text")], { max_items: 4, default: [{ text: "Instant QR delivery" }, { text: "Keep your WhatsApp number" }, { text: "No contract" }] }),
      image("image", "Picture"),
      pick("media", "Picture place", ["right", "left", "behind", "none"], "right"),
      pick("height", "Height", ["auto", "tall", "screen"], "auto"),
    ],
  },
  {
    type: "heading", label: "Heading", group: "Basics", icon: "heading",
    description: "A title with a small line above and text below, to open a part of the page.",
    fields: [text("eyebrow", "Small line above"), area("title", "Title", "A title for this part", { max_length: 160 }), area("subtitle", "Text"), pick("size", "Size", ["s", "m", "l", "xl"], "l")],
  },
  {
    type: "text", label: "Text", group: "Basics", icon: "pilcrow",
    description: "Paragraphs with **bold**, lists (lines starting with -) and [links](https://…).",
    fields: [text("title", "Title"), area("body", "Text", "Write something about your shop here.\n\n- Short paragraphs read best\n- **Bold** what matters", { max_length: 8000 }), pick("columns", "Columns", ["1", "2"], "1")],
  },
  {
    type: "image", label: "Picture", group: "Basics", icon: "image",
    description: "One picture, with a caption and a link.",
    fields: [image("image", "Picture"), text("alt", "Describe it (for screen readers)"), text("caption", "Caption"), url("link", "Link"),
      pick("ratio", "Shape", ["auto", "16:9", "4:3", "1:1", "21:9"], "16:9"), bool("rounded", "Rounded corners", true)],
  },
  {
    type: "image_text", label: "Picture and text", group: "Basics", icon: "layout-panel-left",
    description: "A picture beside a title, text and a button.",
    fields: [image("image", "Picture"), pick("side", "Picture side", ["left", "right"], "left"), text("eyebrow", "Small line above"),
      area("title", "Title", "Made for travellers"), area("body", "Text", "Buy before you fly, install in a minute and switch on when you land. Your home SIM stays in your phone.", { max_length: 2000 }),
      ...btn("button_", "Button", "", ""), pick("ratio", "Picture shape", ["4:3", "1:1", "3:4", "16:9"], "4:3")],
  },
  {
    type: "video", label: "Video", group: "Basics", icon: "play",
    description: "A YouTube or Vimeo video, or an .mp4 link.",
    fields: [url("url", "Video link", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"), text("title", "Title"), pick("ratio", "Shape", ["16:9", "4:3", "1:1", "9:16"], "16:9")],
  },
  {
    type: "buttons", label: "Buttons", group: "Basics", icon: "mouse-pointer-click",
    description: "One or more buttons in a row.",
    fields: [list("items", "Buttons", [text("label", "Label"), url("url", "Link"), { key: "look", label: "Look", type: "select", options: ["main", "second", "link"] }], {
      max_items: 4, default: [{ label: "Browse destinations", url: "#/destinations", look: "main" }],
    })],
  },
  {
    type: "spacer", label: "Space or line", group: "Basics", icon: "separator-horizontal",
    description: "Empty space between sections, with a line if you like.",
    fields: [num("size", "Height", 48, { min: 8, max: 240, step: 8, unit: "px" }), pick("line", "Line", ["none", "line", "dots"], "none")],
  },
  // ---------------------------------------------------------------- shop
  {
    type: "search", label: "Plan finder", group: "Shop", icon: "search",
    description: "A search box for destinations, with popular picks under it.",
    fields: [text("title", "Title", "Where are you going?"), text("placeholder", "Hint in the box", "Search 190+ destinations"), bool("show_popular", "Show popular destinations", true), pick("look", "Look", ["card", "bar"], "card")],
  },
  {
    type: "destinations", label: "Destinations", group: "Shop", icon: "globe",
    description: "Countries with their lowest price: popular ones, your picks, a continent or all.",
    fields: [
      text("title", "Title", "Popular destinations"), text("subtitle", "Text"),
      pick("source", "Which countries", ["popular", "picked", "continent", "all"], "popular"),
      text("countries", "Countries (codes)", undefined, { help: "With “picked”: country codes or names, separated by commas, e.g. JP, US, FR." }),
      pick("continent", "Continent", CONTINENTS, "Europe"),
      num("count", "How many", 8, { min: 1, max: 48 }), num("columns", "Columns", 4, { min: 2, max: 6 }),
      pick("look", "Look", ["cards", "tiles", "list", "flags"], "cards"), bool("show_price", "Show the lowest price", true),
      text("more_label", "Link to all", "See all destinations"),
    ],
  },
  {
    type: "continents", label: "Coverage by continent", group: "Shop", icon: "map",
    description: "Tabs per continent with each country's lowest price.",
    fields: [text("title", "Title", "Coverage on every continent"), num("per_tab", "Countries per tab", 16, { min: 4, max: 60 })],
  },
  {
    type: "plans", label: "Plans", group: "Shop", icon: "credit-card",
    description: "Plan cards from a country or a catalogue, with a buy button.",
    fields: [
      text("title", "Title", "Plans for Japan"), pick("source", "Plans from", ["country", "catalogue"], "country"),
      { key: "country", label: "Country", type: "country", default: "JP" }, { key: "catalogue", label: "Catalogue", type: "catalogue" },
      num("count", "How many", 4, { min: 1, max: 12 }), pick("look", "Look", ["cards", "rows"], "cards"),
      pick("highlight", "Highlight", ["best_value", "popular", "none"], "best_value"), text("buy_label", "Buy button", "Buy now"),
    ],
  },
  {
    type: "catalogues", label: "Regional and global packs", group: "Shop", icon: "layers",
    description: "Your catalogues covering many countries, with their plans from the lowest price.",
    fields: [text("title", "Title", "One eSIM, many countries"), pick("kind", "Which", ["regional_global", "regional", "global", "all"], "regional_global"), num("count", "How many", 3, { min: 1, max: 12 })],
  },
  {
    type: "offers", label: "Offers", group: "Shop", icon: "badge-percent",
    description: "The offers running now (set under Promotions), with codes and countdowns.",
    fields: [text("title", "Title", "Offers this week"), pick("look", "Look", ["ticket", "elegant", "detailed", "compact", "minimal"], "ticket"), bool("animate", "Motion", true)],
  },
  {
    type: "wallet", label: "Tokens wallet", group: "Shop", icon: "coins",
    description: "Your token packs and a link to top up. Shows only when tokens are on.",
    fields: [text("title", "Title", "Top up once, travel more"), area("text", "Text", "Buy credits in advance, get bonus credits on bigger packs and pay for any plan in one tap."), text("button_label", "Button", "Top up my wallet")],
  },
  {
    type: "account_cta", label: "Sign-in prompt", group: "Shop", icon: "user-round",
    description: "Invites customers to sign in to see their eSIMs, orders and wallet.",
    fields: [text("title", "Title", "Your eSIMs in one place"), area("text", "Text", "Sign in with your email to see your plans, data left and orders. No password needed."), text("button_label", "Button", "Sign in")],
  },
  {
    type: "destination_list", label: "All destinations", group: "Shop", icon: "list", places: ["page"], pages: ["destinations"], core: true,
    description: "The list of every destination with a search box (this page's main part).",
    fields: [text("title", "Title", "Pick your destination"), text("placeholder", "Hint in the box", "Search countries"), pick("group", "Group", ["none", "continent"], "continent"), bool("show_price", "Show the lowest price", true)],
  },
  {
    type: "country_plans", label: "A country's plans", group: "Shop", icon: "smartphone", places: ["page"], pages: ["country"], core: true,
    description: "The plans of the country a customer picked (this page's main part).",
    fields: [text("title", "Title", "{country} eSIM", { help: "{country} becomes the country's name." }), text("lead", "Text", "Prepaid data plans. Instant delivery. No contract."),
      bool("show_offers", "Show running offers", true), pick("look", "Look", ["cards", "rows"], "cards"), text("buy_label", "Buy button", "Buy now"),
      area("note", "Small print", "Prices include all taxes. Your plan starts when you first connect at your destination.")],
  },
  // ---------------------------------------------------------------- trust
  {
    type: "features", label: "Features", group: "Trust", icon: "grid-2x2",
    description: "Reasons to buy: an icon, a title and a line each.",
    fields: [
      text("title", "Title", "Why travellers choose us"), text("subtitle", "Text"),
      list("items", "Items", [{ key: "icon", label: "Icon", type: "icon", options: ICONS }, text("title", "Title"), area("text", "Text")], {
        default: [
          { icon: "bolt", title: "Fast local networks", text: "4G and 5G on the best network wherever you land." },
          { icon: "qr", title: "Live in minutes", text: "Scan a QR code and you're online. No store visit." },
          { icon: "support", title: "Help, day and night", text: "Real people on chat and email, every day." },
          { icon: "shield", title: "No contract", text: "Pay once per trip. Nothing renews behind your back." },
        ],
      }),
      num("columns", "Columns", 4, { min: 2, max: 4 }), pick("look", "Look", ["cards", "plain", "side"], "cards"),
    ],
  },
  {
    type: "steps", label: "How it works", group: "Trust", icon: "list-ordered",
    description: "Numbered steps from buying to being online.",
    fields: [
      text("title", "Title", "Online in three steps"),
      list("items", "Steps", [text("title", "Title"), area("text", "Text")], {
        max_items: 6,
        default: [
          { title: "Pick a plan", text: "Choose your destination and how much data you need." },
          { title: "Scan the QR code", text: "It arrives by email in seconds. Install it before you fly." },
          { title: "Land and connect", text: "Switch the eSIM on when you arrive. That's it." },
        ],
      }),
      pick("look", "Look", ["numbers", "line"], "numbers"),
    ],
  },
  {
    type: "stats", label: "Numbers", group: "Trust", icon: "chart-no-axes-column",
    description: "A few big numbers: countries, customers, rating.",
    fields: [list("items", "Numbers", [text("value", "Number"), text("label", "Label")], {
      max_items: 5, default: [{ value: "190+", label: "destinations" }, { value: "2M", label: "travellers" }, { value: "4.8★", label: "average rating" }, { value: "24/7", label: "support" }],
    })],
  },
  {
    type: "testimonials", label: "Reviews", group: "Trust", icon: "quote",
    description: "What customers say, with stars.",
    fields: [
      text("title", "Title", "Loved by travellers"),
      list("items", "Reviews", [area("quote", "Review"), text("name", "Name"), text("detail", "Trip or place"), { key: "rating", label: "Stars", type: "number", min: 1, max: 5 }], {
        default: [
          { quote: "Worked the moment we landed in Tokyo. Setup took two minutes.", name: "Maya", detail: "Japan, 2 weeks", rating: 5 },
          { quote: "So much cheaper than roaming, and support answered in minutes.", name: "Tom", detail: "Italy and France", rating: 5 },
          { quote: "I travel monthly for work. This is the only eSIM I use now.", name: "Priya", detail: "Business traveller", rating: 5 },
        ],
      }),
      pick("look", "Look", ["cards", "quote"], "cards"),
    ],
  },
  {
    type: "faq", label: "Questions", group: "Trust", icon: "circle-help",
    description: "Questions and answers that open on click.",
    fields: [
      text("title", "Title", "Questions, answered"),
      list("items", "Questions", [text("q", "Question"), area("a", "Answer")], {
        max_items: 30,
        default: [
          { q: "Which phones work with eSIM?", a: "Most recent iPhone, Samsung Galaxy and Google Pixel models. The phone must be unlocked." },
          { q: "When does my plan start?", a: "When your phone first connects to a network at your destination, not when you buy it." },
          { q: "Can I keep my WhatsApp number?", a: "Yes. WhatsApp keeps your number; the eSIM only carries the data." },
          { q: "What if it doesn't work?", a: "Contact us and we'll fix it or refund you." },
        ],
      }),
      pick("look", "Look", ["list", "two_columns"], "list"), bool("open_first", "First one open", false),
    ],
  },
  {
    type: "logos", label: "Logos", group: "Trust", icon: "award",
    description: "Partners, networks or press that mention you.",
    fields: [text("title", "Title", "As seen in"), list("items", "Logos", [image("image", "Logo"), text("name", "Name"), url("url", "Link")], {
      default: [{ name: "Travel Weekly" }, { name: "Nomad List" }, { name: "TechRadar" }, { name: "Lonely Planet" }],
    }), bool("grey", "Grey until hovered", true)],
  },
  {
    type: "cta", label: "Call to action", group: "Trust", icon: "megaphone",
    description: "A bold band with a title, text and a button.",
    fields: [area("title", "Title", "Ready for your next trip?"), area("text", "Text", "Get your eSIM in two minutes and land connected."), ...btn("button_", "Button", "Find your plan", "#/destinations"), text("code", "Promo code to show"), pick("look", "Look", ["band", "card", "split"], "card"), image("image", "Picture")],
  },
  {
    type: "countdown", label: "Countdown", group: "Trust", icon: "timer",
    description: "Counts down to the end of a sale. Hides itself once it's over.",
    fields: [text("title", "Title", "Black Friday ends in"), text("ends", "Ends at", "2026-12-31T23:59", { help: "Year-month-day and time, e.g. 2026-12-31T23:59 (the visitor's time)." }), text("text", "Text", "Up to 30% off every plan."), ...btn("button_", "Button", "Shop the sale", "#/destinations")],
  },
  {
    type: "contact", label: "Contact", group: "Trust", icon: "mail",
    description: "How to reach you: email, phone, WhatsApp and opening hours.",
    fields: [text("title", "Title", "We're here to help"), area("text", "Text", "Questions before or after you buy? Write to us."), f("email")("email", "Email", undefined, { help: "Empty: the shop's support email." }), f("phone")("phone", "Phone"), f("phone")("whatsapp", "WhatsApp number"), text("hours", "Opening hours", "Every day, 24 hours")],
  },
];

const P = (type, props = {}, style = {}) => ({ type, props, style });

const travelTheme = { color_primary: "#0EA5E9", color_accent: "#F97316", color_surface: "#F0F7FC", color_dark: "#0B2540", font_heading: "jakarta", font_body: "inter", radius: 18, button_shape: "pill" };
const commonPages = (home) => [
  { key: "home", blocks: home },
  { key: "destinations", blocks: [P("destination_list"), P("cta", { look: "band" }, { bg: "dark", align: "center" })] },
  { key: "country", blocks: [P("country_plans"), P("steps", {}, { bg: "surface", align: "center" }), P("faq", {}, { width: "narrow" })] },
  { key: "custom", slug: "about", title: "About us", nav: false, blocks: [P("heading", { title: "About us", subtitle: "Who we are and why we started." }, { align: "center" }), P("text"), P("contact", {}, { bg: "surface" })] },
];

const presets = [
  {
    key: "travel", name: "Travel", description: "Bright and friendly: big hero with the plan finder, popular countries, reviews.",
    layout: {
      theme: travelTheme,
      top: [P("announcement", {}, { bg: "dark", pad_top: "none", pad_bottom: "none" }), P("header")],
      bottom: [P("footer", {}, { bg: "dark" })],
      pages: commonPages([
        P("hero", {}, { bg: "surface", pad_top: "l", pad_bottom: "l", animate: "fade" }),
        P("destinations", {}, {}),
        P("offers"),
        P("features", {}, { bg: "surface", align: "center" }),
        P("steps", {}, { anchor: "how", align: "center" }),
        P("stats", {}, { bg: "primary", align: "center" }),
        P("testimonials", {}, { align: "center" }),
        P("faq", {}, { anchor: "help", width: "narrow" }),
        P("cta", {}, {}),
      ]),
    },
  },
  {
    key: "operator", name: "Operator", description: "Bold mobile-operator style: dark hero, deal cards, coverage tabs, wallet.",
    layout: {
      theme: { color_primary: "#6D28D9", color_accent: "#F43F5E", color_surface: "#F5F3FF", color_dark: "#140A33", font_heading: "outfit", font_body: "outfit", heading_weight: "800", radius: 12, button_style: "gradient", shadow: "strong" },
      top: [P("announcement", { icon: "tag" }, { bg: "accent", pad_top: "none", pad_bottom: "none" }), P("header", { layout: "menu_right" })],
      bottom: [P("footer", {}, { bg: "dark" })],
      pages: commonPages([
        P("hero", { eyebrow: "5G in 190+ countries", title: "Unlimited places.\nOne smart eSIM.", media: "none" }, { bg: "dark", pad_top: "xl", pad_bottom: "xl", align: "center" }),
        P("destinations", { title: "Top travel deals", look: "tiles", count: 4 }, {}),
        P("countdown", {}, { bg: "accent", align: "center" }),
        P("continents", {}, { bg: "surface", align: "center" }),
        P("catalogues"),
        P("wallet", {}, { bg: "dark" }),
        P("features", { look: "side", columns: 2 }, { anchor: "how" }),
        P("faq", { look: "two_columns" }, { anchor: "help", bg: "surface" }),
      ]),
    },
  },
  {
    key: "minimal", name: "Minimal", description: "Quiet and elegant: serif headlines, lots of white space, one accent colour.",
    layout: {
      theme: { color_primary: "#111827", color_accent: "#B45309", color_surface: "#FAF7F2", color_dark: "#1C1917", font_heading: "fraunces", font_body: "inter", heading_weight: "500", radius: 4, button_shape: "square", button_style: "outline", shadow: "none", spacing: "airy" },
      top: [P("header", { layout: "logo_center", button_label: "" })],
      bottom: [P("footer", { show_payments: false }, { bg: "surface" })],
      pages: commonPages([
        P("hero", { eyebrow: "", title: "Travel light.\nStay connected.", media: "none", button2_label: "" }, { align: "center", pad_top: "xl", pad_bottom: "l", width: "narrow" }),
        P("destinations", { look: "list", columns: 3, count: 9, title: "Where to next" }, {}),
        P("image_text", { side: "right" }, { bg: "surface" }),
        P("steps", { look: "line" }, { anchor: "how" }),
        P("testimonials", { look: "quote", title: "" }, { align: "center", bg: "surface" }),
        P("faq", {}, { anchor: "help", width: "narrow" }),
      ]),
    },
  },
];

export const builder = {
  pages: [
    { key: "home", label: "Home", route: "#/" },
    { key: "destinations", label: "All destinations", route: "#/destinations", core: "destination_list" },
    { key: "country", label: "A country's plans", route: "#/d/{country}", core: "country_plans" },
  ],
  custom_pages: 12,
  theme,
  style,
  blocks,
  presets,
};
