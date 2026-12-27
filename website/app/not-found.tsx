import { Dotted } from '@/components/Bits';
import { Page } from '@/components/Frame';
import { to } from '@/lib/links';
export default function NotFound() { return <Page><article className="text"><h1><em>No signal</em> <strong><Dotted>on this page.</Dotted></strong></h1><p>The address may have changed.</p><a className="btn" href={to('/')}>Back to the start</a></article></Page>; }
