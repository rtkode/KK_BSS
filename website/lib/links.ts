export const PREVIEW = process.env.NEXT_PUBLIC_PREVIEW === '1';
/** Page address: /clubs, or ./clubs.html in the static preview copy. */
export const to = (path: string) => {
  if (!PREVIEW) return path;
  const [p, hash] = path.split('#');
  return `./${p === '/' || !p ? 'index' : p.slice(1)}.html${hash ? `#${hash}` : ''}`;
};
export const file = (path: string) => (PREVIEW ? './' : '/') + path;
export const SITE = process.env.SITE_URL || 'https://telkolab.com';
export const MAIL = 'sales@telkolab.com';
