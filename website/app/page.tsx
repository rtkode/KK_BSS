import { Intro } from '@/components/Intro';
import { Hero, Studio } from '@/components/Hero';
import { Film } from '@/components/Bits';
import { Page } from '@/components/Frame';
import { Behind, Calculator, Ideas, Inside, Markets, Minds, Proof } from '@/components/Sections';
import { MobileApp, OnePlatform, Trust } from '@/components/Platform';
import { Enquiry } from '@/components/Enquiry';
import { Facts, Questions } from '@/components/Seo';
import { meta, organization } from '@/lib/seo';

export const metadata = meta('/');

export default function Home() {
  return <><Intro /><Page>
    <Facts data={organization()} />
    <Hero />
    <OnePlatform />
    <Studio />
    <MobileApp />
    <Inside />
    <Markets />
    <Trust />
    <Calculator />
    <section className="look">
      <div><h2><em>You see it every day.</em> <strong>You never look at it.</strong></h2><p className="lead">The network name in the corner of your phone. You pay it every month. In a B2B brand partnership, that name can be yours. We made a short film about that corner.</p></div>
      <Film />
    </section>
    <Proof />
    <Behind />
    <Minds />
    <Ideas />
    <Questions />
    <section className="plain wide">
      <h2><strong>From interest</strong> <em>to open for business.</em></h2>
      <ol>
        <li><h3>Raise your hand</h3><p>Tell us who trusts your name. We talk through the plans, the countries and the supplier that fits.</p></li>
        <li><h3>Put your name on it</h3><p>Your logo, your colours, your web address and your prices. You see the margin before you sell.</p></li>
        <li><h3>Open</h3><p>People buy, scan a code and connect. Billing, usage and support are already running behind you.</p></li>
      </ol>
    </section>
    <Enquiry />
  </Page></>;
}
