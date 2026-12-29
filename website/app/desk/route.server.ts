// The team's list of enquiries: /desk, user name "desk", password DESK_PASSWORD. /desk?csv downloads it.
import { VISIT_KEYS, cameFrom } from '@/lib/campaign';
import { base, esc, page, refuse } from '@/lib/desk';
import { cell } from '@/lib/enquiry';
import { list, type Saved } from '@/lib/store';
import { sayTrail } from '@/lib/visits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const COLS: (keyof Saved)[] = ['at', 'ref', 'name', 'email', 'company', 'country', 'market', 'size', 'brand', 'message', 'page', ...VISIT_KEYS, 'seen'];

export async function GET(req: Request) {
  const no = refuse(req); if (no) return no;
  const rows = await list();
  if (new URL(req.url).searchParams.has('csv'))
    return new Response('\ufeff' + [COLS.join(','), ...rows.map(r => COLS.map(c => cell(c === 'seen' ? sayTrail(r.seen) : String(r[c] ?? ''))).join(','))].join('\r\n'), { headers: { ...base, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="enquiries.csv"' } });
  const count = new Map<string, number>();
  for (const r of rows) { const k = [r.source, r.campaign].filter(Boolean).join(', ') || 'not known'; count.set(k, (count.get(k) || 0) + 1); }
  const from = [...count].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('');
  const body = rows.map(r => `<article><h2>${esc(r.company || r.name)}</h2><p>${esc([r.name, r.country, r.market, r.size].filter(Boolean).join(' · '))}</p><p><a href="mailto:${esc(encodeURIComponent(r.email))}">${esc(r.email)}</a></p><pre>${esc(r.message)}</pre>${r.seen ? `<p class="looked">Looked at ${esc(sayTrail(r.seen))}</p>` : ''}<small>${esc(r.at.slice(0, 16).replace('T', ' '))} UTC · ${esc(r.ref)}${r.brand ? ` · tried the name “${esc(r.brand)}”` : ''}${cameFrom(r) ? ` · came from ${esc(cameFrom(r))}` : ''}</small></article>`).join('');
  return page('enquiries', 'Enquiries', `<h1>${rows.length} ${rows.length === 1 ? 'enquiry' : 'enquiries'}</h1>${rows.length ? '<p style="margin:14px 0 0"><a href="?csv">Download as CSV</a></p>' + `<table style="margin:28px 0 36px"><caption>Where they came from</caption>${from}</table>` : '<p style="margin-top:14px">New enquiries from the website appear here.</p>'}${body}`);
}
