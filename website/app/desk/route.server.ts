// The team's list of enquiries: /desk, user name "desk", password DESK_PASSWORD. /desk?csv downloads it.
import { createHash, timingSafeEqual } from 'node:crypto';
import { VISIT_KEYS, cameFrom } from '@/lib/campaign';
import { cell, limiter } from '@/lib/enquiry';
import { list, type Saved } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const wrong = limiter(10, 600_000);
const sha = (s: string) => createHash('sha256').update(s).digest();
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const base = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const COLS: (keyof Saved)[] = ['at', 'ref', 'name', 'email', 'company', 'country', 'market', 'size', 'brand', 'message', 'page', ...VISIT_KEYS];

export async function GET(req: Request) {
  const pass = process.env.DESK_PASSWORD;
  if (!pass) return new Response('Not found', { status: 404 });
  const given = req.headers.get('authorization') || '', want = 'Basic ' + Buffer.from(`desk:${pass}`).toString('base64');
  if (!timingSafeEqual(sha(given), sha(want))) {
    if (given && !wrong(req.headers.get('x-real-ip') || 'direct')) return new Response('Too many tries. Wait ten minutes.', { status: 429, headers: base });
    return new Response('Sign in', { status: 401, headers: { ...base, 'WWW-Authenticate': 'Basic realm="telko.lab enquiries", charset="UTF-8"' } });
  }
  const rows = await list();
  if (new URL(req.url).searchParams.has('csv'))
    return new Response('\ufeff' + [COLS.join(','), ...rows.map(r => COLS.map(c => cell(String(r[c] ?? ''))).join(','))].join('\r\n'), { headers: { ...base, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="enquiries.csv"' } });
  const count = new Map<string, number>();
  for (const r of rows) { const k = [r.source, r.campaign].filter(Boolean).join(', ') || 'not known'; count.set(k, (count.get(k) || 0) + 1); }
  const from = [...count].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('');
  const body = rows.map(r => `<article><h2>${esc(r.company || r.name)}</h2><p>${esc([r.name, r.country, r.market, r.size].filter(Boolean).join(' · '))}</p><p><a href="mailto:${esc(encodeURIComponent(r.email))}">${esc(r.email)}</a></p><pre>${esc(r.message)}</pre><small>${esc(r.at.slice(0, 16).replace('T', ' '))} UTC · ${esc(r.ref)}${r.brand ? ` · tried the name “${esc(r.brand)}”` : ''}${cameFrom(r) ? ` · came from ${esc(cameFrom(r))}` : ''}</small></article>`).join('');
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Enquiries</title><style>body{font:16px/1.5 system-ui;margin:0 auto;max-width:760px;padding:32px 20px;color:#06100F}h1{font-size:32px}article{border-top:1px solid #cdd6d3;padding:20px 0}h2{font-size:20px;margin:0}p{margin:4px 0}pre{font:inherit;white-space:pre-wrap;margin:10px 0}a{color:#00786F}small{color:#51605d}table{border-collapse:collapse;margin:20px 0 32px}caption{text-align:left;font-weight:700}td{padding:4px 32px 4px 0}</style><h1>${rows.length} ${rows.length === 1 ? 'enquiry' : 'enquiries'}</h1>${rows.length ? '<p><a href="?csv">Download as CSV</a></p>' + `<table><caption>Where they came from</caption>${from}</table>` : '<p>New enquiries from the website appear here.</p>'}${body}</html>`, { headers: { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } });
}
