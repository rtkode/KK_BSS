// One entry per market. Each one gets its own page (/clubs, /media, ...), a film on the homepage and a place in the market list.
// To add a market: add an entry here and put <slug>.mp4 (1280x720, no sound) <slug>.webp and <slug>-s.webp (640 wide) in public/media, then run scripts/share-images.mjs.
export type Market = {
  slug: string; name: string; people: string; sample: string;
  who: string;                           // the answer to "Who follows you?" on the homepage, one or two words
  soft: string; strong: string;          // the cover line: first part light italic, second part heavy
  pitch: string;                         // one plain sentence
  gives: [string, string][];             // what their people get
  earns: string;                         // what the brand gets
  plans: [string, string][];             // sample plans
  first: string;                         // an idea for the first week
  uses: string[];                        // module ids, see modules.ts
  audience: number;                      // starting point of the calculator
  focus: number; // where the face is in the film, percent from the left (phones crop the sides)
  words: RegExp;                         // names that belong to this market
};

export const MARKETS: Market[] = [
  {
    slug: 'clubs', name: 'Sports clubs', people: 'fans', sample: 'Your Sports Club', who: 'Fans',
    soft: 'They sing your name.', strong: 'Put it on their phone.',
    pitch: 'Turn a fanbase into subscribers with a club mobile plan, and an eSIM that travels with them to away games.',
    gives: [['Club plan', 'A monthly plan in club colours, with a number they keep.'], ['Away-day eSIM', 'Data that works when the team plays abroad, installed by scanning a code.'], ['Match rewards', 'A code after a win that adds bonus data, valid for one night.']],
    earns: 'A margin on every plan you set yourself, all year, including the off season.',
    plans: [['Supporter', '5 GB with calls and texts'], ['Season', '30 GB with calls and texts'], ['Away days', '3 GB in one country, 7 days']],
    first: 'Print QR vouchers for the club shop. The plan starts when the fan installs it, not when the card is printed.',
    uses: ['mvno', 'travel', 'shops', 'offers', 'tokens', 'campaigns'], audience: 250000, focus: 50,
    words: /\b(fc|afc|cf|sc|club|united|city fc|rovers|athletic|cricket|rugby|sports?|football|kings|knights|warriors|titans|lions|tigers)\b/i,
  },
  {
    slug: 'media', name: 'Media houses', people: 'viewers and readers', sample: 'Your Channel', who: 'Viewers',
    soft: 'You have their attention.', strong: 'Own their connection.',
    pitch: 'Channels, papers and radio already reach people every day. A mobile plan gives them a reason to stay with you every month.',
    gives: [['Viewer plan', 'Enough data for the shows they already watch on the move.'], ['Reader bundle', 'Your own subscribers get a private price, with codes only they can use.'], ['Reporter lines', 'Travel eSIMs for crews, from the same account.']],
    earns: 'A second income beside advertising, and a direct relationship with your audience.',
    plans: [['Daily', '5 GB with calls and texts'], ['Prime time', '30 GB with calls and texts'], ['On location', '5 GB in one country, 30 days']],
    first: 'Announce it on air with a single code on the screen, and watch how often it is used.',
    uses: ['mvno', 'shops', 'offers', 'campaigns', 'care'], audience: 400000, focus: 64,
    words: /\b(tv|radio|news|media|times|post|channel|press|broadcast|studio|fm|magazine|daily|herald)\b/i,
  },
  {
    slug: 'creators', name: 'Creators', people: 'followers', sample: 'Your Name', who: 'Followers',
    soft: 'An audience is rented.', strong: 'A network is yours.',
    pitch: 'Podcasters, streamers and artists can sell a real monthly service under their own name, not one more T-shirt.',
    gives: [['Community plan', 'A phone plan that says which show they belong to.'], ['Your own coins', 'Tokens with your name and symbol that pay for plans.'], ['Tour eSIM', 'Data for fans who fly in to see you.']],
    earns: 'Monthly income that does not depend on an algorithm.',
    plans: [['Listener', '5 GB with calls and texts'], ['Superfan', '30 GB with calls and texts'], ['On tour', '3 GB in several countries, 15 days']],
    first: 'Open the shop to your first 100 followers with single-use codes before you tell everyone.',
    uses: ['mvno', 'tokens', 'shops', 'offers', 'care'], audience: 100000, focus: 56,
    words: /\b(podcast|show|creator|vlogs?|stream|official|with [a-z]+)\b/i,
  },
  {
    slug: 'music', name: 'Music and festivals', people: 'festival goers', sample: 'Your Festival', who: 'Festival goers',
    soft: 'The show ends.', strong: 'The signal does not.',
    pitch: 'Sell the ticket and the data together. Visitors arrive connected, and keep hearing from you after the last song.',
    gives: [['Festival eSIM', 'Data for the days of the event, for visitors from abroad.'], ['One-scan setup', 'The eSIM arrives by email with a code to scan.'], ['Next year first', 'Early offers for everyone who was there.']],
    earns: 'More from each ticket, and a list of people who agreed to hear from you.',
    plans: [['Weekend', '3 GB, 7 days'], ['Whole trip', '10 GB, 30 days'], ['Crew', '20 GB, 30 days']],
    first: 'Give early ticket buyers a set price that ends on a date everyone can see counting down.',
    uses: ['travel', 'shops', 'offers', 'campaigns'], audience: 60000, focus: 50,
    words: /\b(festival|records|music|sound|beats|concert|live|dj|band|arena)\b/i,
  },
  {
    slug: 'gaming', name: 'Gaming and esports', people: 'players', sample: 'Your Guild', who: 'Players',
    soft: 'They play for your team.', strong: 'Let them connect through it.',
    pitch: 'Teams, leagues and gaming brands can sell mobile data with their own currency, a language players already speak.',
    gives: [['Player plan', 'Data and calls under the team name.'], ['In-house currency', 'Top-up packs with bonus tokens to spend on plans.'], ['Tournament eSIM', 'Data for players and fans who travel to finals.']],
    earns: 'Prepaid top-ups, repeat purchases and a margin on every plan.',
    plans: [['Casual', '5 GB with calls and texts'], ['Ranked', '30 GB with calls and texts'], ['Finals', '5 GB in one country, 15 days']],
    first: 'Name the token, draw its icon and give the first players a bonus in their first pack.',
    uses: ['tokens', 'mvno', 'travel', 'shops', 'care'], audience: 150000, focus: 58,
    words: /\b(gam(es?|ing)|esports?|guild|clan|play|arcade|pixel)\b/i,
  },
  {
    slug: 'corporates', name: 'Corporates', people: 'employees', sample: 'Your Company', who: 'Employees',
    soft: 'You pay for their phones.', strong: 'Run the network yourself.',
    pitch: 'Large companies can give staff travel data and mobile lines from one place, and see what every line costs.',
    gives: [['Travel data for staff', 'An eSIM before the flight, not a roaming bill after it.'], ['Company plans', 'Lines for teams, with a number that stays with them.'], ['Family price', 'A private offer for employees and their families.']],
    earns: 'Control over cost, one report and fewer surprises. Offer it to clients and it becomes a business.',
    plans: [['Team', '5 GB with calls and texts'], ['Road', '10 GB in several countries, 30 days'], ['Leader', '30 GB with calls and texts']],
    first: 'Start with one department that travels every week and compare the bill after a month.',
    uses: ['travel', 'mvno', 'network', 'money', 'security'], audience: 20000, focus: 66,
    words: /\b(corp|inc|ltd|llc|group|holdings|industries|consult(ing|ants)?|logistics|energy|motors|steel)\b/i,
  },
  {
    slug: 'travel', name: 'Travel and airlines', people: 'travellers', sample: 'Your Airline', who: 'Travellers',
    soft: 'They leave with your ticket.', strong: 'Let them land with your network.',
    pitch: 'Sell the data plan next to the flight, the tour or the cruise. It works the moment they land.',
    gives: [['Data on landing', 'Single country, regional and global plans.'], ['Keep their number', 'The travel eSIM sits beside their own SIM.'], ['Help on the road', 'A chatbot that checks their eSIM and suggests a fix.']],
    earns: 'One more sale per booking, at a margin you choose for each destination.',
    plans: [['City break', '1 GB, 7 days'], ['Two weeks', '5 GB, 30 days'], ['World', '20 GB in many countries, 30 days']],
    first: 'Put a code in the booking email that is only valid until the departure date.',
    uses: ['travel', 'shops', 'offers', 'care', 'campaigns'], audience: 200000, focus: 64,
    words: /\b(air(ways|lines?)?|travel|tours?|trips?|fly|cruise|holidays?|voyages?|rail)\b/i,
  },
  {
    slug: 'hotels', name: 'Hotels and resorts', people: 'guests', sample: 'Your Hotel', who: 'Guests',
    soft: 'The stay is two nights.', strong: 'The memory can be longer.',
    pitch: 'Welcome guests with a data plan in the hotel’s name. It works by the pool, in the taxi and across the country.',
    gives: [['Welcome eSIM', 'A plan in the confirmation email or on a card at the desk.'], ['Local data everywhere', 'Not only on the hotel Wi-Fi.'], ['Return offer', 'A private price when they come back.']],
    earns: 'A new extra to sell at booking, at the desk and after check-out.',
    plans: [['Stay', '3 GB, 7 days'], ['Explore', '10 GB, 15 days'], ['Long stay', '20 GB, 30 days']],
    first: 'Print welcome cards with a QR code. Each hotel in the group can sell as its own reseller.',
    uses: ['travel', 'offers', 'network', 'campaigns'], audience: 50000, focus: 74,
    words: /\b(hotels?|resorts?|inn|suites|lodge|villas?|hostel|spa)\b/i,
  },
  {
    slug: 'campus', name: 'Universities', people: 'students', sample: 'Your Campus', who: 'Students',
    soft: 'They stay four years.', strong: 'Stay with them for longer.',
    pitch: 'Students arrive needing a number. Give them one with the university’s name, and keep the alumni connected.',
    gives: [['Arrival eSIM', 'International students are online before they reach campus.'], ['Student plan', 'A price only students can use.'], ['Exchange term', 'Regional data for a semester abroad.']],
    earns: 'Funds for student life, and an alumni network in the real sense of the word.',
    plans: [['Fresher', '5 GB with calls and texts'], ['Scholar', '30 GB with calls and texts'], ['Exchange', '10 GB in one region, 30 days']],
    first: 'Send the arrival eSIM with the welcome letter.',
    uses: ['mvno', 'travel', 'offers', 'care'], audience: 30000, focus: 58,
    words: /\b(universit(y|é)|college|campus|school|institute|academy|alumni)\b/i,
  },
  {
    slug: 'retail', name: 'Retail and loyalty', people: 'shoppers', sample: 'Your Store', who: 'Shoppers',
    soft: 'They visit every week.', strong: 'Be with them every day.',
    pitch: 'A supermarket, fashion or loyalty brand can sell mobile plans on the shelf and online, and reward shopping with data.',
    gives: [['Shelf vouchers', 'Printed cards with a QR code, sold at the till.'], ['Points that pay', 'Your own token as a way to pay for plans.'], ['Weekend offers', 'Prices that change by day, by themselves.']],
    earns: 'A product with no stock to refrigerate, sold by staff you already have.',
    plans: [['Basket', '5 GB with calls and texts'], ['Family', '30 GB with calls and texts'], ['Holiday', '5 GB in one country, 30 days']],
    first: 'Give each store its own reseller account and see which one sells most.',
    uses: ['offers', 'network', 'tokens', 'shops', 'money'], audience: 500000, focus: 62,
    words: /\b(store|shop|market|mart|fashion|retail|grocer(y|ies)|outlet|boutique|bazaar)\b/i,
  },
  {
    slug: 'fintech', name: 'Banks and fintech', people: 'customers', sample: 'Your Bank', who: 'Cardholders',
    soft: 'You are in their wallet.', strong: 'Be in their hand.',
    pitch: 'Banks and wallets already bill people safely. Mobile service is a natural next line on the same relationship.',
    gives: [['Travel benefit', 'Data abroad for card holders.'], ['Member price', 'Single-use codes for each customer tier.'], ['Clear billing', 'A reminder before every payment and a receipt after it.']],
    earns: 'A daily reason to open your app, and a benefit competitors cannot copy overnight.',
    plans: [['Everyday', '5 GB with calls and texts'], ['Premium', '30 GB with calls and texts'], ['Abroad', '5 GB in one country, 30 days']],
    first: 'Offer travel data to premium card holders first.',
    uses: ['travel', 'mvno', 'offers', 'security', 'money'], audience: 300000, focus: 88,
    words: /\b(bank|pay|wallet|finance|capital|credit|insurance|fintech|money)\b/i,
  },
  {
    slug: 'communities', name: 'Communities', people: 'members', sample: 'Your Community', who: 'Members',
    soft: 'Home is far away.', strong: 'It can still be one call.',
    pitch: 'Associations, faith groups and people living abroad can run a service that speaks their language and serves their routes.',
    gives: [['The countries that matter', 'Plans for the places members call and visit.'], ['Familiar help', 'A chatbot and a team that answer in their language.'], ['Trusted sellers', 'Local agents earn a commission on every SIM installed.']],
    earns: 'Income that stays inside the community.',
    plans: [['Neighbour', '5 GB with calls and texts'], ['Family', '30 GB with calls and texts'], ['Visit home', '10 GB in one country, 30 days']],
    first: 'Start with ten trusted agents and printed vouchers.',
    uses: ['network', 'offers', 'care', 'travel', 'mvno'], audience: 40000, focus: 68,
    words: /\b(community|association|society|foundation|church|temple|trust|union|diaspora|family)\b/i,
  },
  {
    slug: 'founders', name: 'Founders', people: 'customers', sample: 'Your Brand', who: 'Nobody yet',
    soft: 'Don’t join a network.', strong: 'Be one.',
    pitch: 'Start a mobile company without building one. You bring the idea and the name. The system is ready.',
    gives: [['A product on day one', 'Plans, shop, payments and support already work together.'], ['A brand of your own', 'Your name, colours and web address.'], ['Room to grow', 'Partners and resellers under you when you are ready.']],
    earns: 'You buy at one price and sell at yours. The difference is your business.',
    plans: [['Start', '5 GB with calls and texts'], ['Plus', '30 GB with calls and texts'], ['Roam', '5 GB in one country, 30 days']],
    first: 'Open a private preview of your shop and send it to twenty people you trust.',
    uses: ['mvno', 'travel', 'shops', 'payments', 'care', 'money'], audience: 25000, focus: 70,
    words: /\b(mobile|telecom|connect|labs?|startup|ventures?|sim)\b/i,
  },
];

export const market = (slug: string) => MARKETS.find(m => m.slug === slug);
/** The market a typed name probably belongs to, or undefined. */
export const guessMarket = (name: string) => MARKETS.find(m => m.words.test(name));
