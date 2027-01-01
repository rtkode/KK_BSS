import { Intro } from '@/components/Intro';
import { Tale } from '@/components/Tale';
import { Page } from '@/components/Frame';
import { Markets } from '@/components/Markets';
import { Studio } from '@/components/Studio';
import { OnePlatform, Trust } from '@/components/Platform';
import { Enquiry } from '@/components/Enquiry';
import { Facts, Questions } from '@/components/Seo';
import { meta, organization } from '@/lib/seo';
import { social } from '@/lib/social';

export const metadata = meta('/');

export default async function Home() {
  const pages = (await social()).map(p => p.url);
  return <><Intro /><Page>
    <Facts data={organization(pages)} />
    <Tale />
    <OnePlatform />
    <Markets />
    <Studio home />
    <Trust />
    <Questions />
    <Enquiry />
  </Page></>;
}
