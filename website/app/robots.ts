export const dynamic = 'force-static';
import { SITE } from '@/lib/links';
export default function robots() { return { rules: { userAgent: '*', allow: '/', disallow: ['/desk', '/api/'] }, sitemap: `${SITE}/sitemap.xml` }; }
