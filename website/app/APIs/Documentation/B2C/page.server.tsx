import '../../../api.css';
import { ApiGuide } from '@/components/ApiGuide';
import { B2C } from '@/content/api';
import { meta } from '@/lib/seo';
export const metadata = meta('/APIs/Documentation/B2C');
export default function Docs() { return <ApiGuide g={B2C} />; }
