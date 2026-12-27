// Eight small drawings in the language of the logo: thin lines and one red dot. The dot (class d) and the parts with class m move while the feature is in front.
import type { ReactNode } from 'react';
const G: Record<string, ReactNode> = {
  'Mobile plans': <><path d="M13 5h15l9 9v26a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z" /><path d="M16 23h16v13H16zM16 29.500h16M24 23v13" /><circle className="d pulse" cx="17" cy="13" r="3.2" /></>,
  'Travel eSIM': <><circle cx="24" cy="24" r="17" /><ellipse cx="24" cy="24" rx="7.5" ry="17" /><path d="M7 24h34" /><g className="m orbit"><circle className="d" cx="24" cy="7" r="3.2" /></g></>,
  'Your own shop': <><path d="M7 19 11 7h26l4 12M10 23v18h28V23" /><path d="M7 19a5.7 5.7 0 0 0 11.3 0 5.7 5.7 0 0 0 11.4 0A5.7 5.7 0 0 0 41 19z" /><path d="M20 41V30h8v11" /><circle className="d pulse" cx="33" cy="32" r="3.2" /></>,
  'Billing and payments': <><rect x="5" y="11" width="38" height="27" rx="4" /><path d="M5 19h38M11 31h9" /><circle className="d slide" cx="35" cy="31" r="3.2" /></>,
  'Usage and connectivity': <><path d="M9 35a18 18 0 1 1 30 0" /><path className="m needle" d="M24 27V14" /><circle className="d" cx="24" cy="27" r="3.2" /></>,
  'Customer support': <><path d="M9 8h30a4 4 0 0 1 4 4v17a4 4 0 0 1-4 4H24l-9 8v-8H9a4 4 0 0 1-4-4V12a4 4 0 0 1 4-4z" /><circle className="d type" cx="15" cy="20.5" r="3.2" /><path d="M24 20.500h.1M33 20.500h.1" strokeWidth="5" /></>,
  'Customer engagement': <><circle className="d pulse" cx="24" cy="24" r="3.2" /><circle className="m wave" cx="24" cy="24" r="10" /><circle className="m wave late" cx="24" cy="24" r="18" /></>,
  'White-label mobile app': <><rect x="12" y="4" width="24" height="40" rx="5" /><path d="M21 9h6" /><rect x="17" y="15" width="6" height="6" rx="1.5" /><rect x="25" y="25" width="6" height="6" rx="1.5" /><rect x="17" y="25" width="6" height="6" rx="1.5" /><circle className="d pulse" cx="28" cy="18" r="3.2" /></>,
};
export const Glyph = ({ of }: { of: string }) => <svg className="glyph" viewBox="0 0 48 48" aria-hidden="true">{G[of]}</svg>;
