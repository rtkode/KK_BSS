import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { cameFrom } from './campaign';
import { sayTrail } from './visits';
import type { Enquiry } from './enquiry';

export type Saved = Enquiry & { ref: string; at: string };
const dir = () => path.resolve(/* turbopackIgnore: true */ process.env.DATA_DIR || './data');
const file = () => path.join(dir(), 'enquiries.jsonl');

export async function save(e: Enquiry): Promise<Saved> {
  const row = { ref: `TL-${randomBytes(4).toString('hex').toUpperCase()}`, at: new Date().toISOString(), ...e };
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await appendFile(file(), JSON.stringify(row) + '\n', { mode: 0o600 });
  return row;
}

export async function list(): Promise<Saved[]> {
  const text = await readFile(file(), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
  return text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as Saved]; } catch { return []; } }).reverse();
}

/** Tells the sales team. The enquiry is already saved, so a mail problem never loses it. */
export async function notify(e: Saved) {
  if (!process.env.SMTP_URL) return;
  const lines = [['Name', e.name], ['Email', e.email], ['Company', e.company], ['Country', e.country], ['Market', e.market], ['Audience', e.size], ['Brand name tried', e.brand], ['Came from', cameFrom(e)], ['First page', e.landing], ['Looked at', sayTrail(e.seen)], ['Page', e.page], ['Reference', e.ref]];
  await nodemailer.createTransport(process.env.SMTP_URL).sendMail({
    from: process.env.MAIL_FROM || process.env.ENQUIRY_TO || 'sales@telkolab.com',
    to: process.env.ENQUIRY_TO || 'sales@telkolab.com',
    replyTo: { name: e.name, address: e.email },
    subject: `Website enquiry: ${e.company || e.name}${e.market ? ` (${e.market})` : ''}`,
    text: lines.filter(l => l[1]).map(l => l.join(': ')).join('\n') + `\n\n${e.message}\n`,
  });
}
