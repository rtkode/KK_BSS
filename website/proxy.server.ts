import { NextResponse, type NextRequest } from 'next/server';
import { PAGES } from '@/content/seo';
// The documentation lives at /APIs/Documentation. People also type /apis, /apis/documentation or /APIs, or /developers and /docs, so every other spelling leads there.
const RIGHT = Object.keys(PAGES).filter(p => p.startsWith('/APIs/')), DOCS = '/APIs/Documentation';
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.replace(/\/+$/, '');
  const page = /^\/(apis|developers?|docs)$/i.test(path) ? DOCS : RIGHT.find(r => r.toLowerCase() === path.toLowerCase());
  if (!page || page === path) return NextResponse.next();
  const url = req.nextUrl.clone(); url.pathname = page;
  return NextResponse.redirect(url, 308);
}
export const config = { matcher: ['/([aA][pP][iI][sS])/:path*', '/([dD][eE][vV][eE][lL][oO][pP][eE][rR][sS]?)', '/([dD][oO][cC][sS])'] };
