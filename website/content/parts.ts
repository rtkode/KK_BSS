// The parts of the pages that are counted, and their names in the report at /desk/visitors.
// A part is marked in the page with data-part="<id>". An id that is not in this list is not counted.
import { STEPS } from './tale.ts';
import { WHOLE } from './platform.ts';
import { ITEMS } from './developers.ts';
import { MARKETS } from './markets.ts';

export const PARTS: Record<string, string> = {
  top: 'First screen', launch: 'Launch countdown',
  'tale-open': 'Opening line', ...Object.fromEntries(STEPS.map(s => [`tale-${s.id}`, `Story: ${s.soft} ${s.strong}`])),
  'whole-open': 'Opening line', ...Object.fromEntries(WHOLE.map(s => [`whole-${s.id}`, `Story: ${s.soft} ${s.strong}`])), 'whole-last': 'Story: the last moment',
  how: 'One platform, who does what', markets: 'Who follows you (markets)', studio: 'Their brand on a SIM, shop and email', trust: 'Our promises', questions: 'Questions and answers',
  gives: 'What their people get', calculator: 'Earnings calculator', first: 'Idea for the first week', uses: 'The hard parts are ours', ideas: 'Idea machine',
  app: 'Your own mobile app', room: 'Your network on one screen', modules: 'Full list of modules',
  proof: 'Brands that did it already', corner: 'Film about the corner of the phone', minds: 'Great minds',
  'inv-sim': 'Slide: SIM becomes software', 'inv-grow': 'Slide: operators keep growing', 'inv-first': 'Slide: the first ones', 'inv-six': 'Slide: seven systems', 'inv-one': 'Slide: all seven in one', 'inv-margin': 'Slide: every level earns', 'inv-doors': 'Slide: one platform, many doors', 'inv-end': 'Slide: be one',
  main: 'Main content', rules: 'Rules to learn once', calls: 'The calls', errors: 'Errors', tests: 'Tests to download', ready: 'Ready to sell for real', more: 'More for developers',
  start: 'Talk to us (chat)', end: 'Foot of the page',
};

/** Things people do. The words finish the sentence "This visitor ...". */
export const DEEDS = { brand: 'typed a brand name', film: 'opened the walkthrough film', download: 'downloaded a file', chat: 'started the chat', mail: 'pressed the email address' } as const;
export type Deed = keyof typeof DEEDS;

const NAMES: Record<string, string> = { '/': 'Homepage', '/platform': 'Platform', '/why': 'Why now', '/investors': 'Investors', '/privacy': 'Privacy', '/terms': 'Terms', '/APIs/Documentation/B2B': 'B2B API guide', '/APIs/Documentation/B2C': 'B2C API guide', ...Object.fromEntries(ITEMS.map(x => [x.path, x.name])), ...Object.fromEntries(MARKETS.map(m => [`/${m.slug}`, m.name])) };
export const pageName = (path: string) => NAMES[path] || path;

/** What a page says about the interest of its reader. The homepage says nothing yet. */
export const interestOf = (path: string) =>
  MARKETS.some(m => `/${m.slug}` === path) ? NAMES[path] : path.startsWith('/APIs/') ? 'Developers and APIs' : ({ '/platform': 'The platform', '/investors': 'Investing', '/why': 'Why now' } as Record<string, string>)[path] || '';
