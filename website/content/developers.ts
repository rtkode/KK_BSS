// The Developers menu and the words of the pages behind it. The menu, the map at the end of each page, the sitemap and proxy.server.ts all follow MENU.
export type Item = { path: string; name: string; line: string };
export type Group = { id: string; name: string; line: string; items: Item[] };
export const MENU: Group[] = [
  { id: 'documentation', name: 'Documentation', line: 'Learn it, look it up, connect.', items: [
    { path: '/APIs/Documentation', name: 'telko.lab docs', line: 'Two guides, from the first call to Production' },
    { path: '/APIs/Reference', name: 'API reference', line: 'Every call, and the rules they share' },
    { path: '/APIs/Libraries', name: 'Libraries and SDKs', line: 'JavaScript, Python, OpenAPI and Postman' },
  ] },
  { id: 'resources', name: 'Resources', line: 'Things to start from.', items: [
    { path: '/APIs/Apps', name: 'telko.lab Apps', line: 'The parts you can take ready-made' },
    { path: '/APIs/Integrations', name: 'App integrations', line: 'Payments, WhatsApp, email and more' },
    { path: '/APIs/Samples', name: 'Code samples', line: 'Whole jobs, ready to copy' },
    { path: '/APIs/Blog', name: 'Developer blog', line: 'What changed, and why' },
    { path: '/APIs/Status', name: 'API status', line: 'Is it working right now?' },
  ] },
];
export const ITEMS = MENU.flatMap(g => g.items);

/** The same for both APIs, so it is said once. */
export const RULES: [name: string, text: string][] = [
  ['Address', 'Your own address stands on the page where you create the key. Development and Production share it.'],
  ['Key', 'Every call carries the key in a header, from your server only. The key decides whether an order is a test or real.'],
  ['Format', 'You send and receive JSON. Times are in UTC, countries are two letters, data is in MB.'],
  ['Same reference, one order', 'Send your own order number as reference. If the line drops, send the same again. It is charged once.'],
  ['Limits', 'Normally 120 calls a minute for each key. After a 429, wait for the seconds in Retry-After.'],
  ['Errors', 'Build on error.code, not on the message. A 422 for a wrong field has a list called detail instead.'],
  ['Trace', 'Every answer has an X-Request-Id. Keep it in your logs and send it to us when you ask for help.'],
];

/** What a business needs in front of its customers: taken ready, or built on an API. Only what exists today; the mobile app is a development service. */
export type Part = { id: string; name: string; ready: string; build: string; how: 'Ready' | 'Made with you'; calls: [name: string, href: string][] };
const B2C = '/APIs/Documentation/B2C', B2B = '/APIs/Documentation/B2B';
export const PARTS: Part[] = [
  { id: 'shop', name: 'The shop', how: 'Ready', ready: 'An online shop on your own web address, with your design, card payment and the eSIM sent by email.', build: 'Show your plans in your own portal and take the payment your way.', calls: [['List plans', `${B2C}#plans`], ['Assign a plan', `${B2C}#assign`]] },
  { id: 'account', name: 'My account', how: 'Ready', ready: 'A page in your shop where subscribers see their eSIMs, plans and what is left.', build: 'Put the same facts behind the login you already have.', calls: [['Get the details', `${B2C}#details`], ['Get the usage', `${B2C}#usage`]] },
  { id: 'app', name: 'The mobile app', how: 'Made with you', ready: 'A white-label app in your name, made by our app team. What goes in and when it is ready is agreed with you.', build: 'Add plans to the app you have. Your app asks your server, and your server asks us.', calls: [['Get the details', `${B2C}#details`], ['Start a plan', `${B2C}#activate`]] },
  { id: 'help', name: 'The help desk', how: 'Ready', ready: 'A chatbot that checks the eSIM, with your team one step behind it. It works on any website with one line of code.', build: 'Show the state of an eSIM inside the support tool you use.', calls: [['Get the status of an eSIM', `${B2C}#esim`]] },
  { id: 'office', name: 'The back office', how: 'Ready', ready: 'The admin for prices, stock, customers and reports. API keys are made here too.', build: 'Let your own system order, watch the wallet and feed your books.', calls: [['Place an order', `${B2B}#place-order`], ['List wallet entries', `${B2B}#transactions`]] },
];

/** Services telko.lab already works with. Each one is in the app's code; do not add wishes here. */
export type Link = { id: string; soft: string; strong: string; line: string; needs: string; steps: string[] };
export const INTEGRATIONS: Link[] = [
  { id: 'stripe', soft: 'Get paid with', strong: 'Stripe', line: 'Card payments in your shop go straight to your own Stripe account.', needs: 'a Stripe account', steps: ['Open Payments in your admin and choose Stripe.', 'Paste your own keys. They are checked and stored encrypted.', 'Buy one plan in test mode, then switch to live.'] },
  { id: 'whatsapp', soft: 'Answer on', strong: 'WhatsApp', line: 'Your team replies to chat customers from WhatsApp, on their own phones.', needs: 'a WhatsApp Business number, through Meta or Twilio', steps: ['Open WhatsApp in Customer service.', 'Enter the details from Meta or Twilio.', 'Copy the webhook address back to them and send a test.'] },
  { id: 'email', soft: 'Send from', strong: 'your own mailbox', line: 'QR codes, receipts and campaigns leave from your address, not from ours.', needs: 'any mail account with SMTP', steps: ['Open the mail settings in your admin.', 'Enter server, name and password.', 'Send yourself the test mail.'] },
  { id: 'chat', soft: 'Put help on', strong: 'any website', line: 'The same chatbot as in your shop, on a site you already have.', needs: 'one line of code in your page', steps: ['Make the chatbot in Customer service.', 'Add the address of your website to it.', 'Copy the line into your page.'] },
  { id: 'network', soft: 'Read files from', strong: 'your network', line: 'Usage files are collected from the supplier on a schedule and matched to each SIM.', needs: 'the sFTP access from your supplier', steps: ['Open the supplier and add a connection for usage.', 'Set the folder and how often to look.', 'Follow every file on the usage page.'] },
  { id: 'sheets', soft: 'Load and take out', strong: 'spreadsheets', line: 'Price lists come in from Excel or CSV. Reports go out as CSV for your books.', needs: 'the file you have today', steps: ['Import the price list and match the columns once.', 'Check the rows before anything changes.', 'Download any report as CSV.'] },
];

/** Newest first. Only what has really been done, with its real day. */
export type Post = { id: string; day: string; title: string; intro: string; body: string[]; more?: [string, string] };
export const POSTS: Post[] = [
  { id: 'libraries', day: '2026-12-29', title: 'One file instead of a package', intro: 'JavaScript and Python libraries, small enough to read before you use them.', body: [
    'A library that talks to money should be easy to check. So ours is one file for each language, with nothing else to install. You can read it in a few minutes and keep it in your own repository.',
    'It does the dull parts: the key, time-outs, waiting after a 429, and trying again when the line drops. Trying again is safe because an order with the same reference is charged once.',
    'Both files are made from the same list as the documentation, so a call cannot be in one and missing in the other. For any other language there is an OpenAPI file.',
  ], more: ['Get the libraries', '/APIs/Libraries'] },
  { id: 'your-payment', day: '2026-12-28', title: 'Your payment stays yours', intro: 'We rebuilt the B2C API around one idea: the partner owns the customer.', body: [
    'The first design took the payment and signed subscribers in for you. That is right for a hosted shop and wrong for a partner with a portal of its own.',
    'Now your portal takes the payment and keeps the logins. When the money is in, one call assigns the plan and brings the eSIM. Everything after that you read by email, by ICCID or by the id of the plan.',
    'The key works from a server only. A call that comes from a web page is refused, because that key opens every subscriber you have.',
  ], more: ['Open the B2C guide', B2C] },
  { id: 'same-reference', day: '2026-12-28', title: 'Why every order needs your reference', intro: 'The answer got lost. Did the order go through? You should never have to guess.', body: [
    'Networks fail at the worst moment: after we made the order and before you heard about it. Without a reference your system has two bad choices, to risk a second order or to risk none.',
    'So your own order number is required. Send the same body again and you get the same order back, with the same eSIM, charged once. If the reference already belongs to another plan, you get reference_used and nothing is bought.',
    'Save the reference before you send the order. That one habit makes every retry safe.',
  ], more: ['Copy the sample', '/APIs/Samples#order'] },
];
