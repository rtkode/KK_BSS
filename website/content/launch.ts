/** The launch: 1 January 2027, midnight in India. Until then the countdown is all there is to see (proxy.server.ts, app/soon), at zero it plays the launch and the site opens, and for WEEK after it every browser sees that moment once.
    After that nothing of it shows, and this file, components/Launch.tsx, app/launch.css, app/soon and the first part of proxy.server.ts can go. */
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
