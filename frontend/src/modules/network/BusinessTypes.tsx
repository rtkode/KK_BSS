import {
  Activity, ArrowRight, BadgeCheck, Ban, Briefcase, Building2, CreditCard, FileText, Globe2, Landmark, Network, Package, Plane, Radio, Smartphone, Store,
  Truck, User, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useT } from "@/i18n";
import { cx } from "@/ui";

export const TOP = ["mvno", "travel"] as const;
export const SECOND = ["mvne", "wholesale", "distributor", "enterprise"] as const;
export const SOON = ["affiliate"] as const;
export const NOT_FOR_RESELLERS = ["mvne", "wholesale", "distributor"];
const ORDER = [...TOP, ...SECOND, "retail"];

const ICON: Record<string, LucideIcon> = {
  mvno: Radio, travel: Plane, mvne: Network, wholesale: Landmark, distributor: Truck, enterprise: Briefcase, retail: Store, affiliate: Users,
};

/** The types in layer order, keeping the rules: MVNO/Travel one or both, one of the second layer at most. */
export function toggleType(types: string[], key: string): string[] {
  const on = types.includes(key);
  let next = on ? types.filter((x) => x !== key) : [...types, key];
  if (!on && (SECOND as readonly string[]).includes(key)) next = next.filter((x) => x === key || !(SECOND as readonly string[]).includes(x));
  return ORDER.filter((x) => next.includes(x));
}

export function typesProblem(types: string[]): string | null {
  if (!types.some((x) => (TOP as readonly string[]).includes(x))) return "needTop";
  return null;
}

/** Small chips naming the partner's business types, with the storefront state. */
export function BusinessTypeChips({ types, className }: { types: string[]; className?: string }) {
  const t = useT();
  return (
    <span className={cx("inline-flex flex-wrap items-center gap-1", className)}>
      {types.map((x) => {
        const Icon = ICON[x] ?? Building2;
        return (
          <span key={x} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
            <Icon className="size-3" />{t(`partners.segment.${x}`)}
          </span>
        );
      })}
    </span>
  );
}

/** "Not enabled for storefront": the account has no Retail business type, so it can't have a shop. */
export function NoStorefrontTag({ className }: { className?: string }) {
  const t = useT();
  return (
    <span title={t("partners.btype.noStorefrontHint")}
      className={cx("inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200", className)}>
      <Ban className="size-3" />{t("partners.btype.noStorefront")}
    </span>
  );
}

/** Business types in three layers, with a panel explaining the type in focus and what the mix gives. */
export function BusinessTypePicker({ value, onChange, reseller }: { value: string[]; onChange: (v: string[]) => void; reseller: boolean }) {
  const t = useT();
  const [focus, setFocus] = useState<string>(value[0] ?? "travel");
  const pick = (k: string) => { setFocus(k); onChange(toggleType(value, k)); };
  const second = value.find((x) => (SECOND as readonly string[]).includes(x));
  const retail = value.includes("retail");

  const card = (k: string, opts: { disabled?: boolean; tag?: ReactNode; round?: boolean } = {}) => {
    const on = value.includes(k);
    const Icon = ICON[k] ?? Building2;
    return (
      <button key={k} type="button" aria-pressed={on} disabled={opts.disabled}
        onClick={() => pick(k)} onMouseEnter={() => setFocus(k)} onFocus={() => setFocus(k)}
        className={cx("group relative flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed",
          on ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 bg-white hover:border-slate-300",
          opts.disabled && "bg-slate-50 opacity-60 hover:border-slate-200")}>
        <span className={cx("grid size-8 shrink-0 place-items-center rounded-lg", on ? "bg-brand text-white" : "bg-slate-100 text-slate-500")}><Icon className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            {t(`partners.segment.${k}`)}{opts.tag}
          </span>
          <span className="block text-[11px] leading-snug text-slate-500">{t(`partners.btype.short.${k}`)}</span>
        </span>
        <span aria-hidden className={cx("mt-1 grid size-4 shrink-0 place-items-center border", opts.round ? "rounded-full" : "rounded",
          on ? "border-brand bg-brand text-white" : "border-slate-300 bg-white")}>
          {on && <span className={cx("bg-white", opts.round ? "size-1.5 rounded-full" : "size-2 rounded-sm")} />}
        </span>
      </button>
    );
  };

  const layer = (n: number, key: "top" | "second" | "third", children: ReactNode) => (
    <div className="rounded-2xl bg-slate-50/70 p-3 ring-1 ring-slate-100">
      <div className="mb-2 flex items-baseline gap-2">
        <span className="grid size-5 place-items-center rounded-full bg-slate-900 text-[10px] font-bold text-white">{n}</span>
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">{t(`partners.btype.layer.${key}`)}</span>
        <span className="text-[11px] text-slate-500">{t(`partners.btype.layerRule.${key}`)}</span>
      </div>
      {children}
    </div>
  );

  const FocusIcon = ICON[focus] ?? Building2;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="space-y-3">
        {layer(1, "top", <div className="grid gap-2 sm:grid-cols-2">{TOP.map((k) => card(k))}</div>)}
        {layer(2, "second", (
          <div className="grid gap-2 sm:grid-cols-2">
            {SECOND.map((k) => card(k, {
              round: true,
              disabled: reseller && NOT_FOR_RESELLERS.includes(k),
              tag: reseller && NOT_FOR_RESELLERS.includes(k) ? <span className="rounded bg-slate-200 px-1 text-[9px] font-semibold uppercase text-slate-600">{t("partners.btype.notReseller")}</span> : undefined,
            }))}
            {SOON.map((k) => card(k, { disabled: true, round: true, tag: <span className="rounded bg-violet-100 px-1.5 text-[9px] font-semibold uppercase tracking-wide text-violet-700">{t("partners.btype.soon")}</span> }))}
          </div>
        ))}
        {layer(3, "third", <div className="grid gap-2 sm:grid-cols-2">{card("retail")}
          <div className={cx("flex items-center gap-2 rounded-xl px-3 py-2 text-xs", retail ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800")}>
            {retail ? <BadgeCheck className="size-4 shrink-0" /> : <Ban className="size-4 shrink-0" />}
            {retail ? t("partners.btype.storefrontOn") : t("partners.btype.storefrontOff")}
          </div></div>)}
      </div>

      <aside data-tour="business-explain" className="self-start rounded-2xl bg-gradient-to-b from-slate-900 to-slate-800 p-4 text-slate-100 lg:sticky lg:top-4">
        <div className="flex items-center gap-2">
          <span className="grid size-9 place-items-center rounded-xl bg-white/10"><FocusIcon className="size-5" /></span>
          <div>
            <p className="text-sm font-semibold">{t(`partners.segment.${focus}`)}</p>
            <p className="text-[10px] uppercase tracking-wide text-slate-400">
              {t(`partners.btype.layer.${(TOP as readonly string[]).includes(focus) ? "top" : focus === "retail" ? "third" : "second"}`)}
              {(SOON as readonly string[]).includes(focus) && ` · ${t("partners.btype.soon")}`}
            </p>
          </div>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-slate-300">{t(`partners.btype.long.${focus}`)}</p>
        <div className="mt-4 border-t border-white/10 pt-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t("partners.btype.mix")}</p>
          {value.length === 0 ? <p className="mt-1 text-xs text-amber-300">{t("partners.btype.needTop")}</p> : (
            <ul className="mt-1.5 space-y-1.5 text-xs">
              {value.map((k) => { const I = ICON[k] ?? Building2; return (
                <li key={k} className="flex gap-2"><I className="mt-0.5 size-3.5 shrink-0 text-slate-400" /><span><b className="font-semibold text-white">{t(`partners.segment.${k}`)}</b> · {t(`partners.btype.gives.${k}`)}</span></li>
              ); })}
              {!value.some((x) => (TOP as readonly string[]).includes(x)) && <li className="text-amber-300">{t("partners.btype.needTop")}</li>}
              {!second && <li className="text-slate-400">{t("partners.btype.noSecond")}</li>}
            </ul>
          )}
          <p className={cx("mt-3 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", retail ? "bg-emerald-400/15 text-emerald-300" : "bg-amber-400/15 text-amber-300")}>
            {retail ? <BadgeCheck className="size-3" /> : <Ban className="size-3" />}{retail ? t("partners.btype.storefrontYes") : t("partners.btype.noStorefront")}
          </p>
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- billing models

type Node = { icon: LucideIcon; label: string; tone?: string };

function Flow({ nodes }: { nodes: Node[] }) {
  return (
    <div className="flex items-center gap-1">
      {nodes.map((n, i) => (
        <div key={i} className="flex min-w-0 items-center gap-1">
          {i > 0 && <ArrowRight className="size-3.5 shrink-0 text-slate-300" />}
          <div className="flex min-w-0 flex-col items-center gap-1 text-center">
            <span className={cx("grid size-9 place-items-center rounded-xl", n.tone ?? "bg-slate-100 text-slate-600")}><n.icon className="size-4" /></span>
            <span className="text-[10px] font-medium leading-tight text-slate-600">{n.label}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

export const BILLING_MODELS = ["prepaid", "postpaid", "wallet"] as const;
export type BillingModel = (typeof BILLING_MODELS)[number];

/** The three billing models as cards, each with a small picture of where the money goes. */
export function BillingModelPicker({ value, onChange }: { value: BillingModel; onChange: (v: BillingModel) => void }) {
  const t = useT();
  const L = (k: string) => t(`partners.billFlow.node.${k}`);
  const flows: Record<BillingModel, Node[]> = {
    prepaid: [{ icon: User, label: L("customer") }, { icon: CreditCard, label: L("systemGateway"), tone: "bg-sky-100 text-sky-700" }, { icon: Building2, label: L("parent"), tone: "bg-emerald-100 text-emerald-700" }],
    postpaid: [{ icon: Smartphone, label: L("sales") }, { icon: FileText, label: L("invoice"), tone: "bg-amber-100 text-amber-700" }, { icon: Landmark, label: L("paysOnTerms"), tone: "bg-emerald-100 text-emerald-700" }],
    wallet: [{ icon: User, label: L("customer") }, { icon: CreditCard, label: L("partnerGateway"), tone: "bg-violet-100 text-violet-700" }, { icon: Wallet, label: L("wallet"), tone: "bg-teal-100 text-teal-700" }],
  };
  const facts: Record<BillingModel, [string, boolean][]> = {
    prepaid: [["gatewaySystem", true], ["wallet", false], ["credit", false]],
    postpaid: [["invoices", true], ["credit", true], ["wallet", false]],
    wallet: [["gatewayPartner", true], ["wallet", true], ["credit", false]],
  };
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      {BILLING_MODELS.map((b) => {
        const on = value === b;
        return (
          <button key={b} type="button" aria-pressed={on} onClick={() => onChange(b)}
            className={cx("flex flex-col gap-3 rounded-2xl border p-4 text-left transition",
              on ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 bg-white hover:border-slate-300")}>
            <span className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900">{t(`partners.billing.${b}`)}</span>
              <span aria-hidden className={cx("grid size-4 place-items-center rounded-full border", on ? "border-brand bg-brand" : "border-slate-300")}>{on && <span className="size-1.5 rounded-full bg-white" />}</span>
            </span>
            <span className="rounded-xl bg-white/80 p-2.5 ring-1 ring-slate-100"><Flow nodes={flows[b]} /></span>
            <span className="text-xs leading-snug text-slate-600">{t(`partners.billFlow.text.${b}`)}</span>
            <span className="flex flex-wrap gap-1">
              {facts[b].map(([k, yes]) => (
                <span key={k} className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                  yes ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" : "bg-slate-100 text-slate-500 line-through decoration-slate-400")}>
                  {k === "wallet" ? <Wallet className="size-3" /> : k === "credit" ? <Landmark className="size-3" /> : k === "invoices" ? <FileText className="size-3" /> : <Globe2 className="size-3" />}
                  {t(`partners.billFlow.fact.${k}`)}{yes ? "" : ` · ${t("partners.billFlow.off")}`}
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export const BILLING_TYPES = ["usage", "fixed"] as const;
export type BillingType = (typeof BILLING_TYPES)[number];

/** How the account above bills the partner: usage based (default) or fixed packages (later). */
export function BillingTypePicker({ value, onChange }: { value: BillingType; onChange: (v: BillingType) => void }) {
  const t = useT();
  const icon: Record<BillingType, LucideIcon> = { usage: Activity, fixed: Package };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {BILLING_TYPES.map((b) => {
        const on = value === b;
        const Icon = icon[b];
        return (
          <button key={b} type="button" aria-pressed={on} onClick={() => onChange(b)}
            className={cx("flex items-start gap-3 rounded-2xl border p-4 text-left transition",
              on ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 bg-white hover:border-slate-300")}>
            <span className={cx("grid size-9 shrink-0 place-items-center rounded-xl", b === "usage" ? "bg-sky-100 text-sky-700" : "bg-amber-100 text-amber-700")}><Icon className="size-4" /></span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                {t(`partners.billingType.${b}`)}
                {b === "usage" && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{t("partners.billingType.default")}</span>}
                {b === "fixed" && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">{t("partners.billingType.later")}</span>}
              </span>
              <span className="text-xs leading-snug text-slate-600">{t(`partners.billingType.text.${b}`)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
