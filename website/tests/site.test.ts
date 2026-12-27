import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cell, limiter, readEnquiry } from '../lib/enquiry.ts';
import { COVERS, covers, editionOf, nextTurn } from '../lib/edition.ts';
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
test('a new edition starts every Monday and brings other covers', () => {
  const mon = Date.UTC(2026, 11, 28);
  assert.equal(editionOf(mon - 1), 1); assert.equal(editionOf(mon + 6048e5 - 1), 1); assert.equal(editionOf(mon + 6048e5), 2);
  assert.notEqual(covers(1)[0].slug, covers(2)[0].slug); assert.notEqual(covers(1)[0].slug, covers(1, 1)[0].slug);
  assert.equal(new Set(covers(9, 4).map(m => m.slug)).size, 5);
});
test('coming back after six hours counts as a new visit', () => {
  assert.equal(nextTurn(null, 5).turn, 0); assert.equal(nextTurn('{"turn":2,"at":0}', 1000).turn, 2); assert.equal(nextTurn('{"turn":2,"at":0}', 3e7).turn, 3); assert.equal(nextTurn('broken', 5).turn, 0);
});
test('content is complete', () => {
  assert.deepEqual([...COVERS].sort(), MARKETS.map(m => m.slug).sort());
  for (const m of MARKETS) { for (const u of m.uses) assert.ok(moduleById(u), `${m.slug}: ${u}`); for (const x of ['mp4', 'jpg']) assert.ok(existsSync(new URL(`../public/media/${m.slug}.${x}`, import.meta.url)), m.slug); }
  assert.equal(new Set(MODULES.map(m => m.id)).size, MODULES.length);
});
test('names lead to their market', () => { for (const [n, s] of [['Harbour FC', 'clubs'], ['City Radio', 'media'], ['Blue Airlines', 'travel'], ['Palm Hotel', 'hotels'], ['First Bank', 'fintech']]) assert.equal(guessMarket(n)?.slug, s, n); assert.equal(guessMarket('Zorblax'), undefined); });
