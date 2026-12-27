// The homepage story: one thought at a time, one phone that changes with it.
/** The first screen says one thing. It is another line in every edition and for people who come back. */
export const OPENINGS: [string, string][] = [
  ['Don’t join a network.', 'Be one.'],
  ['They carry a name all day.', 'Make it yours.'],
  ['You built the following.', 'Now build the network.'],
  ['They already love your brand.', 'Let them call with it.'],
];
export type Screen = 'lock' | 'plan' | 'paid' | 'usage' | 'chat' | 'home';
export const STEPS: { id: string; soft: string; strong: string; line: string; note?: string; screen: Screen }[] = [
  { id: 'name', soft: 'First,', strong: 'your name.', line: 'In the corner of the phone they look at all day.', note: 'The network name (SPN) is agreed with the supplier.', screen: 'lock' },
  { id: 'plans', soft: 'Then,', strong: 'your plans.', line: 'Phone plans for every month. Travel eSIMs for every trip. The price is yours to set.', screen: 'plan' },
  { id: 'paid', soft: 'They pay.', strong: 'You get paid.', line: 'Straight to your own account. Reminders and receipts look after themselves.', screen: 'paid' },
  { id: 'network', soft: 'The network', strong: 'is already there.', line: 'Suppliers carry the signal. telko.lab counts every gigabyte and does the billing.', screen: 'usage' },
  { id: 'care', soft: 'When they need help,', strong: 'it comes from you.', line: 'Your team answers in your name, with the whole story on one page.', screen: 'chat' },
  { id: 'app', soft: 'And the app', strong: 'is yours too.', line: 'Our mobile app team develops it in your name, for their home screen.', note: 'What goes into your app is agreed with you.', screen: 'home' },
];
