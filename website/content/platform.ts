// How the business works, in the words telko.lab uses: suppliers run the network, partners own the brand, subscribers use the service.
/** The first screen: what the platform does, at a glance. Links go to the module that explains it. */
export const FEATURES: { name: string; line: string; to: string }[] = [
  { name: 'Mobile plans', line: 'Monthly, with a number to keep', to: '/platform#mvno' },
  { name: 'Travel eSIM', line: 'One country, a region, the world', to: '/platform#travel' },
  { name: 'Your own shop', line: 'Your design, your web address', to: '/platform#shops' },
  { name: 'Billing and payments', line: 'Paid straight to your account', to: '/platform#payments' },
  { name: 'Usage and connectivity', line: 'Every SIM, from stock to data used', to: '/platform#stock' },
  { name: 'Customer support', line: 'Chatbot, live help and tickets', to: '/platform#care' },
  { name: 'Customer engagement', line: 'Campaigns, codes and rewards', to: '/platform#campaigns' },
  { name: 'White-label mobile app', line: 'Developed under your name', to: '/#app' },
];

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
