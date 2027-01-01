import { Page } from '@/components/Frame';
import { Clip, Dotted } from '@/components/Bits';
import { Enquiry } from '@/components/Enquiry';
import { AskToSee, OwnScreen } from '@/components/Sections';
import { NextNetworks } from '@/components/NextNetworks';
import { Deck, Share } from '@/components/Deck';
import { MARKETS } from '@/content/markets';
import { GSMA_MVNO, JUNIPER, PROOF } from '@/content/story';
import { file, to } from '@/lib/links';
import { meta } from '@/lib/seo';

export const metadata = meta('/investors');
export default function Investors() {
  return <Page>
    <Deck>
      <NextNetworks />
      <section data-part="inv-sim" className="sl paper"><div className="cols"><div><h2><em>The SIM card</em> <strong><Dotted>is becoming software.</Dotted></strong></h2><p className="lead">When a SIM is a code in an email, a mobile plan can be sold anywhere a brand meets its people.</p></div><Share /></div></section>
      <section data-part="inv-grow" className="sl field"><div><h2><em>Virtual operators</em> <strong><Dotted>keep growing.</Dotted></strong></h2><dl className="figures"><div><dt>333 million</dt><dd>customers of virtual operators in 2026</dd></div><div><dt>438 million</dt><dd>expected in 2030</dd></div><div><dt>58%</dt><dd>of countries still have no virtual operator at all</dd></div></dl><p className="src"><a href={JUNIPER.url}>{JUNIPER.source}</a>. <a href={GSMA_MVNO.url}>{GSMA_MVNO.source}</a>.</p></div></section>
      <section data-part="inv-first" className="sl ink"><div><h2><em>The first ones</em> <strong><Dotted>are already here.</Dotted></strong></h2><ul className="four">{PROOF.map(p => <li key={p.name}><h3>{p.name}</h3><p>{p.what}</p><a href={p.url}>{p.source}</a></li>)}</ul><p className="src">Public news about other companies. They are not telko.lab customers.</p></div></section>
      <section data-part="inv-six" className="sl paper"><div><h2><em>But launching one</em> <strong><Dotted>still means seven systems.</Dotted></strong></h2><ul className="six">{['Suppliers Network', 'Rates Matrix', 'Inventory Intelligence', 'Storefront', 'Customer Connect', 'Invoices & Billing', 'Growth Hub'].map(x => <li key={x}>{x}</li>)}</ul><p className="lead">Every gap between them costs time and margin.</p></div></section>
      <section data-part="inv-one" className="sl ink"><div className="cols"><div><h2><em>telko.lab is</em> <strong><Dotted>all seven in one.</Dotted></strong></h2><p className="lead">Plans, prices, shop, payments, support, marketing and partners in a single system. It is built and working today.</p><p className="acts"><AskToSee /><a className="btn line" href={to('/platform')}>See the platform</a></p><p className="src">The picture is an example with example numbers.</p></div><OwnScreen /></div></section>
      <section data-part="inv-margin" className="sl field"><div><h2><em>Every level</em> <strong><Dotted>earns its margin.</Dotted></strong></h2><ol className="chain"><li><b>$8.00</b><span>Supplier’s price</span></li><li><b>$9.60</b><span>The brand’s cost</span></li><li><b>$15.00</b><span>The customer pays the brand</span></li></ol><p className="lead">Each account sets its own prices and never sees the cost above it. A brand can add partners and resellers below it, and each of them sells for the whole chain.</p><p className="src">Example prices for one monthly plan.</p></div></section>
      <section data-part="inv-doors" className="sl paper"><div><h2><em>One platform,</em> <strong><Dotted>{MARKETS.length} doors.</Dotted></strong></h2><p className="lead">Every door is a brand that already has its audience. That is the expensive part of a mobile company, and it is done.</p><ul className="doors">{MARKETS.map(m => <li key={m.slug}><a href={to(`/${m.slug}`)}><img src={file(`media/${m.slug}-s.webp`)} alt="" loading="lazy" /><span>{m.name}</span></a></li>)}</ul></div></section>
      <section data-part="inv-end" className="sl film-bg"><Clip name="founders" /><div className="shade" /><div><h2><em>Don’t join a network.</em> <strong><Dotted>Be one.</Dotted></strong></h2><p className="lead">Ask us for the company figures, the plan and a live demonstration.</p><a className="btn" href="#start">Talk to us</a></div></section>
    </Deck>
    <Enquiry market="Investor" />
  </Page>;
}
