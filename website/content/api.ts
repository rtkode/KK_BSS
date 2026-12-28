// The words of /APIs/Documentation. One entry per call, in the order a client makes them. The code samples are made from these entries (lib/snippet.ts).
// tests/api.test.ts compares the calls with the app's own routes, so a call that is added or removed there shows up here.
export type Field = [name: string, rule: string, text: string]; // rule: Required, Optional or a condition
export type Call = {
  id: string; name: string; method: 'GET' | 'POST' | 'PUT'; path: string; line: string;
  before?: string; after?: string;            // the calls around it in the chain, by id or in words
  scope?: string; token?: boolean;            // B2B permission; B2C calls that need a signed-in customer
  sends?: Field[]; body?: object; query?: string; form?: boolean;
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

const CART = 'https://shop.example/thank-you', B2C_ORDER = '1d16bc7b-6644-41be-a2dc-5140f215dd4c', ICCID = '8999847342899761730', KEY = 'ORDER_KEY';
const customer = { email: 'traveller@example.com', first_name: 'Asha', last_name: 'Verma', phone: '+44 7700 900123', marketing_opt_in: false, identity_check: 'none' };
const esim = { iccid: ICCID, status: 'assigned', install: install('TEST-E2B0608A8D38'), plans: [{ id: B2C_ORDER, order_number: 'TEST-KRQMUSY', plan_name: '500 MB', status: 'ready', data_mb: 500, data_unlimited: false, data_used_mb: null as number | null, validity_days: 3, activated_at: null as string | null, expires_at: null as string | null, last_used_at: null }] };
const shopPlan = { id: PLAN, name: '500 MB', catalogue_name: 'Asia Explorer', kind: 'regional', service: 'data', data_amount: 500, data_unit: 'MB', data: '500 MB', data_unlimited: false, validity_days: 3, voice_minutes: null, sms_count: null, price: 6, currency: 'USD', countries: 2, popular: true, in_stock: true };

export const B2C: Guide = {
  id: 'B2C', path: '/APIs/Documentation/B2C', base: 'https://YOUR-ADDRESS/store-api/b2c/v1',
  soft: 'Your storefront', strong: 'sells the plan.', for: 'Your customers buy on your own website and pay on your own Stripe page.',
  lead: 'Build the shop you want. Customers choose, pay, install, activate and top up without leaving your brand.',
  auth: [
    ['X-Api-Key', 'Every call', 'Your key. It works only from the websites you list, or from your own server.'],
    ['kk_b2c_test_', 'Development', 'A test payment page, no card and no email. localhost is allowed.'],
    ['kk_b2c_live_', 'Production', 'Real customers, paid on your Stripe page.'],
    ['Authorization', 'Customer calls', 'Bearer, a space, then the customer’s token from signing in. Sent beside the key.'],
  ],
  environments: [
    ['Plans and prices', 'Yours', 'Yours'],
    ['Payment', 'A test page, no card', 'Your own Stripe page'],
    ['eSIMs', 'Made up, they do not install', 'Real, from your own stock'],
    ['Sign-in code', 'Always 123456, no email', 'Sent to the customer'],
    ['Websites', 'localhost works', 'Only the ones on the key'],
  ],
  start: ['Open a catalogue for B2C and make sure you have eSIMs in stock.', 'Open API keys in your admin and create a B2C key for Development.', 'List the websites that will use it. Your base address is on the same page.', 'Make the first call.'],
  chains: [
    { name: 'Buy an eSIM', steps: [['Read the store', 'store'], ['Destinations', 'destinations'], ['Plans', 'plans'], ['Price', 'quote'], ['Checkout', 'checkout'], ['Payment page', 'test-pay'], ['Read the order', 'order']] },
    { name: 'Activate and follow', steps: [['Send a code', 'code'], ['Sign in', 'verify'], ['List eSIMs', 'esims'], ['Open one', 'esim'], ['Activate', 'activate'], ['Read usage', 'esim']] },
    { name: 'Top up', steps: [['Sign in', 'verify'], ['Open the eSIM', 'esim'], ['Checkout with its iccid', 'checkout'], ['Payment page', 'test-pay'], ['Read the order', 'order']] },
  ],
  groups: [
    { name: 'Shop', line: 'Everything your shop window needs.', calls: [
      { id: 'ping', name: 'Check the key', method: 'GET', path: '/ping', line: 'Says whether the key works and which environment it belongs to.', after: 'store', status: 200, answer: { ok: true, environment: 'sandbox', key_name: 'My shop', time: '2026-12-28T12:53:38Z' }, gives: [['environment', '', 'sandbox is Development, live is Production.']], errors: ['website_not_allowed'] },
      { id: 'store', name: 'Read the store', method: 'GET', path: '/store', line: 'Name, currency, and what your checkout must ask.', before: 'ping', after: 'destinations', status: 200,
        answer: { name: 'Nova Mobile', environment: 'sandbox', currency: 'USD', checkout: true, customer_form: { fields: { data: [{ key: 'first_name', label: 'First name', type: 'text', required: false }], full: [{ key: 'first_name', label: 'First name', type: 'text', required: false }] }, kyc: { data: false, full: false, documents: [{ key: 'passport', label: 'Passport' }] }, allowed_countries: null, terms: { required: false, url: null }, marketing: false } },
        gives: [['checkout', '', 'false when the shop cannot take orders now. Hide the buy button.'], ['customer_form.fields', '', 'What to ask, for data plans and for full plans (with calls and SMS).'], ['customer_form.kyc', '', 'Whether an identity check is needed, and which documents are accepted.'], ['customer_form.terms', '', 'Whether the customer must accept your terms, and where they are.']] },
      { id: 'destinations', name: 'List destinations', method: 'GET', path: '/destinations', line: 'The countries you sell, each with its lowest price.', before: 'store', after: 'plans', status: 200, answer: [{ code: 'IN', name: 'India', continent: 'Asia', popular: false, plans: 2, from_price: 6, currency: 'USD' }] },
      { id: 'plans', name: 'List plans', method: 'GET', path: '/plans', query: 'country=IN', line: 'The plans on sale, for one country or for all.', before: 'destinations', after: 'plan', status: 200, sends: [['country', 'Optional', 'Two-letter country code, in the address.']], answer: [shopPlan], gives: [['id', '', 'Send it as plan_id to price and buy.'], ['price', '', 'What the customer pays.'], ['in_stock', '', 'false when none of your eSIMs is free.']] },
      { id: 'plan', name: 'Read one plan', method: 'GET', path: '/plans/{plan_id}', line: 'One plan with every country it covers.', before: 'plans', after: 'quote', status: 200, sends: [['plan_id', 'Required', 'The id from the list of plans, in the address.']], answer: { ...shopPlan, coverage: [{ code: 'IN', name: 'India', continent: 'Asia', popular: false }, { code: 'CN', name: 'China', continent: 'Asia', popular: false }] }, errors: ['not_found'] },
      { id: 'quote', name: 'Price a plan', method: 'POST', path: '/quote', line: 'The final price, with a promo code or your best offer running now.', before: 'plan', after: 'checkout', status: 200, sends: [['plan_id', 'Required', 'The plan.'], ['code', 'Optional', 'A promo code, up to 60 characters.']], body: { plan_id: PLAN }, answer: { ok: false, reason: 'no_promotion', message: 'No promotion applies to this bundle.', price: 6, discount: 0, final: 6, extra_data_mb: 0, currency: 'USD', promotion: null }, gives: [['final', '', 'What the customer pays.'], ['ok', '', 'Whether a promotion applies. false is not a fault.']], errors: ['not_found'] },
    ] },
    { name: 'Buy', line: 'From the button to the QR code.', calls: [
      { id: 'checkout', name: 'Start a checkout', method: 'POST', path: '/checkout', line: 'Creates the order and gives you the payment page to send the customer to.', before: 'quote', after: 'test-pay', status: 201,
        sends: [['plan_id', 'Required', 'The plan to buy.'], ['email', 'Required', 'Where the eSIM is sent.'], ['return_url', 'Required', 'Your page to come back to, on one of the key’s websites.'], ['code', 'Optional', 'Promo code.'], ['country', 'Optional', 'Two-letter country code.'], ['customer', 'As the store asks', 'The fields of customer_form, such as first_name.'], ['kyc', 'As the store asks', 'Identity details, when the plan needs them.'], ['accept_terms', 'As the store asks', 'true when the customer accepted your terms.'], ['marketing', 'Optional', 'true when the customer agreed to marketing.'], ['iccid', 'Top-up', 'Adds the plan to this eSIM. Needs the customer’s token.'], ['customer_ip', 'Optional', 'The customer’s address, only when your server makes the call.']],
        body: { plan_id: PLAN, email: 'traveller@example.com', return_url: CART, customer: { first_name: 'Asha', last_name: 'Verma' }, accept_terms: true },
        answer: { order_id: B2C_ORDER, key: KEY, number: 'TEST-KRQMUSY', checkout_url: `https://YOUR-ADDRESS/store-api/b2c/v1/test-pay/${B2C_ORDER}?key=${KEY}` },
        notes: ['The customer returns to return_url with order and key added, and with cancelled=1 after giving up. Coming back does not prove payment, so always read the order.', 'To top up, send the iccid with the customer’s token. The customer keeps the same eSIM and scans nothing.', 'Do not repeat this call by itself after a time-out. Each call makes a new order. Let the customer press the button again.'],
        errors: ['out_of_stock', 'plan_not_found', 'plan_unavailable', 'checkout_closed', 'checkout_refused', 'return_url_not_allowed', 'invalid_customer_ip', 'signed_out'] },
      { id: 'test-pay', name: 'Pay on the test page', method: 'POST', path: '/test-pay/{order_id}', line: 'In Development, checkout_url opens a page with buttons to pay, decline or give up. Your automatic tests can press them with this call.', before: 'checkout', after: 'order', status: 303, form: true,
        sends: [['order_id', 'Required', 'From the checkout, in the address.'], ['key', 'Required', 'The order’s own key.'], ['result', 'Required', 'paid, failed or cancelled.']], body: { key: KEY, result: 'paid' }, notes: ['It answers with a redirect to your return_url. In Production the customer pays on your Stripe page instead.'], errors: ['not_found'] },
      { id: 'order', name: 'Read the order', method: 'GET', path: '/orders/{order_id}', query: `key=${KEY}`, line: 'Whether it is paid, and the eSIM once it is delivered.', before: 'test-pay', after: 'code', status: 200, sends: [['order_id', 'Required', 'From the checkout, in the address.'], ['key', 'Required', 'The order’s own key, from the checkout.']],
        answer: { id: B2C_ORDER, number: 'TEST-KRQMUSY', environment: 'sandbox', status: 'paid', delivery: 'delivered', email: 'traveller@example.com', plan_name: '500 MB', data: '500 MB', validity_days: 3, country: null, price: 6, discount: 0, total: 6, currency: 'USD', created_at: '2026-12-28T12:53:39Z', checkout_url: null, iccid: ICCID, install: install('TEST-E2B0608A8D38'), usage: { status: 'ready', data_mb: 500, data_used_mb: null, activated_at: null, expires_at: null, last_used_at: null } },
        gives: [['status', '', 'pending, paid, failed, expired or refunded.'], ['delivery', '', 'Once paid: processing, identity_check, awaiting_stock, delivered or cancelled.']], notes: [SHOW, 'We suggest every 3 seconds for the first minute. After that, tell the customer the eSIM will come by email.'], errors: ['not_found'] },
    ] },
    { name: 'Customer', line: 'No passwords. A code by email opens their own area.', calls: [
      { id: 'code', name: 'Send a sign-in code', method: 'POST', path: '/customer/code', line: 'Emails a code to the customer.', before: 'order', after: 'verify', status: 200, sends: [['email', 'Required', 'The customer’s email address.']], body: { email: 'traveller@example.com' }, answer: { sent: true, test_code: '123456' }, notes: ['test_code comes in Development only.'], errors: ['customers_off'] },
      { id: 'verify', name: 'Sign in with the code', method: 'POST', path: '/customer/verify', line: 'Gives the customer’s token, and creates the customer the first time.', before: 'code', after: 'esims', status: 200, sends: [['email', 'Required', 'The same address.'], ['code', 'Required', 'The code from the email.'], ['first_name', 'Optional', 'For a new customer.'], ['last_name', 'Optional', 'For a new customer.']], body: { email: 'traveller@example.com', code: '123456' }, answer: { token: 'CUSTOMER_TOKEN', created: true, customer: { ...customer, first_name: null, last_name: null, phone: null } }, notes: ['The token lasts 30 days, or 7 days without use. Keep it out of web addresses and logs.'], errors: ['wrong_code', 'customers_off'] },
      { id: 'customer', name: 'Read the customer', method: 'GET', path: '/customer', line: 'The details of the signed-in customer.', before: 'verify', after: 'customer-change', token: true, status: 200, answer: customer, errors: ['signed_out'] },
      { id: 'customer-change', name: 'Change the customer', method: 'PUT', path: '/customer', line: 'Saves a new name, phone or marketing choice.', before: 'customer', token: true, status: 200, sends: [['first_name', 'Optional', 'First name.'], ['last_name', 'Optional', 'Last name.'], ['phone', 'Optional', 'With the country code.'], ['marketing_opt_in', 'Optional', 'true or false.']], body: { first_name: 'Asha', last_name: 'Verma', phone: '+44 7700 900123' }, answer: customer, errors: ['invalid_phone', 'signed_out'] },
      { id: 'customer-orders', name: 'List their orders', method: 'GET', path: '/customer/orders', line: 'The customer’s last 100 orders.', before: 'verify', after: 'order', token: true, status: 200, answer: [{ id: B2C_ORDER, key: KEY, number: 'TEST-KRQMUSY', status: 'paid', plan_name: '500 MB', data: '500 MB', validity_days: 3, total: 6, currency: 'USD', created_at: '2026-12-28T12:53:39Z' }], notes: ['Open one of them with its own key.'], errors: ['signed_out'] },
      { id: 'sign-out', name: 'Sign the customer out', method: 'POST', path: '/customer/sign-out', line: 'Ends the token. Delete your copy too.', before: 'verify', token: true, status: 200, answer: { ok: true } },
    ] },
    { name: 'eSIM', line: 'Only the customer who owns an eSIM can open it.', calls: [
      { id: 'esims', name: 'List their eSIMs', method: 'GET', path: '/esims', line: 'Every eSIM of the signed-in customer.', before: 'verify', after: 'esim', token: true, status: 200, answer: [esim], errors: ['signed_out'] },
      { id: 'esim', name: 'Read one eSIM', method: 'GET', path: '/esims/{iccid}', line: 'Status, QR code, plans, usage and its customer.', before: 'esims', after: 'activate', token: true, status: 200, sends: [['iccid', 'Required', 'The number of the customer’s eSIM, in the address.']], answer: { ...esim, customer }, gives: [['plans.status', '', 'ready: bought, not started. active: running. suspended: paused. expired: finished.'], ['plans.data_used_mb', '', 'What was used so far.']], notes: [USAGE], errors: ['signed_out', 'not_found'] },
      { id: 'activate', name: 'Activate a plan', method: 'POST', path: '/esims/{iccid}/plans/{plan_id}/activate', line: 'Starts the days of a plan that is ready.', before: 'esim', after: 'esim', token: true, status: 200, sends: [['iccid', 'Required', 'The eSIM, in the address.'], ['plan_id', 'Required', 'The id inside plans of the eSIM, not the id from the list of plans.']], answer: { ...esim, status: 'active', plans: [{ ...esim.plans[0], status: 'active', activated_at: '2026-12-28T12:53:39Z', expires_at: '2026-12-31T12:53:39Z' }] }, notes: ['It cannot be undone, so ask the customer to confirm. Sending it twice does no harm.', 'It starts the plan’s days. The phone connects through the installed eSIM as usual.'], errors: ['cannot_activate', 'signed_out', 'not_found'] },
      { id: 'resend', name: 'Email the QR code again', method: 'POST', path: '/esims/{iccid}/resend', line: 'For the customer who lost the email.', before: 'esim', token: true, status: 200, sends: [['iccid', 'Required', 'The eSIM, in the address.']], answer: { sent: true }, notes: ['Development sends no email.'], errors: ['no_running_plan', 'cannot_send', 'signed_out', 'not_found'] },
    ] },
  ],
  problems: [
    ...COMMON,
    ['401', 'signed_out', 'The customer’s token is missing or has ended.', 'Ask the customer to sign in again.'],
    ['403', 'website_not_allowed', 'The website is not on the key’s list.', 'Add it on the API keys page.'],
    ['403', 'customers_off', 'Customer accounts are not switched on.', 'Ask us to switch them on.'],
    ['403', 'wrong_api', 'A B2B key was used here.', 'Use a B2C key.'],
    ['409', 'out_of_stock', 'None of your eSIMs is free.', 'Offer another plan and ask for more stock.'],
    ['409', 'checkout_closed', 'The shop cannot take payments yet.', 'Check your payment set-up in the admin.'],
    ['409', 'cannot_activate', 'Only a plan that is ready can be started.', 'Read the eSIM again.'],
    ['409', 'no_running_plan', 'The eSIM has no plan in use.', 'Offer a top-up.'],
    ['409', 'cannot_send', 'The email could not be sent.', 'Show the QR code on your page.'],
    ['422', 'checkout_refused', 'Something in the order is not accepted, such as the promo code. With status 502 the payment page could not be opened.', 'Show the message to the customer. For 502, try again.'],
    ['422', 'return_url_not_allowed', 'The return page is not on one of the key’s websites.', 'Correct the address, or add the website.'],
    ['422', 'invalid_customer_ip', 'customer_ip is not an internet address.', 'Correct it or leave it out.'],
    ['422', 'wrong_code', 'The sign-in code is wrong.', 'Ask again, or send a new code.'],
    ['422', 'invalid_phone', 'The phone number is not valid.', 'Ask for it with the country code.'],
  ],
  retry: 'Reading calls can be repeated after a short wait. A checkout should not be repeated by itself, because each call makes a new order.',
  tests: { file: 'api/telkolab-b2c-api.postman_collection.json', line: '33 calls in the right order. They buy, pay, sign in, activate and top up by themselves, and refuse a Production key.', cases: [
    ['The store and its plans answer', '200'], ['A checkout is paid and delivered', '201, then paid and delivered'], ['A declined card', 'failed'], ['Sign in with the code', '200 with a token'], ['Activate a plan', '200 active'], ['Top up the same eSIM', 'two plans on one eSIM'], ['Wrong promo code', '422 checkout_refused'], ['Return page on another website', '422 return_url_not_allowed'], ['Someone else’s eSIM', '404 not_found'], ['An eSIM without signing in', '401 signed_out'],
  ] },
  ready: ['Every test passes with a Development key', 'Your checkout form follows customer_form', 'The thank-you page reads the order and does not trust the return alone', 'failed, awaiting_stock and identity_check each have words for the customer', 'Activation asks the customer to confirm', 'Customer tokens stay out of addresses and logs', 'Your own Stripe account is connected', 'The Production key lists only your real websites', 'One small real purchase is installed on a phone'],
  limits: ['There are no notifications to your system yet. Read the order again instead.', 'Refunds are made in your Stripe account.', 'The key may be seen in a browser. It never opens customer data by itself: that always needs the customer’s token.', 'Need help? Send us the X-Request-Id of the answer, never a customer’s token.'],
};

export const GUIDES = [B2B, B2C];
export const callsOf = (g: Guide) => g.groups.flatMap(x => x.calls);
export const callOf = (g: Guide, id?: string) => callsOf(g).find(c => c.id === id);
