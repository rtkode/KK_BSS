import { Page } from '@/components/Frame';
import { MAIL, to } from '@/lib/links';
import { meta } from '@/lib/seo';

export const metadata = meta('/terms');
export default function Terms() {
  return <Page><article className="text">
    <h1><strong>Terms</strong></h1>
    <p>These terms are for using this website. If you become a partner, a separate written agreement covers the platform, its price and its service.</p>
    <h2>What you see here</h2>
    <p>The website explains what telko.lab does. It is not an offer or a contract. Plans, prices, brand names, designs and sums are examples. What you can earn depends on your audience, your prices and your suppliers, and we promise no result.</p>
    <p>Which networks, countries and services you can offer depends on your mobile network supplier and on the rules of each country. A partner may need its own licence or registration.</p>
    <h2>The name you try</h2>
    <p>You can type a brand name to see it on a phone, a SIM card or a shop. It is a picture for you alone and gives nobody a right to that name. Please try only a name you may use.</p>
    <h2>Our content</h2>
    <p>The telko.lab name, logo, words and designs belong to us or to those who let us use them. You may share links to this site. Please ask before you copy its content. Names of other companies belong to their owners. They have no connection with telko.lab unless we say so.</p>
    <h2>Fair use</h2>
    <p>Please do not try to break into the site, overload it or send false enquiries. We work to keep the site correct and available, but it can contain mistakes or be offline at times. Links to other websites are there to help you, and we do not control what they show.</p>
    <h2>Your rights stay yours</h2>
    <p>Nothing here takes away a right that the law gives you. How we handle your details is on the <a href={to('/privacy')}>privacy page</a>. For a question about these terms, write to <a href={`mailto:${MAIL}`}>{MAIL}</a>.</p>
    <p className="fine">Last changed on 27 December 2026.</p>
  </article></Page>;
}
