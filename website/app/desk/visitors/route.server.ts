// What visitors of the website look at: /desk/visitors, with the sign-in of /desk. ?days=7
import { DEEDS, pageName } from '@/content/parts';
import { esc, page, refuse } from '@/lib/desk';
import { list } from '@/lib/store';
import { dayBack, notes } from '@/lib/visitfile';
import { LOOKED, report, spell, type Row, type Visit } from '@/lib/visits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const RANGES: [number, string][] = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [365, 'A year']];
const num = (n: number) => n.toLocaleString('en-US'), people = (n: number) => `${num(n)} ${n === 1 ? 'visitor' : 'visitors'}`;
const region = new Intl.DisplayNames('en', { type: 'region' }), country = (c: string) => (c ? region.of(c) || c : 'Not known');
const NICE: Record<string, string> = { direct: 'Typed the address or not known', google: 'Google', bing: 'Bing', linkedin: 'LinkedIn', youtube: 'YouTube', chatgpt: 'ChatGPT', whatsapp: 'WhatsApp', tiktok: 'TikTok', x: 'X' };
const source = (s: string) => NICE[s] || s.charAt(0).toUpperCase() + s.slice(1);
const date = (d: string, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });

/** A list with one bar per line. The bar counts visitors; the time beside it is the average for each of them. */
const bars = (title: string, line: string, rows: Row[], max: number, name: (r: Row) => string = r => r.name, time = true) => {
  const top = Math.max(1, ...rows.map(r => r.visitors));
  return `<section class="card"><h2>${title}</h2><p class="quiet">${line}</p>${rows.length ? `<table class="bars"><thead><tr><th scope="col">Name</th><th scope="col">Visitors</th>${time ? '<th scope="col">Time each</th>' : ''}</tr></thead><tbody>${rows.slice(0, max).map(r => `<tr><th scope="row">${esc(name(r))}${r.under ? ` <small>${esc(r.under)}</small>` : ''}<i style="width:${(r.visitors / top * 100).toFixed(1)}%"></i></th><td>${num(r.visitors)}</td>${time ? `<td>${spell(Math.round(r.secs / r.visitors))}</td>` : ''}</tr>`).join('')}</tbody></table>${rows.length > max ? `<p class="quiet">and ${rows.length - max} more</p>` : ''}` : '<p class="none">Nothing yet.</p>'}</section>`;
};

function days(counts: Map<string, number>, from: string, n: number) {
  // Up to 31 columns by day; longer times are put together by week or month, or the columns would be too thin to point at.
  const size = n > 100 ? 'month' : n > 31 ? 'week' : 'day', cols: { name: string; n: number }[] = []; let key = '';
  for (let i = n - 1; i >= 0; i--) {
    const d = dayBack(i); if (d < from) continue;
    const k = size === 'day' ? d : size === 'month' ? d.slice(0, 7) : String(Math.floor((Date.parse(d) / 86_400_000 + 3) / 7)); // weeks from Monday
    if (k !== key) { cols.push({ name: size === 'month' ? date(d, { month: 'long', year: 'numeric' }) : size === 'week' ? `Week from ${date(d)}` : date(d, { weekday: 'short', day: 'numeric', month: 'short' }), n: 0 }); key = k; }
    cols.at(-1)!.n += counts.get(d) || 0;
  }
  if (cols.length < 2) return '';
  const top = Math.max(1, ...cols.map(c => c.n)), best = cols.findIndex(c => c.n === top);
  return `<section class="card full"><h2>Visitors by ${size}</h2><div class="cols" role="img" aria-label="Columns. The numbers are in the table below.">${cols.map((c, i) => `<span${i > cols.length * .75 ? ' class="right"' : ''}><i style="height:${(c.n / top * 100).toFixed(1)}%">${i === best && c.n ? `<b>${num(c.n)}</b>` : ''}</i><em>${esc(c.name)}: ${people(c.n)}</em></span>`).join('')}</div><p class="ends quiet"><span>${esc(cols[0].name)}</span><span>${esc(cols.at(-1)!.name)}</span></p>
    <details><summary>As a table</summary><table>${cols.map(c => `<tr><th scope="row">${esc(c.name)}</th><td>${num(c.n)}</td></tr>`).join('')}</table></details></section>`;
}

const visit = (v: Visit) => `<li><p><b>${esc([country(v.country), v.device].join(', '))}</b><small>${date(v.at.slice(0, 10))}, ${v.at.slice(11, 16)} UTC. ${spell(v.secs)} in all. ${v.source === 'direct' ? 'Typed the address or not known' : `From ${esc(source(v.source))}`}${v.campaign ? ` (${esc(v.campaign)})` : ''}</small></p>
  <ol>${v.pages.slice(0, 10).map(p => `<li>${esc(pageName(p.page))} <small>${spell(p.secs)}</small></li>`).join('')}${v.pages.length > 10 ? `<li><small>and ${v.pages.length - 10} more</small></li>` : ''}</ol>${v.deeds.size ? `<p class="did">${[...v.deeds].map(d => DEEDS[d]).join(', ')}</p>` : ''}</li>`;

const STYLE = `.sum{display:grid;gap:36px;margin-bottom:44px}.sum .lead{font-size:19px;max-width:44em;margin-top:16px;color:var(--soft)}
.figures{display:flex;flex-wrap:wrap;gap:20px 56px}.figures dt{font-size:14px;color:var(--soft)}.figures dd{font-size:clamp(28px,3vw,40px);font-weight:750;letter-spacing:-.04em;line-height:1.15}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.card{background:var(--mist);border-radius:22px;padding:26px clamp(18px,2.4vw,30px)}.card.full{grid-column:1/-1}.card>.quiet{margin-top:2px}.none{margin-top:18px}
.bars{width:100%;margin-top:14px}.bars thead th{font-size:13px;color:var(--soft);padding-bottom:4px}.bars tbody th{width:99%;padding:7px 0;font-weight:550;overflow-wrap:anywhere}.bars tbody small{font-weight:400}.bars td,.bars thead th+th{padding:7px 0 7px 22px;text-align:right;white-space:nowrap;vertical-align:top;font-variant-numeric:tabular-nums}
.bars i{display:block;height:8px;min-width:3px;margin-top:6px;border-radius:0 4px 4px 0;background:var(--bar)}
.cols{display:flex;align-items:flex-end;height:200px;margin-top:40px;border-bottom:1px solid #b9c6c1}.cols span{flex:1;height:100%;display:flex;align-items:flex-end;justify-content:center;position:relative;padding-inline:1px}.cols i{display:block;width:100%;max-width:24px;background:var(--bar);border-radius:4px 4px 0 0;position:relative}.cols b{position:absolute;bottom:100%;left:50%;transform:translate(-50%,-4px);font-style:normal;font-size:15px}
.cols em{display:none;position:absolute;bottom:calc(100% + 6px);left:0;z-index:2;background:var(--ink);color:#fff;font-style:normal;font-size:14px;padding:6px 11px;border-radius:9px;white-space:nowrap;pointer-events:none}.cols .right em{left:auto;right:0}.cols span:hover em{display:block}.cols span:hover i{background:#00635d}.ends{display:flex;justify-content:space-between;margin-top:6px!important}
details{margin-top:14px}summary{cursor:pointer;font-weight:550}details table{margin-top:10px}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:18px 28px;margin-top:20px}.steps b{display:block;font-size:32px;letter-spacing:-.04em;line-height:1.1}
.visits>li{border-top:1px solid #d3ddd9;padding:14px 0;display:grid;grid-template-columns:minmax(230px,1fr) 2.4fr;gap:4px 28px}.visits{margin-top:18px}.visits p b,.visits p small{display:block}.visits ol{display:flex;flex-wrap:wrap;gap:6px;align-content:flex-start}.visits ol li{background:#fff;border-radius:99px;padding:4px 13px;font-size:15px}.did{grid-column:2;font-size:15px}.did:first-letter{text-transform:uppercase}
.foot{margin-top:36px;max-width:62em}.foot p+p{margin-top:8px}
@media(max-width:820px){.grid{grid-template-columns:minmax(0,1fr)}.visits>li{grid-template-columns:minmax(0,1fr);gap:8px}.did{grid-column:1}header{margin-bottom:32px}nav a{padding:9px 13px}.bars td,.bars thead th+th{padding-left:14px}}`;

export async function GET(req: Request) {
  const no = refuse(req); if (no) return no;
  const asked = Number(new URL(req.url).searchParams.get('days')), n = RANGES.find(r => r[0] === asked)?.[0] || 30;
  const [{ notes: all, since }, rows] = await Promise.all([notes(n), list()]), r = report(all), sent = rows.filter(e => e.at.slice(0, 10) >= since).length;
  const range = `<nav aria-label="Time">${RANGES.map(([d, t]) => `<a href="?days=${d}"${d === n ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>`;
  const best = r.interests[0], next = r.interests[1], part = r.parts.find(p => !['Opening line', 'First screen', 'Foot of the page'].includes(p.name)) /* everybody passes those */;
  const head = !r.visitors ? '<h1>No visits yet.</h1><p class="lead">They appear here as soon as somebody leaves a page of the website.</p>'
    : `<h1>${best ? `Most interest: ${esc(best.name)}.` : `${people(r.visitors)}, homepage only.`}</h1><p class="lead">${best ? `${people(best.visitors)} looked at it, ${spell(Math.round(best.secs / best.visitors))} each.${next ? ` Next is ${esc(next.name)} with ${num(next.visitors)}.` : ''}` : 'Nobody has opened a market or product page in this time.'}${part ? ` After the first screen, most people stop at “${esc(part.name)}” (${esc(part.under!)}).` : ''}</p>`;
  const deed = (id: string) => r.deeds.find(d => d.id === id)!.visitors;
  const body = `<div class="sum"><div>${head}</div><dl class="figures">${[['Visitors', num(r.visitors)], ['Pages opened', num(r.views)], ['Time each', r.visitors ? spell(Math.round(r.secs / r.visitors)) : '0 s'], ['Enquiries', num(sent)]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></div>
  <div class="grid">
    ${bars('What interests them', 'Markets and subjects, by the pages people open.', r.interests, 10)}
    ${bars('Most looked at sections', `Parts of a page that stayed in view for ${LOOKED} seconds or more.`, r.parts, 10)}
    ${days(r.days, since, n)}
    ${bars('Most visited pages', 'How many opened a page and how long they stayed.', r.pages, 10)}
    ${bars('Where they come from', 'The website or link that brought them.', r.sources, 10, x => source(x.name), false)}
    ${bars('Countries', 'Taken from the time zone of the device.', r.countries, 10, x => country(x.name), false)}
    ${bars('Devices', 'What they read it on.', r.devices, 3, x => x.name, false)}
    ${r.campaigns.length ? bars('Campaigns', 'Links that carry a campaign name.', r.campaigns, 10) : ''}
    <section class="card full"><h2>What they did</h2><p class="quiet">Out of ${people(r.visitors)}.</p><ul class="steps">${([['film', 'opened the walkthrough film'], ['brand', 'typed their brand name'], ['chat', 'started the chat'], ['download', 'downloaded a file'], ['mail', 'pressed the email address']] as const).map(([id, t]) => `<li><b>${num(deed(id))}</b>${t}</li>`).join('')}<li><b>${num(sent)}</b><a href="/desk">sent an enquiry</a></li></ul></section>
    ${r.visits.length ? `<section class="card full"><h2>Latest visits</h2><p class="quiet">One line is one visitor on one day, with the pages in the order they were opened.</p><ul class="visits">${r.visits.slice(0, 12).map(visit).join('')}</ul>${r.visits.length > 12 ? `<details><summary>Show earlier visits</summary><ul class="visits">${r.visits.slice(12, 100).map(visit).join('')}</ul></details>` : ''}</section>` : ''}
  </div>
  <div class="foot quiet">${since > dayBack(n - 1) ? `<p>There were too many visits to read at once. This shows ${date(since)} and later.</p>` : ''}<p>Days are in UTC. A visitor who comes back on another day counts again, and people who share one connection and the same browser count as one. Browsers that ask not to be tracked, and robots, are left out. Names appear only when somebody sends an enquiry.</p><p><a href="/?count=off">Leave out my own visits</a> from this browser, or <a href="/?count=on">count them again</a>.</p></div>`;
  return page('visitors', 'Visitors', body, STYLE, range);
}
