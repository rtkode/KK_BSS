// Makes the files behind /APIs/Libraries and /APIs/Samples from content/api.ts and content/samples.ts, and the OpenAPI files from the app's own schema (backend/openapi.json).
// Run it after changing one of them: node --experimental-strip-types scripts/developers.mjs   tests/developers.test.ts fails when they are out of date.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDES, callsOf } from '../content/api.ts';
import { SAMPLES } from '../content/samples.ts';

const VERSION = '1.0.0', out = new URL('../public/api/', import.meta.url), schema = new URL('../../backend/openapi.json', import.meta.url);
export const camel = id => id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), snake = id => id.replace(/-/g, '_');
const root = g => new URL(g.base.replace('YOUR-ADDRESS', 'x')).pathname, parts = c => [...c.path.matchAll(/\{(\w+)\}/g)].map(m => m[1]);
const names = g => g.id === 'B2B' ? ['Authorization', 'Bearer '] : ['X-Api-Key', ''];

function javascript() {
  const cls = g => `/** The ${g.id} API. ${g.for} */
export class ${g.id} extends Client {
  constructor(options) { super(options, '${root(g)}', '${names(g)[0]}', '${names(g)[1]}'); }
${callsOf(g).map(c => { const p = parts(c), q = c.method === 'GET' && c.sends?.some(s => !p.includes(s[0])), a = [...p, ...(c.body ? ['body'] : []), ...(q ? ['query'] : [])];
    return `  /** ${c.line} */\n  ${camel(c.id)}(${a.join(', ')}) { return this.call('${c.method}', \`${c.path.replace(/\{(\w+)\}/g, '${part($1)}')}\`${q ? ', { query }' : c.body ? ', { body }' : ''}); }`; }).join('\n')}
}`;
  return `// telko.lab library for JavaScript, version ${VERSION}. One file, nothing to install. Node 18 or later.
// For your server only: never put it, or the key, in a web page or an app.
// Guides: https://telkolab.com/APIs/Documentation

/** An answer that is not a success. Build on \`code\`. \`requestId\` helps us to find the call. */
export class TelkolabError extends Error {
  constructor(status, code, message, requestId, detail) {
    super(message); this.name = 'TelkolabError';
    this.status = status; this.code = code; this.requestId = requestId; this.detail = detail;
  }
}

const wait = ms => new Promise(done => setTimeout(done, ms));
const part = value => { if (value === undefined || value === null || value === '') throw new TypeError('An id is missing.'); return encodeURIComponent(value); };

class Client {
  #heads;
  /** address: from the page where you made the key. timeout in milliseconds. retries: how often to try again after a lost connection, a 429 or a 5xx. */
  constructor({ address, key, timeout = 30000, retries = 3 } = {}, path, header, before) {
    if (!address || !key) throw new TypeError('Give the address and the key.');
    const url = new URL(address);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new TypeError('The address must start with https://');
    this.base = url.origin + path; this.timeout = timeout; this.retries = retries;
    this.#heads = { [header]: before + key, Accept: 'application/json', 'User-Agent': 'telkolab-js/${VERSION}' };
  }

  /** Every call can be sent again safely: an order with the same reference is made once. */
  async call(method, path, { query, body } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    const options = { method, redirect: 'error', headers: body ? { ...this.#heads, 'Content-Type': 'application/json' } : this.#heads, body: body && JSON.stringify(body) };
    for (let turn = 0; ; turn++) {
      const last = turn >= this.retries;
      let answer, text;
      try { answer = await fetch(url, { ...options, signal: AbortSignal.timeout(this.timeout) }); text = await answer.text(); }
      catch (error) { if (last) throw error; await wait(500 * 2 ** turn); continue; }
      let data; try { data = JSON.parse(text); } catch { /* not from the API */ }
      if (answer.ok && data !== undefined) return data;
      const code = data?.error?.code ?? (data?.detail ? 'detail' : 'http_error');
      if (!last && (answer.status === 429 && code !== 'daily_limit_reached' || answer.status >= 500)) { await wait(1000 * (Number(answer.headers.get('retry-after')) || .5 * 2 ** turn)); continue; }
      throw new TelkolabError(answer.status, code, data?.error?.message ?? \`The API answered \${answer.status}.\`, answer.headers.get('x-request-id'), data?.detail);
    }
  }
}

${GUIDES.map(cls).join('\n\n')}
`;
}

function python() {
  const cls = g => `class ${g.id}(_Client):
    """The ${g.id} API. ${g.for}"""

    _path, _header, _before = "${root(g)}", "${names(g)[0]}", "${names(g)[1]}"
${callsOf(g).map(c => { const p = parts(c), q = c.method === 'GET' && c.sends?.some(s => !p.includes(s[0])), a = ['self', ...p, ...(c.body ? ['body'] : []), ...(q ? ['**query'] : [])];
    return `\n    def ${snake(c.id)}(${a.join(', ')}):\n        """${c.line}"""\n        return self.call("${c.method}", ${p.length ? 'f' : ''}"${c.path.replace(/\{(\w+)\}/g, '{_part($1)}')}"${q ? ', query=query' : c.body ? ', body=body' : ''})`; }).join('\n')}`;
  return `"""telko.lab library for Python, version ${VERSION}. One file, nothing to install. Python 3.9 or later.

For your server only: never ship it, or the key, in an app.
Guides: https://telkolab.com/APIs/Documentation
A search word that is a reserved word in Python gets a line behind it: from_="2026-12-01".
"""

import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request


class TelkolabError(Exception):
    """An answer that is not a success. Build on code. request_id helps us to find the call."""

    def __init__(self, status, code, message, request_id=None, detail=None):
        super().__init__(message)
        self.status, self.code, self.request_id, self.detail = status, code, request_id, detail


def _part(value):
    if value is None or value == "":
        raise ValueError("An id is missing.")
    return urllib.parse.quote(str(value), safe="")


class _Stay(urllib.request.HTTPRedirectHandler):
    """The key never follows a redirect to another address."""

    def redirect_request(self, *args, **kwargs):
        return None


class _Client:
    _path = _header = _before = ""

    def __init__(self, address, key, timeout=30, retries=3):
        """address: from the page where you made the key. timeout in seconds.
        retries: how often to try again after a lost connection, a 429 or a 5xx."""
        if not address or not key:
            raise ValueError("Give the address and the key.")
        url = urllib.parse.urlsplit(address)
        if url.scheme != "https" and url.hostname not in ("localhost", "127.0.0.1"):
            raise ValueError("The address must start with https://")
        self.base = f"{url.scheme}://{url.netloc}{self._path}"
        self.timeout, self.retries = timeout, retries
        self._heads = {self._header: self._before + key, "Accept": "application/json", "User-Agent": "telkolab-python/${VERSION}"}
        self._web = urllib.request.build_opener(_Stay)

    def call(self, method, path, query=None, body=None):
        """Every call can be sent again safely: an order with the same reference is made once."""
        words = {k.rstrip("_"): str(v).lower() if isinstance(v, bool) else v for k, v in (query or {}).items() if v is not None}
        url = self.base + path + ("?" + urllib.parse.urlencode(words) if words else "")
        heads, sends = dict(self._heads), None
        if body is not None:
            heads["Content-Type"], sends = "application/json", json.dumps(body).encode()
        turn = 0
        while True:
            last = turn >= self.retries
            try:
                with self._web.open(urllib.request.Request(url, sends, heads, method=method), timeout=self.timeout) as answer:
                    status, seen, text = answer.status, answer.headers, answer.read()
            except urllib.error.HTTPError as error:
                status, seen, text = error.code, error.headers, error.read()
            except (OSError, http.client.HTTPException):
                if last:
                    raise
                time.sleep(0.5 * 2**turn)
                turn += 1
                continue
            try:
                data, known = json.loads(text), True
            except ValueError:
                data, known = None, False  # not from the API
            if 200 <= status < 300 and known:
                return data
            said = data if isinstance(data, dict) else {}
            error = said.get("error") or {}
            code = error.get("code") or ("detail" if said.get("detail") else "http_error")
            if not last and ((status == 429 and code != "daily_limit_reached") or status >= 500):
                pause = seen.get("Retry-After", "")
                time.sleep(int(pause) if pause.isdigit() else 0.5 * 2**turn)
                turn += 1
                continue
            raise TelkolabError(status, code, error.get("message") or f"The API answered {status}.", seen.get("X-Request-Id"), said.get("detail"))


${GUIDES.map(cls).join('\n\n\n')}
`;
}

/** Types come from the app, words and examples from the documentation. */
function openapi(g, app) {
  const used = {}, from = {}, short = n => n.replace(/^app__.*__/, '').replace(/^B2[BC]/, ''), clean = x => {
    if (Array.isArray(x)) return x.map(clean);
    if (!x || typeof x !== 'object') return x;
    if (x.$ref) { const full = x.$ref.split('/').pop(), n = short(full); if (!(n in used)) { used[n] = 0; from[n] = full; used[n] = clean(app.components.schemas[full]); } if (from[n] !== full) throw new Error(`Two schemas are called ${n}`); return { $ref: `#/components/schemas/${n}` }; }
    return Object.fromEntries(Object.entries(x).filter(([k, v]) => !(['title', 'description'].includes(k) && typeof v === 'string')).map(([k, v]) => [k, clean(v)]));
  };
  const paths = {};
  for (const c of callsOf(g)) {
    const at = app.paths[root(g) + c.path]?.[c.method.toLowerCase()];
    if (!at) throw new Error(`${g.id} ${c.method} ${c.path} is not in backend/openapi.json`);
    const word = n => c.sends?.find(s => s[0] === n)?.[2];
    const params = (at.parameters ?? []).filter(p => p.in !== 'header' && p.in !== 'cookie').map(p => ({ name: p.name, in: p.in, required: !!p.required, ...(word(p.name) ? { description: word(p.name) } : {}), schema: clean(p.schema) }));
    const ok = at.responses[c.status], errors = {};
    for (const [status, code, meaning] of g.problems) if (c.errors?.includes(code)) (errors[status] ??= []).push(`${code}: ${meaning}`);
    (paths[c.path] ??= {})[c.method.toLowerCase()] = {
      operationId: camel(c.id), summary: c.name, description: [c.line, ...(c.notes ?? [])].join('\n\n'), tags: [g.groups.find(x => x.calls.includes(c)).name],
      ...(params.length ? { parameters: params } : {}),
      ...(c.body ? { requestBody: { required: true, content: { 'application/json': { schema: clean(at.requestBody.content['application/json'].schema), example: c.body } } } } : {}),
      responses: {
        [c.status]: { description: 'Success', content: { 'application/json': { schema: clean(ok.content['application/json'].schema), example: c.answer } } },
        ...Object.fromEntries(Object.entries(errors).map(([s, l]) => [s, { description: l.join('\n'), content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }])),
        default: { description: 'Any other error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    };
  }
  return JSON.stringify({
    openapi: '3.1.0', info: { title: `telko.lab ${g.id} API`, version: '1', description: `${g.for}\n\nGuide: https://telkolab.com${g.path}` },
    servers: [{ url: `https://{address}${root(g)}`, description: 'Development and Production. The key decides which.', variables: { address: { default: 'your-address.example', description: 'From the page where you create the key' } } }],
    security: [{ key: [] }], tags: g.groups.map(x => ({ name: x.name, description: x.line })), paths,
    components: {
      securitySchemes: { key: g.id === 'B2B' ? { type: 'http', scheme: 'bearer' } : { type: 'apiKey', in: 'header', name: 'X-Api-Key' } },
      schemas: { ...Object.fromEntries(Object.entries(used).sort(([a], [b]) => a < b ? -1 : 1)), Error: { type: 'object', properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } }, detail: { type: 'array', description: 'Only when a field is missing or badly formed (422).', items: { type: 'object' } } } } },
    },
  }, null, 2) + '\n';
}

/** Every file by its name under public/api. Without the app beside the website the OpenAPI files are left as they are. */
export function files() {
  const app = existsSync(schema) && JSON.parse(readFileSync(schema, 'utf8'));
  return {
    'samples/telkolab.mjs': javascript(), 'samples/telkolab.py': python(),
    ...Object.fromEntries(SAMPLES.flatMap(s => [[`samples/${s.id}.mjs`, s.js], [`samples/${s.id.replace('-', '_')}.py`, s.py]])),
    ...(app ? Object.fromEntries(GUIDES.map(g => [`telkolab-${g.id.toLowerCase()}.openapi.json`, openapi(g, app)])) : {}),
  };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) for (const [name, text] of Object.entries(files())) { const f = new URL(name, out); mkdirSync(dirname(fileURLToPath(f)), { recursive: true }); writeFileSync(f, text); }
