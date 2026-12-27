import { limiter, readEnquiry } from '@/lib/enquiry';
import { notify, save } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const perPerson = limiter(5, 600_000), overall = limiter(200, 600_000);
const no = (status: number, error: string, field?: string) => Response.json({ ok: false, error, field }, { status });

export async function POST(req: Request) {
  if (!req.headers.get('content-type')?.startsWith('application/json')) return no(415, 'json');
  const origin = req.headers.get('origin'), host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (origin && URL.canParse(origin) && new URL(origin).host !== host) return no(403, 'origin');
  const text = await req.text();
  if (text.length > 12_000) return no(413, 'size');
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return no(400, 'json'); }
  // A field people never see, and a form filled in under two seconds: both mean a robot. It gets a polite answer and nothing is kept.
  if (body?.website || (typeof body?.took === 'number' && body.took < 2000)) return Response.json({ ok: true, ref: 'TL-00000000' });
  const ip = req.headers.get('x-real-ip') || 'direct';
  if (!perPerson(ip) || !overall('all')) return no(429, 'busy');
  const e = readEnquiry(body);
  if (!e.ok) return no(422, 'field', e.field);
  try {
    const row = await save(e.value);
    notify(row).catch(err => console.error('Enquiry email failed', row.ref, err?.code || err?.message));
    return Response.json({ ok: true, ref: row.ref });
  } catch (err) { console.error('Enquiry not saved', (err as Error).message); return no(500, 'save'); }
}
