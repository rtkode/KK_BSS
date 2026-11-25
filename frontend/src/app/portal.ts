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

/** The partner page this tab is on: from the address, or remembered from earlier. The
 * platform's own /login forgets it. */
export function activePortal(pathname: string = window.location.pathname): string | null {
  const fromPath = portalFromPath(pathname);
  if (fromPath) {
    if (stored() !== fromPath) store(fromPath);
    return fromPath;
  }
  if (pathname === "/login") {
    store(null);
    return null;
  }
  return stored();
}

/** Where to send someone who is not signed in. */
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
