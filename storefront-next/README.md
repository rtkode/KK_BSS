# Next.js storefront

Customer shops can run on one of two front ends, picked per shop under
**Storefronts > (shop) > Front end**:

| | Current framework | Next.js |
| --- | --- | --- |
| How pages are made | The shop's template (a built React site) is sent to the browser, which fills in the plans | This server renders every page, plans and prices included, before it leaves |
| Search engines, link previews | See an empty page until scripts run | See countries, plans, prices, a sitemap and product tags |
| Design | Any template in the library, the drag-and-drop builder | One design, in the shop's name, logo and colours (headline from the template's `hero_title` / `hero_text` if set) |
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
- Pages: `/` home, `/destinations`, `/esim/<country>` (e.g. `/esim/japan`), `/order` (after paying),
  `/sitemap.xml`, `/robots.txt`. Links are full page loads, so every page is server-rendered.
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
The customer form comes from `storefront-templates/_kit/customer.tsx` (copied to `lib/kit/` before
each build).

## Running it on the EC2 server (no Docker)

The live server (Amazon Linux 2023, about 1 GB of memory plus 2 GB swap) runs the API as the
systemd service `kkbss-api`. The Next.js server adds one more service using about 80-120 MB.
Build on the Mac (building on a 1 GB server is slow) and copy the result, like the admin app:

```bash
# On the Mac, in the repository
cd storefront-next && npm ci && npm run build
cp -r .next/static .next/standalone/.next/static
rsync -az --delete .next/standalone/ ec2-user@<server>:~/kkbss/store-next/
```

Once on the server:

```bash
sudo dnf install -y nodejs22          # Node.js 22 (node -v)
SECRET=$(openssl rand -hex 32)
sudo tee /etc/systemd/system/kkbss-store-next.service >/dev/null <<EOF
[Unit]
Description=KK BSS Next.js storefront
After=network.target kkbss-api.service

[Service]
User=ec2-user
WorkingDirectory=/home/ec2-user/kkbss/store-next
Environment=NODE_ENV=production PORT=3000 HOSTNAME=127.0.0.1
Environment=KK_API_URL=http://127.0.0.1:8000 NEXTJS_STORE_SECRET=$SECRET
Environment=NODE_OPTIONS=--max-old-space-size=192
ExecStart=/usr/bin/node-22 server.js
Restart=always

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
