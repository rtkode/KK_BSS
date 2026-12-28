// The words of /APIs/Documentation. One entry per call, in the order a client makes them. The code samples are made from these entries (lib/snippet.ts).
// tests/api.test.ts compares the calls with the app's own routes, so a call that is added or removed there shows up here.
export type Field = [name: string, rule: string, text: string]; // rule: Required, Optional or a condition
export type Call = {
  id: string; name: string; method: 'GET' | 'POST'; path: string; line: string;
  before?: string; after?: string;            // the calls around it in the chain, by id or in words
  scope?: string;                             // B2B permission
  sends?: Field[]; body?: object; query?: string;
  status: number; answer?: unknown; gives?: Field[]; notes?: string[]; errors?: string[];
};
export type Chain = { name: string; steps: [label: string, id: string][] };
export type Problem = [status: string, code: string, meaning: string, fix: string];
export type Guide = {
  id: 'B2B' | 'B2C'; path: string; base: string; soft: string; strong: string; lead: string; for: string;
  auth: Field[]; environments: [string, string, string][]; start: string[]; chains: Chain[];
  groups: { name: string; line: string; calls: Call[] }[]; problems: Problem[]; retry: string; tests: { file: string; line: string; cases: [string, string][] }; ready: string[]; limits: string[];
};

const PLAN = '2723b52d-30fb-4493-a80f-96e07d57d87b', ORDER = 'a29b422c-94e9-4822-b8d6-9740b81ac402';
const install = (id: string) => ({ activation_code: `LPA:1$smdp.test.invalid$${id}`, smdp_address: 'smdp.test.invalid', matching_id: id, ios_install_url: `https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=LPA%3A1%24smdp.test.invalid%24${id}` });
const SHOW = 'Turn activation_code into a QR code. For typing by hand, show smdp_address and matching_id. ios_install_url opens the install screen on an iPhone with iOS 17.4 or later.';
const USAGE = 'Usage comes from the network supplier in batches, so it can be a little behind the phone.';

const b2bPlan = { id: PLAN, name: '500 MB', catalogue: 'Asia Explorer', region: null, service: 'data', data: '500 MB', data_mb: 500, voice_minutes: null, sms_count: null, validity_days: 3, countries: ['IN', 'CN'], currency: 'USD', price: 4.5, retail_price: 6 };
const b2bOrder = { id: ORDER, number: 'TEST-L3VRLDM', reference: 'INV-1001', environment: 'sandbox', status: 'delivered', plan_id: PLAN, plan_name: '500 MB', data: '500 MB', validity_days: 3, country: null, price: 4.5, currency: 'USD', customer_email: 'traveller@example.com', created_at: '2026-12-28T12:53:37Z', iccid: '8999632771530714909', install: install('TEST-DA023FB6DD92') };

const COMMON: Problem[] = [
  ['401', 'missing_key', 'No key was sent.', 'Add the key header to the call.'],
  ['401', 'invalid_key', 'The key is wrong.', 'Check the key you stored.'],
  ['401', 'key_revoked', 'The key was stopped.', 'Create a new key.'],
  ['401', 'key_expired', 'The key has reached its end date.', 'Create a new key, or roll it earlier next time.'],
  ['403', 'key_paused', 'The key is switched off for now.', 'Resume it on the API keys page.'],
  ['403', 'api_not_enabled', 'This API is not switched on for the account.', 'Ask us to switch it on.'],
  ['403', 'live_not_approved', 'Production is not approved yet.', 'Ask for approval on the API keys page.'],
  ['403', 'account_suspended', 'The account is suspended.', 'Talk to us.'],
  ['404', 'not_found', 'It does not exist, or it is not yours.', 'Read the list again and check the id.'],
  ['404', 'plan_not_found', 'The plan is not on sale.', 'Read the plans again.'],
  ['409', 'plan_unavailable', 'The plan cannot be sold right now.', 'Read the plans again and offer another one.'],
  ['422', 'detail', 'A field is missing or badly formed. The answer has a list called detail that names each field.', 'Correct the fields it names.'],
  ['429', 'rate_limited', 'Too many calls.', 'Wait for the seconds in the Retry-After header.'],
  ['503', 'sandbox_unavailable', 'Development is not available right now.', 'Try again later.'],
];

export const B2B: Guide = {
  id: 'B2B', path: '/APIs/Documentation/B2B', base: 'https://YOUR-ADDRESS/partner-api/v1',
  soft: 'Your system', strong: 'sells the plan.', for: 'You charge your customers yourself. Your system buys each plan from your prepaid wallet.',
  lead: 'Read your plans, order them from your prepaid wallet and hand over the eSIM, all from your own server.',
  auth: [
    ['Authorization', 'Every call', 'Bearer, a space, then your key. Keep the key on your server, never in a browser or an app.'],
    ['kk_test_', 'Development', 'Test orders. No money moves and no email is sent.'],
    ['kk_live_', 'Production', 'Real orders, paid from your wallet.'],
  ],
  environments: [
    ['Plans and prices', 'Yours', 'Yours'],
    ['Orders', 'Test orders, no money taken', 'Real orders, taken from the wallet'],
    ['eSIMs', 'Made up, they do not install', 'Real'],
    ['Emails', 'Never sent', 'Only when you ask'],
    ['Results on demand', 'Yes, with simulate', 'No'],
  ],
  start: ['Open API keys in your admin and create a B2B key for Development.', 'Tick only the permissions your system needs.', 'Copy the key. It is shown once. Your base address is on the same page.', 'Make the first call.'],
  chains: [
    { name: 'Sell an eSIM', steps: [['Check the key', 'ping'], ['Read the wallet', 'wallet'], ['List plans', 'plans'], ['Place the order', 'place-order'], ['Read the order', 'order'], ['Follow the eSIM', 'esim'], ['Match the money', 'transactions']] },
    { name: 'No stock yet', steps: [['Place the order', 'place-order'], ['Wait, or', 'order'], ['Cancel', 'cancel'], ['See the refund', 'transactions']] },
  ],
  groups: [
    { name: 'Connect', line: 'Is the key right, and what may it spend?', calls: [
      { id: 'ping', name: 'Check the key', method: 'GET', path: '/ping', line: 'Says whether the key works and which environment it belongs to.', after: 'account', status: 200,
        answer: { ok: true, environment: 'sandbox', key_name: 'My system', time: '2026-12-28T12:53:37Z' }, gives: [['environment', '', 'sandbox is Development, live is Production.']] },
      { id: 'account', name: 'Read the account', method: 'GET', path: '/account', line: 'The account behind the key, and what the key may do.', before: 'ping', after: 'wallet', scope: 'account.read', status: 200,
        answer: { id: '8528d5fc-0177-43d4-953b-cec4df0ec607', name: 'Nova Mobile', type: 'partner', environment: 'sandbox', scopes: ['account.read', 'catalogue.read', 'orders.read', 'orders.write', 'esim.read', 'wallet.read'], rate_limit_per_minute: 120 } },
      { id: 'wallet', name: 'Read the wallet', method: 'GET', path: '/wallet', line: 'What is left for new orders. Read it on a timer to warn yourself in time.', before: 'account', after: 'plans', scope: 'wallet.read', status: 200,
        answer: { billing: 'wallet', currency: 'USD', balance: 200, held: 0, available: 200, low_balance_threshold: 5, state: 'ok' },
        gives: [['available', '', 'What a new order can use: the balance without the money held for orders in progress.'], ['state', '', 'ok, low (under your warning level) or paused (nothing left, or an order was refused).'], ['billing', '', 'Ordering needs wallet here.']], notes: ['A Development key also shows your real wallet. It can only read it.'] },
    ] },
    { name: 'Choose', line: 'What can you sell, and what does it cost you?', calls: [
      { id: 'plans', name: 'List plans', method: 'GET', path: '/plans', query: 'country=IN', line: 'Every plan you can buy, cheapest first.', before: 'wallet', after: 'plan', scope: 'catalogue.read', status: 200,
        sends: [['country', 'Optional', 'Two-letter country code, in the address.']], answer: [b2bPlan],
        gives: [['id', '', 'Send it as plan_id when you order.'], ['price', '', 'What your wallet pays for one order.'], ['retail_price', '', 'The customer price in your catalogue. You may charge another one.'], ['data_mb', '', 'null means unlimited.'], ['service', '', 'data, or full for data with calls and SMS.']] },
      { id: 'plan', name: 'Read one plan', method: 'GET', path: '/plans/{plan_id}', line: 'One plan and its price now. A last check before you buy.', before: 'plans', after: 'place-order', scope: 'catalogue.read', status: 200,
        sends: [['plan_id', 'Required', 'The id from the list of plans, in the address.']], answer: b2bPlan, errors: ['plan_not_found'] },
    ] },
    { name: 'Order', line: 'One call buys the plan and brings the eSIM.', calls: [
      { id: 'place-order', name: 'Place an order', method: 'POST', path: '/orders', line: 'Buys one plan for one customer and takes the price from your wallet.', before: 'plan', after: 'order', scope: 'orders.write', status: 201,
        sends: [['plan_id', 'Required', 'The plan to buy.'], ['reference', 'Required', 'Your own order number, 1 to 80 characters, a new one for every order.'], ['customer.email', 'Required', 'Your customer’s email address.'], ['customer.first_name', 'Optional', 'Up to 80 characters.'], ['customer.last_name', 'Optional', 'Up to 80 characters.'], ['country', 'Optional', 'Two-letter code of the destination.'], ['email_customer', 'Optional', 'true makes us email the QR code. It is false unless you ask.'], ['simulate', 'Development', 'delivered, awaiting_stock or insufficient_balance, to try each result.']],
        body: { plan_id: PLAN, reference: 'INV-1001', customer: { email: 'traveller@example.com', first_name: 'Asha', last_name: 'Verma' }, email_customer: false }, answer: b2bOrder,
        gives: [['status', '', 'delivered: the eSIM is here. processing: being prepared. awaiting_stock: accepted, no eSIM is free yet. cancelled: stopped and refunded to the wallet.'], ['install', '', 'How to install the eSIM. Only for keys that also have esim.read.']],
        notes: ['Lost the connection? Send the same body again. The same reference gives back the same order and is charged once.', SHOW],
        errors: ['insufficient_balance', 'plan_not_found', 'reference_used', 'wallet_needed', 'identity_check_needed', 'plan_unavailable', 'daily_limit_reached'] },
      { id: 'order', name: 'Read an order', method: 'GET', path: '/orders/{order_id}', line: 'The order as it is now. Read it until it is delivered or cancelled.', before: 'place-order', after: 'esim', scope: 'orders.read', status: 200,
        sends: [['order_id', 'Required', 'The id from the order, in the address.']], answer: b2bOrder, notes: ['We suggest every 5 seconds for the first minute, then every few minutes.'], errors: ['not_found'] },
      { id: 'orders', name: 'Find orders', method: 'GET', path: '/orders', query: 'reference=INV-1001', line: 'Your orders, newest first, or the one with your own reference.', before: 'place-order', after: 'order', scope: 'orders.read', status: 200,
        sends: [['reference', 'Optional', 'Your own order number.'], ['limit', 'Optional', '1 to 100, normally 50.'], ['offset', 'Optional', 'How many orders to skip.']], answer: [b2bOrder], notes: ['An empty list means nothing was found.'] },
      { id: 'cancel', name: 'Cancel an order', method: 'POST', path: '/orders/{order_id}/cancel', line: 'Stops an order that still waits for stock. The money goes back to the wallet.', before: 'place-order', after: 'transactions', scope: 'orders.write', status: 200,
        sends: [['order_id', 'Required', 'The order to cancel, in the address.']], answer: { ...b2bOrder, status: 'cancelled', iccid: null, install: null }, notes: ['Sending it twice does no harm.'], errors: ['already_issued', 'cannot_cancel', 'not_found'] },
    ] },
    { name: 'Look after', line: 'Usage for your customers, entries for your books.', calls: [
      { id: 'esim', name: 'Read an eSIM', method: 'GET', path: '/esims/{iccid}', line: 'The state of an eSIM, its plans and what was used.', before: 'order', after: 'transactions', scope: 'esim.read', status: 200,
        sends: [['iccid', 'Required', 'The number of an eSIM you bought, in the address.']],
        answer: { iccid: '8999632771530714909', status: 'active', install: install('TEST-DA023FB6DD92'), plans: [{ order_number: 'TEST-L3VRLDM', plan_name: '500 MB', status: 'active', data_mb: 500, data_used_mb: 120, validity_days: 3, activated_at: '2026-12-28T13:00:00Z', expires_at: '2026-12-31T13:00:00Z', last_used_at: '2026-12-29T08:10:00Z' }] }, notes: [USAGE, 'eSIMs made in Development have no usage.'], errors: ['not_found'] },
      { id: 'transactions', name: 'List wallet entries', method: 'GET', path: '/wallet/transactions', query: 'limit=50', line: 'Every movement of the wallet, newest first, to match with your books.', before: 'esim', scope: 'wallet.read', status: 200,
        sends: [['limit', 'Optional', '1 to 200, normally 50.'], ['before', 'Optional', 'Entries older than this id. Use the last id you got for the next page.']],
        answer: [{ id: 1, created_at: '2026-12-28T12:53:33Z', type: 'top_up', amount: 200, balance_after: 200, currency: 'USD', order_number: null, description: 'Top-up', reference: null }], notes: ['Development orders never appear here, because they take no money.'] },
    ] },
  ],
  problems: [
    ...COMMON,
    ['402', 'insufficient_balance', 'The wallet has too little for this plan.', 'Top up, then send the same order again.'],
    ['403', 'scope_missing', 'The key lacks the permission for this call.', 'Use a key that has it.'],
    ['403', 'ip_not_allowed', 'Your server is not on the key’s address list.', 'Add its address on the API keys page.'],
    ['403', 'wrong_api', 'A B2C key was used here.', 'Use a B2B key.'],
    ['409', 'reference_used', 'The reference belongs to an order for another plan.', 'Use a new reference.'],
    ['409', 'wallet_needed', 'The account does not pay from a wallet.', 'Ask us for wallet billing.'],
    ['409', 'identity_check_needed', 'The plan needs an identity check, which this API does not do.', 'Choose another plan.'],
    ['409', 'already_issued', 'The eSIM is out, so the order cannot be cancelled.', 'Leave the order as it is.'],
    ['409', 'cannot_cancel', 'The order cannot be cancelled at this moment.', 'Try again shortly.'],
    ['429', 'daily_limit_reached', 'The key has used its limit for the day.', 'Wait for the next day (UTC), or raise the limit.'],
  ],
  retry: 'After a time-out, a 429 or a 5xx, wait and try again, a little longer each time. For an order, always keep the same reference.',
  tests: { file: 'api/telkolab-b2b-api.postman_collection.json', line: '21 calls in the right order. They fill in the plan, the order and the ICCID by themselves, and refuse a Production key.', cases: [
    ['The key and account answer', '200'], ['Plans have a price', '200'], ['An order is delivered with a QR code', '201 delivered'], ['The same order sent twice is one order', '201, same id'], ['No stock, then cancel', '201 awaiting_stock, 200 cancelled'], ['Cancel a delivered order', '409 already_issued'], ['Empty wallet', '402 insufficient_balance'], ['Unknown plan', '404 plan_not_found'], ['A field is missing', '422 with detail'], ['Wrong key, no key', '401'],
  ] },
  ready: ['Every test passes with a Development key', 'Your system saves its reference before it sends the order', 'A time-out repeats the order with the same reference', 'awaiting_stock and processing are handled, not only delivered', 'The key is stored as a secret and never written to logs', 'The Production key has only the permissions it needs, an address list and daily limits', 'One small real order is installed on a phone and found in the wallet'],
  limits: ['There are no notifications to your system yet. Read the order again instead.', 'An eSIM that is already issued cannot be refunded through the API.', 'A plan cannot be added to an existing eSIM through this API yet.', 'A key lasts one year at most. Roll it, and the old one can keep working for up to 7 days.', 'Normally 120 calls a minute for each key. X-RateLimit-Remaining shows what is left.', 'Need help? Send us the X-Request-Id of the answer, never the key.'],
};

const ASSIGNED = '1d16bc7b-6644-41be-a2dc-5140f215dd4c', ICCID = '8999847342899761730', CATALOGUE = '5b8a0f0e-7a0b-4f0b-9f0a-3c1f1f2f9d11';
const subscriber = { email: 'traveller@example.com', first_name: 'Asha', last_name: 'Verma', phone: '+44 7700 900123' };
const catPlan = { id: PLAN, name: '500 MB', catalogue_id: CATALOGUE, catalogue: 'Asia Explorer', region: null, service: 'data', data: '500 MB', data_mb: 500, data_unlimited: false, voice_minutes: null, sms_count: null, validity_days: 3, countries: ['IN', 'CN'], currency: 'USD', price: 6, cost: 4.5, available: true, unavailable_reason: null };
const ready = { id: ASSIGNED, reference: 'ORDER-1042', status: 'ready', plan_id: PLAN, plan_name: '500 MB', data: '500 MB', data_mb: 500, data_unlimited: false, data_used_mb: null as number | null, data_left_mb: 500, validity_days: 3, countries: ['IN', 'CN'], iccid: ICCID as string | null, assigned_at: '2026-12-28T12:53:39Z', activated_at: null as string | null, expires_at: null as string | null, last_used_at: null as string | null, cost: 4.5, currency: 'USD' };
const running = { ...ready, status: 'active', data_used_mb: 46.75, data_left_mb: 453.25, activated_at: '2026-12-28T13:00:00Z', expires_at: '2026-12-31T13:00:00Z', last_used_at: '2026-12-28T13:00:02Z' };
const held = { iccid: ICCID, status: 'active', active: true, service: 'data', use_by: null, assigned_at: '2026-12-28T12:53:39Z' };
const esim = { ...held, install: install('TEST-E2B0608A8D38'), plans: [running] };
const DAYS: Field[] = [['date', 'Optional', 'One day, such as 2026-12-28.'], ['from', 'Optional', 'The first day of a range.'], ['to', 'Optional', 'The last day of a range. It is included.']];
const ID: Field = ['id', 'Required', 'The id you got when the plan was assigned, in the address.'];
const UTC = 'Days are in UTC. Send date, or from and to, not both.';

export const B2C: Guide = {
  id: 'B2C', path: '/APIs/Documentation/B2C', base: 'https://YOUR-ADDRESS/store-api/b2c/v1',
  soft: 'Your portal', strong: 'runs the show.', for: 'You run your own portal, take the payment and keep your subscribers’ logins. We give each one their eSIM and plan.',
  lead: 'Show your catalogue, take the payment your way, then ask for the plan. One call brings the eSIM. Everything after that you read by email, by ICCID or by id.',
  auth: [
    ['X-Api-Key', 'Every call', 'Your key. Keep it on your server. A call from a web page is refused, because the key opens every subscriber you have.'],
    ['kk_b2c_test_', 'Development', 'Made-up eSIMs and usage. No money moves and no email is sent.'],
    ['kk_b2c_live_', 'Production', 'Real plans on eSIMs from your own stock.'],
  ],
  environments: [
    ['Catalogue and prices', 'Yours', 'Yours'],
    ['Your cost', 'Nothing is charged', 'From your wallet, or billed for activation and usage'],
    ['eSIMs', 'Made up, they do not install', 'Real, from the stock allotted to you'],
    ['Usage', 'Three made-up records per started plan', 'From the network'],
    ['Results on demand', 'Yes, with simulate', 'No'],
  ],
  start: ['Open a catalogue for B2C on the API access page of your admin.', 'Create a B2C key for Development there.', 'Copy the key to your server. It is shown once. Your base address is on the same page.', 'Make the first call.'],
  chains: [
    { name: 'Sell a plan', steps: [['Show the catalogue', 'plans'], ['Check it is available', 'plan'], ['Take the payment, then assign', 'assign'], ['Show the details', 'details'], ['Start the plan', 'activate']] },
    { name: 'Serve a subscriber', steps: [['Find them by email', 'details'], ['Plan status', 'assigned'], ['Usage', 'usage'], ['CDRs', 'cdrs'], ['Add another plan', 'assign']] },
    { name: 'Run your business', steps: [['Count the eSIMs', 'inventory'], ['See who is active', 'esims'], ['Read the wallet', 'wallet'], ['Match the money', 'transactions']] },
  ],
  groups: [
    { name: 'Catalogue', line: 'What you created and opened in your admin, ready for your portal.', calls: [
      { id: 'ping', name: 'Check the key', method: 'GET', path: '/ping', line: 'Says whether the key works and which environment it belongs to.', after: 'account', status: 200, answer: { ok: true, environment: 'sandbox', key_name: 'Our portal', time: '2026-12-28T12:53:38Z' }, gives: [['environment', '', 'sandbox is Development, live is Production.']], errors: ['server_only'] },
      { id: 'account', name: 'Read the account', method: 'GET', path: '/account', line: 'The account behind the key, and its currency.', before: 'ping', after: 'catalogues', status: 200, answer: { id: '8528d5fc-0177-43d4-953b-cec4df0ec607', name: 'Nova Mobile', environment: 'sandbox', currency: 'USD', rate_limit_per_minute: 120 } },
      { id: 'catalogues', name: 'List catalogues', method: 'GET', path: '/catalogues', line: 'The catalogues you opened for B2C.', before: 'account', after: 'plans', status: 200, answer: [{ id: CATALOGUE, name: 'Asia Explorer', kind: 'regional', plans: 2, countries: ['CN', 'IN'], from_price: 6, currency: 'USD' }], notes: ['An empty list means that no catalogue is open yet.'] },
      { id: 'plans', name: 'List plans', method: 'GET', path: '/plans', query: 'country=IN', line: 'The plans on sale, for one country, for one catalogue or for all.', before: 'catalogues', after: 'plan', status: 200, sends: [['country', 'Optional', 'Two-letter country code.'], ['catalogue_id', 'Optional', 'Only this catalogue.']], answer: [catPlan],
        gives: [['id', '', 'Send it as plan_id when you assign the plan.'], ['price', '', 'What your subscriber pays, as you set it in the catalogue.'], ['cost', '', 'What the plan costs you.'], ['available', '', 'false when it cannot be given on a new eSIM now.'], ['unavailable_reason', '', 'out_of_stock, insufficient_balance, identity_check_needed or plan_unavailable.'], ['data_mb', '', 'null means unlimited.']] },
      { id: 'plan', name: 'Read one plan', method: 'GET', path: '/plans/{plan_id}', line: 'Ask this just before you take the payment, so nobody pays for a plan you cannot give.', before: 'plans', after: 'assign', status: 200, sends: [['plan_id', 'Required', 'The id from the list of plans, in the address.']], answer: catPlan, errors: ['not_found'] },
    ] },
    { name: 'Assign', line: 'The payment is yours. One call then gives the plan.', calls: [
      { id: 'assign', name: 'Assign a plan', method: 'POST', path: '/assigned-plans', line: 'After a successful payment, gives the subscriber the plan and answers with the eSIM.', before: 'plan', after: 'details', status: 201,
        sends: [['plan_id', 'Required', 'The plan they bought.'], ['reference', 'Required', 'Your own order number, 1 to 80 characters, a new one for every purchase.'], ['customer.email', 'Required', 'The subscriber’s email address.'], ['customer.first_name', 'Optional', 'Up to 80 characters.'], ['customer.last_name', 'Optional', 'Up to 80 characters.'], ['customer.phone', 'Optional', 'With the country code.'], ['iccid', 'Optional', 'Adds the plan to this eSIM of the same subscriber, instead of a new one.'], ['country', 'Optional', 'Two-letter code of the destination.'], ['email_customer', 'Optional', 'true makes us email the QR code in your branding. It is false unless you ask.'], ['simulate', 'Development', 'delivered, awaiting_stock or insufficient_balance, to try each result.']],
        body: { plan_id: PLAN, reference: 'ORDER-1042', customer: subscriber }, answer: { environment: 'sandbox', plan: ready, customer: subscriber, esim: { ...esim, status: 'assigned', active: false, plans: [ready] } },
        gives: [['plan.id', '', 'Keep this id. It is the key to this plan in every later call, also when one eSIM has several plans.'], ['plan.status', '', 'ready: on an eSIM, not started. awaiting_stock: accepted, no eSIM is free yet.'], ['esim', '', 'The eSIM and how to install it. null while the plan waits for stock.']],
        notes: ['Lost the connection? Send the same body again. The same reference gives back the same plan and is charged once.', SHOW],
        errors: ['plan_not_found', 'insufficient_balance', 'reference_used', 'esim_not_found', 'esim_cannot_take_plan', 'customer_blocked', 'identity_check_needed', 'plan_unavailable', 'invalid_phone', 'daily_limit_reached'] },
      { id: 'activate', name: 'Start a plan', method: 'POST', path: '/assigned-plans/{id}/activate', line: 'Starts the days of a plan that is ready.', before: 'assign', after: 'assigned', status: 200, sends: [ID], answer: { ...ready, status: 'active', activated_at: running.activated_at, expires_at: running.expires_at }, notes: ['It cannot be undone. Sending it twice does no harm.', 'If you never call it, the plan starts by itself with the first usage the network reports.'], errors: ['cannot_activate', 'not_found'] },
      { id: 'cancel', name: 'Cancel a plan', method: 'POST', path: '/assigned-plans/{id}/cancel', line: 'Stops a plan that still waits for stock. What it took from your wallet goes back.', before: 'assign', after: 'transactions', status: 200, sends: [ID], answer: { ...ready, status: 'cancelled', iccid: null }, notes: ['Paying your subscriber back is up to you.'], errors: ['already_issued', 'cannot_cancel', 'not_found'] },
    ] },
    { name: 'Subscribers', line: 'You know who signed in. We know what they have.', calls: [
      { id: 'details', name: 'Get the details', method: 'GET', path: '/details', query: 'email=traveller@example.com', line: 'A subscriber with their eSIMs and plans. Ask by email, by ICCID or by id.', before: 'assign', after: 'assigned', status: 200,
        sends: [['email', 'One of three', 'Everything they have: all eSIMs, earlier ones too, with every plan.'], ['iccid', 'One of three', 'That eSIM and all plans on it.'], ['id', 'One of three', 'That one assigned plan and its eSIM.']],
        answer: { customer: subscriber, esims: [{ ...esim, plans: [running, { ...ready, id: 'c07a4e2f-3a53-4ac0-b1fb-0f7a3a1d9f52', reference: 'ORDER-1077' }] }], waiting: [] },
        gives: [['esims.active', '', 'true while the eSIM is in use, false for one not started or finished.'], ['esims.plans', '', 'Every plan on that eSIM, each with its own id, status and usage.'], ['waiting', '', 'Plans that have no eSIM yet.']], notes: ['Check on your side who is signed in before you show this.'], errors: ['one_search_needed', 'not_found'] },
      { id: 'assigned', name: 'Get the status of a plan', method: 'GET', path: '/assigned-plans/{id}', line: 'One assigned plan as it is now.', before: 'details', after: 'usage', status: 200, sends: [ID], answer: running,
        gives: [['status', '', 'ready: not started. active: running. expired: its days are over. awaiting_stock: waits for an eSIM. processing: being prepared. suspended: paused. cancelled: stopped. identity_check: sold in the hosted shop and waiting for approval.'], ['data_used_mb', '', 'null until the network has reported usage.']], notes: [USAGE], errors: ['not_found'] },
      { id: 'assigned-list', name: 'List assigned plans', method: 'GET', path: '/assigned-plans', query: 'reference=ORDER-1042', line: 'The plans you assigned, newest first, or the one with your own order number.', before: 'assign', after: 'assigned', status: 200, sends: [['reference', 'Optional', 'Your own order number.'], ...DAYS, ['limit', 'Optional', '1 to 100, normally 50.'], ['offset', 'Optional', 'How many plans to skip.']], answer: [running], notes: [UTC], errors: ['invalid_dates'] },
      { id: 'usage', name: 'Get the usage of a plan', method: 'GET', path: '/assigned-plans/{id}/usage', line: 'What was used on one plan, in total and for each country.', before: 'assigned', after: 'cdrs', status: 200, sends: [ID, ...DAYS],
        answer: { id: ASSIGNED, iccid: ICCID, plan_name: '500 MB', data_mb: 500, records: 3, data_used_mb: 46.75, voice_seconds: 0, sms: 0, first_used_at: '2026-12-28T13:00:00Z', last_used_at: '2026-12-28T13:00:02Z', countries: [{ country: 'IN', records: 3, data_used_mb: 46.75, voice_seconds: 0, sms: 0 }] }, notes: [USAGE], errors: ['invalid_dates', 'not_found'] },
      { id: 'cdrs', name: 'Get the CDRs of a plan', method: 'GET', path: '/assigned-plans/{id}/cdrs', query: 'from=2026-12-01&to=2026-12-31', line: 'The network’s usage records of this plan only. Another plan on the same eSIM has its own.', before: 'usage', status: 200, sends: [ID, ...DAYS, ['limit', 'Optional', '1 to 500, normally 100.'], ['offset', 'Optional', 'How many records to skip.']],
        answer: [{ id: '1d16bc7b-6644-41be-a2dc-5140f215dd4c-2', type: 'data', started_at: '2026-12-28T13:00:02Z', ended_at: '2026-12-28T13:00:03Z', country: 'IN', network: 'Sample Telecom', data_mb: 4, voice_seconds: 0, sms: 0 }],
        gives: [['type', '', 'data, voice or sms.']], notes: [UTC, 'A record belongs to the plan the network names in it. When it names none, it goes to the plan that was running on the eSIM.'], errors: ['invalid_dates', 'not_found'] },
    ] },
    { name: 'eSIMs', line: 'Your stock, and every eSIM you have given out.', calls: [
      { id: 'inventory', name: 'Count the eSIMs', method: 'GET', path: '/inventory', line: 'How many eSIMs you have in each state, and how many fit each catalogue.', after: 'esims', status: 200, answer: { total: 6, available: 5, reserved: 0, assigned: 0, active: 1, suspended: 0, faulty: 0, terminated: 0, catalogues: [{ id: CATALOGUE, name: 'Asia Explorer', available: 5 }] }, gives: [['available', '', 'Free to give to a subscriber.']] },
      { id: 'esims', name: 'List eSIMs', method: 'GET', path: '/esims', query: 'active=false', line: 'Your eSIMs by ICCID. With active, only the ones subscribers were given: in use now, or not.', before: 'inventory', after: 'esim', status: 200, sends: [['active', 'Optional', 'true for eSIMs in use, false for earlier ones and those not started.'], ['status', 'Optional', 'available, reserved, assigned, active, suspended, faulty or terminated.'], ['email', 'Optional', 'Only this subscriber’s.'], ['limit', 'Optional', '1 to 500, normally 100.'], ['after', 'Optional', 'The last ICCID you got, for the next page.']], answer: [{ ...held, status: 'terminated', active: false, customer_email: 'traveller@example.com' }] },
      { id: 'esim', name: 'Get the status of an eSIM', method: 'GET', path: '/esims/{iccid}', line: 'Its status, who has it, how to install it and its plans.', before: 'esims', after: 'details', status: 200, sends: [['iccid', 'Required', 'The number of the eSIM, in the address.']], answer: { ...esim, customer: subscriber }, notes: ['An eSIM still in stock shows its status, never its install code.'], errors: ['not_found'] },
    ] },
    { name: 'Wallet', line: 'What you have, and where it went.', calls: [
      { id: 'wallet', name: 'Get the wallet balance', method: 'GET', path: '/wallet', line: 'What is left for new plans. Read it on a timer to warn yourself in time.', after: 'transactions', status: 200, answer: { billing: 'wallet', currency: 'USD', balance: 200, held: 0, available: 200, low_balance_threshold: 5, state: 'ok' }, gives: [['available', '', 'What a new plan can use: the balance without the money held for plans in progress.'], ['state', '', 'ok, low (under your warning level) or paused (nothing left, or a plan was refused).']], notes: ['A Development key also shows your real wallet. It can only read it.'] },
      { id: 'transactions', name: 'List transactions', method: 'GET', path: '/wallet/transactions', query: 'from=2026-12-01&to=2026-12-31', line: 'Every movement of the wallet on one day, in a range of days, or all of them.', before: 'wallet', status: 200, sends: [...DAYS, ['type', 'Optional', 'top_up, sale, refund or adjustment.'], ['limit', 'Optional', '1 to 200, normally 50.'], ['before', 'Optional', 'Entries older than this id. Use the last id you got for the next page.']], answer: [{ id: 2, created_at: '2026-12-28T12:53:39Z', type: 'sale', amount: -4.5, balance_after: 195.5, currency: 'USD', assigned_id: ASSIGNED, description: 'ACME-7K3M9Q', reference: null }], gives: [['assigned_id', '', 'The assigned plan this entry paid for.']], notes: [UTC, 'Development plans never appear here, because they take no money.'], errors: ['invalid_dates'] },
    ] },
  ],
  problems: [
    ...COMMON,
    ['402', 'insufficient_balance', 'Your wallet has too little for this plan.', 'Top up, then send the same request again.'],
    ['403', 'server_only', 'The call came from a web page.', 'Call from your server, and make a new key if this one was in a page.'],
    ['403', 'ip_not_allowed', 'Your server is not on the key’s address list.', 'Add its address on the API access page.'],
    ['403', 'wrong_api', 'A B2B key was used here.', 'Use a B2C key.'],
    ['404', 'esim_not_found', 'This subscriber has no eSIM with that ICCID.', 'Read their details, or leave iccid out for a new eSIM.'],
    ['409', 'reference_used', 'The reference belongs to another plan or another subscriber.', 'Use a new reference.'],
    ['409', 'esim_cannot_take_plan', 'The eSIM has ended, or the plan is from another network.', 'Leave iccid out to give a new eSIM.'],
    ['409', 'customer_blocked', 'You blocked this customer in your admin.', 'Unblock them there first.'],
    ['409', 'identity_check_needed', 'The plan needs an identity check, which this API does not do.', 'Choose another plan.'],
    ['409', 'cannot_activate', 'Only a plan that is ready can be started.', 'Read its status.'],
    ['409', 'already_issued', 'The eSIM is out, so the plan cannot be cancelled.', 'Leave the plan as it is.'],
    ['409', 'cannot_cancel', 'The plan cannot be cancelled at this moment.', 'Try again shortly.'],
    ['422', 'invalid_dates', 'date was sent with from or to, or from is later than to.', 'Correct the dates.'],
    ['422', 'one_search_needed', 'Details needs exactly one of email, iccid or id.', 'Send one of them.'],
    ['422', 'invalid_phone', 'The phone number is not valid.', 'Send it with the country code.'],
    ['429', 'daily_limit_reached', 'The key has used its limit for the day.', 'Wait for the next day (UTC), or raise the limit.'],
  ],
  retry: 'After a time-out, a 429 or a 5xx, wait and try again, a little longer each time. When you assign a plan, always keep the same reference.',
  tests: { file: 'api/telkolab-b2c-api.postman_collection.json', line: '39 calls in the right order. They assign plans, start one, read its usage and CDRs, and refuse a Production key.', cases: [
    ['The catalogue and its plans answer', '200'], ['A plan is assigned with a QR code', '201 ready'], ['The same reference sent twice is one plan', '201, same id'], ['Another subscriber with that reference', '409 reference_used'], ['A second plan on the same eSIM', '201, same iccid'], ['Start a plan and read its CDRs', '200, only its own'], ['Details by email, ICCID and id', '200'], ['No stock, then cancel', '201 awaiting_stock, 200 cancelled'], ['Empty wallet', '402 insufficient_balance'], ['A call from a web page', '403 server_only'],
  ] },
  ready: ['Every test passes with a Development key', 'Your server asks whether a plan is available before it takes the payment', 'Your order number is saved before you assign the plan', 'A time-out repeats the request with the same reference', 'The id of every assigned plan is saved with your order', 'awaiting_stock has words for the subscriber', 'Your portal checks who is signed in before it shows details', 'The Production key has an address list and daily limits', 'One small real plan is installed on a phone and seen in its CDRs'],
  limits: ['Payments, refunds and logins of subscribers stay on your side.', 'There are no notifications to your system yet. Read the plan again instead.', 'With a prepaid wallet, the cost is taken when the plan is assigned. Without one, you are billed for activation and usage.', 'A key lasts one year at most. Roll it, and the old one can keep working for up to 7 days.', 'Normally 120 calls a minute for each key. X-RateLimit-Remaining shows what is left.', 'Need help? Send us the X-Request-Id of the answer, never the key.'],
};

export const GUIDES = [B2B, B2C];
export const callsOf = (g: Guide) => g.groups.flatMap(x => x.calls);
export const callOf = (g: Guide, id?: string) => callsOf(g).find(c => c.id === id);
