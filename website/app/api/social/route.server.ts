// telko.lab's own pages for the footer of every page.
import { social } from '@/lib/social';

export const dynamic = 'force-dynamic';
export async function GET() {
  return Response.json(await social(), { headers: { 'Cache-Control': 'public, max-age=300' } });
}
