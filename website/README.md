# telko.lab website

The public site: product overview, 13 market pages, investor page and enquiries. Next.js, no database, separate from the app.

| Command | What it does |
| --- | --- |
| `npm run dev` | Work on it at http://localhost:3100 |
| `npm test`, `npm run typecheck` | Checks |
| `npm run build` | Real site, in `.next/standalone` |
| `npm run preview` | Static copy in `out/`, for showing only. The form sends nothing there |

## What changes by itself

`lib/edition.ts`: every Monday (UTC) a new edition brings another first line (`content/tale.ts`), another accent colour, another order of markets and another idea. A visitor who returns after six hours gets another first line too. The logo opening is another one every time the same browser opens the site.

## Changing the words

- `content/markets.ts`: one entry per market. A new entry needs `<slug>.mp4`, `<slug>.webp` and `<slug>-s.webp` (640 wide) in `public/media`, its search words in `content/seo.ts`; then run `scripts/share-images.mjs`.
- `content/modules.ts`: every module with its gap, its line and what it covers. List only what the app really does.
- `components/Intro.tsx`: the opening. The logo travels into the header while the dark screen shrinks into the phone; it measures both places, so it follows the layout. It plays when the site is loaded or refreshed, never after a link or the back button; any key or tap skips it.
- `content/opening.ts` and `components/scenes.ts`: the five openings, their lines and what is drawn behind them. Each time the site is opened one is picked by chance, never the one seen last (`tl-opening` in the browser's storage). `/?opening=1` to `5` shows a certain one. A new one needs its number in the `[data-act]` rule in `globals.css`.
- `content/launch.ts`, `components/Launch.tsx`, `app/launch.css`, `app/soon`, `proxy.server.ts`: the launch on 1 January 2027, 00:00 India time. Until then the site is closed: `/` shows only the countdown and every other page leads to it (`/desk`, `/go/...` and files stay open). At zero it plays the launch by itself and the site opens, by the server's clock; nothing has to be published at midnight. For seven days each new browser sees the launch once, then the usual openings are back. Before the launch `/?launch=20` rehearses it from 20 seconds before and `/?launch=0` starts with the launch; both lead back to the countdown. To see the site itself before the launch, run it with `npm run dev` and set `LAUNCH` to a past time there. After 8 January all of this can go.
- The logo's two lines and red dot run through the whole site. In the opening the taglines (`content/opening.ts`) fall from the level line, and both lines cross the screen to carry the change. After that every headline is built like the logo: wrap its last words in `<Dotted>` (`components/Bits.tsx`) and the full stop becomes the dot, with the line under the words. In the two stories one dot travels from headline to headline (`components/Sign.tsx`); in every other section it falls into place when the heading comes into view (`components/Arrive.tsx`).
- `content/tale.ts`: the homepage story. The first screen carries one thought and nothing else; each step has one short line and one phone screen (drawn in `StoryPhone`).
- `components/auto.tsx`: lets a scrolled story (useSteps) tell itself with a fixed time per step. Any action of the visitor pauses it; the round button pauses, plays and repeats. Used on the homepage (after the logo opening; there a moving mouse also restarts the time of the step) and on /platform.
- `components/MarketHero.tsx`, `components/worlds/`, `app/heroes.css`: the first screen of each market page. Every market is one moment from its own world with its own layout, and the typed name becomes part of it: a stand that holds up cards (Tifo), a front page, a live video, a poster, a game (Bricks), six time zones (Zones), an arrivals board (Board), curtains, a noticeboard with things to move (Pins), the belt at the till (Belt), a bank card, two homes and a line (Street), an empty page. Do not build two markets on one layout. A new market needs an entry in WORLDS.
- `components/WhyPay.tsx`: the first screen of /why. `media/whypay.mp4` has three scenes of 5.6 seconds; in each, colour comes in as the brand starts to be the one who is paid.
- `components/Footer.tsx`: the end of every page. A moving line of people (one link per market) and a sign as wide as the page: the logo, or the visitor's own brand once typed. Its dot follows the mouse; a click goes back to the top.
- `components/Overview.tsx`: "Take a walkthrough" on the homepage: the product overview (2 min 40 s, voice, captions) on a full screen. Files `public/media/overview.mp4`, `.webp`, `.vtt`; nothing is loaded before the button is used.
- `components/Enquiry.tsx`: "Talk to us", a short chat on a device (iPad on wide screens, phone on phones) that carries the visitor's name. The questions and the market each answer is filed under are at the top of the file. It posts to `/api/enquiry` like any form.
- `components/Whole.tsx`: /platform as a story in five moments (`WHOLE` in `content/platform.ts`, same order as the groups in `content/modules.ts`). One card changes shape, one dot per module fills the signal bars. Links such as `/platform#mvno` open the moment that module belongs to. The full list of modules is folded away below.
- `content/platform.ts`: who does what (suppliers, telko.lab, partners, subscribers), the sale that is followed, the promises about trust. The mobile app is described as a development service.
- `content/story.ts`: facts with sources, people of the timeline, parts of the idea machine.

App screens are left out on purpose. `OwnScreen` in `components/Sections.tsx` is a drawing with example numbers.

## Search engines

- `content/seo.ts`: title and description of every page, the questions on the homepage, and `UPDATED`, the date shown in the sitemap.
- `lib/seo.ts`: canonical address, share picture and structured data. `/sitemap.xml` and `/robots.txt` follow by themselves.
- Set `SITE_URL` when building. Without it every page says "noindex", so a test copy never ends up in Google.
- One address only: send `www` (or the bare domain), `http` and any spare domain to `SITE_URL` with a 301 in nginx.

## Campaign links

Any page takes `?utm_source=&utm_medium=&utm_campaign=&utm_content=&utm_term=`. The first page of a visit is remembered in the open tab and sent only with an enquiry, so the email, `/desk` and the CSV show where it came from. Without such a link the sending site is used (Google, Instagram, ChatGPT and so on).

`content/campaigns.ts` holds short links: `/go/instagram`, `/go/qr?c=trade-fair`. There are no cookies.

## Our social pages

The footer and the search data show the pages saved in the app under Settings > Social accounts (`lib/social.ts`, asked through `API_URL`, kept five minutes). Nothing shows while none are saved.

## Enquiries

The form saves to `DATA_DIR/enquiries.jsonl`, then sends an email if `SMTP_URL` is set. `/desk` lists them and downloads CSV (user `desk`, password `DESK_PASSWORD`; off while empty). See `.env.example`.

## Visitors

`/desk/visitors` (same sign-in as `/desk`) shows what people look at: interests, sections, pages, where they come from, countries, and the latest visits.

- `lib/watch.ts` runs in the browser and counts seconds for the part in the middle of the screen, while somebody is there. It sends one short note to `/api/seen` when the page is left. `did('film')` counts something a visitor does.
- A new section needs `data-part="<id>"` and a name in `content/parts.ts`; a test fails when one is missing. A new page needs a name there too if its interest should show.
- Notes are in `DATA_DIR/visits`, one file a day, deleted after 400 days. No cookie, no address: `lib/visitfile.ts` makes a code from address and browser with a secret that changes daily. Keep it so, `/privacy` promises it.
- `lib/visits.ts` lets only known pages and parts through and makes the report. An enquiry also carries the pages read before it.
- `/?count=off` leaves out the visits of that browser, for the team.

## Putting it online

On the computer that has `aws/live.conf`: `./deploy/live/website.sh example.com`. It checks the domain's DNS, builds, installs the website beside the app on the live server, gets the HTTPS certificate and checks the result. Run it again without a name for every new version. The text at the top of the script lists the DNS records and optional settings (mail account, search engine codes).

## Running it by hand

```
npm ci && npm run build
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
cd .next/standalone && PORT=3100 HOSTNAME=127.0.0.1 DATA_DIR=/var/lib/telkolab-website node server.js
```

Put nginx with HTTPS in front, pass `Host`, and set `X-Real-IP $remote_addr` (the form's limit per person needs it). Keep `DATA_DIR` outside the release folder and back it up. `SITE_URL` must be set when building.

Films are from Pexels (free licence); names are on `/privacy`. Never test the form against a real mailbox.

## Eight brand designs

The section "We white label our partners" on the homepage and "This is {brand}" on every market page (`components/Studio.tsx`) shows the visitor's name on a SIM, a shop and an email in one of eight invented designs. Colours, words and the choice are in `lib/design.ts`, signs and patterns in `components/Looks.tsx`, type and layout in `app/looks.css`. A visit never opens on the design seen last, a new name gets another design, and they change every 4.5 seconds until the visitor presses, types or picks a colour (not with reduced motion). `?design=1` to `8` opens a certain one. Fonts: `public/fonts/LICENSES.txt`.

## API documentation (`/APIs/Documentation`)

- One start page and two separate guides, `/B2B` and `/B2C`. All words, fields, answers and errors are in `content/api.ts`; the code samples are made from it by `lib/snippet.ts`.
- When a call is added or changed in `backend/app/modules/partner_api` or `b2c_api`, change `content/api.ts` too. `tests/api.test.ts` fails when the two lists of calls differ.
- The Postman files are in `public/api/`. They hold no real key and no real address.
- `proxy.server.ts` leads other spellings (`/apis`, `/apis/documentation`) to the right address. Never add a folder `app/apis`: a Mac cannot keep it apart from `app/APIs`.
- The static preview (`npm run preview`) leaves these pages out.

## Developers menu

`MENU` in `content/developers.ts` drives the menu in the header (`Developers` in `components/Frame.tsx`), the map at the end of each page and the redirects. The pages are in `components/Developers.tsx`, their words in `content/developers.ts`.

- API reference and libraries follow `content/api.ts`. After changing it, or `content/samples.ts`, or the app's API, run `node --experimental-strip-types scripts/developers.mjs`: it writes the JavaScript and Python libraries, the samples and the OpenAPI files to `public/api`. `tests/developers.test.ts` fails when they are out of date.
- App integrations: only what the app does today. Blog: a new entry at the top of `POSTS`, with its real day.
- API status asks `API_URL` (set by `website.sh`) with a call that has no key. A working API answers `missing_key`; anything else is "Not open yet". It shows the moment, no history.
