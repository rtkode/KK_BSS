// How the business works, in the words telko.lab uses: suppliers run the network, partners own the brand, subscribers use the service.
/** The first screen: eight features, each shown in the world of a brand owner. line = what it means to that owner. to = where the feature is explained. */
export type Scene = { market: string; line: string };
export const FEATURES: { name: string; to: string; scenes: Scene[] }[] = [
  { name: 'Mobile plans', to: '/platform#mvno', scenes: [{ market: 'clubs', line: 'Fans pay every month. This time, to their club.' }, { market: 'campus', line: 'A number on day one, in the university’s name.' }] },
  { name: 'Travel eSIM', to: '/platform#travel', scenes: [{ market: 'travel', line: 'Sell the seat and the signal together.' }, { market: 'communities', line: 'Data for the road home.' }] },
  { name: 'Customer engagement', to: '/platform#campaigns', scenes: [{ market: 'music', line: 'Tonight’s crowd hears from you tomorrow.' }, { market: 'gaming', line: 'Reward play with data.' }] },
  { name: 'Your own shop', to: '/platform#shops', scenes: [{ market: 'retail', line: 'A mobile counter beside the till.' }, { market: 'founders', line: 'Bring the name. The shop is ready.' }] },
  { name: 'Billing and payments', to: '/platform#payments', scenes: [{ market: 'fintech', line: 'Every sale goes straight to your account.' }] },
  { name: 'White-label app', to: '/#app', scenes: [{ market: 'creators', line: 'Your name on their home screen.' }, { market: 'media', line: 'Your audience, one tap away.' }] },
  { name: 'Usage and connectivity', to: '/platform#stock', scenes: [{ market: 'corporates', line: 'See what every line really uses.' }] },
  { name: 'Customer support', to: '/platform#care', scenes: [{ market: 'hotels', line: 'Guests ask you. Your team has the answer.' }] },
];
/** The colour that fills the first screen while an owner's world is in front. White text reads on all of them (tests check this). */
export const TONES: Record<string, string> = { clubs: '#0A7142', campus: '#1E5F8C', travel: '#0B62B8', communities: '#8A4A12', music: '#8B1D5C', gaming: '#0E6A5F', retail: '#96560A', founders: '#00786F', fintech: '#2440B5', creators: '#00747C', media: '#7A2B45', corporates: '#2F5560', hotels: '#A0461F' };

export type Role = { id: string; name: string; does: string; points: string[] };
/** In the order the service travels, from the network to the person holding the phone. */
export const ROLES: Role[] = [
  { id: 'supplier', name: 'Suppliers', does: 'run the mobile network.', points: ['Supply the SIM cards and eSIMs', 'Carry the data, calls and texts', 'Bill for the usage'] },
  { id: 'telko', name: 'telko.lab', does: 'runs everything in between.', points: ['Operations', 'Connectivity', 'Usage', 'Billing', 'Customer engagement', 'Support'] },
  { id: 'partner', name: 'Partners', does: 'own the brand.', points: ['Choose the plans and set the prices', 'Sell under their own name', 'Help customers with our support system'] },
  { id: 'subscriber', name: 'Subscribers', does: 'enjoy the service.', points: ['Buy in the partner’s shop', 'Scan a code and connect', 'See one brand from start to end'] },
];

/** One sale, followed from start to end. at = the role it is with. */
export const JOURNEY: { at: string; name: string; line: string }[] = [
  { at: 'subscriber', name: 'Someone buys', line: 'A subscriber picks a plan in the partner’s shop and pays by card. The money goes to the partner’s own account.' },
  { at: 'telko', name: 'telko.lab delivers', line: 'telko.lab takes an eSIM from the supplier’s stock and sends it by email, in the partner’s design.' },
  { at: 'supplier', name: 'The network connects', line: 'The phone joins the supplier’s network and the data starts to flow.' },
  { at: 'telko', name: 'telko.lab counts', line: 'Usage comes back from the supplier, lands on the right SIM and goes into billing.' },
  { at: 'partner', name: 'The partner cares', line: 'If something is not right, the partner’s team sees the whole story on one page and answers from the same system.' },
];

/** Only what is true of the product today. No certificates, no customer names. */
export const TRUST: { promise: string; proof: string }[] = [
  { promise: 'Your money is yours.', proof: 'Card payments go straight to your own Stripe account. They never wait in ours.' },
  { promise: 'Your customers are yours.', proof: 'Each account reaches only its own data. No partner can see another.' },
  { promise: 'Your team sees its part.', proof: 'Two-step sign-in, and roles that go down to a single screen.' },
  { promise: 'Secrets stay secret.', proof: 'Payment keys and SIM codes are encrypted when they are stored.' },
  { promise: 'Every change has a name.', proof: 'Who changed what, and when, is written down.' },
  { promise: 'A missing eSIM raises an alarm.', proof: 'If a paid eSIM has not arrived, your team knows and can act before the customer has to ask.' },
];

export const APP_POINTS: { name: string; line: string }[] = [
  { name: 'One look says it all', line: 'Data left, days left and the plan they are on.' },
  { name: 'The next plan is one tap away', line: 'More data at home, or a travel eSIM before the flight.' },
  { name: 'Help sits in the same place', line: 'Your team, your words, your brand on the icon.' },
];
