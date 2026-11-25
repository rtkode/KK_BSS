/**
 * Partner sign-in pages. A partner's page is reached at /p/<partner short name> (or on the
 * partner's own domain or sub-domain, which the server recognises by itself). The short name
 * is remembered for this browser tab so the later sign-in steps (new password, 2FA) and the
 * page shown after a session ends keep the partner's look.
 */
const KEY = "kk.portal";
const PORTAL_PATH = /^\/p\/([a-z0-9-]{1,100})\/?$/;

export function portalFromPath(pathname: string): string | null {
  return PORTAL_PATH.exec(pathname)?.[1] ?? null;
}

function stored(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}

function store(value: string | null) {
  try {
    if (value) sessionStorage.setItem(KEY, value); else sessionStorage.removeItem(KEY);
  } catch { /* private window */ }
}

/** The partner page this tab is on: from the address, or, only on the later sign-in steps
 * (/login/...), the one the person started from. Anywhere else it is the platform's page, so
 * opening the main address never lands on a partner's page. */
export function activePortal(pathname: string = window.location.pathname): string | null {
  const fromPath = portalFromPath(pathname);
  if (fromPath) {
    if (stored() !== fromPath) store(fromPath);
    return fromPath;
  }
  if (pathname.startsWith("/login/")) return stored();
  if (pathname === "/login") store(null);
  return null;
}

/** Forget the partner page once sign-in is over or the person goes to the platform's page. */
export function forgetPortal() {
  store(null);
}

/** Where to send someone who is not signed in: the sign-in step pages keep the partner's page
 * they started on; everything else goes to the platform's page. */
export function loginPath(): string {
  const p = activePortal();
  return p ? `/p/${p}` : "/login";
}

/** Same address, so the app can move there without a full reload. */
export function sameOriginPath(url: string): string | null {
  try {
    const u = new URL(url, window.location.href);
    return u.origin === window.location.origin ? u.pathname : null;
  } catch {
    return null;
  }
}
