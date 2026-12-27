import { shortLink } from '@/content/campaigns';
export const dynamic = 'force-dynamic';
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  // 302, not 301: a printed code must be able to lead somewhere else next year
  return new Response(null, { status: 302, headers: { Location: shortLink((await params).code, new URL(req.url).searchParams.get('c') || ''), 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}
