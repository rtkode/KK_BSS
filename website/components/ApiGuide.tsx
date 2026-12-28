import { Dotted } from './Bits';
import { Chains, Code, Finder, Rail } from './ApiParts';
import { Enquiry } from './Enquiry';
import { Page } from './Frame';
import { GUIDES, callOf, type Call, type Field, type Guide } from '@/content/api';
import { LANGS, snippet } from '@/lib/snippet';
import { file, to } from '@/lib/links';

/** Codes such as plan_id or 201 stand in the code letter inside sentences. */
const Says = ({ children }: { children: string }) => <>{children.split(/(\b[a-z]+(?:_[a-z]+)+(?:\.[a-z_]+)?\b|\bX-[A-Za-z-]+\b|\bRetry-After\b)/).map((t, i) => i % 2 ? <code key={i}>{t}</code> : t)}</>;
const Rows = ({ title, rows }: { title: string; rows: Field[] }) => <div className="rows"><h4>{title}</h4><dl>{rows.map(([n, rule, text]) => <div key={n}><dt><code>{n}</code>{rule && <span className={rule === 'Required' ? 'must' : ''}>{rule}</span>}</dt><dd><Says>{text}</Says></dd></div>)}</dl></div>;

function Definition({ g, c }: { g: Guide; c: Call }) {
  const before = callOf(g, c.before), after = callOf(g, c.after);
  return <article className="call" id={c.id}>
    <div className="call-words">
      <h3>{c.name}</h3>
      <p className="route"><b>{c.method}</b><code>{c.path}</code></p>
      <p className="call-line">{c.line}</p>
      <p className="around">{before && <><a href={`#${before.id}`}>{before.name}</a><i aria-hidden="true" /></>}<b>{c.name}</b>{after && <><i aria-hidden="true" /><a href={`#${after.id}`}>{after.name}</a></>}</p>
      {(c.scope || c.token) && <p className="needs">{c.scope ? <>Needs the permission <code>{c.scope}</code></> : <>Needs the <a href="#verify">customer’s token</a> beside the key</>}</p>}
      {c.sends && <Rows title="You send" rows={c.sends} />}
      {c.gives && <Rows title="Worth knowing in the answer" rows={c.gives} />}
      {c.notes?.map(n => <p key={n} className="api-note"><Says>{n}</Says></p>)}
      {c.errors && <p className="can-fail"><span>Can answer</span>{c.errors.map(e => <a key={e} href={`#error-${e}`}><code>{e}</code></a>)}</p>}
    </div>
    <div className="call-code">
      <Code label={`${c.name}, request`} tabs={LANGS.map(l => [l, snippet(g, c, l)])} />
      {c.answer !== undefined && <Code label="Answer" status={String(c.status)} tabs={[['Answer', JSON.stringify(c.answer, null, 2)]]} />}
    </div>
  </article>;
}

const Switch = ({ on }: { on?: string }) => <nav className="which" aria-label="Which API">{GUIDES.map(g => <a key={g.id} href={to(g.path)} aria-current={g.id === on ? 'page' : undefined}>{g.id}</a>)}</nav>;

export function ApiGuide({ g }: { g: Guide }) {
  const other = GUIDES.find(x => x !== g)!, first = callOf(g, 'ping')!;
  return <Page>
    <section className="api-open paper-top">
      <Switch on={g.id} />
      <h1><em>{g.soft}</em> <strong><Dotted>{g.strong}</Dotted></strong></h1>
      <p className="lead">{g.lead}</p>
      <Chains chains={g.chains} />
    </section>

    <section className="api-start" id="first-call">
      <div><h2><em>Your first answer</em> <strong><Dotted>in four steps.</Dotted></strong></h2>
        <ol>{g.start.map(s => <li key={s}>{s}</li>)}</ol></div>
      <div className="call-code"><Code label="First call" tabs={LANGS.map(l => [l, snippet(g, first, l)])} /><Code label="Answer" status="200" tabs={[['Answer', JSON.stringify(first.answer, null, 2)]]} /></div>
    </section>

    <section className="api-two wide">
      <h2><em>Practise in one world,</em> <strong><Dotted>sell in the other.</Dotted></strong></h2>
      <p className="lead">The address and the calls are the same. Only the key decides where you are.</p>
      <div className="two">{(['Development', 'Production'] as const).map((n, i) => <div key={n} className={i ? 'real' : ''}><h3>{n}</h3><code>{g.auth[i + 1][0]}…</code><dl>{g.environments.map(e => <div key={e[0]}><dt>{e[0]}</dt><dd>{e[i + 1]}</dd></div>)}</dl></div>)}</div>
      <Rows title="Headers" rows={g.auth.filter(a => !a[0].startsWith('kk_'))} />
    </section>

    <div className="api-calls" id="calls">
      <Rail groups={g.groups.map(x => ({ name: x.name, calls: x.calls.map(c => ({ id: c.id, name: c.name })) }))} />
      <div className="api-body">{g.groups.map(x => <section key={x.name} className="api-group"><h2><strong><Dotted>{`${x.name}.`}</Dotted></strong></h2><p className="lead">{x.line}</p>{x.calls.map(c => <Definition key={c.id} g={g} c={c} />)}</section>)}</div>
    </div>

    <section className="api-errors" id="errors">
      <div><h2><em>Something went wrong?</em> <strong><Dotted>Look it up.</Dotted></strong></h2>
        <p className="lead">Every error has the same shape. Build on the code, not on the message.</p>
        <Code label="Error" status={g.id === 'B2B' ? '402' : '409'} tabs={[['Error', JSON.stringify({ error: g.id === 'B2B' ? { code: 'insufficient_balance', message: 'The wallet doesn\'t have enough balance for this plan.' } : { code: 'out_of_stock', message: 'This plan is out of stock.' } }, null, 2)]]} />
        <p className="api-note"><Says>{g.retry}</Says></p></div>
      <Finder problems={g.problems} first={['invalid_key', g.id === 'B2B' ? 'insufficient_balance' : 'signed_out', 'detail', 'rate_limited']} />
    </section>

    <section className="api-tests wide" id="tests">
      <div className="tests-top"><div><h2><em>Run the whole chain</em> <strong><Dotted>before you build.</Dotted></strong></h2><p className="lead">{g.tests.line} Open the file in Postman, set your address and a Development key, and press Run.</p></div>
        <a className="onward" href={file(g.tests.file)} download><span><em>Get the</em> <strong>Postman tests</strong></span><i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v15M5.5 12.8 12 19.3l6.5-6.5" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /></svg></i></a></div>
      <dl className="cases">{g.tests.cases.map(([t, r]) => <div key={t}><dt>{t}</dt><dd><code>{r}</code></dd></div>)}</dl>
    </section>

    <section className="api-ready"><h2><em>Ready to sell</em> <strong><Dotted>for real?</Dotted></strong></h2>
      <div className="ready-cols"><ul className="ticks">{g.ready.map(r => <li key={r}><label><input type="checkbox" /><span><Says>{r}</Says></span></label></li>)}</ul>
        <div className="api-good"><h3>Good to know</h3><ul>{g.limits.map(l => <li key={l}><Says>{l}</Says></li>)}</ul></div></div>
    </section>
    <Enquiry />
    <a className="next" href={to(other.path)}><span>The other API</span><b>{other.id}: {other.soft.toLowerCase()} {other.strong.replace('.', '')} →</b></a>
  </Page>;
}

export function ApiHome() {
  return <Page>
    <section className="api-open home-open paper-top">
      <h1><em>Mobile plans,</em> <strong><Dotted>in your code.</Dotted></strong></h1>
      <p className="lead">Two APIs. Pick the one that matches who takes the payment.</p>
      <div className="two-doors">{GUIDES.map(g => <a key={g.id} href={to(g.path)} className={g.id.toLowerCase()}>
        <b>{g.id}</b><h2><em>{g.soft}</em> <strong>{g.strong}</strong></h2><p>{g.for}</p>
        <ol aria-hidden="true">{g.chains[0].steps.map(([s], i) => <li key={i}><span>{s}</span></li>)}<i /></ol>
        <span className="go">Open the {g.id} guide<i aria-hidden="true" /></span></a>)}</div>
    </section>
    <Enquiry />
  </Page>;
}
