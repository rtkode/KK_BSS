import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cell, limiter, readEnquiry } from '../lib/enquiry.ts';
import { FEATURES, TONES } from '../content/platform.ts';
import { scenes, editionOf, nextTurn } from '../lib/edition.ts';
import { keepVisit, visitFrom } from '../lib/campaign.ts';
import { SHORT, shortLink } from '../content/campaigns.ts';
import { PAGES, pageTitle } from '../content/seo.ts';
import { MARKETS, guessMarket } from '../content/markets.ts';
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
test('a new edition starts every Monday and brings other scenes', () => {
  const mon = Date.UTC(2026, 11, 28);
  assert.equal(editionOf(mon - 1), 1); assert.equal(editionOf(mon + 6048e5 - 1), 1); assert.equal(editionOf(mon + 6048e5), 2);
  assert.notEqual(scenes(1)[0].market, scenes(2)[0].market); assert.notEqual(scenes(1)[0].market, scenes(1, 1)[0].market);
  assert.equal(new Set(scenes(9, 4).map(s => s.feature.name)).size, 8);
});
test('coming back after six hours counts as a new visit', () => {
  assert.equal(nextTurn(null, 5).turn, 0); assert.equal(nextTurn('{"turn":2,"at":0}', 1000).turn, 2); assert.equal(nextTurn('{"turn":2,"at":0}', 3e7).turn, 3); assert.equal(nextTurn('broken', 5).turn, 0);
});
test('content is complete', () => {
  assert.deepEqual(FEATURES.flatMap(f => f.scenes.map(s => s.market)).sort(), MARKETS.map(m => m.slug).sort());
  const light = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
  for (const m of MARKETS) assert.ok(1.05 / (light(TONES[m.slug]) + .05) >= 4.5, m.slug);
  for (const m of MARKETS) { for (const u of m.uses) assert.ok(moduleById(u), `${m.slug}: ${u}`); for (const x of ['.mp4', '.webp', '-s.webp', '-p.webp']) assert.ok(existsSync(new URL(`../public/media/${m.slug}${x}`, import.meta.url)), m.slug); }
  assert.equal(new Set(MODULES.map(m => m.id)).size, MODULES.length);
});
test('names lead to their market', () => { for (const [n, s] of [['Harbour FC', 'clubs'], ['City Radio', 'media'], ['Blue Airlines', 'travel'], ['Palm Hotel', 'hotels'], ['First Bank', 'fintech']]) assert.equal(guessMarket(n)?.slug, s, n); assert.equal(guessMarket('Zorblax'), undefined); });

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
  assert.deepEqual(Object.keys(PAGES).sort(), ['/', '/platform', '/investors', '/privacy', ...MARKETS.map(m => `/${m.slug}`)].sort());
  for (const [p, s] of Object.entries(PAGES)) { assert.ok(pageTitle(p).length <= 62, `${p} title ${pageTitle(p).length}`); assert.ok(s.description.length >= 90 && s.description.length <= 160, `${p} description ${s.description.length}`); assert.ok(existsSync(new URL(`../public/media/share/${p.slice(1) || 'home'}.jpg`, import.meta.url)), p); }
  for (const k of ['title', 'description'] as const) assert.equal(new Set(Object.values(PAGES).map(s => s[k])).size, Object.keys(PAGES).length);
});
