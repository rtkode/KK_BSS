export const dynamic = 'force-static';
import { LIVE, SITE } from '@/lib/links';
// Without SITE_URL this is a test copy, and nothing of it belongs in a search engine.
export default function robots() { return LIVE ? { rules: { userAgent: '*', allow: '/', disallow: ['/desk', '/api/'] }, sitemap: `${SITE}/sitemap.xml` } : { rules: { userAgent: '*', disallow: '/' } }; }
