import type { Metadata } from 'next';
import { PAGES, pageTitle } from '@/content/seo';
import { LIVE, MAIL, SITE } from './links';

/** Title, description, one true address and a share picture for a page. Search engines are let in only when SITE_URL is set. */
export function meta(path: string): Metadata {
  const { description } = PAGES[path], title = pageTitle(path), image = `/media/share/${path.slice(1) || 'home'}.jpg`;
  return {
    title: { absolute: title }, description,
    ...(LIVE ? { alternates: { canonical: path } } : {}),
    robots: LIVE ? { index: true, follow: true, 'max-image-preview': 'large' } : { index: false, follow: false },
    openGraph: { siteName: 'telko.lab', type: 'website', url: path, title, description, images: [{ url: image, width: 1200, height: 630, alt: title }] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  };
}

const ORG = `${SITE}/#organization`;
export const organization = (pages: string[] = []) => ({
  '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': ORG, name: 'telko.lab', url: `${SITE}/`, email: MAIL, logo: `${SITE}/media/logo.png`, description: PAGES['/'].description, ...(pages.length ? { sameAs: pages } : {}) },
    { '@type': 'WebSite', '@id': `${SITE}/#website`, name: 'telko.lab', url: `${SITE}/`, inLanguage: 'en', publisher: { '@id': ORG } },
  ],
});
export const service = (path: string, audience?: string) => ({
  '@context': 'https://schema.org', '@type': 'Service', name: PAGES[path].title, description: PAGES[path].description, url: SITE + path, serviceType: 'White-label MVNO and eSIM platform',
  provider: { '@type': 'Organization', '@id': ORG, name: 'telko.lab', url: `${SITE}/` }, ...(audience ? { audience: { '@type': 'BusinessAudience', name: audience } } : {}),
});
