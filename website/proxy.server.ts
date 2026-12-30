import { NextResponse, type NextRequest } from 'next/server';
import { LAUNCH } from '@/content/launch';
import { PAGES } from '@/content/seo';
// The documentation lives at /APIs/Documentation. People also type /apis, /apis/documentation or /APIs, or /developers and /docs, so every other spelling leads there.
const RIGHT = Object.keys(PAGES).filter(p => p.startsWith('/APIs/')), DOCS = '/APIs/Documentation';
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.replace(/\/+$/, ''), url = req.nextUrl.clone();
  // Closed until the launch: / is the countdown and every other page leads to it. The server's clock decides, so nothing has to be published at midnight.
  if (Date.now() < LAUNCH) {
    const headers = { 'Cache-Control': 'no-store', 'X-Soon': '1' }; // components/Launch.tsx waits until X-Soon is gone
    // next.config.mjs shows /soon at / when it sees this header. A rewrite from here would fail behind nginx: Next takes https://localhost for another server and calls it.
    if (!path) { const to = new Headers(req.headers); to.set('x-soon', '1'); return NextResponse.next({ request: { headers: to }, headers }); }
    url.pathname = '/'; return NextResponse.redirect(url, { status: 307, headers });
  }
  if (path === '/soon') { url.pathname = '/'; return NextResponse.redirect(url, 307); }
  const page = /^\/(apis|developers?|docs)$/i.test(path) ? DOCS : RIGHT.find(r => r.toLowerCase() === path.toLowerCase());
  if (!page || page === path) return NextResponse.next();
  url.pathname = page;
  return NextResponse.redirect(url, 308);
}
// Every page. Not: files, the enquiry list /desk (it has its own password), the short links /go/... (they lead to a page) and what the pages send to the server.
export const config = { matcher: ['/((?!_next/|api/|media/.|fonts/|go/|desk$|desk/|favicon\\.svg$|launch\\.ics$|robots\\.txt$|sitemap\\.xml$).*)'] };
