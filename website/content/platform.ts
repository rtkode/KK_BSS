// How the business works, in the words telko.lab uses: suppliers run the network, partners own the brand, subscribers use the service.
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

/** The platform page in five moments, one for each group in content/modules.ts and in the same order. */
export const WHOLE: { id: string; soft: string; strong: string; line: string }[] = [
  { id: 'sell', soft: 'You set', strong: 'the price.', line: 'Monthly phone plans and travel eSIMs. You see what you keep before you sell.' },
  { id: 'reach', soft: 'You open', strong: 'the doors.', line: 'A shop in your name. Partners and resellers when you want to be everywhere.' },
  { id: 'paid', soft: 'They pay.', strong: 'You know what you kept.', line: 'Card payments go straight to your own Stripe account, with cost and profit beside each sale.' },
  { id: 'care', soft: 'Every customer', strong: 'is one page.', line: 'Plan, eSIM, payments and messages together. Nobody has to explain it twice.' },
  { id: 'run', soft: 'The rest', strong: 'runs while you sleep.', line: 'Helpers watch the stock, the payments and the support, and tell you first.' },
];
