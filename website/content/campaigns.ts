// Short links for posts, print and mail: /go/instagram opens the page below, already marked with where it was shared.
// Add ?c=... to tell two places apart: /go/qr?c=trade-fair. Never reuse a code that is already printed for something else.
export type Short = { to: string; source: string; medium: string; campaign: string };
export const SHORT: Record<string, Short> = {
  instagram: { to: '/', source: 'instagram', medium: 'social', campaign: 'launch' },
  facebook: { to: '/', source: 'facebook', medium: 'social', campaign: 'launch' },
  linkedin: { to: '/', source: 'linkedin', medium: 'social', campaign: 'launch' },
  youtube: { to: '/', source: 'youtube', medium: 'social', campaign: 'launch' },
  whatsapp: { to: '/', source: 'whatsapp', medium: 'message', campaign: 'launch' },
  email: { to: '/', source: 'email', medium: 'email', campaign: 'launch' },
  signature: { to: '/', source: 'email', medium: 'signature', campaign: 'always' },
  qr: { to: '/', source: 'print', medium: 'qr', campaign: 'launch' },
  deck: { to: '/platform', source: 'presentation', medium: 'document', campaign: 'sales' },
  investors: { to: '/investors', source: 'presentation', medium: 'document', campaign: 'investors' },
  clubs: { to: '/clubs', source: 'outreach', medium: 'email', campaign: 'clubs' },
  media: { to: '/media', source: 'outreach', medium: 'email', campaign: 'media' },
  corporates: { to: '/corporates', source: 'outreach', medium: 'email', campaign: 'corporates' },
};
export function shortLink(code: string, extra = '') {
  const s = Object.hasOwn(SHORT, code.toLowerCase()) ? SHORT[code.toLowerCase()] : undefined;
  if (!s) return '/';
  const q = new URLSearchParams({ utm_source: s.source, utm_medium: s.medium, utm_campaign: s.campaign }), c = extra.replace(/[^\w-]/g, '').slice(0, 60);
  if (c) q.set('utm_content', c);
  return `${s.to}?${q}`;
}
