/**
 * Translations. Each language is one file in ./locales/<code>.json; adding a language is
 * adding a file (and a matching backend/app/locales/<code>.json for its emails). Anything a
 * language leaves out falls back to English, so a new file can start small.
 *
 *   t("users.title")                         a plain string
 *   t("users.count", { count: 3 })           picks users.count_one / users.count_other
 *   t("login.message", { name: "Acme" })     fills {name}
 *
 * Two dictionaries are looked up by their English text instead of a key, for text that
 * reaches the app as English: "menu" (built-in menu items, unless an admin renamed them) and
 * "server" (messages written by the API).
 */

type Dict = { [key: string]: string | Dict };

const files = import.meta.glob<{ default: Dict }>("./locales/*.json", { eager: true });

export const LOCALES: Record<string, Dict> = {};
for (const [path, mod] of Object.entries(files)) {
  const code = path.match(/\/([\w-]+)\.json$/)?.[1];
  if (code) LOCALES[code] = mod.default;
}

export const DEFAULT_LANGUAGE = "en";

/** Every language the app has a file for, English first, then by name. */
export const LANGUAGES: { code: string; name: string }[] = Object.keys(LOCALES)
  .map((code) => ({ code, name: metaName(code) }))
  .sort((a, b) => (a.code === DEFAULT_LANGUAGE ? -1 : b.code === DEFAULT_LANGUAGE ? 1 : a.name.localeCompare(b.name)));

function metaName(code: string): string {
  const meta = LOCALES[code]?._meta;
  return (typeof meta === "object" && typeof meta.name === "string" && meta.name) || code;
}

export const isLanguage = (code: string | null | undefined): code is string => !!code && code in LOCALES;

/** The language currently on screen, for code outside React (dates, API errors). */
let current = DEFAULT_LANGUAGE;
export const getLanguage = () => current;
export const setCurrentLanguage = (code: string) => {
  current = isLanguage(code) ? code : DEFAULT_LANGUAGE;
  document.documentElement.lang = current;
};

function lookup(dict: Dict | undefined, key: string): string | undefined {
  let node: string | Dict | undefined = dict;
  for (const part of key.split(".")) {
    if (typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

export type Vars = Record<string, string | number | null | undefined>;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (vars[name] == null ? m : String(vars[name])));
}

/** Like translate, but with a fallback (e.g. the server's English name) when the key is missing. */
export function translateOr(lang: string, key: string, fallback: string, vars?: Vars): string {
  const text = lookup(LOCALES[lang], key) ?? lookup(LOCALES[DEFAULT_LANGUAGE], key);
  return text === undefined ? fallback : fill(text, vars);
}

export function translate(lang: string, key: string, vars?: Vars): string {
  const find = (k: string) => lookup(LOCALES[lang], k) ?? lookup(LOCALES[DEFAULT_LANGUAGE], k);
  let text: string | undefined;
  if (typeof vars?.count === "number") {
    const form = new Intl.PluralRules(lang).select(vars.count);
    text = find(`${key}_${form}`) ?? find(`${key}_other`);
  }
  text ??= find(key);
  if (text === undefined) {
    if (import.meta.env.DEV) console.warn(`[i18n] missing text: ${key}`);
    return key;
  }
  return fill(text, vars);
}

/** Text that arrives in English (menu labels, API messages): translated if the language has it. */
export function translateText(lang: string, area: "menu" | "server" | "builderText", english: string): string {
  const dict = LOCALES[lang]?.[area];
  const hit = typeof dict === "object" ? dict[english] : undefined;
  return typeof hit === "string" ? hit : english;
}

export const t = (key: string, vars?: Vars) => translate(current, key, vars);

/** A key's text in the current language (English fallback), or undefined if there is none. */
export function maybe(key: string, vars?: Vars): string | undefined {
  const text = lookup(LOCALES[current], key) ?? lookup(LOCALES[DEFAULT_LANGUAGE], key);
  return text === undefined ? undefined : fill(text, vars);
}
