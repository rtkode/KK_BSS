/** Which eSIM a plan goes on, and the eSIM on the order page.
 *
 *  Before paying, the shop asks the Store API (POST /esim-choice) which eSIMs the customer
 *  already has from the supplier of the plan's catalogue. With any, the checkout asks "add this
 *  plan to an eSIM you have, or get a new eSIM?"; with none (a new customer, or eSIMs from other
 *  suppliers only) it asks nothing and a new eSIM is issued. The answer goes to POST /checkout
 *  as `esim` ("new" or the eSIM's id).
 *
 *  After paying, the order (GET /orders/{id}) carries `esim`: the ICCID and every plan on it.
 *
 *  React only, so every template can use it, including ones with their own store code. Markup:
 *  `kk-esim-*` classes plus `kk-check` radio rows like the checkout's tick boxes. */
import { useEffect, useState } from "react";
import { countryName } from "./customer";

export type EsimPlan = {
  id: string;
  plan_name: string;
  data: string;
  validity_days: number | null;
  countries: string[];
  service: "data" | "full";
  status: string;
};

/** An eSIM the customer has. Signed in as that email: the full ICCID and its plans. Otherwise
 *  only the ICCID's last digits ("•••• 100015") and how many plans it carries. */
export type OwnEsim = { id: string; iccid: string; plans: EsimPlan[] | number };

export type EsimChoiceResult = { ask: boolean; esims: OwnEsim[]; detail: boolean };

/** The order's eSIM: its ICCID, every plan on it, which one this order bought, and whether the
 *  plan was added to an eSIM the customer already had. */
export type OrderEsim = { id: string; iccid: string; plans: EsimPlan[]; this_plan: string; added: boolean };

export type EsimPick = {
  /** The customer has eSIMs from this plan's supplier: show the question. */
  ask: boolean;
  esims: OwnEsim[];
  /** "new", an eSIM id, or "" while not answered. */
  value: string;
  set: (v: string) => void;
  /** The value for POST /checkout (null when nothing was asked). */
  body: string | null;
};

/** Ask the shop which eSIMs this customer has for this plan, once the email looks complete. */
export function useEsimChoice(load: ((planId: string, email: string) => Promise<EsimChoiceResult>) | null,
  planId: string | null, email: string): EsimPick {
  const [res, setRes] = useState<EsimChoiceResult | null>(null);
  const [value, setValue] = useState("");
  const clean = email.trim().toLowerCase();
  const ok = /^\S+@\S+\.\S{2,}$/.test(clean);
  useEffect(() => {
    setRes(null);
    setValue("");
    if (!load || !planId || !ok) return;
    let stop = false;
    const t = window.setTimeout(() => {
      load(planId, clean).then((r) => { if (!stop) setRes(r); }).catch(() => undefined);
    }, 400);
    return () => { stop = true; window.clearTimeout(t); };
  }, [load, planId, clean, ok]);
  const ask = !!res?.ask && res.esims.length > 0;
  return { ask, esims: ask ? res!.esims : [], value, set: setValue, body: ask ? value || null : null };
}

/** "India 3 GB" for a plan, from its countries. */
export function planLabel(p: EsimPlan): string {
  const where = p.countries.length === 1 ? countryName(p.countries[0]) : p.countries.length > 1 ? `${p.countries.length} countries` : "";
  return [where, p.data || p.plan_name].filter(Boolean).join(" ");
}

function plansText(e: OwnEsim): string {
  if (typeof e.plans === "number") return e.plans === 1 ? "1 plan on it" : `${e.plans} plans on it`;
  return e.plans.length ? e.plans.map(planLabel).join(", ") : "No plans yet";
}

/** The question at checkout. Shown only when the customer has an eSIM from this supplier. */
export function EsimChoice({ pick, formId }: { pick: EsimPick; formId?: string }) {
  if (!pick.ask) return null;
  const one = pick.esims.length === 1;
  return (
    <fieldset className="kk-esim-choice">
      <legend>You already have {one ? "an eSIM" : "eSIMs"} that can take this plan</legend>
      <p className="kk-note">Add the plan to {one ? "it" : "one of them"} (nothing new to install), or get a new eSIM.</p>
      {pick.esims.map((e) => (
        <label key={e.id} className="kk-check kk-esim-option">
          <input form={formId} type="radio" name="kk-esim" required value={e.id}
            checked={pick.value === e.id} onChange={() => pick.set(e.id)} />
          <span>
            <b>Use my eSIM {e.iccid}</b>
            <small className="kk-esim-plans">{plansText(e)}</small>
          </span>
        </label>
      ))}
      <label className="kk-check kk-esim-option">
        <input form={formId} type="radio" name="kk-esim" required value="new"
          checked={pick.value === "new"} onChange={() => pick.set("new")} />
        <span>
          <b>Get a new eSIM</b>
          <small className="kk-esim-plans">We’ll email a new QR code to install.</small>
        </span>
      </label>
    </fieldset>
  );
}

/** Still needed before paying, in words (empty when answered or not asked). */
export const esimMissing = (pick: EsimPick): string[] => (pick.ask && !pick.value ? ["Which eSIM to use"] : []);

/** On the order page: the eSIM's ICCID and the plans on it, this order's plan marked. */
export function OrderEsimCard({ esim }: { esim: OrderEsim | null | undefined }) {
  if (!esim) return null;
  return (
    <div className="kk-esim-card">
      <div className="kk-esim-head">
        <span className="kk-esim-k">{esim.added ? "Added to your eSIM" : "Your eSIM"}</span>
        <span className="kk-esim-iccid">ICCID <b>{esim.iccid}</b></span>
      </div>
      <ul className="kk-esim-list">
        {esim.plans.map((p) => (
          <li key={p.id} className={p.id === esim.this_plan ? "is-new" : ""}>
            <span>{planLabel(p)}</span>
            <span className="kk-esim-meta">
              {p.validity_days ? `${p.validity_days} days` : ""}
              {p.id === esim.this_plan ? <em>{esim.added ? " · just added" : " · this order"}</em> : null}
            </span>
          </li>
        ))}
      </ul>
      {esim.added && <p className="kk-note">It’s already on your phone: there’s nothing new to install.</p>}
    </div>
  );
}

/** Demo data, so the templates show the question and the eSIM without a shop. */
export const DEMO_ESIM_CHOICE: EsimChoiceResult = {
  ask: true, detail: true,
  esims: [{ id: "demo-esim", iccid: "8901260123456100015", plans: [
    { id: "p1", plan_name: "3 GB", data: "3 GB", validity_days: 30, countries: ["IN"], service: "data", status: "ready" }] }],
};
export const DEMO_ORDER_ESIM: OrderEsim = {
  id: "demo-esim", iccid: "8901260123456100015", this_plan: "p2", added: true, plans: [
    { id: "p1", plan_name: "3 GB", data: "3 GB", validity_days: 30, countries: ["IN"], service: "data", status: "ready" },
    { id: "p2", plan_name: "2 GB", data: "2 GB", validity_days: 30, countries: ["JP"], service: "data", status: "ready" },
  ],
};

