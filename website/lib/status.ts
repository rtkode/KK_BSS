/** Is it answering? A call without a key: a working API refuses it with missing_key. Nothing is stored; the answer is kept for a minute so visitors cannot flood the app. */
export type State = 'up' | 'closed' | 'down' | 'unknown';
export type Check = { name: string; state: State; ms?: number };
const APIS: [string, string][] = [['B2B API', '/partner-api/v1/ping'], ['B2C API', '/store-api/b2c/v1/ping']];

export function read(status: number, body: unknown): State {
  if (status === 401 && (body as { error?: { code?: string } } | null)?.error?.code === 'missing_key') return 'up';
  if (status === 429) return 'unknown';
  return status >= 500 ? 'down' : 'closed'; // anything else at this address is not the API, so it is not open yet
}
async function ask(name: string, url: string): Promise<Check> {
  const from = performance.now();
  try {
    const r = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return { name, state: read(r.status, await r.json().catch(() => null)), ms: Math.round(performance.now() - from) };
  } catch { return { name, state: 'down' }; }
}
let kept: { at: number; checks: Promise<Check[]> } | undefined;
export async function status() {
  const root = process.env.API_URL?.replace(/\/+$/, ''), now = Date.now();
  if (!kept || now - kept.at > 60_000) kept = { at: now, checks: Promise.all(APIS.map(([n, p]) => root ? ask(n, root + p) : { name: n, state: 'unknown' as const })) };
  return { at: kept.at, checks: await kept.checks };
}
