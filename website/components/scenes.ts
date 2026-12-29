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
