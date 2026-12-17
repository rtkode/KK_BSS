// Filled in at build time by vite.config.ts (see VERSION at the repo root).
declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_BUILT__: string;

export const APP_VERSION = __APP_VERSION__;
export const APP_COMMIT = __APP_COMMIT__;
export const APP_BUILT = __APP_BUILT__;

/** "v1.0.339", with the commit and build time on hover. */
export function AppVersion({ className }: { className?: string }) {
  const built = new Date(APP_BUILT);
  const title = [APP_COMMIT && `Build ${APP_COMMIT}`, !Number.isNaN(built.getTime()) && built.toLocaleString()].filter(Boolean).join(" · ");
  return <span className={className} title={title || undefined} data-testid="app-version">v{APP_VERSION}</span>;
}
