import {
  Activity, BadgeCheck, Building2, Calculator, CalendarDays, CardSim, Clock, CloudUpload, Cpu, FileText, FolderSync, Gauge, Globe2, Handshake, House,
  KeyRound, MapPin, Package, Phone, Plane, Plug, Power, QrCode, Receipt, Server, Smartphone, Tag, Truck, UserPlus, Users, Warehouse,
} from "lucide-react";
import type { Flow, FlowNode, FlowStep } from "./types";

const SEE = { any: ["suppliers.view"], platform: true };
const kk: FlowNode = { id: "system", icon: Cpu, hue: "indigo" };
const supplier: FlowNode = { id: "supplier", icon: Truck, hue: "orange" };

/** Both kinds of supplier choose their SIMs and go live the same way; only the words differ. */
const sims: FlowStep = {
  id: "sims", icon: CardSim, note: true,
  nodes: [supplier, { id: "esim", icon: QrCode, hue: "sky", words: "esimHow", tick: true }, { id: "psim", icon: CardSim, hue: "violet", words: "psimHow", tick: true }],
  links: [{ from: "supplier", to: "esim" }, { from: "supplier", to: "psim" }],
};
const live: FlowStep = {
  id: "live", icon: Power, open: { to: "/suppliers", ...SEE },
  nodes: [
    { id: "checks", icon: BadgeCheck, hue: "teal", items: ["company", "contacts", "services", "countries", "connection"] },
    { id: "active", icon: Power, hue: "emerald", toggle: true },
    { id: "rates", icon: Receipt, hue: "amber" }, { id: "stock", icon: Warehouse, hue: "sky" }, { id: "partners", icon: Users, hue: "violet" },
  ],
  links: [{ from: "checks", to: "active" }, { from: "active", to: "rates" }, { from: "active", to: "stock" }, { from: "active", to: "partners" }],
};

export const supplierFlow: Flow = {
  key: "supplier", icon: Truck, hue: "orange",
  steps: [
    {
      id: "master", icon: UserPlus, open: { to: "/suppliers", ...SEE },
      nodes: [supplier, { id: "record", icon: FileText, hue: "amber", words: "draft" }, kk],
      links: [{ from: "supplier", to: "record", carry: Handshake, label: "agreement" }, { from: "record", to: "system", carry: FileText }],
    },
    {
      id: "details", icon: Building2,
      nodes: [
        { id: "company", icon: Building2, hue: "orange", items: ["nameCode", "address"] },
        { id: "contacts", icon: Phone, hue: "sky", items: ["people", "supportDesk"] },
        { id: "services", icon: Activity, hue: "violet", items: ["dataOnly", "fullService"] },
        { id: "terms", icon: CalendarDays, hue: "emerald", items: ["currency", "payment"] },
      ],
      links: [{ from: "company", to: "contacts" }, { from: "contacts", to: "services" }, { from: "services", to: "terms" }],
    },
    {
      id: "api", icon: Plug, note: true, open: { to: "/suppliers/api-console", any: ["suppliers.api"], platform: true },
      nodes: [kk, { id: "keys", icon: KeyRound, hue: "amber", words: "encrypted", tick: true }, { id: "api", icon: Server, hue: "orange", words: "testThenLive" }],
      links: [{ from: "system", to: "keys" }, { from: "keys", to: "api", carry: KeyRound, label: "signedCall" }],
    },
    {
      id: "cdr", icon: FolderSync, open: { to: "/suppliers/cdr", ...SEE },
      nodes: [
        { id: "folder", icon: Server, hue: "orange" }, { id: "timer", icon: Clock, hue: "amber", words: "onTimer" },
        { ...kk, tick: true }, { id: "usage", icon: Activity, hue: "emerald", words: "usageWhat" },
      ],
      links: [{ from: "folder", to: "timer", carry: FileText, label: "cdrFiles" }, { from: "timer", to: "system", carry: FileText }, { from: "system", to: "usage" }],
    },
    {
      id: "handshake", icon: Handshake, note: true,
      nodes: [{ ...kk, tick: true }, { id: "api", icon: Server, hue: "orange", tick: true }, { id: "connected", icon: Handshake, hue: "emerald", toggle: true }],
      links: [{ from: "system", to: "api", carry: KeyRound, label: "hello" }, { from: "api", to: "connected" }, { from: "api", to: "system", carry: BadgeCheck, label: "helloBack", back: true }],
    },
  ],
  lanes: [
    {
      key: "mvno", icon: House, hue: "violet",
      steps: [
        sims,
        {
          id: "country", icon: MapPin,
          nodes: [supplier, { id: "home", icon: MapPin, hue: "violet", flags: ["gb"], tick: true }, { id: "network", icon: Phone, hue: "sky", items: ["data", "calls", "sms"] }],
          links: [{ from: "supplier", to: "home" }, { from: "home", to: "network" }],
        },
        live,
        {
          id: "plans", icon: Package, note: true, open: { to: "/mvno/packages", any: ["mvno.packages"], platform: true },
          nodes: [
            { id: "package", icon: Package, hue: "violet", items: ["ex2gb", "ex100min", "ex200sms"] },
            { id: "monthly", icon: CalendarDays, hue: "sky", value: "$8.00" }, { id: "yearly", icon: CalendarDays, hue: "emerald", value: "$84.00" },
          ],
          links: [{ from: "package", to: "monthly" }, { from: "package", to: "yearly" }],
        },
        {
          id: "numbers", icon: Phone, open: { to: "/mvno/sims", any: ["mvno.stock"], platform: true },
          nodes: [supplier, { id: "simFile", icon: CloudUpload, hue: "amber" }, { id: "numberStock", icon: Warehouse, hue: "violet", items: ["simNumber", "phoneNumber", "pinPuk"] }, { id: "partners", icon: Users, hue: "sky" }],
          links: [{ from: "supplier", to: "simFile", carry: CardSim }, { from: "simFile", to: "numberStock", carry: CardSim }, { from: "numberStock", to: "partners", carry: CardSim }],
        },
        {
          id: "bill", icon: Receipt, note: true, open: { to: "/mvno", any: ["mvno.view"], platform: true },
          nodes: [
            { id: "activeNumbers", icon: Phone, hue: "violet", value: "100" }, { id: "fixedRate", icon: Tag, hue: "sky", value: "× $8.00" },
            { id: "monthCost", icon: Receipt, hue: "emerald", value: "= $800.00", tick: true },
          ],
          links: [{ from: "activeNumbers", to: "fixedRate" }, { from: "fixedRate", to: "monthCost" }],
        },
      ],
    },
    {
      key: "travel", icon: Plane, hue: "sky",
      steps: [
        sims,
        {
          id: "countries", icon: Globe2, note: true, open: { to: "/master-data/destination-rates", ...SEE },
          nodes: [supplier, { id: "served", icon: Globe2, hue: "sky", flags: ["fr", "jp", "us", "ae", "br", "in", "za", "au"] }, { id: "perCountry", icon: MapPin, hue: "violet", items: ["networks", "whatWorks", "countryId"] }],
          links: [{ from: "supplier", to: "served" }, { from: "served", to: "perCountry" }],
        },
        live,
        {
          id: "rates", icon: Tag, note: true, open: { to: "/suppliers/rates", ...SEE },
          nodes: [
            { id: "rateSheet", icon: FileText, hue: "amber", tick: true },
            { id: "rateFr", icon: MapPin, hue: "sky", flags: ["fr"], value: "$0.002 / MB", label: "france" },
            { id: "rateJp", icon: MapPin, hue: "rose", flags: ["jp"], value: "$0.003 / MB", label: "japan" },
            { id: "rateUs", icon: MapPin, hue: "violet", flags: ["us"], value: "$0.004 / MB", label: "usa" },
          ],
          links: [{ from: "rateSheet", to: "rateFr" }, { from: "rateSheet", to: "rateJp" }, { from: "rateSheet", to: "rateUs" }],
        },
        {
          id: "stock", icon: Warehouse, open: { to: "/inventory", any: ["inventory.view"], platform: true },
          nodes: [supplier, { id: "simFile", icon: CloudUpload, hue: "amber" }, { id: "stock", icon: Warehouse, hue: "sky", meter: 85 }, { id: "partners", icon: Users, hue: "violet" }],
          links: [{ from: "supplier", to: "simFile", carry: CardSim }, { from: "simFile", to: "stock", carry: CardSim }, { from: "stock", to: "partners", carry: CardSim }],
        },
        {
          id: "usage", icon: Gauge, open: { to: "/suppliers/cdr", ...SEE },
          nodes: [
            { id: "traveller", icon: Smartphone, hue: "sky", flags: ["jp"], meter: 70 }, supplier,
            { id: "cdrFile", icon: FileText, hue: "amber" }, { ...kk, words: "matched", tick: true },
          ],
          links: [{ from: "traveller", to: "supplier", label: "data", carry: Activity }, { from: "supplier", to: "cdrFile" }, { from: "cdrFile", to: "system", carry: FileText }],
        },
        {
          id: "bill", icon: Receipt, note: true, open: { to: "/suppliers", ...SEE },
          nodes: [
            { id: "useFr", icon: MapPin, hue: "sky", flags: ["fr"], value: "800 MB × $0.002", label: "france" },
            { id: "useJp", icon: MapPin, hue: "rose", flags: ["jp"], value: "1,500 MB × $0.003", label: "japan" },
            { id: "sum", icon: Calculator, hue: "indigo", value: "$1.60 + $4.50" }, { id: "supplierInvoice", icon: Receipt, hue: "emerald", value: "$6.10", tick: true },
          ],
          links: [{ from: "useFr", to: "sum" }, { from: "useJp", to: "sum" }, { from: "sum", to: "supplierInvoice" }],
        },
      ],
    },
  ],
};
