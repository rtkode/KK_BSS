// The bounce of the red dot in the logo. Writes its CSS keyframes: node scripts/hop.mjs
// Heights are in the logo's own units (viewBox 634 x 226). The dot rests 12.2 above the level line and lands ON the line.
// Falls and rises are true parabolas (these two curves are t squared exactly), and the last hop is as high as the place
// where the dot rests, so it comes to a stop there by itself.
export const REST = 12.2;
const FALL = 'cubic-bezier(.333,0,.667,.333)', RISE = 'cubic-bezier(.333,.667,.667,1)', SOFT = 'ease-in-out';
const time = h => .0315 * Math.sqrt(h); // seconds to fall from h

/** hops: heights over the line. from: where it starts ('rest' or a CSS height it falls from in `first` seconds). */
export function steps(hops, { start, first, crouch = 0 } = {}) {
  const out = []; let t = 0;
  const at = (y, sx, sy, ease) => out.push({ t, y, sx, sy, ease });
  const hit = (power, ease) => { // squash on the line; harder landings squash more and stay a little longer
    const s = Math.min(.3, .05 + power * .0021), d = .035 + power * .00035;
    at(REST, 1 - s * .25, 1 + s * .35, 'ease-out'); t += d;
    at(REST, 1 + s * .75, 1 - s, 'ease-in'); t += d * .9;
    at(REST, 1 - s * .25, 1 + s * .35, ease);
  };
  if (start) { at(start, 1, 1.12, FALL); t += first; hit(140, RISE); }
  else { at(0, 1, 1, FALL); t += time(REST); at(REST, 1, 1, SOFT); t += crouch; at(REST, 1.16, .76, 'ease-in'); t += .07; at(REST, .95, 1.1, RISE); }
  hops.forEach((h, i) => { t += time(h); at(REST - h, 1, 1, FALL); if (i < hops.length - 1) { t += time(h); hit(hops[i + 1] * 1.1, RISE); } });
  return { frames: out, length: t };
}
export function css(name, { frames, length }) {
  const n = v => String(+v.toFixed(3)).replace(/^(-?)0\./, '$1.');
  const y = v => (typeof v === 'string' ? v : v ? `${n(v)}px` : '0');
  return `@keyframes ${name}{${frames.map(f => `${n(f.t / length * 100)}%{transform:translateY(${y(f.y)}) scale(${n(f.sx)},${n(f.sy)});animation-timing-function:${f.ease}}`).join('')}}`;
}
export const HOP = steps([138, 62, 28, REST], { crouch: .13 });
export const DROP = steps([84, 34, REST], { start: '-70vh', first: .47 });
if (process.argv[1]?.endsWith('hop.mjs')) {
  console.log(`/* ${HOP.length.toFixed(2)}s */\n${css('logo-hop', HOP)}\n/* ${DROP.length.toFixed(2)}s */\n${css('drop', DROP)}`);
}
