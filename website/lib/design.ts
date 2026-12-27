// Eight invented brand designs for the studio section, and which one a visitor sees.
export type Design = { id: string; name: string; colour: string; line: (n: string) => string; pick: string; buy: string; ready: string;
  /** The kind of partner (a market page) this design stands for until a visitor types a name. */
  partner: string };
export const DESIGNS: Design[] = [
  { id: 'stadium', name: 'Bold and loud', colour: '#D7192A', line: () => 'This one is ours.', pick: 'Join', buy: 'Join', ready: 'You are in.', partner: 'clubs' },
  { id: 'maison', name: 'Quiet and refined', colour: '#1F4A3C', line: () => 'Always with you.', pick: 'Select', buy: 'Select', ready: 'Your plan is ready.', partner: 'hotels' },
  { id: 'pop', name: 'Bright and playful', colour: '#FF5C9A', line: n => `Say hello to ${n}!`, pick: 'Pick me', buy: 'Pick me', ready: 'Yay, it is here!', partner: 'communities' },
  { id: 'arcade', name: 'Dark and electric', colour: '#19E0B5', line: () => 'Stay in the game.', pick: 'Start', buy: 'Start', ready: 'Ready to connect', partner: 'gaming' },
  { id: 'press', name: 'Written like a paper', colour: '#1D3A8F', line: n => `${n} is now mobile.`, pick: 'Subscribe', buy: 'Order', ready: 'Your plan is ready.', partner: 'media' },
  { id: 'studio', name: 'Plain and exact', colour: '#FF4B12', line: () => 'One name. One plan. Yours.', pick: '+', buy: '+', ready: 'Your plan is ready.', partner: 'corporates' },
  { id: 'wander', name: 'Warm and open', colour: '#0B6B8C', line: () => 'Go far. Stay close.', pick: 'Choose', buy: 'Pack it', ready: 'You are all set.', partner: 'travel' },
  { id: 'record', name: 'Made to be heard', colour: '#FFC21A', line: () => 'Turn it up.', pick: 'Play', buy: 'Play', ready: 'You are on.', partner: 'music' },
];
export const designAt = (i: number) => ((i % DESIGNS.length) + DESIGNS.length) % DESIGNS.length;
/** A random design that is never the one this visitor saw last. */
export const another = (last: number, random = Math.random()) => designAt(last + 1 + Math.floor(random * (DESIGNS.length - 1)));


const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const light = (c: number[]) => { const [r, g, b] = c.map(v => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
const mix = (hex: string, to: number, good: (l: number) => boolean) => {
  const c = rgb(hex); let out = c;
  for (let k = 0; k <= 1 && !good(light(out)); k += .05) out = c.map(v => Math.round(v + (to - v) * k));
  return `#${out.map(v => v.toString(16).padStart(2, '0')).join('')}`;
};
/** The same colour, dark enough for white words on it. */
export const deepOf = (hex: string) => mix(hex, 0, l => 1.05 / (l + .05) >= 4.5);
/** The same colour, light enough to shine on black. */
export const litOf = (hex: string) => light(rgb(hex)) < .012 ? '#E9EFED' : mix(hex, 255, l => (l + .05) / .054 >= 3.9);
/** The red dot needs another colour on a red brand. */
export const isRed = (hex: string) => { const [r, g, b] = rgb(hex); return r > 150 && g < 100 && b < 100; };
