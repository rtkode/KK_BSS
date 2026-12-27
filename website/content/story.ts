// Facts, people and ideas shown on the site. Every fact has a source that was read on 27 December 2026.
export const PROOF = [
  { name: 'Barça Mobile', what: 'A football club sells travel eSIMs that cover over 170 countries.', when: 'April 2025', url: 'https://www.fcbarcelona.com/en/news/4246953/fc-barcelonas-new-virtual-mobile-operator-barca-mobile-is-here', source: 'FC Barcelona' },
  { name: 'Everton Mobile', what: 'Three 5G plans for supporters, from £15 a month, with entry to prize draws.', when: 'October 2026', url: 'https://datacenterdynamics.com/en/news/everton-football-club-launches-mvno-service', source: 'DCD' },
  { name: 'SmartLess Mobile', what: 'Three actors turned their podcast into a phone company.', when: 'June 2025', url: 'https://krdo.com/news/2025/06/18/why-it-suddenly-seems-like-every-celebrity-has-their-own-mobile-network/', source: 'CNN via KRDO' },
  { name: 'Bait', what: 'Walmart’s mobile brand in Mexico counted 19.8 million users.', when: 'Early 2025', url: 'https://krdo.com/news/2025/06/18/why-it-suddenly-seems-like-every-celebrity-has-their-own-mobile-network/', source: 'CNN via KRDO' },
];

export type Mind = { year: string; who: string; quote?: string; note: string; url: string };
export const MINDS: Mind[] = [
  { year: '1844', who: 'Samuel Morse', quote: 'What hath God wrought', note: 'The message that opened his telegraph line between Washington and Baltimore.', url: 'https://www.loc.gov/item/today-in-history/may-24/' },
  { year: '1876', who: 'Alexander Graham Bell', quote: 'Mr. Watson, come here, I want to see you.', note: 'From his notebook, on the day the telephone first carried a sentence.', url: 'https://www.loc.gov/exhibits/treasures/tr22a.html' },
  { year: '1942', who: 'Hedy Lamarr', note: 'A film star patents radio signals that hop between frequencies, with the composer George Antheil.', url: 'https://www.history.com/articles/hedy-lamarr-inventor-frequency-hopping-wifi' },
  { year: '1963', who: 'Dennis Gabor', quote: 'The future cannot be predicted, but futures can be invented.', note: 'The physicist, in his book Inventing the Future.', url: 'https://quoteinvestigator.com/2012/09/27/invent-the-future/' },
  { year: '1973', who: 'Martin Cooper', note: 'He makes the first public call from a handheld phone, on a New York street. He rings his rival.', url: 'https://spectrum.ieee.org/first-portable-telephone-call-made-40-years-ago-today' },
  { year: '1992', who: 'Neil Papworth', quote: 'Merry Christmas', note: 'A 22-year-old engineer sends the first text message.', url: 'https://history.com/this-day-in-history/first-sms-text-message-sent' },
  { year: '1999', who: 'Richard Branson', note: 'Virgin Mobile starts on another company’s network, and shows that a brand is enough.', url: 'https://krdo.com/news/2025/06/18/why-it-suddenly-seems-like-every-celebrity-has-their-own-mobile-network/' },
];

// eSIM as a share of smartphone connections worldwide, percent
export const ESIM = { points: [[2025, 5], [2026, 10], [2027, 20], [2028, 30], [2029, 42], [2030, 55]] as [number, number][], url: 'https://www.gsma.com/solutions-and-impact/technologies/esim/wp-content/uploads/2026/04/GSMA-Intelligence-eSIM-the-time-is-right-to-push-adoption.pdf', source: 'GSMA Intelligence, 2026' };
export const JUNIPER = { url: 'https://mobileeurope.co.uk/mvno-subcribers-will-increase-by-almost-a-third-to-438m-in-2030', source: 'Juniper Research, reported by Mobile Europe, January 2026' };
export const GSMA_MVNO = { url: 'https://www.gsmaintelligence.com/blogs/a-closer-look-at-mvnos-what-2100-mvnos-tell-us-about-the-trends-shifts-and-the-outlook', source: 'GSMA Intelligence, November 2025' };

// The idea machine: any first part goes with any second part.
export const WHO = ['chess players', 'marathon runners', 'wedding planners', 'long-distance families', 'food critics', 'night-shift nurses', 'a street-food market', 'yoga teachers', 'a comic convention', 'truck drivers', 'film students', 'a surf school', 'a cricket league', 'book clubs', 'a film studio', 'motorbike riders', 'exchange students', 'a dance academy', 'football coaches', 'backpackers'];
export const WHAT = ['gives bonus data after a big win', 'has its own coin', 'works in every city on the tour', 'is sold as a gift card with a code', 'has a price only members can see', 'is run by ten local agents', 'opens for 48 hours only', 'comes with every ticket', 'welcomes visitors before they land', 'answers in the group’s own words', 'thanks people on their anniversary', 'pays its best sellers a commission', 'puts a new offer in the shop each Friday', 'keeps the whole team on one bill'];
