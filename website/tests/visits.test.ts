import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PARTS, interestOf, pageName } from '../content/parts.ts';
import { PAGES } from '../content/seo.ts';
import { readEnquiry } from '../lib/enquiry.ts';
import { countryOf, isRobot, readNote, report, sayTrail, spell } from '../lib/visits.ts';

const view = 'a1b2c3d4e5f6', other = '0123456789ab', mac = 'Mozilla/5.0 (Macintosh) Safari', now = new Date('2026-12-29T10:00:00Z');
const note = (x: object, who = 'one', at = now) => readNote({ view, first: true, page: '/', secs: 10, parts: {}, deeds: [], ...x }, who, mac, at)!;

test('every marked part has a name, and every page has one too', () => {
  const root = new URL('../', import.meta.url), files = ['app', 'components'].flatMap(d => (readdirSync(new URL(d, root), { recursive: true }) as string[]).filter(f => f.endsWith('.tsx')).map(f => `${d}/${f}`));
  const ids = files.flatMap(f => [...readFileSync(new URL(f, root), 'utf8').matchAll(/data-part="([^"]+)"/g)].map(m => m[1]));
  assert.ok(ids.length > 40); for (const id of ids) assert.ok(PARTS[id], id);
  for (const p of Object.keys(PAGES)) assert.notEqual(pageName(p), p);
});
test('only words of this site get into the report', () => {
  assert.equal(readNote({ view, page: '/evil' }, 'x', mac), null); assert.equal(readNote({ view, page: 'constructor' }, 'x', mac), null); assert.equal(readNote({ view: '<b>', page: '/' }, 'x', mac), null); assert.equal(readNote([], 'x', mac), null);
  const n = note({ parts: { studio: 4.4, '<script>': 5, __proto__: 3, how: -1, trust: 'x' }, deeds: ['chat', 'hack'], secs: 1e12, source: '<i>'.repeat(90) });
  assert.deepEqual(n.parts, { studio: 4 }); assert.deepEqual(n.deeds, ['chat']); assert.equal(n.secs, 21600); assert.ok(n.source.length <= 60 && !/[<>]/.test(n.source));
});
test('time zones become countries, old and new names alike', () => {
  for (const [z, c] of [['Asia/Calcutta', 'IN'], ['Asia/Kolkata', 'IN'], ['Europe/London', 'GB'], ['Europe/Berlin', 'DE'], ['Europe/Kyiv', 'UA'], ['Australia/Sydney', 'AU'], ['UTC', ''], ['No/Where', ''], [5, '']] as const) assert.equal(countryOf(z), c, String(z));
});
test('robots are left out', () => { assert.ok(isRobot('')); assert.ok(isRobot('Mozilla/5.0 (compatible; Googlebot/2.1)')); assert.ok(!isRobot(mac)); });
test('notes of one view add up, and a person counts once a day', () => {
  const later = new Date('2026-12-30T10:00:00Z');
  const r = report([note({ page: '/fintech', secs: 40, parts: { calculator: 2 } }), note({ page: '/fintech', first: false, secs: 20, parts: { calculator: 2 }, deeds: ['chat'] }), note({ view: other, page: '/APIs/Reference', secs: 5 }), note({ page: '/fintech', secs: 30, parts: { studio: 1 } }, 'two'), note({ secs: 3 }, 'one', later)]);
  assert.deepEqual([r.visitors, r.views, r.secs], [3, 2, 98]);
  assert.deepEqual(r.interests, [{ name: 'Banks and fintech', under: undefined, visitors: 2, secs: 90 }, { name: 'Developers and APIs', under: undefined, visitors: 1, secs: 5 }]);
  assert.deepEqual(r.parts.map(p => [p.name, p.under, p.secs]), [['Earnings calculator', 'Banks and fintech', 4]]); // the second visitor was only passing
  assert.equal(r.days.get('2026-12-29'), 2); assert.equal(r.deeds.find(d => d.id === 'chat')!.visitors, 1); assert.equal(interestOf('/'), '');
});
test('an enquiry carries the pages read before it, and nothing else', () => {
  const ask = (seen: unknown) => { const r = readEnquiry({ name: 'Asha', email: 'asha@example.com', seen }); assert.ok(r.ok); return r.value.seen; };
  assert.equal(ask('/fintech:130 /:40 <b>:3 /x'), '/fintech:130 /:40'); assert.equal(ask({}), ''); assert.equal(ask(undefined), '');
  assert.equal(sayTrail('/fintech:130 /:40'), 'Banks and fintech 2 min 10 s, Homepage 40 s'); assert.equal(sayTrail(undefined), ''); assert.equal(spell(3700), '1 h 1 min');
});
