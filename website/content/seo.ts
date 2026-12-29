// What search engines and shared links show for each page. The covers speak to feelings; these lines use the words people search for.
// Titles stay under 60 characters and descriptions under 160 (tests check this).
export type Seo = { title: string; description: string };
export const UPDATED = '2026-12-29'; // change it when the words of the site really change; the sitemap shows it

export const PAGES: Record<string, Seo> = {
  '/': { title: 'telko.lab: white-label MVNO and eSIM platform', description: 'Launch your own mobile brand. One platform for phone plans, travel eSIMs, shop, billing, support and a white-label mobile app.' },
  '/platform': { title: 'MVNO platform with BSS, billing and eSIM shop', description: 'One system for a mobile brand: MVNO plans, travel eSIMs, online shop, billing, payments, support, campaigns, partners, reports and security.' },
  '/why': { title: 'Why brands launch their own mobile network', description: 'Brands, creators and shops that already run a mobile service, what a mobile plan can be worth to you each month, and ideas nobody has launched.' },
  '/investors': { title: 'For investors: the platform behind mobile brands', description: 'Why the next mobile networks will be brands, how fast virtual operators and eSIM are growing, and the platform that opens the market.' },
  '/privacy': { title: 'Privacy and credits', description: 'What telko.lab keeps when you write to us, what stays in your browser, and who filmed the pictures on this site.' },
  '/terms': { title: 'Terms of use', description: 'The terms for using the telko.lab website: what the examples mean, whose names and designs you see, and what is agreed separately with partners.' },
  '/APIs/Documentation': { title: 'eSIM and mobile plan API documentation', description: 'Sell travel eSIMs and mobile plans from your own system or your own customer portal. Guides, code samples and tests for the telko.lab APIs.' },
  '/APIs/Documentation/B2B': { title: 'B2B eSIM API: order plans from your system', description: 'Read plans, order eSIMs from a prepaid wallet, deliver the QR code and follow usage. Every call with fields, code, answers and errors.' },
  '/APIs/Documentation/B2C': { title: 'B2C eSIM API for your own customer portal', description: 'Catalogue, eSIM and plan assignment, subscriber details, inventory, usage records and wallet for your own portal. Every call with code, answers and errors.' },
  '/APIs/Reference': { title: 'eSIM API reference: every call and rule', description: 'Find any call of the telko.lab B2B and B2C eSIM APIs by name or path, with the rules for keys, limits, dates and errors, and OpenAPI files.' },
  '/APIs/Libraries': { title: 'eSIM API libraries and OpenAPI files', description: 'One-file libraries for JavaScript and Python, OpenAPI files for every other language and Postman tests for the telko.lab eSIM APIs.' },
  '/APIs/Apps': { title: 'telko.lab Apps: ready-made or built by you', description: 'Shop, customer page, mobile app, help desk and back office: take each part ready-made from telko.lab or build it on the eSIM API.' },
  '/APIs/Integrations': { title: 'Integrations: Stripe, WhatsApp, email and more', description: 'What telko.lab works with today: Stripe payments, WhatsApp support, your own mailbox, chat on any website, network usage files and spreadsheets.' },
  '/APIs/Samples': { title: 'eSIM API code samples in JavaScript and Python', description: 'Complete samples to copy: sell a plan after your own payment, show a subscriber their plans, export usage, order eSIMs and watch the wallet.' },
  '/APIs/Blog': { title: 'Developer blog', description: 'What changed in the telko.lab APIs, why it was built that way, and what it means for the system or portal you connect to them.' },
  '/APIs/Status': { title: 'API status', description: 'See whether the telko.lab website, the B2B API and the B2C API answer right now. Checked with a real call when you open the page.' },
  '/clubs': { title: 'Launch a mobile network for your sports club', description: 'Give fans a mobile plan and a travel eSIM in club colours. telko.lab runs the plans, shop, payments and support behind your sports club.' },
  '/media': { title: 'Start a mobile brand for your media house', description: 'Channels, newspapers and radio can sell phone plans and eSIMs to the audience they already reach. White-label platform by telko.lab.' },
  '/creators': { title: 'Launch your own phone company as a creator', description: 'Podcasters, streamers and artists can sell mobile plans and eSIMs under their own name. telko.lab is the white-label system behind it.' },
  '/music': { title: 'Festival eSIM and mobile plans in your name', description: 'Sell the ticket and the data together. White-label eSIMs and mobile plans for festivals, venues and music brands, run on telko.lab.' },
  '/gaming': { title: 'Mobile plans and eSIM for gaming brands', description: 'Esports teams, leagues and game studios can sell mobile data with their own currency and rewards. White-label MVNO platform by telko.lab.' },
  '/corporates': { title: 'Corporate mobile plans and travel eSIM', description: 'Give staff mobile lines and travel data from one place and see what every line costs. White-label mobile service for companies.' },
  '/travel': { title: 'White-label travel eSIM for airlines and agencies', description: 'Sell travel eSIMs next to the flight, tour or cruise, under your own brand. Shop, payments, delivery by email and support included.' },
  '/hotels': { title: 'White-label eSIM for hotels and resorts', description: 'Welcome guests with a data plan in your hotel’s name. White-label eSIMs with shop, QR vouchers, payments and guest support.' },
  '/campus': { title: 'Mobile plans and eSIM for universities', description: 'Give new students a number in the university’s name and keep alumni connected. White-label mobile plans and travel eSIMs by telko.lab.' },
  '/retail': { title: 'Launch a retail MVNO with loyalty rewards', description: 'Supermarkets, fashion and loyalty brands can sell mobile plans in store and online, and reward shopping with data. White-label platform.' },
  '/fintech': { title: 'Mobile plans and eSIM for banks and fintech', description: 'Banks and wallets can add mobile plans and travel eSIMs to the relationship they already have. White-label MVNO platform by telko.lab.' },
  '/communities': { title: 'Start a mobile service for your community', description: 'Associations, faith groups and people living abroad can run a mobile service in their own language, with plans for the routes they travel.' },
  '/founders': { title: 'How to start your own mobile company (MVNO)', description: 'Start an MVNO or travel eSIM brand without building the system. Bring the idea and the name; plans, shop, billing and support are ready.' },
};
export const pageTitle = (path: string) => (path === '/' ? PAGES[path].title : `${PAGES[path].title} | telko.lab`);

// Questions people type into a search engine or ask an assistant, answered plainly. Only what is true of the product today.
export const QUESTIONS: [string, string][] = [
  ['What is an MVNO?', 'MVNO stands for mobile virtual network operator. It is a mobile company without its own towers. It sells plans under its own name, and a network supplier carries the calls and the data. telko.lab is the system such a company runs on.'],
  ['Who does what: partners, telko.lab and suppliers?', 'Partners are the brand owners. They choose the plans, set the prices and look after their customers. Suppliers run the mobile network, supply the SIM cards and eSIMs, and bill for the usage. telko.lab is the platform between them. It manages operations, connectivity, usage, billing, customer engagement and support.'],
  ['What is a white-label eSIM?', 'An eSIM is a SIM card in the form of a code. White-label means it is sold under your brand, in your shop, at your price. The customer pays, receives the code by email, scans it and is connected.'],
  ['How do I start my own mobile brand?', 'Decide who it is for and whether to begin with travel eSIMs, monthly phone plans, or both. Agree terms with a network supplier. Then load the supplier’s prices, set your margin, put your name and colours on the shop, connect your payment account and open.'],
  ['Do I need a telecom licence?', 'It depends on the country and on what you sell. Some countries ask for a registration, some for a licence, and some let you work under a licensed partner. Check this with a local adviser before you open. We are glad to talk through your plan with you.'],
  ['How long does it take to launch?', 'The system is ready, so the calendar is mostly set by the agreement with your network supplier and by local rules. Travel eSIMs are usually the shorter road. Monthly plans with a phone number need more preparation.'],
  ['Who sets the prices, and who gets the money?', 'You set the price and see your margin on every plan. Card payments go through Stripe, straight to your own account. The price of telko.lab itself is given on request.'],
  ['Can we have our own mobile app?', 'Yes. telko.lab has a separate branch that develops white-label mobile apps for the subscribers of its partners. The app carries your name and your look. What goes into it, and when it is ready, is agreed with you.'],
  ['Can customers keep their phone number?', 'A customer on a monthly plan can ask to bring a number along. The request is followed step by step in the system by your team and the network supplier, and the customer can see where it stands.'],
  ['Can my brand appear as the network name on the phone?', 'That name is called the SPN, short for service provider name. It is given in B2B brand partnerships and agreed with the network supplier. Without one, your brand still stands on the shop, the plan, the emails and the eSIM you sell.'],
  ['Does every phone work with an eSIM?', 'Most recent phones do, but not all. The phone must support eSIM and must not be locked to another network. For monthly plans you can also hand out a physical SIM card.'],
];
