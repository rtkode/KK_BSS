import { Page } from '@/components/Frame';
import { Whole } from '@/components/Whole';
import { Enquiry } from '@/components/Enquiry';
import { GROUPS } from '@/content/modules';
import { Facts } from '@/components/Seo';
import { meta, service } from '@/lib/seo';
import { MobileApp } from '@/components/Platform';
import { ControlRoom } from '@/components/Sections';

export const metadata = meta('/platform');
export default function Platform() {
  return <Page>
    <Facts data={service('/platform')} />
    <Whole />
    <MobileApp />
    <ControlRoom />
    <details data-part="modules" className="full"><summary>For the ones who read everything</summary>
      <div>{GROUPS.map(g => <dl key={g.id}><dt>{g.name}</dt>{g.modules.map(m => <dd key={m.id}><b>{m.name}</b>{m.line}</dd>)}</dl>)}</div>
    </details>
    <Enquiry />
  </Page>;
}
