// The notes of visits on disk: DATA_DIR/visits/2026-12-29.jsonl, one file a day (UTC).
import { appendFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Note } from './visits';

const KEEP_DAYS = 400, DAY_MAX = 8_000_000, READ_MAX = 50_000_000;
const dir = () => path.resolve(/* turbopackIgnore: true */ process.env.DATA_DIR || './data', 'visits');
const FILE = /^\d{4}-\d\d-\d\d\.jsonl$/;
export const dayBack = (n: number, now = Date.now()) => new Date(now - n * 86_400_000).toISOString().slice(0, 10);

// The secret is new every day and replaces the one before, so nobody can work out later whose visit it was, or join two days.
let today: { day: string; salt: Promise<string> } | undefined;
async function saltOf(day: string) {
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  const f = path.join(dir(), 'today.json'), old = await readFile(f, 'utf8').then(JSON.parse).catch(() => null);
  if (old?.day === day && typeof old.salt === 'string') return old.salt as string;
  const salt = randomBytes(32).toString('hex');
  await writeFile(f, JSON.stringify({ day, salt }), { mode: 0o600 });
  for (const x of await readdir(dir())) if (FILE.test(x) && x.slice(0, 10) < dayBack(KEEP_DAYS)) await unlink(path.join(dir(), x)).catch(() => {});
  return salt;
}
export async function whoIs(ip: string, agent: string) {
  const day = dayBack(0);
  if (today?.day !== day) { const salt = saltOf(day); today = { day, salt }; salt.catch(() => { today = undefined; }); }
  return createHash('sha256').update(`${await today!.salt}|${ip}|${agent}`).digest('hex').slice(0, 12);
}

export async function keep(n: Note) {
  const f = path.join(dir(), `${n.at.slice(0, 10)}.jsonl`);
  if ((await stat(f).catch(() => null))?.size! > DAY_MAX) return; // a flood must not fill the disk
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await appendFile(f, JSON.stringify(n) + '\n', { mode: 0o600 });
}

/** The notes of the last `days` days, oldest first. `since` is later than asked when there was too much to read. */
export async function notes(days: number): Promise<{ notes: Note[]; since: string }> {
  const from = dayBack(days - 1), files = (await readdir(dir()).catch(() => [] as string[])).filter(x => FILE.test(x) && x.slice(0, 10) >= from).sort().reverse();
  const read: Note[][] = []; let size = 0, since = from;
  for (const x of files) {
    const text = await readFile(path.join(dir(), x), 'utf8'); size += text.length;
    if (size > READ_MAX) break;
    read.push(text.split('\n').flatMap(l => { if (!l) return []; try { return [JSON.parse(l) as Note]; } catch { return []; } }));
  }
  if (read.length < files.length) since = files[read.length - 1]?.slice(0, 10) || from;
  return { notes: read.reverse().flat(), since };
}
