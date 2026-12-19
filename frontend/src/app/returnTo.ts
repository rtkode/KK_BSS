/**
 * The page someone asked for before they were signed in (a pasted or bookmarked link, or a page
 * left open until the session ran out). The app sends them to sign in first, then on to that page.
 *
 * Kept for this browser tab only, and only ever an address inside this app: a path that starts
 * with one "/" (never "//host" or "/\host", which a browser reads as another site), so it can't
 * be used to send someone elsewhere after they sign in. Sign-in, setup and activation pages are
 * never remembered. Rights are still checked by the page itself and by the server.
 */
const KEY = "kk.returnTo";
const NOT_REMEMBERED = /^\/(login|p|setup|activate)(\/|$)/;

export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value || value.length > 2000) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  if (/[\u0000-\u001f\\]/.test(value)) return null;
  const path = value.split(/[?#]/)[0] ?? value;
  if (path === "/" || NOT_REMEMBERED.test(path)) return null;
  return value;
}

export function rememberReturn(value: string) {
  const safe = safeReturnPath(value);
  try {
    if (safe) sessionStorage.setItem(KEY, safe);
  } catch { /* private window */ }
}

/** The remembered page. It is forgotten once the person is on an app page (see Gate). */
export function peekReturn(): string | null {
  try {
    return safeReturnPath(sessionStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function forgetReturn() {
  try { sessionStorage.removeItem(KEY); } catch { /* private window */ }
}

/** The sign-in step page this tab has shown (kept for the tab, so it holds across a reload or
 * a Back that loads another page). Leaving it with Back or Forward cancels the sign-in. */
const STEP_KEY = "kk.signinStep";

export function stepShown(): string | null {
  try { return sessionStorage.getItem(STEP_KEY); } catch { return null; }
}

export function setStepShown(route: string | null) {
  try {
    if (route) sessionStorage.setItem(STEP_KEY, route); else sessionStorage.removeItem(STEP_KEY);
  } catch { /* private window */ }
}
