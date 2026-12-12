/**
 * A copy of what is typed into a page, taken from the page itself so it works on every form
 * without the form doing anything. It is kept in the browser so a draft outlives a reload, and
 * typed back into the same page when the draft is opened again.
 *
 * Passwords, keys, secrets and files are never copied: those stay only in the open page.
 */

export type Field = {
  /** Which field: kind, then its name, label or placeholder, then which one of that name. */
  k: string;
  /** Position among all fields, used when names are missing. */
  o: number;
  v: string | boolean;
};

const SKIP_TYPES = new Set(["password", "file", "hidden", "submit", "button", "reset", "image"]);
const SECRET = /pass(word)?|secret|token|api[\s_-]?key|private[\s_-]?key|signature|otp|one[\s_-]?time|cvv|cvc|card[\s_-]?number|iban/i;
const SEARCHY = /search|filter|buscar|filtrar/i;

type El = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** The words a person would use for this field: its label, name or placeholder. */
function nameOf(el: El): string {
  const lab = el.labels?.[0];
  // A label can wrap its control: leave the control's own text (a select's options) out.
  const label = lab ? (lab.textContent ?? "").replace(el.textContent ?? "", "").trim() : "";
  const aria = el.getAttribute("aria-label")?.trim();
  const ph = "placeholder" in el ? el.placeholder?.trim() : "";
  // React's useId ids («r1», :r1:) change between visits, so they don't name a field.
  const id = el.id && !/[:«»]/.test(el.id) ? el.id : "";
  return (el.name || id || aria || label || ph || "").slice(0, 80);
}

function typeOf(el: El): string {
  return el instanceof HTMLInputElement ? el.type || "text" : el.tagName.toLowerCase();
}

/** A search box or list filter: typing there is looking, not work to keep. */
export function isLookup(el: Element): boolean {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.closest("[data-draft-ignore]")) return true;
  if (el instanceof HTMLInputElement && el.type === "search") return true;
  if (el.getAttribute("role") === "searchbox" || el.getAttribute("role") === "combobox" && !el.closest("form,[role=dialog]")) return true;
  return SEARCHY.test(`${el.name} ${el.getAttribute("aria-label") ?? ""} ${"placeholder" in el ? el.placeholder : ""}`);
}

function keepable(el: El): boolean {
  if (el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) return false;
  if (el.disabled || el.closest("[data-draft-ignore]") || isLookup(el)) return false;
  if (el.autocomplete === "new-password" || el.autocomplete === "current-password" || el.autocomplete === "one-time-code") return false;
  return !SECRET.test(`${el.name} ${el.id} ${el.getAttribute("aria-label") ?? ""} ${el.labels?.[0]?.textContent ?? ""}`);
}

function fieldsIn(roots: Element[]): El[] {
  return roots.flatMap((r) => Array.from(r.querySelectorAll<El>("input, select, textarea"))).filter(keepable);
}

/** Copy what is typed into these parts of the page (the page, and any dialog it has open). */
export function capture(roots: Element[]): Field[] {
  const seen = new Map<string, number>();
  return fieldsIn(roots).map((el, o) => {
    const base = `${typeOf(el)}|${nameOf(el)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const v = el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? el.checked : el.value;
    return { k: `${base}|${n}`, o, v };
  });
}

/** Has anything been typed at all? A form left empty is not worth a draft. */
export function hasContent(fields: Field[]): boolean {
  return fields.some((f) => (typeof f.v === "string" ? f.v.trim() !== "" : f.v));
}

/** The first thing typed into a text box: usually the name of what is being made. */
export function headline(fields: Field[]): string | null {
  const named = fields.find((f) => typeof f.v === "string" && f.v.trim().length > 1 && /^(text|textarea)\|.*name/i.test(f.k))
    ?? fields.find((f) => typeof f.v === "string" && f.v.trim().length > 1 && /^text\|/.test(f.k));
  return named ? String(named.v).trim().slice(0, 60) : null;
}

function setValue(el: El, v: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  // React tracks the value it last set: going through the native setter makes it see a change.
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  if (!(el instanceof HTMLSelectElement)) el.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Type a copy back into the page. Fields are found by name first, by position when the page has
 * the same fields in the same order. Returns how many fields now hold the copied value.
 */
export function replay(roots: Element[], fields: Field[]): { done: number; total: number } {
  const els = fieldsIn(roots);
  const now = capture(roots);
  const byKey = new Map(now.map((f, i) => [f.k, els[i]!] as const));
  const samePlan = now.length === fields.length;
  let done = 0;
  for (const f of fields) {
    const el = byKey.get(f.k) ?? (samePlan ? els[f.o] : undefined);
    if (!el) continue;
    if (typeof f.v === "boolean") {
      const box = el as HTMLInputElement;
      if (box.checked !== f.v) box.click();
      if (box.checked === f.v) done++;
    } else {
      if (el.value !== f.v) {
        if (el instanceof HTMLSelectElement && !Array.from(el.options).some((o) => o.value === f.v)) continue;
        setValue(el, f.v);
      }
      if (el.value === f.v) done++;
    }
  }
  return { done, total: fields.length };
}
