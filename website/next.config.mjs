// PREVIEW=1 makes a plain static copy (folder out/) with relative links and no enquiry server.
// Files ending in .server.ts(x) exist only in the real, server build.
const preview = process.env.PREVIEW === '1';

const headers = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
];

/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  reactStrictMode: true,
  images: { unoptimized: true },
  env: { NEXT_PUBLIC_PREVIEW: preview ? '1' : '', SITE_URL: process.env.SITE_URL || '' }, // written into the build
  pageExtensions: preview ? ['tsx', 'ts'] : ['server.tsx', 'server.ts', 'tsx', 'ts'],
  ...(preview
    ? { output: 'export', assetPrefix: '.' }
    : { output: 'standalone', experimental: { inlineCss: true }, outputFileTracingRoot: import.meta.dirname, headers: async () => [{ source: '/:path*', headers }],
        // Before the launch proxy.server.ts marks the homepage, and the countdown (app/soon) stands in its place.
        rewrites: async () => ({ beforeFiles: [{ source: '/', has: [{ type: 'header', key: 'x-soon' }], destination: '/soon' }] }) }),
};
