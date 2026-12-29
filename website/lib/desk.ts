// What /desk and /desk/visitors share: the sign-in (user "desk", password DESK_PASSWORD) and the look.
import { createHash, timingSafeEqual } from 'node:crypto';
import { limiter } from './enquiry';

const wrong = limiter(10, 600_000), sha = (s: string) => createHash('sha256').update(s).digest();
export const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const base = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

/** An answer to send instead of the page, or null when the visitor may see it. */
export function refuse(req: Request) {
  const pass = process.env.DESK_PASSWORD;
  if (!pass) return new Response('Not found', { status: 404 });
  const given = req.headers.get('authorization') || '', want = 'Basic ' + Buffer.from(`desk:${pass}`).toString('base64');
  if (timingSafeEqual(sha(given), sha(want))) return null;
  if (given && !wrong(req.headers.get('x-real-ip') || 'direct')) return new Response('Too many tries. Wait ten minutes.', { status: 429, headers: base });
  return new Response('Sign in', { status: 401, headers: { ...base, 'WWW-Authenticate': 'Basic realm="telko.lab enquiries", charset="UTF-8"' } });
}

const STYLE = `:root{--ink:#06100F;--soft:#51605d;--line:#dfe6e3;--mist:#f1f5f3;--bar:#00857E}
*{box-sizing:border-box}body{font:400 16px/1.5 Inter,system-ui,sans-serif;margin:0 auto;max-width:1240px;padding:28px clamp(18px,4vw,48px) 72px;color:var(--ink);background:#fff;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ol,ul,dl,dd,figure{margin:0;padding:0}ol,ul{list-style:none}a{color:#00786F;text-underline-offset:.2em}small,.quiet{color:var(--soft);font-size:14px}:focus-visible{outline:3px solid #EF3938;outline-offset:2px;border-radius:4px}
header{display:flex;flex-wrap:wrap;gap:14px 28px;align-items:center;justify-content:space-between;margin-bottom:44px}nav{display:flex;flex-wrap:wrap;gap:6px}nav a{padding:9px 16px;border-radius:99px;text-decoration:none;color:var(--ink);font-weight:550;min-height:42px}nav a:hover{background:var(--mist)}nav a[aria-current]{background:var(--ink);color:#fff}
h1{font-size:clamp(34px,4.6vw,60px);line-height:1.04;font-weight:800;letter-spacing:-.045em;text-wrap:balance}h2{font-size:22px;letter-spacing:-.025em;line-height:1.25}
article{border-top:1px solid var(--line);padding:22px 0;max-width:800px}article h2{margin-bottom:2px}article p{margin:4px 0}pre{font:inherit;white-space:pre-wrap;margin:10px 0}.looked{background:var(--mist);border-radius:12px;padding:10px 14px;margin:10px 0!important}
table{border-collapse:collapse}td,th{padding:5px 28px 5px 0;text-align:left;font-weight:400}caption{text-align:left;font-weight:700;padding-bottom:6px}`;

export const page = (at: 'visitors' | 'enquiries', title: string, body: string, style = '', aside = '') => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format('woff2');font-weight:100 900}${STYLE}${style}</style></head><body><header><nav aria-label="Desk"><a href="/desk/visitors"${at === 'visitors' ? ' aria-current="page"' : ''}>Visitors</a><a href="/desk"${at === 'enquiries' ? ' aria-current="page"' : ''}>Enquiries</a></nav>${aside}</header>${body}</body></html>`, { headers: { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'" } });
