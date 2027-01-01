import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cell, limiter, readEnquiry } from '../lib/enquiry.ts';
import { OPENINGS, STEPS } from '../content/tale.ts';
import { editionOf, rotated, nextTurn } from '../lib/edition.ts';
import { keepVisit, visitFrom } from '../lib/campaign.ts';
import { pagesOf } from '../lib/social.ts';
import { SHORT, shortLink } from '../content/campaigns.ts';
import { PAGES, pageTitle } from '../content/seo.ts';
import { ITEMS } from '../content/developers.ts';
import { MARKETS, guessMarket } from '../content/markets.ts';
import { DESIGNS, another, deepOf, litOf } from '../lib/design.ts';
import { MODULES, moduleById } from '../content/modules.ts';

const good = { name: 'Asha', email: 'asha@example.com' };
test('an enquiry needs a name and a real looking email', () => {
  assert.equal(readEnquiry(good).ok, true);
  assert.deepEqual(readEnquiry({ ...good, name: ' ' }), { ok: false, field: 'name' });
  for (const email of ['x', 'a@b', 'a@b.com, c@d.com', 'a@b.com\nBcc: c@d.com', '<a@b.com>']) assert.equal(readEnquiry({ ...good, email }).ok, false, email);
  assert.deepEqual(readEnquiry({ ...good, message: 'x'.repeat(3001) }), { ok: false, field: 'message' });
  assert.equal(readEnquiry({ ...good, company: { a: 1 } }).ok, false);
  assert.equal(readEnquiry([]).ok, false);
});
test('line breaks survive only in the message', () => {
  const r = readEnquiry({ ...good, company: 'A\r\nBcc: x', message: 'one\ntwo' });
  assert.ok(r.ok); assert.ok(!/[\r\n]/.test(r.value.company)); assert.equal(r.value.message, 'one\ntwo');
});
test('CSV cells never start a formula', () => { assert.equal(cell('=1+1'), '"\'=1+1"'); assert.equal(cell('a"b'), '"a""b"'); });
test('the limiter lets five through, then waits', () => {
  const f = limiter(5, 1000); for (let i = 0; i < 5; i++) assert.ok(f('a', i)); assert.ok(!f('a', 6)); assert.ok(f('b', 6)); assert.ok(f('a', 1500));
});
test('a new edition starts every Monday and starts the markets elsewhere', () => {
  const mon = Date.UTC(2026, 11, 28);
  assert.equal(editionOf(mon - 1), 1); assert.equal(editionOf(mon + 6048e5 - 1), 1); assert.equal(editionOf(mon + 6048e5), 2);
  assert.notEqual(rotated(MARKETS, 1, 4)[0], rotated(MARKETS, 2, 4)[0]);
});
test('coming back after six hours counts as a new visit', () => {
  assert.equal(nextTurn(null, 5).turn, 0); assert.equal(nextTurn('{"turn":2,"at":0}', 1000).turn, 2); assert.equal(nextTurn('{"turn":2,"at":0}', 3e7).turn, 3); assert.equal(nextTurn('broken', 5).turn, 0);
});
test('content is complete', () => {
  assert.ok(OPENINGS.length > 1); assert.equal(new Set(STEPS.map(x => x.id)).size, STEPS.length);
  for (const x of STEPS) assert.ok(x.line.length <= 95, `${x.id}: one short line`);
  for (const m of MARKETS) { for (const u of m.uses) assert.ok(moduleById(u), `${m.slug}: ${u}`); for (const x of ['.mp4', '.webp', '-s.webp']) assert.ok(existsSync(new URL(`../public/media/${m.slug}${x}`, import.meta.url)), m.slug); }
  assert.equal(new Set(MODULES.map(m => m.id)).size, MODULES.length);
  assert.equal(MODULES.length, 18); // components/Whole.tsx draws 18 dots, one for each
});
test('names lead to their market', () => { for (const [n, s] of [['Harbour FC', 'clubs'], ['City Radio', 'media'], ['Blue Airlines', 'travel'], ['Palm Hotel', 'hotels'], ['First Bank', 'fintech']]) assert.equal(guessMarket(n)?.slug, s, n); assert.equal(guessMarket('Zorblax'), undefined); });

test('only our own saved pages are shown, in one order', () => {
  assert.deepEqual(pagesOf({ facebook: 'https://www.facebook.com/telkolab', linkedin: 'https://www.linkedin.com/company/telkolab', instagram: null, youtube: 'https://evilyoutube.com/x' }).map(p => p.name), ['LinkedIn', 'Facebook']);
  assert.deepEqual([pagesOf(null), pagesOf({ instagram: 'javascript:alert(1)' })], [[], []]);
});

const at = 'https://example.com';
test('a campaign link is read, and beats the sending site', () => {
  const v = visitFrom(`${at}/clubs?utm_source=Instagram&utm_medium=social&utm_campaign=launch&utm_content=reel-1`, 'https://www.google.com/');
  assert.deepEqual(v, { source: 'instagram', medium: 'social', campaign: 'launch', content: 'reel-1', term: '', referrer: 'google.com', landing: '/clubs' });
});
test('without a campaign link the sending site decides', () => {
  for (const [ref, source, medium] of [['https://www.google.co.in/', 'google', 'organic'], ['https://l.instagram.com/x', 'instagram', 'social'], ['https://chatgpt.com/', 'chatgpt', 'ai'], ['https://gemini.google.com/', 'gemini', 'ai'], ['https://blog.example.org/a?secret=1', 'blog.example.org', 'referral'], ['', 'direct', ''], [`${at}/platform`, 'direct', ''], ['https://notgoogle.org/', 'notgoogle.org', 'referral']])
    { const v = visitFrom(`${at}/`, ref); assert.deepEqual([v.source, v.medium], [source, medium], ref); }
  assert.deepEqual([visitFrom(`${at}/?gclid=1`, '').source, visitFrom(`${at}/?gclid=1`, '').medium], ['google', 'cpc']);
});
test('the first page decides until another campaign link is opened', () => {
  const a = visitFrom(`${at}/`, 'https://www.linkedin.com/');
  assert.equal(keepVisit(a, `${at}/clubs`, `${at}/`), a); assert.equal(keepVisit(a, `${at}/?utm_source=qr`, '').source, 'qr'); assert.equal(keepVisit(null, `${at}/`, '').source, 'direct');
});
test('odd tracking values never cost an enquiry', () => {
  const r = readEnquiry({ ...good, source: 'x'.repeat(5000), campaign: { a: 1 }, term: 'a\nb<i>' });
  assert.ok(r.ok); assert.equal(r.value.source.length, 120); assert.equal(r.value.campaign, ''); assert.equal(r.value.term, 'a b i');
});
test('short links lead to real pages and nowhere else', () => {
  for (const [c, s] of Object.entries(SHORT)) assert.ok(PAGES[s.to] && c === c.toLowerCase(), c);
  assert.equal(shortLink('Clubs', 'fair 2027&utm_source=x'), '/clubs?utm_source=outreach&utm_medium=email&utm_campaign=clubs&utm_content=fair2027utm_sourcex');
  for (const bad of ['nope', 'constructor', '//evil.example']) assert.equal(shortLink(bad), '/');
});
test('every page has its own search title, description and share picture', () => {
  assert.deepEqual(Object.keys(PAGES).sort(), ['/', '/why', '/platform', '/investors', '/privacy', '/terms', '/APIs/Documentation', '/APIs/Documentation/B2B', '/APIs/Documentation/B2C', ...ITEMS.map(x => x.path).filter(p => p !== '/APIs/Documentation'), ...MARKETS.map(m => `/${m.slug}`)].sort());
  for (const [p, s] of Object.entries(PAGES)) { assert.ok(pageTitle(p).length <= 62, `${p} title ${pageTitle(p).length}`); assert.ok(s.description.length >= 90 && s.description.length <= 160, `${p} description ${s.description.length}`); assert.ok(existsSync(new URL(`../public/media/share/${p.slice(1) || 'logo'}.jpg`, import.meta.url)), p); }
  for (const k of ['title', 'description'] as const) assert.equal(new Set(Object.values(PAGES).map(s => s[k])).size, Object.keys(PAGES).length);
});

test('the studio shows eight designs and never the same one twice in a row', () => {
  assert.equal(new Set(DESIGNS.map(d => d.id)).size, 8);
  for (let last = 0; last < 8; last++) {
    const seen = new Set([0, .15, .3, .45, .6, .75, .9, .999].map(r => another(last, r)));
    assert.equal(seen.has(last), false); assert.equal(seen.size, 7);
  }
  assert.equal(deepOf('#0b6b8c'), '#0b6b8c'); assert.notEqual(deepOf('#ffe600'), '#ffe600');
  assert.equal(litOf('#19e0b5'), '#19e0b5'); assert.notEqual(litOf('#101615'), '#101615');
});

test('every logo opening can be read in time and has its place in the styles', async () => {
  const { ACTS } = await import('../content/opening.ts');
  const css = (await import('node:fs')).readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.equal(ACTS[0].lines[0], 'Your name on their phone.');
  ACTS.forEach((a, i) => {
    assert.equal(a.lines.length, 4);
    a.lines.forEach(l => assert.ok(l.length <= 32, l));
    if (i) assert.ok(a.scene && css.includes(`[data-act="${i}"] .intro:not(.go) p[data-a="${i}"]`));
  });
});

test('the launch clock reaches zero at midnight in India on 1 January 2027', async () => {
  const { LAUNCH, clock } = await import('../content/launch.ts');
  assert.equal(new Date(LAUNCH).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' }), '01/01/2027, 00:00:00');
  assert.equal(clock(((29 * 60 + 5) * 60 + 9) * 1000).short, '1d 05:05:09');
  assert.equal(clock(1).all, 1); assert.equal(clock(0).all, 0); assert.equal(clock(-5000).all, 0); assert.equal(clock(10000).all, 10);
  const ics = (await import('node:fs')).readFileSync(new URL('../public/launch.ics', import.meta.url), 'utf8');
  assert.ok(ics.includes(`DTSTART:${new Date(LAUNCH).toISOString().replace(/[-:]|\.000/g, '')}`));
});

test('before the launch only the countdown is open, after it every page', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../proxy.server.ts', import.meta.url), 'utf8');
  const m = new RegExp(`^${/matcher: \['(.+)'\]/.exec(src)![1].replaceAll('\\\\', '\\')}$`);
  for (const p of [...Object.keys(PAGES), '/media', '/soon', '/nothing', '/docs', '/desks']) assert.ok(m.test(p), `${p} is closed`);
  for (const p of ['/_next/static/a.js', '/media/film.mp4', '/api/enquiry', '/desk', '/desk/visitors', '/go/linkedin', '/launch.ics', '/robots.txt', '/sitemap.xml', '/favicon.svg']) assert.ok(!m.test(p), `${p} stays open`);
});
