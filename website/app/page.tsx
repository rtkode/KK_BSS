import { Intro } from '@/components/Intro';
import { Tale } from '@/components/Tale';
import { Page } from '@/components/Frame';
import { Markets } from '@/components/Markets';
import { Studio } from '@/components/Studio';
import { OnePlatform, Trust } from '@/components/Platform';
import { Enquiry } from '@/components/Enquiry';
import { Facts, Questions } from '@/components/Seo';
import { meta, organization } from '@/lib/seo';

export const metadata = meta('/');

export default function Home() {
  return <><Intro /><Page>
    <Facts data={organization()} />
    <Tale />
    <OnePlatform />
    <Markets />
    <Studio home />
    <Trust />
    <Questions />
    <Enquiry />
  </Page></>;
}
