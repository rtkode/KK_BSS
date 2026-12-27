import { Page } from '@/components/Frame';
import { MAIL } from '@/lib/links';
import { meta } from '@/lib/seo';

export const metadata = meta('/privacy');
const FILMS = ['Diva Plavalaguna', 'Kampus Production', 'Necip Duman', 'Los Muertos Crew', 'Chó Và Mèo', 'Milan Kiro', 'Yan Krukau', 'Kindel Media', 'Peggy Anke', 'RDNE Stock project', 'Gustavo Fring', 'Katrin Bolovtsova', 'abdo alshreef', 'SHVETS production', 'Ketut Subiyanto'];
export default function Privacy() {
  return <Page><article className="text">
    <h1><strong>Privacy</strong></h1>
    <p>When you send the chat under "Talk to us", we keep what you answered: your name, email, audience size, note, the market you chose and the brand name you tried. We also keep how you found us: the link or website that brought you, and the first page you opened. We use it to answer you and for nothing else. We do not sell it.</p>
    <h2>Where it is kept</h2>
    <p>Your answers are kept on our own server and sent to our mailbox, where only the people who answer you read them. The companies that run the server and the mailbox for us handle them on our behalf. Like most servers, ours also keeps short technical logs, such as the internet address of a visit, to keep the site safe.</p>
    <p>We keep your answers while we are in contact with you, and delete them when you ask us to.</p>
    <h2>Your choice</h2>
    <p>You decide whether to write to us, and nothing on this site needs your details. To see, correct or delete what we have, write to <a href={`mailto:${MAIL}`}>{MAIL}</a>.</p>
    <h2>No tracking</h2>
    <p>This site sets no advertising or tracking cookies. The brand name and colour you try, and the time of your last visit, stay in your own browser. We use the last visit to show you a different cover when you return. How you found us stays in the open tab, and reaches us only if you send your answers.</p>
    <p className="fine">Last changed on 27 December 2026.</p>
    <h2 id="credits"><strong>Credits</strong></h2>
    <p>Films from Pexels by {FILMS.join(', ')}, and others. The history quotes link to their sources. The people quoted have no connection with telko.lab.</p>
  </article></Page>;
}
