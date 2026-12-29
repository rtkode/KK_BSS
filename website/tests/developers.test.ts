import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { GUIDES, callOf } from '../content/api.ts';
import { INTEGRATIONS, ITEMS, PARTS, POSTS } from '../content/developers.ts';
import { SAMPLES } from '../content/samples.ts';
import { PAGES } from '../content/seo.ts';
import { read } from '../lib/status.ts';
import { camel, files } from '../scripts/developers.mjs';
import { B2B, B2C, TelkolabError } from '../public/api/samples/telkolab.mjs';

/** A link inside the site leads to a page, and to a call or a sample when it names one. */
const leads = (href: string) => {
  const [path, id] = href.split('#'); assert.ok(PAGES[path], href);
  const g = GUIDES.find(x => x.path === path);
  if (id) assert.ok(g ? callOf(g, id) : SAMPLES.some(s => s.id === id), href);
};
test('every link of the Developers menu and its pages exists', () => {
  for (const x of ITEMS) { leads(x.path); assert.ok(existsSync(new URL(`../app${x.path}/page.server.tsx`, import.meta.url)), x.path); }
  for (const p of PARTS) for (const c of p.calls) leads(c[1]);
  for (const p of POSTS) if (p.more) leads(p.more[1]);
  for (const s of SAMPLES) for (const c of s.calls) assert.ok(callOf(GUIDES.find(g => g.id === s.api)!, c), `${s.id}: ${c}`);
  assert.equal(new Set(INTEGRATIONS.map(x => x.id)).size, INTEGRATIONS.length);
  assert.deepEqual(POSTS.map(p => p.day), POSTS.map(p => p.day).sort().reverse());
});
test('the files to download are up to date (scripts/developers.mjs)', () => {
  for (const [name, text] of Object.entries(files() as Record<string, string>)) assert.equal(readFileSync(new URL(`../public/api/${name}`, import.meta.url), 'utf8'), text, name);
});
test('the library sends the key, repeats safely and names the error', async () => {
  const seen: { url: string; head: unknown; body: string }[] = [], plan: [number, unknown, Record<string, string>?][] = [];
  const server = createServer(async (q, r) => { let body = ''; for await (const c of q) body += c; seen.push({ url: q.url!, head: q.headers.authorization ?? q.headers['x-api-key'], body }); const [s, a, h] = plan.shift()!; r.writeHead(s, { 'content-type': 'application/json', 'x-request-id': 'r1', ...h }); r.end(JSON.stringify(a)); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}/partner-api/v1`;
  try {
    const b2b = new B2B({ address, key: 'k1' }), b2c = new B2C({ address, key: 'k2' });
    plan.push([503, {}], [201, { id: 'o' }]);
    assert.deepEqual(await b2b.placeOrder({ reference: 'A' }), { id: 'o' });
    assert.equal(seen.length, 2); assert.deepEqual(seen[0], seen[1]); assert.equal(seen[0].head, 'Bearer k1'); assert.equal(seen[0].url, '/partner-api/v1/orders');
    plan.push([200, []]); await b2c.cdrs('a/b', { limit: 5, from: undefined });
    assert.equal(seen[2].url, '/store-api/b2c/v1/assigned-plans/a%2Fb/cdrs?limit=5'); assert.equal(seen[2].head, 'k2');
    plan.push([429, { error: { code: 'daily_limit_reached', message: 'x' } }]);
    await assert.rejects(b2b.wallet(), (e: { code: string; requestId: string }) => e instanceof TelkolabError && e.code === 'daily_limit_reached' && e.requestId === 'r1');
    plan.push([302, {}, { location: 'http://127.0.0.1:1/' }]);
    await assert.rejects(new B2B({ address, key: 'k', retries: 0 }).ping()); assert.equal(plan.length, 0);
    assert.throws(() => new B2B({ address: 'http://example.com', key: 'k' })); assert.throws(() => b2b.order(undefined));
    for (const g of GUIDES) for (const x of g.groups) for (const c of x.calls) assert.equal(typeof ((g.id === "B2B" ? b2b : b2c) as unknown as Record<string, unknown>)[camel(c.id)], 'function', c.id);
  } finally { server.closeAllConnections(); server.close(); }
});
test('the status page only says working when the API itself answered', () => {
  assert.equal(read(401, { error: { code: 'missing_key' } }), 'up');
  assert.equal(read(200, null), 'closed'); assert.equal(read(404, { detail: 'Not Found' }), 'closed'); assert.equal(read(401, null), 'closed');
  assert.equal(read(502, null), 'down'); assert.equal(read(429, null), 'unknown');
});
