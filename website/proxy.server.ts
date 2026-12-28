import { NextResponse, type NextRequest } from 'next/server';
// The documentation lives at /APIs/Documentation. People also type /apis, /apis/documentation or /APIs, so every other spelling leads there.
const RIGHT = ['/APIs/Documentation', '/APIs/Documentation/B2B', '/APIs/Documentation/B2C'];
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.replace(/\/+$/, '');
  const page = /^\/apis$/i.test(path) ? RIGHT[0] : RIGHT.find(r => r.toLowerCase() === path.toLowerCase());
  if (!page || page === path) return NextResponse.next();
  const url = req.nextUrl.clone(); url.pathname = page;
  return NextResponse.redirect(url, 308);
}
export const config = { matcher: ['/([aA][pP][iI][sS])/:path*'] };
