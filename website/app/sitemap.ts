export const dynamic = 'force-static';
import { PAGES, UPDATED } from '@/content/seo';
import { SITE } from '@/lib/links';
export default function sitemap() { return Object.keys(PAGES).filter(p => p !== '/privacy').map(p => ({ url: SITE + p, lastModified: UPDATED })); }
