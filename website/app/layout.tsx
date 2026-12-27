import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { SiteProvider } from '@/components/Site';
import { editionOf } from '@/lib/edition';
import { SITE, file } from '@/lib/links';

export const revalidate = 3600;
export const viewport: Viewport = { themeColor: '#06100F', width: 'device-width', initialScale: 1 };
export const metadata: Metadata = {
  metadataBase: new URL(SITE), title: { default: 'telko.lab: your own mobile brand', template: '%s | telko.lab' },
  description: 'telko.lab gives any brand its own mobile service: phone plans, travel eSIMs, a shop, payments and support under your name.',
  icons: { icon: file('favicon.svg') },
  openGraph: { siteName: 'telko.lab', type: 'website', images: ['/media/share.jpg'] }, twitter: { card: 'summary_large_image' },
};
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><SiteProvider built={editionOf(Date.now())}>{children}</SiteProvider></body></html>;
}
