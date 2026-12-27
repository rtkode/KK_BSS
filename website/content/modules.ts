// The complete list of what telko.lab does. Only features that exist in the app belong here.
// gap = the problem a business has today, tag = the promise. App screens are left out on purpose: people ask to see them.
export type Module = { id: string; name: string; gap: string; tag: string; line: string; points: string[] };
export type Group = { id: string; name: string; line: string; modules: Module[] };

export const GROUPS: Group[] = [
  { id: 'sell', name: 'What you sell', line: 'Mobile plans for home and data for travel, at prices you set.', modules: [
    { id: 'mvno', name: 'Monthly mobile plans', gap: 'Your people pay somebody else every month.', tag: 'Own the monthly habit.', line: 'Real phone plans with a number the customer keeps.',
      points: ['Data, calls and texts on one plan', 'Pay for 1, 3, 6 or 12 months', 'An eSIM by email, or a SIM card in the hand', 'Automatic payment, with a reminder before and a receipt after', 'Roaming added to the next bill', 'Requests to bring a number or take it away, followed step by step'] },
    { id: 'travel', name: 'Travel eSIM plans', gap: 'Your travellers land, and buy from a stranger.', tag: 'Be there before the plane is.', line: 'Data in one country, a region or the world.',
      points: ['Single country, regional, global or your own group of countries', 'Data only, or data with calls and texts', 'Sent by email with a code to scan', 'All of a traveller’s plans together on one eSIM', 'A different price in each country if you like'] },
    { id: 'pricing', name: 'Prices and margins', gap: 'Margins disappear inside spreadsheets.', tag: 'See the profit before you sell.', line: 'See cost, price and profit side by side.',
      points: ['Type a margin, an amount or a final price', 'A warning before anything sells below cost', 'Cost changes are flagged, never applied quietly', 'Change one price or hundreds at once', 'Preview plans as customers will see them'] },
  ] },
  { id: 'reach', name: 'Where you sell it', line: 'Your own shop, your stores and people who sell for you.', modules: [
    { id: 'shops', name: 'Online shop and builder', gap: 'A shop takes months. The moment takes days.', tag: 'Open before the idea cools.', line: 'Your shop, on your own web address.',
      points: ['Ready-made templates or a drag-and-drop builder', 'Text, pictures, colours and menus without code', 'Next.js pages made for search engines', 'Private preview before you open', 'Drafts, and a way back to earlier versions'] },
    { id: 'offers', name: 'Offers and vouchers', gap: 'Discounts bring people once.', tag: 'Give them a reason to come back tonight.', line: 'Codes, automatic discounts, bonus data and printed cards.',
      points: ['One shared code, single-use codes or automatic', 'Percentage, amount, set price or bonus data', 'Dates, weekdays and limits per customer', 'Countdowns in the shop', 'Printed QR vouchers in your brand'] },
    { id: 'network', name: 'Partners and resellers', gap: 'You cannot be in every city.', tag: 'Let others sell. Keep the view.', line: 'Grow a network under your network.',
      points: ['Partners, sub-partners and resellers at any depth', 'Each with its own prices, customers and brand', 'Nobody sees the costs above them', 'Commission on installed SIMs', 'Step-by-step setup until the shop opens'] },
  ] },
  { id: 'paid', name: 'How you get paid', line: 'Card payments, wallets and a currency with your name.', modules: [
    { id: 'payments', name: 'Card payments', gap: 'Your money waits in somebody else’s account.', tag: 'Paid to you. Directly.', line: 'Sales go straight to your own Stripe account.',
      points: ['Your own keys, checked before you open', 'A full test mode', 'Pay by card, by token or both', 'Refunds shown clearly in every report'] },
    { id: 'tokens', name: 'Your own token', gap: 'Loyalty points gather dust.', tag: 'Put your name on a currency.', line: 'A prepaid balance customers can earn and spend.',
      points: ['Your name, symbol, icon and value', 'Top-up packs with bonus tokens', 'Prices shown in money and tokens', 'Freeze, correct or refund a balance'] },
    { id: 'wallets', name: 'Partner wallets', gap: 'Partners sell first and pay later.', tag: 'Sold only when it is covered.', line: 'Partners sell only what they can cover.',
      points: ['Prepaid balance with a warning limit', 'Plans hide by themselves when the balance runs out', 'Every eSIM and mobile plan debit listed', 'Refill in two clicks'] },
    { id: 'money', name: 'Reports and accounts', gap: 'Sales look wonderful. Profit is a mystery.', tag: 'Know what you kept.', line: 'Know what you earned, not only what you sold.',
      points: ['Sales, cost, profit and net profit', 'By plan, country, partner or supplier', 'Costs fixed at the moment of sale', 'Own expenses and other income', 'CSV downloads'] },
  ] },
  { id: 'care', name: 'How you look after people', line: 'Help that knows the customer before they explain.', modules: [
    { id: 'care', name: 'Chatbot and live help', gap: 'Support asks people to explain it all again.', tag: 'Help that already knows.', line: 'It checks the eSIM and suggests a fix.',
      points: ['Your bot’s name, look and rules', 'Plans, help articles and common fixes', 'A person can take over at any time', 'Answer from a shared inbox or WhatsApp', 'Works on any website with one line of code'] },
    { id: 'customers', name: 'Customers and tickets', gap: 'Five systems, five versions of one person.', tag: 'One person. One page.', line: 'One record with orders, eSIMs, usage and tokens.',
      points: ['Customers manage their plan on their own page', 'Resend, pause or replace an eSIM', 'Identity checks when you need them', 'Tickets with time limits and ratings', 'An alarm if a paid eSIM was not delivered'] },
    { id: 'campaigns', name: 'Email campaigns', gap: 'Everyone gets the same email.', tag: 'Say the right thing to the right few.', line: 'Reach people by what they did last.',
      points: ['Groups such as bought but not installed', 'Designed templates with moving banners', 'Test, schedule, pause and resume', 'Opens, clicks and unsubscribes', 'Only people who agreed to hear from you'] },
  ] },
  { id: 'run', name: 'What runs behind it', line: 'Suppliers, stock, security and watchful helpers.', modules: [
    { id: 'suppliers', name: 'Suppliers and rates', gap: 'Suppliers change a price. You learn from the invoice.', tag: 'See it coming.', line: 'Compare what each supplier charges, country by country.',
      points: ['Import price lists from Excel or CSV', 'Compare on a table or a world map', 'Versions with start dates', 'Travel and mobile suppliers side by side'] },
    { id: 'stock', name: 'SIM and eSIM stock', gap: 'You run out on the day demand arrives.', tag: 'Never sell a SIM you do not have.', line: 'Every SIM, from supplier to customer.',
      points: ['Files checked row by row before loading', 'Low stock and expiry warnings', 'A history for each SIM', 'Usage files collected on a schedule'] },
    { id: 'watch', name: 'Monitoring helpers', gap: 'Customers find the problem first.', tag: 'Be the first to know.', line: 'Nine automatic helpers watch the business.',
      points: ['Stock, payments, wallets, support and campaigns', 'A health grade for each area', 'Email alerts if you want them'] },
    { id: 'security', name: 'Security and access', gap: 'Everybody can see everything.', tag: 'Everyone sees their part. Only theirs.', line: 'Everyone sees only what they should.',
      points: ['Two-step sign-in', 'Roles down to single screens', 'Keys and SIM codes encrypted when stored', 'A record of every change', 'Each account reaches only its own data'] },
    { id: 'brand', name: 'Your brand everywhere', gap: 'Somebody else’s name shows through.', tag: 'Nobody sees us. Only you.', line: 'From the sign-in page to the last email.',
      points: ['Name, logo, colours and browser icon', 'Your own web address', 'Emails in your design', 'Light and dark themes', 'English and Spanish admin'] },
  ] },
];

export const MODULES = GROUPS.flatMap(g => g.modules);
export const moduleById = (id: string) => MODULES.find(m => m.id === id);
