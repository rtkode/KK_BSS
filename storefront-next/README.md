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

## Running it on the EC2 server (no Docker)

The live server (Amazon Linux 2023, about 1 GB of memory plus 2 GB swap) runs the API as the
systemd service `kkbss-api`. The Next.js server adds one more service using about 80-120 MB.
Build on the Mac (building on a 1 GB server is slow) and copy the result, like the admin app:

```bash
# On the Mac, in the repository
cd storefront-next && npm ci && npm run build
cp -r .next/static .next/standalone/.next/static
cp -r public .next/standalone/public
rsync -az --delete .next/standalone/ ec2-user@<server>:~/kkbss/store-next/
```

Once on the server:

```bash
sudo dnf install -y nodejs22          # Node.js 22 (node -v)
SECRET=$(openssl rand -hex 32)
# The secret sits in a file only root can read, not in the unit (anyone on the server can read those).
sudo install -m 600 /dev/null /etc/kkbss-store-next.env
echo "NEXTJS_STORE_SECRET=$SECRET" | sudo tee /etc/kkbss-store-next.env >/dev/null
sudo tee /etc/systemd/system/kkbss-store-next.service >/dev/null <<EOF
[Unit]
Description=KK BSS Next.js storefront
After=network.target kkbss-api.service

[Service]
User=ec2-user
WorkingDirectory=/home/ec2-user/kkbss/store-next
Environment=NODE_ENV=production PORT=3000 HOSTNAME=127.0.0.1
Environment=KK_API_URL=http://127.0.0.1:8000
EnvironmentFile=/etc/kkbss-store-next.env
Environment=NODE_OPTIONS=--max-old-space-size=192
ExecStart=/usr/bin/node-22 server.js
Restart=always
# If this server is ever broken into, it can't write files, gain rights or see the API's settings.
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=read-only
InaccessiblePaths=-/home/ec2-user/kkbss/backend -/home/ec2-user/kkbss-dev -/home/ec2-user/.ssh
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
EOF
printf 'NEXTJS_STORE_URL=http://127.0.0.1:3000\nNEXTJS_STORE_SECRET=%s\n' "$SECRET" >> ~/kkbss/backend/.env
sudo systemctl daemon-reload && sudo systemctl enable --now kkbss-store-next
sudo systemctl restart kkbss-api
curl -s http://127.0.0.1:3000/api/health      # {"ok":true}
```

(`node-22` is the binary name of the `nodejs22` package; use `which node-22 node` to check.)
Port 3000 stays on 127.0.0.1: nothing outside the server reaches it. Updates: build and rsync
again, then `sudo systemctl restart kkbss-store-next`.

With Docker instead: `docker compose --profile nextjs up -d` (see `docker-compose.yml`).
