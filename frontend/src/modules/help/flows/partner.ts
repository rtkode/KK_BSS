import {
  Activity, AlarmClock, ArrowLeftRight, BadgePercent, Banknote, Bell, BookOpen, Building2, CardSim, CheckCheck, Coins, CreditCard, Cpu, EyeOff, FileText,
  Globe2, Handshake, KeyRound, LayoutTemplate, Lock, Mail, MapPin, Network, Package, Palette, PauseCircle, Phone, Plus, Power, QrCode, Receipt, RefreshCw,
  Settings2, ShieldCheck, ShoppingCart, Smartphone, Store, Tag, TrendingUp, Truck, Undo2, User, UserCog, UserPlus, Wallet, Warehouse, Webhook,
} from "lucide-react";
import type { Flow, FlowNode } from "./types";

const above: FlowNode = { id: "above", icon: Building2, hue: "indigo" };
const partner: FlowNode = { id: "partner", icon: Network, hue: "violet" };
const customer: FlowNode = { id: "customer", icon: User, hue: "sky" };
const shop: FlowNode = { id: "shop", icon: Store, hue: "rose" };
const NETWORK = { to: "/network", any: ["tenants.view"] };
const CATALOGUES = { to: "/catalogues", any: ["catalogue.view"] };
const MVNO = { to: "/mvno/subscribers", any: ["mvno.view"] };
const SHOPS = { to: "/storefronts", any: ["storefront.view"] };
const PAY = { to: "/payments", any: ["payments.view", "payments.gateways"] };
const INVOICES = { to: "/accounts/invoices", any: ["tenants.view"] };
const WALLETS = { to: "/wallets", any: ["wallet.view"] };
const RESELLERS = { to: "/resellers", any: ["tenants.view"] };

const onboarding: Flow = {
  key: "onboarding", icon: UserPlus, hue: "indigo",
  steps: [
    {
      id: "create", icon: UserPlus, open: { to: "/network/new", any: ["tenants.manage"] },
      nodes: [above, { ...partner, words: "draft" }, { id: "locked", icon: Lock, hue: "amber" }],
      links: [{ from: "above", to: "partner", carry: Plus }, { from: "partner", to: "locked" }],
    },
    {
      id: "business", icon: Settings2,
      nodes: [partner, { id: "travelSims", icon: Globe2, hue: "sky", words: "travelWhat" }, { id: "mvno", icon: Phone, hue: "violet", words: "mvnoWhat" }, { id: "retail", icon: Store, hue: "rose", words: "retailWhat" }],
      links: [{ from: "partner", to: "travelSims" }, { from: "partner", to: "mvno" }, { from: "partner", to: "retail" }],
    },
    {
      id: "details", icon: Building2,
      nodes: [
        { id: "market", icon: MapPin, hue: "sky", items: ["country", "currency"] }, { id: "company", icon: Building2, hue: "orange", items: ["legalName", "address"] },
        { id: "peopleBox", icon: UserCog, hue: "violet", items: ["firstAdmin", "contacts"] },
      ],
      links: [{ from: "market", to: "company" }, { from: "company", to: "peopleBox" }],
    },
    {
      id: "terms", icon: Banknote,
      nodes: [{ id: "terms", icon: Banknote, hue: "emerald" }, { id: "postpaid", icon: Receipt, hue: "indigo", words: "postpaidHow" }, { id: "wallet", icon: Wallet, hue: "amber", words: "walletHow" }],
      links: [{ from: "terms", to: "postpaid" }, { from: "terms", to: "wallet" }],
    },
    {
      id: "access", icon: ShieldCheck, note: true,
      nodes: [above, { id: "access", icon: ShieldCheck, hue: "teal", items: ["full", "viewOnly", "off"] }, partner],
      links: [{ from: "above", to: "access" }, { from: "access", to: "partner" }],
    },
    {
      id: "activate", icon: Power, open: NETWORK,
      nodes: [
        { id: "checks", icon: CheckCheck, hue: "teal", items: ["details", "supplier", "rateCard"] }, { id: "active", icon: Power, hue: "emerald", toggle: true },
        { id: "welcome", icon: Mail, hue: "sky" }, { id: "signsIn", icon: KeyRound, hue: "violet", tick: true },
      ],
      links: [{ from: "checks", to: "active" }, { from: "active", to: "welcome", carry: Mail }, { from: "welcome", to: "signsIn" }],
    },
  ],
};

const supply: Flow = {
  key: "supply", icon: Truck, hue: "orange",
  steps: [
    {
      id: "assign", icon: Truck, note: true, open: NETWORK,
      nodes: [above, { id: "supplierA", icon: Truck, hue: "orange", tick: true }, { id: "supplierB", icon: Truck, hue: "amber", tick: true }, partner],
      links: [{ from: "above", to: "supplierA" }, { from: "above", to: "supplierB" }, { from: "supplierA", to: "partner" }, { from: "supplierB", to: "partner" }],
    },
    {
      id: "allocate", icon: Warehouse, open: { to: "/inventory", any: ["inventory.view"] },
      nodes: [{ id: "mainStock", icon: Warehouse, hue: "sky", meter: 80 }, { id: "partnerStock", icon: CardSim, hue: "violet", meter: 40 }],
      links: [{ from: "mainStock", to: "partnerStock", carry: CardSim, label: "simsGiven" }],
    },
    {
      id: "life", icon: CardSim,
      nodes: [{ id: "available", icon: CardSim, hue: "sky" }, { id: "assigned", icon: User, hue: "amber" }, { id: "inUse", icon: Activity, hue: "emerald", tick: true }],
      links: [{ from: "available", to: "assigned", label: "sold" }, { from: "assigned", to: "inUse", label: "installed" }],
    },
    {
      id: "withdraw", icon: Undo2,
      nodes: [{ id: "partnerStock", icon: CardSim, hue: "violet" }, { id: "record", icon: FileText, hue: "amber", words: "reasonKept" }, { id: "mainStock", icon: Warehouse, hue: "sky", tick: true }],
      links: [{ from: "partnerStock", to: "record", carry: CardSim, label: "unsoldSims" }, { from: "record", to: "mainStock", carry: CardSim }],
    },
  ],
};

const rates: Flow = {
  key: "rates", icon: Receipt, hue: "amber",
  steps: [
    {
      id: "cost", icon: Tag,
      nodes: [{ id: "supplierRates", icon: Truck, hue: "orange", value: "$0.0020 / MB" }, { id: "costColumn", icon: Tag, hue: "amber", words: "todaysCost" }],
      links: [{ from: "supplierRates", to: "costColumn", carry: Tag, label: "costIn" }],
    },
    {
      id: "margin", icon: TrendingUp, note: true, open: NETWORK,
      nodes: [{ id: "costColumn", icon: Tag, hue: "amber", value: "$0.0020" }, { id: "margin", icon: TrendingUp, hue: "indigo", value: "+ 20%" }, { id: "partnerPays", icon: Receipt, hue: "emerald", value: "$0.0024", tick: true }],
      links: [{ from: "costColumn", to: "margin" }, { from: "margin", to: "partnerPays" }],
    },
    {
      id: "use", icon: Power, open: { to: "/my-rate-card", any: ["tenants.view", "tenants.rates", "catalogue.view"] },
      nodes: [{ id: "rateCard", icon: Receipt, hue: "amber", toggle: true }, { id: "catalogues", icon: BookOpen, hue: "sky" }, { id: "invoices", icon: FileText, hue: "violet" }],
      links: [{ from: "rateCard", to: "catalogues" }, { from: "rateCard", to: "invoices" }],
    },
    {
      id: "change", icon: Bell,
      nodes: [{ id: "supplierRates", icon: Truck, hue: "orange", words: "rateMoved" }, { id: "alert", icon: Bell, hue: "rose" }, { id: "newVersion", icon: RefreshCw, hue: "indigo", words: "marginKept" }, { id: "partnerPays", icon: Receipt, hue: "emerald", tick: true }],
      links: [{ from: "supplierRates", to: "alert" }, { from: "alert", to: "newVersion", label: "updateRates" }, { from: "newVersion", to: "partnerPays" }],
    },
    {
      id: "chain", icon: Network,
      nodes: [{ id: "supplier", icon: Truck, hue: "orange", value: "$0.0020" }, { ...partner, value: "$0.0024" }, { id: "subPartner", icon: Network, hue: "teal", value: "$0.0030" }],
      links: [{ from: "supplier", to: "partner", label: "plusMargin", carry: TrendingUp }, { from: "partner", to: "subPartner", label: "plusMargin", carry: TrendingUp }],
    },
  ],
};

const catalogues: Flow = {
  key: "catalogues", icon: BookOpen, hue: "sky",
  steps: [
    {
      id: "kind", icon: BookOpen, open: { to: "/catalogues/new", any: ["catalogue.manage"] },
      nodes: [
        { id: "catalogue", icon: BookOpen, hue: "sky" }, { id: "single", icon: MapPin, hue: "rose", flags: ["jp"] },
        { id: "regional", icon: Globe2, hue: "violet", flags: ["fr", "it", "es"] }, { id: "global", icon: Globe2, hue: "emerald", flags: ["us", "in", "za", "au"] },
      ],
      links: [{ from: "catalogue", to: "single" }, { from: "catalogue", to: "regional" }, { from: "catalogue", to: "global" }],
    },
    {
      id: "bundles", icon: Package,
      nodes: [{ id: "catalogue", icon: BookOpen, hue: "sky", flags: ["jp"] }, { id: "small", icon: Package, hue: "teal", words: "ex1gb7" }, { id: "medium", icon: Package, hue: "indigo", words: "ex5gb30" }, { id: "big", icon: Package, hue: "violet", words: "exUnlimited" }],
      links: [{ from: "catalogue", to: "small" }, { from: "catalogue", to: "medium" }, { from: "catalogue", to: "big" }],
    },
    {
      id: "price", icon: Tag, note: true, open: { to: "/catalogues/plans", any: ["catalogue.view"] },
      nodes: [{ id: "costFromCard", icon: Receipt, hue: "amber", value: "$3.60" }, { id: "yourMargin", icon: TrendingUp, hue: "indigo", value: "+ $5.40" }, { id: "sellingPrice", icon: Tag, hue: "emerald", value: "$9.00", tick: true }],
      links: [{ from: "costFromCard", to: "yourMargin" }, { from: "yourMargin", to: "sellingPrice" }],
    },
    {
      id: "sale", icon: Power, open: CATALOGUES,
      nodes: [{ id: "review", icon: CheckCheck, hue: "teal", items: ["bundles", "prices", "countries"] }, { id: "confirm", icon: ShieldCheck, hue: "amber", words: "typeName" }, { id: "onSale", icon: Power, hue: "emerald", toggle: true }, shop],
      links: [{ from: "review", to: "confirm" }, { from: "confirm", to: "onSale" }, { from: "onSale", to: "shop", carry: Package }],
    },
  ],
};

const mvno: Flow = {
  key: "mvno", icon: Phone, hue: "violet",
  steps: [
    {
      id: "card", icon: Receipt, note: true, open: { to: "/mvno/rate-cards", any: ["mvno.rates"] },
      nodes: [{ id: "supplier", icon: Truck, hue: "orange", value: "$8.00" }, { ...partner, value: "$9.60" }, { ...customer, value: "$10.56" }],
      links: [{ from: "supplier", to: "partner", label: "plus20", carry: TrendingUp }, { from: "partner", to: "customer", label: "plus10", carry: TrendingUp }],
    },
    {
      id: "plans", icon: Smartphone, open: { to: "/mvno/plans", any: ["mvno.view"] },
      nodes: [{ id: "packages", icon: Package, hue: "violet" }, { id: "yourPlans", icon: Smartphone, hue: "indigo", items: ["yourName", "yourMargin", "months"] }, { id: "onSale", icon: Power, hue: "emerald", toggle: true }],
      links: [{ from: "packages", to: "yourPlans" }, { from: "yourPlans", to: "onSale" }],
    },
    {
      id: "subscribe", icon: Phone,
      nodes: [customer, { id: "firstPayment", icon: CreditCard, hue: "emerald", tick: true }, { id: "simAndNumber", icon: Phone, hue: "violet", words: "exNumber" }, { id: "inUse", icon: Activity, hue: "teal", tick: true }],
      links: [{ from: "customer", to: "firstPayment" }, { from: "firstPayment", to: "simAndNumber", carry: CardSim }, { from: "simAndNumber", to: "inUse" }],
    },
    {
      id: "renew", icon: RefreshCw, open: MVNO,
      nodes: [{ id: "periodEnds", icon: AlarmClock, hue: "amber", meter: 95 }, { id: "reminder", icon: Mail, hue: "sky" }, { id: "autoDebit", icon: CreditCard, hue: "indigo" }, { id: "nextPeriod", icon: RefreshCw, hue: "emerald", tick: true }],
      links: [{ from: "periodEnds", to: "reminder" }, { from: "reminder", to: "autoDebit", carry: Mail }, { from: "autoDebit", to: "nextPeriod", label: "paid" }],
    },
    {
      id: "failed", icon: PauseCircle, note: true,
      nodes: [{ id: "refused", icon: CreditCard, hue: "rose" }, { id: "tryAgain", icon: RefreshCw, hue: "amber" }, { id: "grace", icon: AlarmClock, hue: "orange" }, { id: "paused", icon: PauseCircle, hue: "violet", words: "numberKept" }],
      links: [{ from: "refused", to: "tryAgain", carry: Mail }, { from: "tryAgain", to: "grace" }, { from: "grace", to: "paused" }],
    },
    {
      id: "port", icon: ArrowLeftRight, open: { to: "/mvno/ports", any: ["mvno.view"] },
      nodes: [{ id: "oldNetwork", icon: Phone, hue: "orange" }, { id: "request", icon: FileText, hue: "amber", items: ["askedFor", "withNetwork", "dateSet"] }, { id: "yourNetwork", icon: Phone, hue: "violet", tick: true }],
      links: [{ from: "oldNetwork", to: "request", carry: Phone, label: "sameNumber" }, { from: "request", to: "yourNetwork", carry: Phone }],
    },
  ],
};

const offers: Flow = {
  key: "offers", icon: BadgePercent, hue: "rose",
  steps: [
    {
      id: "promo", icon: BadgePercent, open: { to: "/promotions", any: ["promo.view"] },
      nodes: [{ id: "promotion", icon: BadgePercent, hue: "rose", items: ["discount", "whichPlans", "dates"] }, { id: "code", icon: Tag, hue: "amber", value: "SUMMER20" }, customer],
      links: [{ from: "promotion", to: "code" }, { from: "code", to: "customer", carry: Mail }],
    },
    {
      id: "checkout", icon: ShoppingCart, note: true,
      nodes: [{ id: "planPrice", icon: Tag, hue: "sky", value: "$9.00" }, { id: "code", icon: BadgePercent, hue: "rose", value: "- 20%" }, { id: "customerPays", icon: CreditCard, hue: "emerald", value: "$7.20", tick: true }],
      links: [{ from: "planPrice", to: "code" }, { from: "code", to: "customerPays" }],
    },
    {
      id: "topup", icon: Coins, open: { to: "/tokens", any: ["tokens.view"] },
      nodes: [customer, { id: "card", icon: CreditCard, hue: "indigo" }, { id: "tokenWallet", icon: Coins, hue: "amber", meter: 75 }],
      links: [{ from: "customer", to: "card" }, { from: "card", to: "tokenWallet", carry: Coins, label: "buysTokens" }],
    },
    {
      id: "spend", icon: Package,
      nodes: [{ id: "tokenWallet", icon: Coins, hue: "amber" }, { id: "card", icon: CreditCard, hue: "indigo", words: "theRest" }, { id: "plan", icon: Package, hue: "emerald", tick: true }],
      links: [{ from: "tokenWallet", to: "plan", carry: Coins }, { from: "card", to: "plan", carry: Banknote }],
    },
  ],
};

const payments: Flow = {
  key: "payments", icon: CreditCard, hue: "emerald",
  steps: [
    {
      id: "connect", icon: CreditCard, open: PAY,
      nodes: [partner, { id: "keys", icon: KeyRound, hue: "amber", words: "encrypted" }, { id: "gateway", icon: CreditCard, hue: "emerald" }],
      links: [{ from: "partner", to: "keys" }, { from: "keys", to: "gateway", carry: KeyRound }],
    },
    {
      id: "verify", icon: Webhook,
      nodes: [{ id: "system", icon: Cpu, hue: "indigo", tick: true }, { id: "gateway", icon: CreditCard, hue: "emerald", tick: true }],
      links: [{ from: "system", to: "gateway", carry: KeyRound, label: "checkKeys" }, { from: "gateway", to: "system", carry: Webhook, label: "paymentNews", back: true }],
    },
    {
      id: "live", icon: Power,
      nodes: [{ id: "testMode", icon: Settings2, hue: "amber", words: "noRealMoney" }, { id: "liveMode", icon: Power, hue: "emerald", toggle: true }, { id: "shopMayOpen", icon: Store, hue: "rose", tick: true }],
      links: [{ from: "testMode", to: "liveMode" }, { from: "liveMode", to: "shopMayOpen" }],
    },
    {
      id: "money", icon: Banknote, note: true,
      nodes: [customer, { id: "gateway", icon: CreditCard, hue: "emerald" }, { id: "partnerBank", icon: Banknote, hue: "violet", tick: true }],
      links: [{ from: "customer", to: "gateway", carry: CreditCard, label: "paysInShop" }, { from: "gateway", to: "partnerBank", carry: Banknote }],
    },
  ],
};

const storefront: Flow = {
  key: "storefront", icon: Store, hue: "rose",
  steps: [
    {
      id: "needs", icon: Lock, open: NETWORK,
      nodes: [{ id: "checks", icon: CheckCheck, hue: "teal", items: ["supplier", "rateCard", "catalogueOnSale", "gateway"] }, { id: "unlocked", icon: Store, hue: "rose", tick: true }],
      links: [{ from: "checks", to: "unlocked" }],
    },
    {
      id: "design", icon: Palette, open: SHOPS,
      nodes: [{ id: "template", icon: LayoutTemplate, hue: "indigo" }, { id: "brand", icon: Palette, hue: "violet", items: ["logo", "colours", "words"] }, { id: "preview", icon: Smartphone, hue: "sky", tick: true }],
      links: [{ from: "template", to: "brand" }, { from: "brand", to: "preview" }],
    },
    {
      id: "domain", icon: Globe2,
      nodes: [{ id: "domain", icon: Globe2, hue: "sky", value: "shop.example.com" }, { id: "dns", icon: Settings2, hue: "amber" }, { ...shop, tick: true }],
      links: [{ from: "domain", to: "dns" }, { from: "dns", to: "shop" }],
    },
    {
      id: "open", icon: Power, note: true, open: SHOPS,
      nodes: [{ ...shop, toggle: true }, { id: "travelPlans", icon: Globe2, hue: "sky" }, { id: "mobilePlans", icon: Phone, hue: "violet" }, customer],
      links: [{ from: "shop", to: "travelPlans" }, { from: "shop", to: "mobilePlans" }, { from: "travelPlans", to: "customer" }, { from: "mobilePlans", to: "customer" }],
    },
  ],
};

const orders: Flow = {
  key: "orders", icon: ShoppingCart, hue: "teal",
  steps: [
    {
      id: "choose", icon: Package,
      nodes: [customer, shop, { id: "country", icon: MapPin, hue: "violet", flags: ["jp"] }, { id: "plan", icon: Package, hue: "indigo", words: "ex5gb30", tick: true }],
      links: [{ from: "customer", to: "shop" }, { from: "shop", to: "country" }, { from: "country", to: "plan" }],
    },
    {
      id: "which", icon: CardSim,
      nodes: [{ id: "plan", icon: Package, hue: "indigo" }, { id: "newEsim", icon: QrCode, hue: "sky", words: "firstTime" }, { id: "sameEsim", icon: CardSim, hue: "emerald", words: "hasOne" }],
      links: [{ from: "plan", to: "newEsim" }, { from: "plan", to: "sameEsim" }],
    },
    {
      id: "pay", icon: CreditCard, open: PAY,
      nodes: [customer, { id: "gateway", icon: CreditCard, hue: "emerald" }, { id: "order", icon: FileText, hue: "amber", words: "paid", tick: true }],
      links: [{ from: "customer", to: "gateway", carry: CreditCard }, { from: "gateway", to: "order", carry: CheckCheck }],
    },
    {
      id: "deliver", icon: QrCode, note: true, open: { to: "/customers", any: ["customers.view"] },
      nodes: [{ id: "partnerStock", icon: Warehouse, hue: "violet" }, { id: "esim", icon: QrCode, hue: "sky" }, { id: "email", icon: Mail, hue: "amber" }, { ...customer, tick: true }],
      links: [{ from: "partnerStock", to: "esim", carry: CardSim }, { from: "esim", to: "email" }, { from: "email", to: "customer", carry: Mail, label: "qrCode" }],
    },
    {
      id: "rescue", icon: Bell,
      nodes: [{ id: "noStock", icon: Warehouse, hue: "rose" }, { id: "alarm", icon: Bell, hue: "orange" }, { id: "customerTold", icon: Mail, hue: "sky" }, { id: "retry", icon: AlarmClock, hue: "indigo", tick: true }],
      links: [{ from: "noStock", to: "alarm" }, { from: "alarm", to: "customerTold", carry: Mail }, { from: "alarm", to: "retry" }],
    },
  ],
};

const billing: Flow = {
  key: "billing", icon: FileText, hue: "indigo",
  steps: [
    {
      id: "usage", icon: Activity,
      nodes: [{ ...customer, meter: 65 }, { id: "supplier", icon: Truck, hue: "orange" }, { id: "system", icon: Cpu, hue: "indigo", words: "matched", tick: true }],
      links: [{ from: "customer", to: "supplier", carry: Activity, label: "data" }, { from: "supplier", to: "system", carry: FileText, label: "cdrFiles" }],
    },
    {
      id: "rated", icon: Tag, note: true,
      nodes: [{ id: "usage", icon: Activity, hue: "sky", value: "1,000 MB" }, { id: "supplierShare", icon: Truck, hue: "orange", value: "$2.00" }, { id: "partnerShare", icon: Network, hue: "violet", value: "$2.40" }],
      links: [{ from: "usage", to: "supplierShare" }, { from: "usage", to: "partnerShare" }],
    },
    {
      id: "invoice", icon: FileText, open: INVOICES,
      nodes: [{ id: "month", icon: AlarmClock, hue: "amber" }, { id: "draftInvoice", icon: FileText, hue: "sky", items: ["usage", "fixedCharges"] }, { id: "issued", icon: Mail, hue: "indigo" }, { id: "paid", icon: CheckCheck, hue: "emerald", tick: true }],
      links: [{ from: "month", to: "draftInvoice" }, { from: "draftInvoice", to: "issued", label: "approved" }, { from: "issued", to: "paid", carry: Banknote }],
    },
    {
      id: "profit", icon: TrendingUp, open: { to: "/accounts/current-revenue", any: ["accounts.view"] },
      nodes: [{ id: "revenue", icon: Banknote, hue: "sky", value: "$2.40" }, { id: "cost", icon: Tag, hue: "orange", value: "- $2.00" }, { id: "profit", icon: TrendingUp, hue: "emerald", value: "= $0.40", tick: true }],
      links: [{ from: "revenue", to: "cost" }, { from: "cost", to: "profit" }],
    },
  ],
};

const wallet: Flow = {
  key: "wallet", icon: Wallet, hue: "amber",
  steps: [
    {
      id: "topup", icon: Plus, open: WALLETS,
      nodes: [partner, { id: "money", icon: Banknote, hue: "emerald" }, { id: "wallet", icon: Wallet, hue: "amber", value: "$500.00", meter: 90 }],
      links: [{ from: "partner", to: "money" }, { from: "money", to: "wallet", carry: Banknote, label: "topUp" }],
    },
    {
      id: "sale", icon: ShoppingCart, note: true,
      nodes: [{ id: "customerBuys", icon: ShoppingCart, hue: "sky" }, { id: "held", icon: Lock, hue: "amber", value: "$3.60" }, { id: "paid", icon: CreditCard, hue: "emerald" }, { id: "taken", icon: Wallet, hue: "violet", value: "- $3.60", tick: true }],
      links: [{ from: "customerBuys", to: "held" }, { from: "held", to: "paid" }, { from: "paid", to: "taken" }],
    },
    {
      id: "low", icon: Bell,
      nodes: [{ id: "wallet", icon: Wallet, hue: "amber", meter: 15 }, { id: "limit", icon: Bell, hue: "orange" }, { ...partner }, { id: "topUp", icon: Plus, hue: "emerald", tick: true }],
      links: [{ from: "wallet", to: "limit" }, { from: "limit", to: "partner", carry: Bell }, { from: "partner", to: "topUp" }],
    },
    {
      id: "empty", icon: EyeOff, note: true,
      nodes: [{ id: "emptyWallet", icon: Wallet, hue: "rose", value: "$0.00" }, { id: "plansHidden", icon: EyeOff, hue: "orange" }, { id: "topUp", icon: Banknote, hue: "emerald" }, { id: "plansBack", icon: Store, hue: "teal", tick: true }],
      links: [{ from: "emptyWallet", to: "plansHidden" }, { from: "plansHidden", to: "topUp" }, { from: "topUp", to: "plansBack" }],
    },
  ],
};

const resellers: Flow = {
  key: "resellers", icon: Handshake, hue: "teal",
  steps: [
    {
      id: "add", icon: UserPlus, open: RESELLERS,
      nodes: [partner, { id: "reseller", icon: Handshake, hue: "teal", items: ["ownSignIn", "commission"] }],
      links: [{ from: "partner", to: "reseller", carry: Plus }],
    },
    {
      id: "stock", icon: CardSim,
      nodes: [{ id: "partnerStock", icon: Warehouse, hue: "violet", meter: 80 }, { id: "plan", icon: Package, hue: "indigo", words: "planOnSim" }, { id: "reseller", icon: Handshake, hue: "teal", meter: 45 }],
      links: [{ from: "partnerStock", to: "plan", carry: CardSim }, { from: "plan", to: "reseller", carry: CardSim }],
    },
    {
      id: "voucher", icon: QrCode,
      nodes: [{ id: "reseller", icon: Handshake, hue: "teal" }, { id: "voucher", icon: QrCode, hue: "sky", words: "printed" }, { id: "buyer", icon: User, hue: "rose" }],
      links: [{ from: "reseller", to: "voucher" }, { from: "voucher", to: "buyer", carry: QrCode, label: "sold" }],
    },
    {
      id: "install", icon: Smartphone, note: true,
      nodes: [{ id: "buyer", icon: User, hue: "rose" }, { id: "phone", icon: Smartphone, hue: "sky", words: "scanned" }, { id: "planStarts", icon: Power, hue: "emerald", toggle: true }],
      links: [{ from: "buyer", to: "phone", carry: QrCode }, { from: "phone", to: "planStarts" }],
    },
    {
      id: "commission", icon: Coins, open: RESELLERS,
      nodes: [{ id: "planStarts", icon: Power, hue: "emerald", tick: true }, { id: "commission", icon: Coins, hue: "amber", value: "+ $1.00" }, { id: "reseller", icon: Handshake, hue: "teal", tick: true }],
      links: [{ from: "planStarts", to: "commission" }, { from: "commission", to: "reseller", carry: Coins }],
    },
  ],
};

/** The partner's process chart: its modules in the order a partner meets them. */
export const PARTNER_PHASES: { key: string; flows: Flow[] }[] = [
  { key: "setup", flows: [onboarding, supply, rates] },
  { key: "prepare", flows: [catalogues, mvno, offers] },
  { key: "sell", flows: [payments, storefront, orders] },
  { key: "earn", flows: [billing, wallet, resellers] },
];

/** The module a reseller sees: it sells for the account above and has none of the others. */
export const RESELLER_FLOW = resellers;
