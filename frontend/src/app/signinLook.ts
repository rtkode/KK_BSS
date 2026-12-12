import { useSyncExternalStore } from "react";
import { DARK_THEMES, themeDef, themeMode, type DarkThemeId } from "./themes";

/**
 * Light or dark for the sign-in page. Nobody is signed in there, so this browser remembers it:
 * the person's own dark theme once they sign in with one, or what they last picked with the
 * sun / moon switch on the sign-in page. "light" (or nothing) shows the account's own page.
 */
export type SigninLook = "light" | DarkThemeId;

const KEY = "kkbss.signin.look";
const listeners = new Set<() => void>();

function read(): SigninLook {
  try {
    const v = localStorage.getItem(KEY);
    return DARK_THEMES.some((t) => t.id === v) ? (v as DarkThemeId) : "light";
  } catch {
    return "light"; // private window
  }
}

export function setSigninLook(look: SigninLook) {
  try {
    if (look === "light") localStorage.removeItem(KEY); else localStorage.setItem(KEY, look);
  } catch { /* private window */ }
  listeners.forEach((l) => l());
}

/** Remember a signed-in person's theme for the next time this browser shows the sign-in page. */
export function rememberSigninLook(theme: string | null | undefined) {
  const t = themeDef(theme);
  const next: SigninLook = themeMode(t) === "dark" ? (t.id as DarkThemeId) : "light";
  if (next !== read()) setSigninLook(next);
}

/** The dark theme to switch to from the sign-in page: the last one used, else Navy. */
let lastDark: DarkThemeId = "navy";

export function useSigninLook(): [SigninLook, (dark: boolean) => void] {
  const look = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    read,
    () => "light" as SigninLook,
  );
  if (look !== "light") lastDark = look;
  return [look, (dark) => setSigninLook(dark ? lastDark : "light")];
}

/**
 * Which sign-in page to show: the usual one, or the simple view's (big, friendly, like the
 * simple home page). This browser remembers the layout of whoever last signed in on it; before
 * that, a partner's own sign-in page follows the home view its account above set for it.
 */
const LAYOUT_KEY = "kkbss.signin.layout";
type SigninLayout = "full" | "simple";

function readLayout(): SigninLayout | null {
  try {
    const v = localStorage.getItem(LAYOUT_KEY);
    return v === "simple" || v === "full" ? v : null;
  } catch {
    return null;
  }
}

export function rememberSigninLayout(layout: SigninLayout) {
  try { if (readLayout() !== layout) localStorage.setItem(LAYOUT_KEY, layout); } catch { /* private window */ }
}

export function signinIsSimple(pageHomeView: string | null | undefined): boolean {
  return (readLayout() ?? pageHomeView) === "simple";
}
