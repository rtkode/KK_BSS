import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, call, type Me } from "@/api/client";
import { keys, useMe, usePublicBranding, useSetupStatus } from "@/app/queries";
import { DEFAULT_LANGUAGE, LANGUAGES, isLanguage, setCurrentLanguage, translate, translateOr, translateText, type Vars } from "./core";

export { LANGUAGES, getLanguage, t as tNow } from "./core";

const STORAGE_KEY = "kk.language";

function stored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function remember(code: string | null) {
  try {
    if (code) localStorage.setItem(STORAGE_KEY, code);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private window: the choice lasts until reload */
  }
}

type I18n = {
  /** The language on screen. */
  lang: string;
  t: (key: string, vars?: Vars) => string;
  /** t with a fallback for keys that may not exist (server-defined names such as modules). */
  tOr: (key: string, fallback: string, vars?: Vars) => string;
  /** A built-in menu label or hint, translated unless an admin renamed it. */
  tMenu: (english: string) => string;
  /** Change the language. Signed in: saved to the account; null follows the account default. */
  setLanguage: (code: string | null) => Promise<void>;
  /** The signed-in user's own choice (null: following the account), or the device's choice. */
  choice: string | null;
  /** The account's default language (signed in) or the sign-in page's. */
  accountLanguage: string;
  languages: typeof LANGUAGES;
};

const Ctx = createContext<I18n | null>(null);

/**
 * Picks the language: the signed-in user's choice, else the one picked on this device (e.g.
 * on the sign-in page), else the account's default, else English.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const setup = useSetupStatus();
  const configured = setup.data?.configured === true;
  const me = useMe(configured).data;
  const branding = usePublicBranding(configured).data;
  const [device, setDevice] = useState<string | null>(() => (isLanguage(stored()) ? stored() : null));

  const accountLanguage = me?.account_language ?? branding?.language ?? DEFAULT_LANGUAGE;
  const userChoice = me ? me.language_choice ?? null : undefined;
  const lang = [userChoice, device, accountLanguage].find(isLanguage) ?? DEFAULT_LANGUAGE;
  setCurrentLanguage(lang);

  // A language picked on the sign-in page becomes the user's own once they're in.
  useEffect(() => {
    if (me && me.status === "ok" && me.language_choice == null && device && device !== me.account_language) {
      call(api.PUT("/api/v1/auth/me/language", { body: { language: device } }))
        .then((next) => qc.setQueryData<Me | null>(keys.me, (old) => (old ? { ...old, ...next, csrf_token: old.csrf_token } : old)))
        .catch(() => undefined);
    }
  }, [me, device, qc]);

  const setLanguage = useCallback(
    async (code: string | null) => {
      const next = isLanguage(code) ? code : null;
      remember(next);
      setDevice(next);
      if (me) {
        const saved = await call(api.PUT("/api/v1/auth/me/language", { body: { language: next } }));
        qc.setQueryData<Me | null>(keys.me, (old) => (old ? { ...old, ...saved, csrf_token: old.csrf_token } : old));
      }
    },
    [me, qc],
  );

  const value = useMemo<I18n>(
    () => ({
      lang,
      t: (key, vars) => translate(lang, key, vars),
      tOr: (key, fallback, vars) => translateOr(lang, key, fallback, vars),
      tMenu: (english) => translateText(lang, "menu", english),
      setLanguage,
      choice: me ? me.language_choice ?? null : device,
      accountLanguage,
      languages: LANGUAGES,
    }),
    [lang, setLanguage, me, device, accountLanguage],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}

/** Shorthand: const t = useT(); t("users.title"). */
export const useT = () => useI18n().t;
