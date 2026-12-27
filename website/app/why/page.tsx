import { Clip, Film, Dotted } from '@/components/Bits';
import { Page } from '@/components/Frame';
import { Calculator, Ideas, Minds, Proof } from '@/components/Sections';
import { Enquiry } from '@/components/Enquiry';
import { Facts } from '@/components/Seo';
import { meta, service } from '@/lib/seo';

export const metadata = meta('/why');

export default function Why() {
  return <Page>
    <Facts data={service('/why')} />
    <section className="hero inner short"><Clip name="city" eager /><div className="shade" /><div className="hero-in"><div className="hero-words"><h1><em>Why brands</em> <strong><Dotted>become networks.</Dotted></strong></h1><p className="lead">Who did it first, what it can be worth, and what nobody has tried yet.</p></div></div></section>
    <Proof />
    <Calculator />
    <section className="look">
      <div><h2><em>You see it every day.</em> <strong><Dotted>You never look at it.</Dotted></strong></h2><p className="lead">The network name in the corner of your phone. You pay it every month. In a B2B brand partnership, that name can be yours. We made a short film about that corner.</p></div>
      <Film />
    </section>
    <Minds />
    <Ideas />
    <Enquiry />
  </Page>;
}
