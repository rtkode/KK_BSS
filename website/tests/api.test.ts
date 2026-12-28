import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { GUIDES, callOf, callsOf } from '../content/api.ts';
import { LANGS, snippet } from '../lib/snippet.ts';

const app = new URL('../../backend/app/modules/', import.meta.url);
/** Method and path of every route in the app's own code, with the names of path parts left out. */
const routes = (files: string[]) => new Set(files.flatMap(f => [...readFileSync(new URL(f, app), 'utf8').matchAll(/@router\.(get|post|put|delete|patch)\(\s*"([^"]*)"/g)].map(m => `${m[1].toUpperCase()} ${m[2].replace(/\{\w+(:\w+)?\}/g, '{}')}`)));
const FILES = { B2B: ['partner_api/router.py'], B2C: ['b2c_api/router.py', 'b2c_api/customer_area.py'] };

for (const g of GUIDES) {
  test(`${g.id}: the documentation has the calls the app has`, { skip: !existsSync(app) }, () => {
    const real = routes(FILES[g.id]); real.delete('GET /test-pay/{}'); // the page behind checkout_url, opened by the customer
    assert.deepEqual([...new Set(callsOf(g).map(c => `${c.method} ${c.path.replace(/\{\w+\}/g, '{}')}`))].sort(), [...real].sort());
  });
  test(`${g.id}: every link and error in a definition exists`, () => {
    const ids = callsOf(g).map(c => c.id), codes = g.problems.map(p => p[1]);
    assert.equal(new Set(ids).size, ids.length); assert.equal(new Set(codes).size, codes.length);
    for (const c of callsOf(g)) { for (const x of [c.before, c.after]) assert.ok(!x || callOf(g, x), `${c.id}: ${x}`); for (const e of c.errors ?? []) assert.ok(codes.includes(e), `${c.id}: ${e}`); }
    for (const ch of g.chains) for (const [, id] of ch.steps) assert.ok(callOf(g, id), id);
    assert.ok(existsSync(new URL(`../public/${g.tests.file}`, import.meta.url)));
  });
  test(`${g.id}: samples carry the right key and no real one`, () => {
    for (const c of callsOf(g)) for (const l of LANGS) {
      const s = snippet(g, c, l);
      if (!c.form) assert.ok(s.includes(g.id === 'B2B' ? 'Bearer YOUR_KEY' : 'X-Api-Key'), `${c.id} ${l}`);
      assert.equal(s.includes('CUSTOMER_TOKEN'), !!c.token); assert.ok(!/\{\w+_id\}|kk_(test|live)_\w/.test(s), `${c.id} ${l}`);
    }
  });
}
