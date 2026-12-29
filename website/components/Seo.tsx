import { Dotted } from './Bits';
import { QUESTIONS } from '@/content/seo';
import { to } from '@/lib/links';

/** Facts about the page in the form search engines read. "<" is escaped so no text can close the script. */
export const Facts = ({ data }: { data: object }) => <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }} />;

export const Questions = () => <section data-part="questions" id="questions" className="ask wide">
  <h2><em>Good questions.</em> <strong><Dotted>Plain answers.</Dotted></strong></h2>
  <div>{QUESTIONS.map(([q, a], i) => <details key={q} open={i === 0}><summary><h3>{q}</h3></summary><p>{a}</p></details>)}
    <p className="more">See <a href={to('/platform')}>everything the platform does</a>, or how it works for <a href={to('/clubs')}>sports clubs</a>, <a href={to('/travel')}>airlines and travel</a> and <a href={to('/founders')}>founders</a>.</p></div>
</section>;
