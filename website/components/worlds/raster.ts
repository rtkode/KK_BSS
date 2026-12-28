/** Splits a name into lines at its spaces, so that the letters get as large as the room allows. */
export function lines(ctx: CanvasRenderingContext2D, text: string, font: string, w: number, h: number): { rows: string[]; size: number } {
  const words = text.split(/\s+/).filter(Boolean); let best = { rows: [text], size: 0 };
  ctx.font = `100px ${font}`;
  for (let mask = 0; mask < 1 << Math.max(0, Math.min(words.length, 5) - 1); mask++) {
    const rows = [words[0] ?? '']; words.slice(1).forEach((x, i) => { if (mask >> i & 1) rows.push(x); else rows[rows.length - 1] += ` ${x}`; });
    const size = Math.min(100 * w / Math.max(1, ...rows.map(r => ctx.measureText(r).width)), h / rows.length / .92);
    if (size > best.size) best = { rows, size };
  }
  return best;
}

/** The name as a grid of small squares: how much of each square is covered by a letter, 0 to 1. */
export function raster(text: string, font: string, cols: number, rows: number, padX: number, padY: number, down = 0): Float32Array {
  const k = 4, c = document.createElement('canvas'); c.width = cols * k; c.height = rows * k;
  const ctx = c.getContext('2d', { willReadFrequently: true })!, out = new Float32Array(cols * rows);
  const { rows: r, size } = lines(ctx, text, font, (cols - padX * 2) * k, (rows - padY * 2 - Math.abs(down) * 2) * k);
  ctx.font = `${size}px ${font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#000';
  const step = size * .92, top = (c.height - step * r.length) / 2 + down * k;
  r.forEach((x, i) => ctx.fillText(x, c.width / 2, top + step * i + size * .82));
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) out[(y / k | 0) * cols + (x / k | 0)] += d[(y * c.width + x) * 4 + 3] / 255 / k / k;
  return out;
}

/** Runs `draw` about 30 times a second while the canvas is on the screen; once only for people who asked for less motion. */
export function loop(canvas: HTMLCanvasElement, draw: (t: number, dt: number) => void) {
  let id = 0, last = 0, on = false; const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tick = (t: number) => { if (!on) return; id = requestAnimationFrame(tick); if (t - last < 30) return; draw(t, Math.min(60, t - last)); last = t; };
  const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(id); on = e.isIntersecting && !still; if (on) id = requestAnimationFrame(tick); });
  io.observe(canvas);
  return { still, stop: () => { on = false; cancelAnimationFrame(id); io.disconnect(); } };
}
