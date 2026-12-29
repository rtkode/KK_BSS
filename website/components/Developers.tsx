// The pages under Developers. Their words are in content/developers.ts and content/samples.ts, the calls in content/api.ts.
import type { ReactNode } from 'react';
import { Dotted } from './Bits';
import { Code } from './ApiParts';
import { Calls, Mix } from './DevParts';
import { Enquiry } from './Enquiry';
import { Page } from './Frame';
import { GUIDES, callOf } from '@/content/api';
import { INTEGRATIONS, MENU, PARTS, POSTS, RULES } from '@/content/developers';
import { SAMPLES } from '@/content/samples';
import type { Check, State } from '@/lib/status';

const guide = (api: 'B2B' | 'B2C') => GUIDES.find(g => g.id === api)!;

/** The same two groups as in the menu, at the end of each page, with a dot where you are. */
export function DevMap({ here }: { here: string }) {
  return <section data-part="more" className="dev-map" aria-label="More for developers">{MENU.map(g => <div key={g.id}><h2><em>{g.name}</em></h2><p>{g.line}</p>
    <ul>{g.items.map(x => <li key={x.path}><a href={x.path} aria-current={x.path === here ? 'page' : undefined}><b>{x.name}</b><span>{x.line}</span></a></li>)}</ul></div>)}</section>;
}
const Frame = ({ here, soft, strong, lead, children }: { here: string; soft: string; strong: string; lead: string; children: ReactNode }) => <Page>
  <section data-part="top" className="api-open dev-open paper-top"><h1><em>{soft}</em> <strong><Dotted>{strong}</Dotted></strong></h1><p className="lead">{lead}</p></section>
  {children}<DevMap here={here} /><Enquiry />
</Page>;
const Get = ({ href, soft, strong }: { href: string; soft: string; strong: string }) => <a className="onward" href={href} download><span><em>{soft}</em> <strong>{strong}</strong></span><i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v15M5.5 12.8 12 19.3l6.5-6.5" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /></svg></i></a>;

export function Reference() {
  const rows = GUIDES.flatMap(g => g.groups.flatMap(x => x.calls.map(c => ({ api: g.id, href: `${g.path}#${c.id}`, group: x.name, name: c.name, method: c.method, path: c.path, line: c.line }))));
  return <Frame here="/APIs/Reference" soft="Every call," strong="on one page." lead="Say what you want to do. Each call opens with its fields, code, answers and errors.">
    <section data-part="main" className="wide"><Calls rows={rows} /></section>
    <section data-part="rules" className="dev-rules"><h2><em>Learn these once.</em> <strong><Dotted>They always hold.</Dotted></strong></h2><dl>{RULES.map(([n, t]) => <div key={n}><dt>{n}</dt><dd>{t}</dd></div>)}</dl>
      <p>Looking for an error? Find it in the {GUIDES.map((g, i) => <span key={g.id}>{i > 0 && ' or '}<a href={`${g.path}#errors`}>{g.id} errors</a></span>)}.</p></section>
  </Frame>;
}

const FILES = [['JavaScript', 'telkolab.mjs', 'Node 18 or later'], ['Python', 'telkolab.py', 'Python 3.9 or later']] as const;
const FIRST = { JavaScript: `import { B2C } from './telkolab.mjs';

const telko = new B2C({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});
console.log(await telko.ping());`, Python: `import os
from telkolab import B2C

telko = B2C(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)
print(telko.ping())` };
export function Libraries() {
  return <Frame here="/APIs/Libraries" soft="Your language," strong="in one file." lead="Nothing to install and short enough to read. Put the file in your project and make the first call.">
    <section data-part="main" className="wide libs">{FILES.map(([name, f, needs]) => <article key={name}>
      <h2>{name}</h2><p>{needs}, on your server. B2B and B2C in the same file.</p>
      <Code label={`First call in ${name}`} tabs={[[f, FIRST[name]]]} />
      <Get href={`/api/samples/${f}`} soft="Get" strong={f} /></article>)}</section>
    <section data-part="rules" className="dev-rules"><h2><em>It does the dull parts.</em> <strong><Dotted>You write the good ones.</Dotted></strong></h2><dl>
      <div><dt>Tries again</dt><dd>After a lost connection, a 429 or a 5xx it waits and sends the same call again. With your reference, an order is still charged once.</dd></div>
      <div><dt>Says what went wrong</dt><dd>Every refusal is one kind of error, with the code to build on and the id that helps us find the call.</dd></div>
      <div><dt>Keeps the key in</dt><dd>It talks only over https to the address you gave, and never follows a redirect with your key.</dd></div></dl></section>
    <section data-part="main" className="wide other"><div><h2><em>Another</em> <strong><Dotted>language?</Dotted></strong></h2><p className="lead">The OpenAPI files describe every call with its types. Most tools can make a library from them, for PHP, Java, C#, Go and more.</p></div>
      <ul>{GUIDES.map(g => <li key={g.id}><a href={`/api/telkolab-${g.id.toLowerCase()}.openapi.json`} download><b>{g.id} OpenAPI file</b><span>Version 3.1, JSON</span></a></li>)}{GUIDES.map(g => <li key={g.id}><a href={`/${g.tests.file}`} download><b>{g.id} Postman tests</b><span>{g.tests.line.split('.')[0]}</span></a></li>)}</ul></section>
  </Frame>;
}

export const Apps = () => <Frame here="/APIs/Apps" soft="Take it ready," strong="or build it." lead="A mobile brand needs five things. For each one, take ours in your name or make your own on the API. You can mix.">
  <section data-part="main" className="wide"><Mix parts={PARTS} /></section></Frame>;

export const Integrations = () => <Frame here="/APIs/Integrations" soft="Works with" strong="what you use." lead="These connections are part of telko.lab today. You switch them on in your admin, without code.">
  <section data-part="main" className="wide links">{INTEGRATIONS.map((x, i) => <details key={x.id} id={x.id} name="link" open={!i}><summary><h2><em>{x.soft}</em> <strong>{x.strong}</strong></h2><i aria-hidden="true" /></summary>
    <div><div><p className="lead">{x.line}</p><p className="needs">You need {x.needs}.</p></div><ol>{x.steps.map(s => <li key={s}>{s}</li>)}</ol></div></details>)}
    <p className="links-more">Something of your own? Your CRM, app or till connects through the <a href="/APIs/Documentation">B2B or B2C API</a>.</p></section></Frame>;

export const Samples = () => <Frame here="/APIs/Samples" soft="Copy the job," strong="not one line." lead="Whole jobs that run as they are, with a Development key and our library beside them.">
  <nav className="wide jobs" aria-label="Samples">{SAMPLES.map(s => <a key={s.id} href={`#${s.id}`}>{s.name}<span>{s.api}</span></a>)}</nav>
  <section data-part="main" className="wide">{SAMPLES.map(s => <article className="call" key={s.id} id={s.id}>
    <div><h2>{s.name}</h2><p className="call-line">{s.line}</p><p className="around">{s.calls.map((c, i) => { const g = guide(s.api); return <span key={c}>{i > 0 && <i aria-hidden="true" />}<a href={`${g.path}#${c}`}>{callOf(g, c)!.name}</a></span>; })}</p>
      <p className="needs">{s.api} API. Needs <a href="/api/samples/telkolab.mjs" download>telkolab.mjs</a> or <a href="/api/samples/telkolab.py" download>telkolab.py</a> in the same folder.</p></div>
    <div className="call-code"><Code label={s.name} tabs={[['JavaScript', s.js.trim()], ['Python', s.py.trim()]]} /></div></article>)}</section></Frame>;

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const Blog = () => <Frame here="/APIs/Blog" soft="What changed," strong="and why." lead="Short notes from the people who build the APIs.">
  <section data-part="main" className="wide posts">{POSTS.map(p => <article key={p.id} id={p.id}><time dateTime={p.day}>{day(p.day)}</time><div><h2>{p.title}</h2><p className="lead">{p.intro}</p>{p.body.map(t => <p key={t}>{t}</p>)}{p.more && <a className="go" href={p.more[1]}>{p.more[0]}<i aria-hidden="true" /></a>}</div></article>)}</section></Frame>;

const SAYS: Record<State, string> = { up: 'Working', closed: 'Not open yet', down: 'Not answering', unknown: 'Not checked here' };
export function Status({ at, checks }: { at: number; checks: Check[] }) {
  const all: Check[] = [{ name: 'Website', state: 'up' }, ...checks], bad = all.some(c => c.state === 'down'), open = checks.every(c => c.state === 'up'), blind = checks.some(c => c.state === 'unknown');
  const [soft, strong, lead] = bad ? ['Something is', 'not answering.', 'We asked and got no answer. Your calls can be sent again safely with the same reference.'] : open ? ['Everything', 'is working.', 'We just asked each API, and each one answered.'] : blind ? ['We could not', 'check just now.', 'The website works. We have no answer about the APIs at this moment, so we do not guess.']
    : checks.some(c => c.state === 'up') ? ['One is open,', 'one comes next.', 'Build on the API that works now, and prepare the other one with its guide.'] : ['The guides are open,', 'the APIs come next.', 'Build with the documentation now. Talk to us for the day your account can connect.'];
  return <Frame here="/APIs/Status" soft={soft} strong={strong} lead={lead}>
    <section data-part="main" className="wide health"><ul>{all.map(c => <li key={c.name} className={c.state}><h2>{c.name}</h2><p><i aria-hidden="true" />{SAYS[c.state]}</p><span>{c.ms !== undefined && c.state === 'up' ? `${c.ms} ms` : ''}</span></li>)}</ul>
      <p className="fine">Asked at <time dateTime={new Date(at).toISOString()}>{new Date(at).toISOString().slice(11, 16)} UTC</time>, at most a minute ago. Development and Production run on the same APIs. This page shows this moment, not a history.</p></section></Frame>;
}
