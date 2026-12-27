// The site changes by itself: a new edition every Monday (UTC), and another cover for people who come back.
import { MARKETS } from '../content/markets.ts';

const FIRST = Date.UTC(2026, 11, 28); // Monday, edition 1
export const editionOf = (now: number) => Math.max(1, Math.floor((now - FIRST) / 604800000) + 1);

// Order in which covers lead, chosen so that neighbours look different.
export const COVERS = ['founders', 'clubs', 'media', 'travel', 'creators', 'gaming', 'corporates', 'music', 'communities', 'hotels', 'retail', 'fintech', 'campus'];
export type Look = { name: string; field: string; ink: string };
export const LOOKS: Look[] = [
  { name: 'teal', field: '#00786F', ink: '#FFFFFF' },
  { name: 'signal red', field: '#E8352F', ink: '#FFFFFF' },
  { name: 'mint', field: '#B9F0E4', ink: '#06100F' },
  { name: 'night blue', field: '#1F3BD6', ink: '#FFFFFF' },
];

const wrap = (n: number, len: number) => ((n % len) + len) % len;
/** Five covers for this edition; `turn` moves on by one for each later visit. */
export function covers(edition: number, turn = 0) {
  const start = (edition - 1) * 3 + turn;
  return Array.from({ length: 5 }, (_, i) => MARKETS.find(m => m.slug === COVERS[wrap(start + i, COVERS.length)])!);
}
export const look = (edition: number, turn = 0) => LOOKS[wrap(edition - 1 + turn, LOOKS.length)];
/** The market list starts somewhere else in every edition. */
export const rotated = <T,>(list: T[], edition: number, step = 1) => { const k = wrap((edition - 1) * step, list.length); return [...list.slice(k), ...list.slice(0, k)]; };

/** Counts a visit once the last one is more than six hours old. */
export function nextTurn(saved: string | null, now: number): { turn: number; at: number } {
  try {
    const s = JSON.parse(saved || 'null');
    if (s && Number.isInteger(s.turn) && Number.isFinite(s.at)) return now - s.at > 21600000 ? { turn: s.turn + 1, at: now } : { turn: s.turn, at: s.at };
  } catch { /* first visit */ }
  return { turn: 0, at: now };
}
