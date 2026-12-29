/** The logo openings. A browser sees the first one on its first visit and the next one every time the site is opened again, then they start over.
    Each has four lines of the same length in time; the last one stays while the opening leaves. Keep lines short enough to read in a second and a half.
    The place in this list is the number of the opening (?opening=2 shows the second). `scene` is what the lines are told with, drawn in components/scenes.ts. */
export type Scene = 'order' | 'waves' | 'world' | 'signal';
export const ACTS: { scene?: Scene; lines: [string, string, string, string] }[] = [
  { lines: ['Your name on their phone.', 'Your plans, at your price.', 'Every payment, straight to you.', 'One platform behind it all.'] },
  // Trust: a cloud of loose points finds its order.
  { scene: 'order', lines: ['Every SIM, in its place.', 'Every gigabyte, counted.', 'Every payment, on record.', 'Trust, by design.'] },
  // Innovation: the logo's line carries what networks carried. Years and sources are in content/story.ts.
  { scene: 'waves', lines: ['1876. A voice in a wire.', '1973. A phone in the hand.', '1992. A text in the air.', 'Now. Your name on the network.'] },
  // Reach: a phone lands somewhere on earth.
  { scene: 'world', lines: ['Somewhere, a plane lands.', 'A phone wakes up.', 'It finds a network.', 'The network is yours.'] },
  // Speed: four lines, four bars.
  { scene: 'signal', lines: ['Name it.', 'Price it.', 'Launch it.', 'Full signal. All yours.'] },
];
