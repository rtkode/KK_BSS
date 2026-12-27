export const PREVIEW = process.env.NEXT_PUBLIC_PREVIEW === '1';
/** Page address: /clubs, or ./clubs.html in the static preview copy. */
export const to = (path: string) => {
  if (!PREVIEW) return path;
  const [p, hash] = path.split('#');
  const home = p === '/' || !p;
  return `./${home ? 'index' : p.slice(1)}.html${hash || home ? `#${hash || 'in'}` : ''}`; // #in: opened from a link, see Intro.tsx
};
export const file = (path: string) => (PREVIEW ? './' : '/') + path;
/** SITE_URL is fixed when the site is built (see next.config.mjs). Without it, search engines are kept out. */
export const LIVE = !!process.env.SITE_URL && !PREVIEW;
export const SITE = (process.env.SITE_URL || 'https://telkolab.com').replace(/\/+$/, '');
export const MAIL = 'sales@telkolab.com';
