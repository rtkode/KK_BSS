/** telko.lab's own pages, as saved in the app (Settings > Social accounts). Asked again every five minutes; none while the app is away. */
export type Page = { name: string; url: string };
const NAMES: [string, string][] = [['linkedin', 'LinkedIn'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['youtube', 'YouTube']];

export function pagesOf(saved: unknown): Page[] {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  return NAMES.flatMap(([key, name]) => {
    const url = s[key];
    return typeof url === 'string' && URL.canParse(url) && new URL(url).protocol === 'https:' && new URL(url).hostname === `www.${key}.com` ? [{ name, url }] : [];
  });
}
export async function social(): Promise<Page[]> {
  const root = process.env.API_URL?.replace(/\/+$/, '');
  if (!root) return [];
  try {
    const r = await fetch(`${root}/api/v1/branding/public/social`, { next: { revalidate: 300 }, signal: AbortSignal.timeout(4000) });
    return r.ok ? pagesOf(await r.json()) : [];
  } catch { return []; }
}
