import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Shops are served by the KK BSS API at their own addresses (/s/<shop>/, a sub-domain, the
 *  shop's domain); it asks this server for each page. Scripts and styles load from
 *  /store-api/v1/next/_next/..., which every shop address passes to the API, and the API passes
 *  on to this server. */
const config = {
  assetPrefix: "/store-api/v1/next",
  poweredByHeader: false,
  reactStrictMode: true,
  // No source maps for browsers, and no picture resizer (/_next/image): it would fetch and
  // process addresses a visitor picks. The API never passes that address on either.
  productionBrowserSourceMaps: false,
  images: { unoptimized: true },
  // Pages are plain addresses with no trailing slash; the API owns redirects.
  skipTrailingSlashRedirect: true,
  output: "standalone",
  // Standalone output traces files from this folder only.
  outputFileTracingRoot: here,
  // The picture resizer's library is never used (above), and it is built for the computer that runs
  // the build (a Mac), not for the server: leave it out.
  outputFileTracingExcludes: { "*": ["node_modules/sharp/**", "node_modules/@img/**"] },
  // Built with webpack (package.json): Turbopack adds an inline script to every page, which the
  // shops' Content-Security-Policy (no inline scripts) would block.
};

export default config;
