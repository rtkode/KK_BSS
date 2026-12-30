/** The launch: 1 January 2027, midnight in India. Until then the homepage opens with a countdown, at zero it plays the launch, and for WEEK after it every browser sees that moment once.
    After that nothing of it shows, and this file, components/Launch.tsx and app/launch.css can go. */
export const LAUNCH = Date.UTC(2026, 11, 31, 18, 30);
export const WEEK = 7 * 86400000;
export const WORDS = {
  before: ['On the first of the first,', 'be one'],
  live: ['We are', 'live'],
  wish: 'Happy New Year. Now be one.',
} as const;

const two = (n: number) => String(n).padStart(2, '0');
/** What the clock shows for this many milliseconds. A second that has begun still counts, so it reaches 0 exactly at the launch. */
export function clock(left: number) {
  const s = Math.max(0, Math.ceil(left / 1000)), d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return { all: s, parts: [['days', two(d)], ['hours', two(h)], ['minutes', two(m)], ['seconds', two(s % 60)]] as [string, string][], short: `${d ? `${d}d ` : ''}${two(h)}:${two(m)}:${two(s % 60)}` };
}
