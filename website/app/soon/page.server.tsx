import { Intro } from '@/components/Intro';
import { meta } from '@/lib/seo';

// All there is to see before the launch. proxy.server.ts shows it at / and sends every other page here; nothing of the site is in it.
export const metadata = meta('/');
export default function Soon() { return <Intro soon />; }
