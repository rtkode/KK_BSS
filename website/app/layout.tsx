import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import './looks.css';
import './heroes.css';
import './launch.css';
import { SiteProvider } from '@/components/Site';
import { editionOf } from '@/lib/edition';
import { LIVE, SITE, file } from '@/lib/links';
import { meta } from '@/lib/seo';

export const revalidate = 3600;
export const viewport: Viewport = { themeColor: '#06100F', width: 'device-width', initialScale: 1 };
export const metadata: Metadata = {
  ...meta('/'), metadataBase: new URL(SITE), alternates: undefined, // each page names its own address, and a missing page must stay out of search engines
  robots: LIVE ? undefined : { index: false, follow: false },
  icons: { icon: file('favicon.svg'), apple: file('media/logo.png') },
  verification: { google: process.env.GOOGLE_SITE_VERIFICATION, other: process.env.BING_SITE_VERIFICATION ? { 'msvalidate.01': process.env.BING_SITE_VERIFICATION } : {} },
};
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning><body><SiteProvider built={editionOf(Date.now())}>{children}</SiteProvider></body></html>;
}
