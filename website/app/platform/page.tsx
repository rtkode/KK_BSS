import type { Metadata } from 'next';
import { Page } from '@/components/Frame';
import { Clip } from '@/components/Bits';
import { Enquiry } from '@/components/Enquiry';
import { GROUPS, MODULES } from '@/content/modules';
import { Behind } from '@/components/Sections';

export const metadata: Metadata = { title: 'Everything telko.lab does', description: 'Every module of the telko.lab platform: mobile plans, travel eSIMs, shops, payments, support, marketing, partners, reports and security.' };
export default function Platform() {
  return <Page>
    <section className="hero inner short"><Clip name="crossing" eager /><div className="shade" /><div className="hero-in"><div className="hero-words"><h1><em>One name in front.</em> <strong>{MODULES.length} modules behind.</strong></h1><p className="lead">Everything a mobile company needs to sell, bill, support and grow, already working together.</p></div></div></section>
    <nav className="jump" aria-label="Parts of the platform">{GROUPS.map(g => <a key={g.id} href={`#g-${g.id}`}>{g.name}</a>)}</nav>
    {GROUPS.map((g, i) => <section key={g.id} id={`g-${g.id}`} className={`group ${i % 2 ? 'dark' : ''}`}>
      <div className="wide"><h2><em>{g.name}.</em></h2><p className="lead">{g.line}</p></div>
      <div className="mods">{g.modules.map(m => <article key={m.id} id={m.id}>
        <em>{m.gap}</em><h3>{m.tag}</h3>
        <details><summary><b>{m.name}</b><span>{m.line}</span></summary><ul>{m.points.map(p => <li key={p}>{p}</li>)}</ul></details>
      </article>)}</div>
    </section>)}
    <Behind />
    <Enquiry />
  </Page>;
}
