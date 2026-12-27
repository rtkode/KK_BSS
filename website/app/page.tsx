import { Hero, Studio } from '@/components/Hero';
import { Film } from '@/components/Bits';
import { Page } from '@/components/Frame';
import { Behind, Calculator, Ideas, Inside, Markets, Minds, Proof } from '@/components/Sections';
import { Enquiry } from '@/components/Enquiry';
import { Facts, Questions } from '@/components/Seo';
import { meta, organization } from '@/lib/seo';

export const metadata = meta('/');

export default function Home() {
  return <Page>
    <Facts data={organization()} />
    <Hero />
    <section className="plain wide">
      <h2><strong>Your brand on every plan.</strong> <em>We do the rest.</em></h2>
      <ol>
        <li><h3>Choose your plans</h3><p>Monthly phone plans, travel data, or both. You set the price and see your margin.</p></li>
        <li><h3>Put your name on them</h3><p>Your logo, your colours, your web address. Customers see you, not us.</p></li>
        <li><h3>Open your shop</h3><p>People buy, scan a code and connect. Payments, renewals and help are built in.</p></li>
      </ol>
    </section>
    <Studio />
    <Markets />
    <Proof />
    <Calculator />
    <section className="look">
      <div><h2><em>You see it every day.</em> <strong>You never look at it.</strong></h2><p className="lead">The network name in the corner of your phone. You pay it every month. In a B2B brand partnership, that name can be yours. We made a short film about that corner.</p></div>
      <Film />
    </section>
    <Inside />
    <Behind />
    <Minds />
    <Ideas />
    <Questions />
    <Enquiry />
  </Page>;
}
