import { Dotted } from '@/components/Bits';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MarketHero } from '@/components/MarketHero';
import { Studio } from '@/components/Studio';
import { Page } from '@/components/Frame';
import { Calculator, Ideas } from '@/components/Sections';
import { Enquiry } from '@/components/Enquiry';
import { MARKETS, market } from '@/content/markets';
import { moduleById } from '@/content/modules';
import { Facts } from '@/components/Seo';
import { to } from '@/lib/links';
import { meta, service } from '@/lib/seo';

export const dynamicParams = false;
export const generateStaticParams = () => MARKETS.map(m => ({ market: m.slug }));
type P = { params: Promise<{ market: string }> };
export async function generateMetadata({ params }: P): Promise<Metadata> {
  const m = market((await params).market); if (!m) return {};
  return meta(`/${m.slug}`);
}
export default async function MarketPage({ params }: P) {
  const m = market((await params).market); if (!m) notFound();
  const i = MARKETS.indexOf(m), next = MARKETS[(i + 1) % MARKETS.length];
  return <Page>
    <Facts data={service(`/${m.slug}`, m.name)} />
    <MarketHero slug={m.slug} />
    <section data-part="gives" className="gives wide">
      <h2><em>What your {m.people}</em> <strong><Dotted>get from you.</Dotted></strong></h2>
      <ul>{m.gives.map(g => <li key={g[0]}><h3>{g[0]}</h3><p>{g[1]}</p></li>)}</ul>
      <div className="earns"><h3>What you get</h3><p>{m.earns}</p></div>
    </section>
    <Studio plans={m.plans} sample={m.sample} start={i} />
    <Calculator people={m.people} audience={m.audience} />
    <section data-part="first" className="first"><p>An idea for your first week</p><h2><em><Dotted>{m.first}</Dotted></em></h2></section>
    <section data-part="uses" className="uses wide"><h2><em>And the hard parts</em> <strong><Dotted>are ours.</Dotted></strong></h2><ul>{m.uses.map(moduleById).map(x => x && <li key={x.id}><a href={to(`/platform#${x.id}`)}><b>{x.tag}</b><span>{x.name}</span></a></li>)}</ul></section>
    <Ideas />
    <Enquiry market={m.slug === 'founders' ? 'Something else' : m.name} />
    <a className="next" href={to(`/${next.slug}`)}><span>Next market</span><b>{next.name} →</b></a>
  </Page>;
}
