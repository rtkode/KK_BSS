// Takes the notes of lib/watch.ts. It never says what it did with one.
import { limiter } from '@/lib/enquiry';
import { keep, whoIs } from '@/lib/visitfile';
import { isRobot, readNote } from '@/lib/visits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const perPerson = limiter(150, 600_000), overall = limiter(6000, 600_000);

export async function POST(req: Request) {
  const done = () => new Response(null, { status: 204 }), agent = req.headers.get('user-agent') || '';
  if (isRobot(agent) || req.headers.get('sec-gpc') === '1' || !req.headers.get('content-type')?.startsWith('application/json')) return done();
  const origin = req.headers.get('origin'), host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) return done();
  const ip = req.headers.get('x-real-ip') || 'direct';
  if (!perPerson(ip) || !overall('all')) return done();
  const text = await req.text();
  if (text.length > 4000) return done();
  try { const note = readNote(JSON.parse(text), await whoIs(ip, agent), agent); if (note) await keep(note); }
  catch (e) { if (!(e instanceof SyntaxError)) console.error('Visit not counted', (e as Error).message); }
  return done();
}
