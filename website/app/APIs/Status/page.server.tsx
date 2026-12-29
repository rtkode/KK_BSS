import '../../api.css';
import { Status } from '@/components/Developers';
import { meta } from '@/lib/seo';
import { status } from '@/lib/status';
export const metadata = meta('/APIs/Status');
export const dynamic = 'force-dynamic'; // asked when the page is opened
export default async function Page() { return <Status {...await status()} />; }
