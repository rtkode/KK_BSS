# Next.js storefront

Customer shops can run on one of two front ends, picked per shop under
**Storefronts > (shop) > Front end**:

| | Current framework | Next.js |
| --- | --- | --- |
| How pages are made | The shop's template (a built React site) is sent to the browser, which fills in the plans | This server renders every page, plans and prices included, before it leaves |
| Search engines, link previews | See an empty page until scripts run | See countries, plans, prices, a sitemap and product tags |
| Design | Any template in the library, the drag-and-drop builder | The template's own design when it has a Next.js version (Emosim today), with all its settings; any other template gets one simple design in the shop's name, logo and colours (headline from `hero_title` / `hero_text`) |
| Runs on | The API alone | The API plus this Node.js server |

The shop's addresses, catalogues, prices, customer form, checkout and orders are the same either way:
the API still finds the shop and checks it may be shown, then passes the request here. One Next.js
server serves every Next.js shop.

## How it fits together

```
visitor ──> nginx ──> API (/s/<shop>/..., /_storefront/... for shop domains)
                        │  shop's front end is "nextjs"?
                        └──> Next.js server (this folder) ──> Store API (with X-KK-Secret)
```

- The API sends `X-KK-Shop`, `X-KK-Base` (where links start: `/s/<shop>/` or `/`),
  `X-KK-Canonical` (the shop's main address), `X-KK-Preview` and `X-KK-Secret`. This server refuses
  any request without the right secret, so only the API can use it.
- Scripts and styles load from `/store-api/v1/next/_next/...` (the Next.js `assetPrefix`). Every
  shop address already passes `/store-api/` to the API, which passes these on here: **no nginx
  change is needed**.
- The design follows the shop's template (`template.key` in the Store API's shop info):
  - **Emosim** (`themes/emosim/`): the template's own React pages, with real addresses instead of
    its `#/` routes: `/`, `/destinations` (`?q=`), `/destinations/<country>` (e.g.
    `/destinations/japan`; `/destinations/jp` redirects there), `/checkout/<country>/<plan>/<step>`,
    `/order?order=&key=`, `/account`. The server hands each page the shop, the destinations and the
    country's plans first, so the HTML already holds them; checkout, order and account fill in
    in the browser. Its stylesheet, fonts, pictures and flags come from the shipped template
    (`backend/app/storefront_builtin/emosim.zip`, copied to `public/theme/emosim/` by
    `scripts/sync.py`) and are served at `/store-api/v1/next/theme/emosim/...`.
  - **Any other template** (`components/`): `/` home, `/destinations`, `/esim/<country>`,
    `/order` (after paying).
  - Both: `/sitemap.xml`, `/robots.txt`. Links are full page loads, so every page is server-rendered.
- To give another template a Next.js version: copy its `src/` into `themes/<key>/`, swap its `#/`
  links for `store.ts`'s `href()` / `go()`, add its built files to `scripts/sync.py` and its key to
  `THEMES` in `pages/[[...path]].tsx` (see how Emosim does it).
- If this server is not set up or not answering, a Next.js shop shows its template when it has
  one, otherwise a "starting up" page (HTTP 503). The shop page in the admin says which.

## Settings

API (`backend/.env`):

```
NEXTJS_STORE_URL=http://127.0.0.1:3000
NEXTJS_STORE_SECRET=<long random text>
```

This server (environment):

```
KK_API_URL=http://127.0.0.1:8000      # the API, as this server reaches it
NEXTJS_STORE_SECRET=<the same text>
```

## Developing

```bash
cd storefront-next
npm install
npm run dev          # http://localhost:3000/?shop=<short name>, against an API on :8000
```

Without `NEXTJS_STORE_SECRET`, `npm run dev` opens a shop with `?shop=<short name>`. Set
`NEXTJS_STORE_URL=http://127.0.0.1:3000` in the API to see it at `/s/<short name>/` instead.
`npm run dev` and `npm run build` first run `scripts/sync.py` (needs Python 3): it copies the shop
kit (`storefront-templates/_kit/*.tsx`) to `lib/kit/` and the Emosim files to `public/theme/emosim/`.
After changing the Emosim template, rebuild its zip (as for the static shops), then rebuild this.

## Running it on the live server

Nothing to install by hand: every publish (`deploy/live/publish.sh`, "Publish" in the admin app)
builds this folder on the Mac and installs it on the development site, and "Make live"
(`promote.sh`) copies that same build to live. The first run also installs Node.js 22, makes the
service and the secret, and writes `NEXTJS_STORE_URL` / `NEXTJS_STORE_SECRET` to the API's `.env`.
See `deploy/live/store-next.sh`.

| | Service | Address | Folder |
| --- | --- | --- | --- |
| Live | `kkbss-store-next` | `127.0.0.1:3000` | `/opt/kkbss/store-next` |
| Development | `kkbss-dev-store-next` | `127.0.0.1:3001` | `/opt/kkbss-dev/store-next` |

Security: it listens on the server itself only; its user can't write files, read home folders or
reach other machines; the secret sits in `/etc/<service>.env`, readable by root only. No nginx
change is needed. Logs: `sudo journalctl -u kkbss-store-next -n 80`.

## Seeing that a shop runs on Next.js

Open the shop, then the browser's "View page source": a Next.js page has
`<script id="__NEXT_DATA__"` and scripts from `/store-api/v1/next/_next/static/`, and the countries
and plans are already in the HTML. Or: `curl -s https://<shop address>/ | grep -c __NEXT_DATA__`
(1 = Next.js, 0 = template). There is no `X-Powered-By: Next.js` header on purpose (it tells
attackers what to try).

With Docker instead: `docker compose --profile nextjs up -d` (see `docker-compose.yml`).
