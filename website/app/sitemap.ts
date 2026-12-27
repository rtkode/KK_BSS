export const dynamic = 'force-static';
import { MARKETS } from '@/content/markets';
import { SITE } from '@/lib/links';
export default function sitemap() { return ['', '/platform', '/investors', ...MARKETS.map(m => `/${m.slug}`)].map(p => ({ url: SITE + p, changeFrequency: 'weekly' as const })); }
