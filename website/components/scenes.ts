import type { Scene } from '@/content/opening';

// What is drawn behind the lines of an opening. Every scene is a plain function of the time, so it always matches the words, also when the opening waits in a hidden tab.
type C = CanvasRenderingContext2D;
/** Screen size, half the width of the logo, x of its upright line. The level line is always at half the height. */
type Place = { w: number; h: number; half: number; x: number };

const START = 1.35, STAY = 1.6; // seconds, the same as the lines in globals.css (.intro p b)
const MINT = '140,233,220', RED = '239,57,56', TAU = Math.PI * 2;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => { const p = clamp(v); return p < .5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2; };
const out = (v: number) => 1 - (1 - clamp(v)) ** 3;
/** How far line i (0 to 3) has come, 0 to 1, over `long` seconds. */
const line = (t: number, i: number, long = 1) => clamp((t - START - i * STAY) / long);
const chance = (n: number) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
const dot = (c: C, x: number, y: number, r: number, rgb: string, a: number) => { if (a <= .01) return; c.fillStyle = `rgba(${rgb},${a})`; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
/** Darker behind the logo and the words, so they stay easy to read. */
const quiet = (p: Place, x: number, y: number) => { const dx = (x - p.w / 2) / (p.half * 1.25), dy = (y - p.h * .48) / (p.h * .24); return .1 + .9 * clamp(dx * dx + dy * dy - .55); };

/** Loose points drift about; with every line a quarter of them takes its place. At the end one light runs through all of them. */
function order(c: C, t: number, p: Place) {
  const gap = Math.max(26, Math.sqrt(p.w * p.h / 620)), cols = Math.ceil(p.w / gap), rows = Math.ceil(p.h / gap), ox = (p.w - (cols - 1) * gap) / 2, oy = (p.h - (rows - 1) * gap) / 2;
  const wave = line(t, 3, 1.5) * Math.hypot(p.w, p.h) * .62, inn = clamp((t - .5) / .9);
  for (let i = 0; i < cols * rows; i++) {
    const a = chance(i), b = chance(i + 5000), turn = Math.floor(chance(i + 9000) * 4), k = ease(line(t, Math.min(turn, 2), 1.15) * 1.25 - b * .25);
    const gx = ox + (i % cols) * gap, gy = oy + Math.floor(i / cols) * gap;
    const lx = a * p.w + Math.sin(t * (.5 + b) + i) * 46, ly = b * p.h + Math.cos(t * (.4 + a) + i * 2) * 46;
    const x = lx + (gx - lx) * k, y = ly + (gy - ly) * k, far = Math.abs(Math.hypot(gx - p.x, gy - p.h / 2) - wave), glow = wave ? clamp(1 - far / 130) : 0;
    dot(c, x, y, 1.6 + k * .5 + glow * 2.2, k < .5 ? '255,255,255' : MINT, inn * quiet(p, x, y) * Math.min(1, .55 + k * .1 + glow * .75));
  }
}

/** The level line carries a voice, then a radio wave, then the bits of a message, then all of it at once. On a phone there is no room beside the logo, so a second line below the words does. */
function waves(c: C, t: number, p: Place) {
  const tall = p.w < 900, y0 = p.h * (tall ? .72 : .5), high = Math.min(p.h * .15, tall ? 76 : 130), side = Math.max(60, p.w / 2 - p.half);
  const kinds = [
    (x: number) => Math.sin(x * .09 - t * 9) * (.35 + .65 * Math.abs(Math.sin(x * .013 + t * 1.7) * Math.sin(x * .031 - t * 2.3))),
    (x: number) => Math.sin(x * .05 - t * 11) * (.55 + .45 * Math.sin(x * .008 - t * 2)),
    (x: number) => (chance(Math.floor((x - t * 150) / 17)) > .5 ? .62 : -.62),
    (x: number) => Math.sin(x * .016 - t * 4),
  ];
  /** 0 to 1: flat behind the logo and growing from there to both edges, or on a phone from the middle outwards. */
  const room = (x: number, grown: number, sharp: number) => { const away = tall ? Math.abs(x - p.w / 2) / (p.w / 2) : (Math.abs(x - p.w / 2) - p.half) / side; return tall ? clamp((grown * 1.3 - away) * 5) : away <= 0 ? 0 : Math.min(1, away * sharp) * clamp((grown * 1.3 - away) * 5); };
  kinds.forEach((f, i) => {
    const s = t - START - i * STAY, on = out(s / .5) * (i < 3 ? 1 - clamp((s - STAY + .12) / .3) : 1); if (s < 0 || on <= 0) return;
    for (let n = 0, many = i < 3 ? 1 : 9; n < many; n++) {
      const part = many > 1 ? 1 - n * .2 : 1;
      c.strokeStyle = `rgba(${n ? '0,184,173' : MINT},${on * (n ? .5 - n * .035 : .95)})`; c.lineWidth = n ? 1 : 1.8; c.lineJoin = 'round'; c.beginPath();
      for (let x = 0; x <= p.w; x += i === 2 ? 1 : 2) {
        const at = i === 2 ? Math.floor((x - t * 150) / 17) * 17 + t * 150 + 8 : x; // a bit has one height from side to side
        const y = y0 + f(x + n * 14) * high * room(at, out(s / .8), i === 2 ? 99 : 3) * on * part;
        if (x) c.lineTo(x, y); else c.moveTo(x, y);
      }
      c.stroke();
    }
  });
}

// Land on a grid of 3 degrees, one bit each, made from Natural Earth (public domain).
const LAND = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgH/wHwAAAAAAAAAAAAAA8Mf/PwALAAAYAAAAAACY9OP/HwAAAATAAQAAAAAYfQP+HwAAQID/LwgAwAPA0x/8BwAwAOz///8B4f///3X8AQD+8+//////wP///z04YAD3//////9/4P//HwwwAMD7//////86AMH/H1wAAETz/////wcCAAD/f/wAAAT5/////wEDAAD+//0BAPr//////w8BAAD4/z8AAPj//////w8AAAD4/z8AAPi/3v///wsAAAD4/x8AALof7v///wkAAAD4/wcAAA7O3///bwAAAAD4/wcAAA7p3///XwQAAADw/wMAAHwA////DwMAAADg/wEAAP4Z////nwAAAACADwEAAP9/7///HwAAAAAADwAAgP//H///DwAAAAAABgIAgP///vj7AwAAAAAAThAAgP//fPB4AQAAAAAAeAAAwP//PXD4EAAAAAAAwAAAwP//D2DgAAAAAAAAgLgAgP//H2CAAAAAAAAAAPwAAP//HwAAIAAAAAAAAPwHAML/DwAQDAAAAAAAAPwHAID/BwBgBwAAAAAAAP4fAID/AwBAFgEAAAAAAP5/AAD/AQBAAA4AAAAAAP7/AAD/AQAAAxwAAAAAAPz/AAD/AQAAAAAAAAAAAPh/AAD/EwAAgAkAAAAAAPB/AAD/GQAA4BsAAAAAAOB/AAD/CAAA8B8AAAAAAOA/AAD+DAAA/D8AAAAAAPAPAAB+AAAA/H8AAAAAAPAPAAB+AAAA/H8AAAAAAPAHAAA8AAAA+H8AAAAAAPADAAAEAAAACDwAAAAAAPgBAAAAAAAAADhAAAAAAHgAAAAAAAAAAABAAAAAADAAAAAAAAAAAAAgAAAAADgAAAAAAAAAAAAQAAAAABgAAAAAAAAAAAAAAAAAABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAACAAAAAA8ID//x8AAAAAAHAAAED3//f///8DAAAI9PIAgP////////8PAPj//x8A+P////////8HQPz//wM4/P////////8DAP7////8//////////8H//v/////////////////////////////////////';
let globe: [number, number, number][] | undefined;
const points = () => {
  if (globe) return globe;
  const bits = atob(LAND); globe = [];
  for (let i = 0, many = 9000; i < many; i++) {
    const y = 1 - 2 * (i + .5) / many, lon = (i * 2.399963) % TAU, col = Math.floor(lon / TAU * 120), row = Math.min(59, Math.floor((90 - Math.asin(y) * 180 / Math.PI) / 3)), n = row * 120 + col;
    if (bits.charCodeAt(n >> 3) >> (n & 7) & 1) globe.push([Math.sqrt(1 - y * y) * Math.sin(lon - Math.PI), y, Math.sqrt(1 - y * y) * Math.cos(lon - Math.PI)]);
  }
  return globe;
};
const LANDING: [number, number, number] = [.907, .375, .193]; // 22 N, 78 E
/** The earth rises. A light comes down on it, wakes up, reaches out, and everything around it lights up. */
function world(c: C, t: number, p: Place) {
  const r = Math.max(p.w * .5, p.h * .62), cx = p.w / 2, top = p.h * (.7 + .3 * (1 - out((t - .4) / 1.8))), cy = top + r;
  const spin = -1.24 + t * .018, tilt = -.6, cs = Math.cos(spin), sn = Math.sin(spin), ct = Math.cos(tilt), st = Math.sin(tilt);
  const turn = ([a, b, d]: [number, number, number]): [number, number, number] => { const z1 = d * cs - a * sn; return [cx + (a * cs + d * sn) * r, cy - (b * ct - z1 * st) * r, b * st + z1 * ct]; };
  const [hx, hy] = turn(LANDING), reach = ease(line(t, 2, 1.5)) * r * .5 + ease(line(t, 3, 1.4)) * r * 1.6;
  const air = c.createRadialGradient(cx, cy, r * .93, cx, cy, r * 1.09);
  air.addColorStop(0, 'rgba(0,184,173,0)'); air.addColorStop(.42, 'rgba(0,184,173,.2)'); air.addColorStop(.46, 'rgba(0,184,173,.1)'); air.addColorStop(1, 'rgba(0,184,173,0)');
  c.fillStyle = air; c.fillRect(0, 0, p.w, p.h);
  for (const point of points()) {
    const [x, y, z] = turn(point); if (z < .02 || y > p.h + 4 || x < -4 || x > p.w + 4) continue;
    const lit = reach ? clamp((reach - Math.hypot(x - hx, y - hy)) / 70) : 0;
    dot(c, x, y, Math.max(1.2, r / 520) + lit * .6, lit > .3 ? MINT : '255,255,255', (.34 + lit * .6) * Math.min(1, z * 3));
  }
  // The way down, with its trail.
  const down = ease(line(t, 0, 1.35)), at = (k: number): [number, number] => { const q = 1 - k, sx = -p.w * .04, sy = p.h * .3; return [q * q * sx + 2 * q * k * (cx - r * .3) + k * k * hx, q * q * sy + 2 * q * k * (p.h * .6) + k * k * hy]; };
  if (down > 0) {
    for (let i = 0; i < 46; i++) { const k = down - i * .008; if (k > 0) { const [x, y] = at(k); dot(c, x, y, 2.2 - i * .035, '255,255,255', (1 - i / 46) * .5 * (1 - line(t, 1, .5))); } }
    const [x, y] = at(down); dot(c, x, y, 4 + 2 * out(line(t, 1, .4)), RED, 1);
  }
  for (let i = 0; i < 5; i++) { const s = t - START - STAY - i * .62; if (s > 0) { const k = clamp(s / 1.7); c.strokeStyle = `rgba(${MINT},${(1 - k) * .8})`; c.lineWidth = 1.4; c.beginPath(); c.ellipse(hx, hy, 8 + k * r * .3, (8 + k * r * .3) * .42, .1, 0, TAU); c.stroke(); } }
}

/** One bar of signal for every line. With the last one all four light up. */
function signal(c: C, t: number, p: Place) {
  const gap = Math.max(10, p.w * .014), wide = (p.w - gap * 5) / 4, full = line(t, 3, .9), flash = full ? Math.sin(out(full) * Math.PI) : 0;
  for (let i = 0; i < 4; i++) {
    const k = line(t, i, 1.1); if (!k) continue;
    const grow = 1 - 2 ** (-9 * k) * Math.cos(k * 8), x = gap + i * (wide + gap), high = p.h * (.11 + i * .09) * grow, y = p.h - high, r = Math.min(18, wide * .12);
    const lit = clamp(.3 + out(full) * .25 + flash * .3), g = c.createLinearGradient(0, y, 0, p.h);
    g.addColorStop(0, `rgba(0,150,140,${lit})`); g.addColorStop(1, `rgba(0,120,111,${lit * .25})`);
    c.fillStyle = g; c.beginPath(); c.roundRect(x, y, wide, high + r, [r, r, 0, 0]); c.fill();
    const edge = c.createLinearGradient(0, y, 0, y + r * 2); edge.addColorStop(0, `rgba(${MINT},${.45 + full * .4 + (1 - k) * .15})`); edge.addColorStop(1, `rgba(${MINT},0)`); c.strokeStyle = edge; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x, y + r * 2); c.lineTo(x, y + r); c.arcTo(x, y, x + r, y, r); c.arcTo(x + wide, y, x + wide, y + r, r); c.lineTo(x + wide, y + r * 2); c.stroke();
  }
}

const SCENES: Record<Scene, (c: C, t: number, p: Place) => void> = { order, waves, world, signal };

/** Draws a scene until the returned function is called. The clock is the canvas's own fade-out in globals.css, which started with the opening and pauses with it. */
export function play(canvas: HTMLCanvasElement, scene: Scene) {
  const c = canvas.getContext('2d'), clock = canvas.getAnimations?.()[0]; let frame = 0;
  if (!c || !clock) return () => {};
  const paint = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(h * k); }
    const lw = Math.min(w * .66, 560);
    c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, w, h);
    if (w) SCENES[scene](c, Number(clock.currentTime ?? 0) / 1000, { w, h, half: lw / 2 + 14, x: w / 2 + lw * .058 });
    frame = requestAnimationFrame(paint);
  };
  paint();
  return () => cancelAnimationFrame(frame);
}

// ---- The launch (components/Launch.tsx) ----
const COLOURS = [MINT, '255,255,255', RED, '0,184,173', '255,214,140'];
/** One firework: sparks fly out, slow down and fall. */
function burst(c: C, s: number, x: number, y: number, many: number, reach: number, life: number, seed: number, one?: string) {
  if (s <= 0 || s >= life) return;
  const at = (v: number, a: number, sp: number): [number, number] => { const d = sp * (1 - Math.exp(-2.6 * v)); return [x + Math.cos(a) * d, y + Math.sin(a) * d + 34 * v * v]; };
  c.lineCap = 'round';
  for (let i = 0; i < many; i++) {
    const a = i * 2.399963 + seed, r = chance(i + seed * 97), sp = reach * (.18 + .82 * Math.sqrt(r)), fade = clamp(1 - s / (life * (.6 + .4 * chance(i * 3 + seed)))); if (!fade) continue;
    const [x1, y1] = at(s, a, sp), [x0, y0] = at(Math.max(0, s - .07 - .05 * r), a, sp), glint = s > life * .45 ? .55 + .45 * Math.sin(s * 26 + i) : 1;
    c.strokeStyle = `rgba(${one && i % 4 ? one : COLOURS[i % COLOURS.length]},${fade * glint})`; c.lineWidth = (1 + 1.5 * fade) * clamp(.25 + s * 5); c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
  }
}

type Now = { left: number; since: number };
/** Before: points in the dark, one after the other takes its place while the time runs out, and every second a light runs out from the dot along the line. In the last ten seconds the dot draws everything in.
    At the launch it lets go of all of it, and the points stand in perfect order. */
function night(c: C, t: number, { left, since }: Now, p: Place & { y: number }) {
  const live = since >= 0, dx = p.x, dy = p.y - p.half * .097, far = Math.hypot(p.w, p.h);
  const gap = Math.max(28, Math.sqrt(p.w * p.h / 560)), cols = Math.ceil(p.w / gap), rows = Math.ceil(p.h / gap), ox = (p.w - (cols - 1) * gap) / 2, oy = (p.h - (rows - 1) * gap) / 2;
  const done = clamp(1 - left / 172800000), beat = 1 - (left / 1000 % 1), pull = live ? 0 : ease(1 - left / 10000) * .94, wave = live ? out(since / 2.6) * far : beat * far * .5, inn = clamp(t / 1.6);
  const calm = (x: number, y: number) => { const a = (x - p.w / 2) / (p.half * 1.5), b = (y - p.h * .5) / (p.h * .42); return .16 + .84 * clamp(a * a + b * b - .5); };
  for (let i = 0; i < cols * rows; i++) {
    const a = chance(i), b = chance(i + 5000), k = live ? 1 : ease((done - chance(i + 9000) * .96) * 60);
    const gx = ox + (i % cols) * gap, gy = oy + Math.floor(i / cols) * gap, lx = a * p.w + Math.sin(t * .22 * (1 + b) + i) * 60, ly = b * p.h + Math.cos(t * .19 * (1 + a) + i * 2) * 60;
    let x = lx + (gx - lx) * k, y = ly + (gy - ly) * k;
    if (pull) { const v = pull * (.7 + .3 * a), ang = Math.atan2(y - dy, x - dx) + v * 2.2, d = Math.hypot(x - dx, y - dy) * (1 - v); x = dx + Math.cos(ang) * d; y = dy + Math.sin(ang) * d; }
    const from = Math.hypot(x - dx, y - dy), glow = clamp(1 - Math.abs(from - wave) / 120) * (live ? 1 - clamp((since - 1.6) / 1) : (1 - beat) * .9), shown = live ? clamp((wave - from) / 60) : 1;
    dot(c, x, y, 1.5 + k * .4 + glow * 1.8 + pull, k > .5 || glow > .4 ? MINT : '255,255,255', inn * shown * (pull ? Math.max(pull, calm(x, y)) : calm(x, y)) * Math.min(1, .5 + glow * .6 + pull * .4));
  }
  if (!live) { // the light on the line, once a second
    const go = out(beat) * p.w * .62, a = (1 - beat) * inn;
    for (const side of [-1, 1]) { const g = c.createLinearGradient(dx + side * Math.max(0, go - 170), 0, dx + side * go, 0); g.addColorStop(0, `rgba(${MINT},0)`); g.addColorStop(1, `rgba(${MINT},${a})`); c.strokeStyle = g; c.lineWidth = 2.4; c.beginPath(); c.moveTo(dx + side * Math.max(0, go - 170), p.y); c.lineTo(dx + side * go, p.y); c.stroke(); }
    if (pull) { const r = 30 + pull * 90 + Math.sin(beat * Math.PI) * 14, g = c.createRadialGradient(dx, dy, 0, dx, dy, r); g.addColorStop(0, `rgba(${RED},${pull * .85})`); g.addColorStop(1, `rgba(${RED},0)`); c.fillStyle = g; c.fillRect(dx - r, dy - r, r * 2, r * 2); }
    return;
  }
  c.globalCompositeOperation = 'lighter';
  const light = 1 - clamp(since / 1.1);
  if (light) { const g = c.createRadialGradient(dx, dy, 0, dx, dy, far * .75); g.addColorStop(0, `rgba(255,255,255,${light * .95})`); g.addColorStop(.18, `rgba(${MINT},${light * .6})`); g.addColorStop(1, `rgba(0,120,111,0)`); c.fillStyle = g; c.fillRect(0, 0, p.w, p.h); }
  for (let i = 0; i < 3; i++) { const s = since - i * .22, k = out(s / 1.9); if (s > 0 && k < 1) { c.strokeStyle = `rgba(${i ? MINT : '255,255,255'},${(1 - k) * .8})`; c.lineWidth = 1 + (1 - k) * 5; c.beginPath(); c.arc(dx, dy, k * far * .62, 0, TAU); c.stroke(); } }
  burst(c, since, dx, dy, 620, Math.min(far * .62, 900), 3.6, 1);
  for (let i = 0; i < 19; i++) { // rockets, left and right in turn, clear of the words
    const at = 1.5 + i * .5 + chance(i + 70) * .3, side = i % 2 ? 1 : -1, wide = p.w >= 900, edge = wide ? .08 + chance(i + 20) * .16 : .1 + chance(i + 20) * .3;
    const x = side < 0 ? p.w * edge : p.w * (1 - edge), y = p.h * (wide ? .14 + chance(i + 40) * .5 : i % 3 ? .06 + chance(i + 40) * .09 : .84), up = since - at + .75;
    if (up > 0 && up < .75) { const k = out(up / .75), yy = p.h + (y - p.h) * k, g = c.createLinearGradient(0, yy, 0, yy + 90); g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.strokeStyle = g; c.lineWidth = 2; c.beginPath(); c.moveTo(x, yy); c.lineTo(x, yy + 90 * (1 - k * .6)); c.stroke(); }
    burst(c, since - at, x, y, 110, Math.min(p.w * .24, wide ? 240 : 150), 2.4, i + 2, COLOURS[i % COLOURS.length]);
  }
  c.globalCompositeOperation = 'source-over';
}

/** Draws the night of the launch until the returned function is called. `tell` gets the time of the picture in ms and says how far the launch is. */
export function sky(canvas: HTMLCanvasElement, tell: (t: number) => Now) {
  const c = canvas.getContext('2d'); let frame = 0, first = 0; if (!c) return () => {};
  const paint = (t: number) => {
    first ||= t;
    const w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(h * k); }
    c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, w, h);
    const lw = Math.min(w * .66, 560, h * .72);
    if (w) night(c, (t - first) / 1000, tell(t), { w, h, half: lw / 2 + 14, x: w / 2 + lw * .058, y: h * .34 });
    frame = requestAnimationFrame(paint);
  };
  frame = requestAnimationFrame(paint);
  return () => cancelAnimationFrame(frame);
}
