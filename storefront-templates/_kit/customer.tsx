/** The customer details a shop asks for at checkout, set by the partner in KK BSS
 *  (Customers > Settings) and sent with the shop as `store.customer_form`.
 *
 *  This file only needs React, so every template can use it, including ones with their own
 *  store code. The markup is plain: `<label class="field"><span>…</span><input/></label>`,
 *  plus `kk-row` (two fields side by side), `kk-check` (a tick box) and `kk-note` (a hint).
 *  Each template styles those classes its own way. */
import { useEffect, useState, type ReactNode } from "react";

export type CustomerField = {
  key: string;
  label: string;
  type: "text" | "tel" | "date" | "select" | "country";
  required: boolean;
  options?: string[];
};

export type CustomerForm = {
  fields: { data: CustomerField[]; full: CustomerField[] };
  kyc: { data: boolean; full: boolean; documents: { key: string; label: string }[] };
  /** Only these countries can be picked (null: any country). */
  allowed_countries: string[] | null;
  terms: { required: boolean; url: string | null };
  marketing: boolean;
};

export type Service = "data" | "full";

/** Shops on an older KK BSS (no customer_form) ask for the email only. */
export const NO_FORM: CustomerForm = {
  fields: { data: [], full: [] },
  kyc: { data: false, full: false, documents: [] },
  allowed_countries: null,
  terms: { required: false, url: null },
  marketing: false,
};

export type Answers = {
  values: Record<string, string>;
  kyc: { document_type: string; document_number: string; document_country: string; document_expiry: string };
  terms: boolean;
  marketing: boolean;
};

export const emptyAnswers = (form: CustomerForm): Answers => ({
  values: {},
  kyc: { document_type: form.kyc.documents[0]?.key ?? "", document_number: "", document_country: "", document_expiry: "" },
  terms: false,
  marketing: false,
});

export function useAnswers(form: CustomerForm) {
  return useState<Answers>(() => emptyAnswers(form));
}

/** Whether the shop asks anything besides the email for this kind of plan. */
export const asksMore = (form: CustomerForm, service: Service) =>
  form.fields[service].length > 0 || form.kyc[service] || form.terms.required || form.marketing;

/** What's still missing, in words (empty when the form can be sent). The server checks again. */
export function missing(form: CustomerForm, service: Service, a: Answers): string[] {
  const out: string[] = [];
  for (const f of form.fields[service]) if (f.required && !(a.values[f.key] ?? "").trim()) out.push(f.label);
  if (form.kyc[service]) {
    if (!a.kyc.document_type) out.push("Identity document");
    if (!a.kyc.document_number.trim()) out.push("Document number");
  }
  if (form.terms.required && !a.terms) out.push("Accepting the terms");
  return out;
}

/** The extra fields for POST /checkout. */
export function checkoutBody(form: CustomerForm, service: Service, a: Answers) {
  const customer: Record<string, string> = {};
  for (const f of form.fields[service]) {
    const v = (a.values[f.key] ?? "").trim();
    if (v) customer[f.key] = v;
  }
  const kyc = form.kyc[service]
    ? {
        document_type: a.kyc.document_type,
        document_number: a.kyc.document_number.trim(),
        document_country: a.kyc.document_country || null,
        document_expiry: a.kyc.document_expiry || null,
      }
    : null;
  return { customer, kyc, accept_terms: a.terms, marketing: a.marketing };
}

/* ------------------------------------------------------------------ countries */

// ISO 3166-1 alpha-2, named in the visitor's language by the browser.
const ISO =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(" ");

let names: Intl.DisplayNames | null = null;
export function countryName(code: string): string {
  try {
    names ??= new Intl.DisplayNames([navigator.language || "en"], { type: "region" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export function countryOptions(only: string[] | null) {
  return (only?.length ? only : ISO).map((c) => ({ code: c, name: countryName(c) })).sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ the form */

const AUTOCOMPLETE: Record<string, string> = {
  title: "honorific-prefix", first_name: "given-name", last_name: "family-name", phone: "tel",
  date_of_birth: "bday", address_line1: "address-line1", address_line2: "address-line2",
  city: "address-level2", state: "address-level1", postcode: "postal-code", country: "country",
};
// Fields that sit side by side on wide screens.
const PAIRS = [["first_name", "last_name"], ["city", "postcode"], ["state", "country"]];

function Field({ label, required, children }: { label: string; required: boolean; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}{required ? "" : " (optional)"}</span>
      {children}
    </label>
  );
}

export function CustomerFields({ form, service, answers, onChange, formId }: {
  form: CustomerForm;
  service: Service;
  answers: Answers;
  onChange: (a: Answers) => void;
  /** The id of the <form> that sends the order, when the fields sit outside it. */
  formId?: string;
}) {
  const fields = form.fields[service];
  const set = (k: string, v: string) => onChange({ ...answers, values: { ...answers.values, [k]: v } });
  const setKyc = (k: keyof Answers["kyc"], v: string) => onChange({ ...answers, kyc: { ...answers.kyc, [k]: v } });

  const input = (f: CustomerField) => {
    const common = { form: formId, required: f.required, value: answers.values[f.key] ?? "", autoComplete: AUTOCOMPLETE[f.key] };
    if (f.type === "select") {
      return (
        <select {...common} onChange={(e) => set(f.key, e.target.value)}>
          <option value="">Choose…</option>
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    if (f.type === "country") {
      const only = f.key === "country" ? form.allowed_countries : null;
      return (
        <select {...common} onChange={(e) => set(f.key, e.target.value)}>
          <option value="">Choose a country…</option>
          {countryOptions(only).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
      );
    }
    return (
      <input {...common} type={f.type === "date" ? "date" : f.type === "tel" ? "tel" : "text"}
        placeholder={f.type === "tel" ? "+44 7700 900123" : undefined}
        onChange={(e) => set(f.key, e.target.value)} />
    );
  };

  // Lay the fields out in order, pairing the ones that go side by side.
  const rows: CustomerField[][] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const next = fields[i + 1];
    if (next && PAIRS.some(([a, b]) => a === f.key && b === next.key)) {
      rows.push([f, next]);
      i++;
    } else rows.push([f]);
  }

  return (
    <div className="kk-customer">
      {rows.map((r) =>
        r.length === 2 ? (
          <div className="kk-row" key={r[0].key}>
            {r.map((f) => <Field key={f.key} label={f.label} required={f.required}>{input(f)}</Field>)}
          </div>
        ) : (
          <Field key={r[0].key} label={r[0].label} required={r[0].required}>{input(r[0])}</Field>
        ),
      )}

      {form.kyc[service] && (
        <fieldset className="kk-kyc">
          <legend>Identity check</legend>
          <p className="kk-note">The law asks us to check who uses this plan. Enter the details of an identity document; we may ask to see it before your eSIM is sent.</p>
          <div className="kk-row">
            <Field label="Document" required>
              <select form={formId} required value={answers.kyc.document_type} onChange={(e) => setKyc("document_type", e.target.value)}>
                {form.kyc.documents.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
              </select>
            </Field>
            <Field label="Document number" required>
              <input form={formId} required value={answers.kyc.document_number} autoComplete="off" spellCheck={false}
                onChange={(e) => setKyc("document_number", e.target.value.toUpperCase())} />
            </Field>
          </div>
          <div className="kk-row">
            <Field label="Issued by" required={false}>
              <select form={formId} value={answers.kyc.document_country} onChange={(e) => setKyc("document_country", e.target.value)}>
                <option value="">Choose a country…</option>
                {countryOptions(null).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Expires" required={false}>
              <input form={formId} type="date" value={answers.kyc.document_expiry} onChange={(e) => setKyc("document_expiry", e.target.value)} />
            </Field>
          </div>
        </fieldset>
      )}

      {form.terms.required && (
        <label className="kk-check">
          <input form={formId} type="checkbox" required checked={answers.terms} onChange={(e) => onChange({ ...answers, terms: e.target.checked })} />
          <span>
            I accept the{" "}
            {form.terms.url ? <a href={form.terms.url} target="_blank" rel="noreferrer">terms of service</a> : "terms of service"}.
          </span>
        </label>
      )}
      {form.marketing && (
        <label className="kk-check">
          <input form={formId} type="checkbox" checked={answers.marketing} onChange={(e) => onChange({ ...answers, marketing: e.target.checked })} />
          <span>Send me offers and travel tips by email.</span>
        </label>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ where the visitor is */

export type Visitor = { country: string | null; allowed: boolean; message: string | null };

/** Whether this visitor may buy here, by where they are. `load` calls GET /visitor; on any error
 *  the page carries on (the checkout checks again). */
export function useVisitor(load: (() => Promise<Visitor>) | null): Visitor | null {
  const [v, setV] = useState<Visitor | null>(null);
  useEffect(() => {
    if (!load) return;
    let stop = false;
    load().then((x) => !stop && setV(x)).catch(() => undefined);
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return v;
}

/* ------------------------------------------------------------------ after paying */

/** What happens next with a paid order, in words, by how far the eSIM has got. */
export function deliveryText(fulfilment: string | null | undefined, email: string,
  esim?: { added: boolean; iccid: string } | null): { title: string; body: string; tone: "ok" | "wait" | "off" } {
  switch (fulfilment) {
    case "delivered":
      if (esim?.added) return { tone: "ok", title: "Your plan is on your eSIM.", body: `We’ve added it to the eSIM you already have (ICCID ${esim.iccid}), so there’s nothing new to install. We’ve emailed the details to ${email}.` };
      return { tone: "ok", title: "Your eSIM is on its way.", body: `We’ve sent your eSIM QR code and install steps to ${email}. Check your spam folder if it isn’t there in a few minutes.` };
    case "kyc_pending":
      return { tone: "wait", title: "We’re checking your details.", body: `Your payment went through. We need to check your identity before we send the eSIM, and we’ll email ${email} as soon as it’s done.` };
    case "awaiting_stock":
      return { tone: "wait", title: "Your eSIM is being prepared.", body: `Your payment went through. Your eSIM will be emailed to ${email} as soon as it’s ready, usually within a few hours.` };
    case "cancelled":
      return { tone: "off", title: "We couldn’t issue this eSIM.", body: `We’ve emailed ${email} with the reason. If you were charged, you’ll get your money back.` };
    default:
      return { tone: "wait", title: "Payment received.", body: `Your eSIM QR code will be sent to ${email} shortly.` };
  }
}
