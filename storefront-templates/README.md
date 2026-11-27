# Storefront templates

A storefront template is a customer shop design, built outside KK BSS and uploaded as a zip
(Partners > Storefronts > Templates > Upload template, platform admins only). Every partner,
sub-partner or reseller picks one template for its shop and fills in its settings. The same
template serves every shop that uses it; KK BSS puts each shop's own data into the page.

Three templates ship with the platform and install on start-up:

| Folder | Look |
| --- | --- |
| `emosim/` | Bright travel shop, converted from the emosim design |
| `lumen/` | Quiet and elegant: big type, white space, one accent colour |
| `signal/` | Bold mobile-operator style: promo bar, plan finder, deal cards, coverage by continent |

`lumen` and `signal` share `_kit/` (reading the shop, the Store API calls, demo data and hash
routes); it is bundled into each build, so a template zip never depends on it.

## What goes in the zip

```
storefront.json     the manifest (below), required
index.html          the page every address opens (the manifest's "entry")
preview.png         optional picture shown in the template gallery
build/...           scripts, styles, fonts, images (any folder names)
```

- Up to 60 MB. A single top folder (`emosim/storefront.json`) is fine.
- Only web files: html, js, css, json, images (png, jpg, webp, gif, svg, ico, avif), fonts
  (woff, woff2, ttf, otf), txt, map, webmanifest. Links and `..` paths are refused.
- Use **relative paths** (Vite: `base: "./"`) and **hash routing** (`#/destinations/japan`):
  the same files are served at `/s/<shop>/`, at `<shop>.<STORE_DOMAIN>` and at the shop's own
  domain.
- Re-upload with a **higher `version`** to update. Shops stay on their version until someone
  moves them up on the shop page; a version no shop uses can be deleted.

## storefront.json

```json
{
  "key": "emosim",              // lower case, unique in the library, never changes
  "name": "Emosim",
  "version": "1.0.0",           // semver; each upload must be higher
  "description": "Bright travel eSIM shop",
  "entry": "index.html",
  "preview": "preview.png",
  "sells": ["esim"],            // "esim", "psim"
  "settings": [
    {"key": "hero_title", "label": "Headline", "type": "textarea", "group": "Home",
     "default": "Stay connected", "max_length": 120, "help": "A new line breaks the headline."},
    {"key": "color_main", "label": "Main colour", "type": "color", "group": "Colours", "default": "#0047FF"},
    {"key": "show_faq", "label": "Show questions", "type": "boolean", "default": true},
    {"key": "layout", "label": "Layout", "type": "select", "options": ["wide", "narrow"]},
    {"key": "faqs", "label": "Questions", "type": "list", "max_items": 12,
     "fields": [{"key": "q", "label": "Question"}, {"key": "a", "label": "Answer", "type": "textarea"}]}
  ]
}
```

Setting types: `text`, `textarea`, `color` (#RRGGBB), `email`, `url` (https://), `phone`,
`boolean`, `select` (with `options`), `list` (rows of `text` / `textarea` / `url` fields, up to
`max_items`). `group` puts fields under a tab on the shop page. At most 80 settings.

## What the page gets

KK BSS adds this to the entry page's `<head>`:

```html
<script id="kk-store" type="application/json">
  {"api": "https://…/store-api/v1/stores/<shop>", "preview": null | "<token>", "store": {…}}
</script>
```

`store` holds `slug`, `name`, `logo_url` (the shop's own logo if one was uploaded on its set-up
page, else the account's branding logo; it changes with every upload), `favicon_url`, `primary_color`, `accent_color`,
`support_email`, `currency`, `language`, `template`, `open`, `checkout` and `settings` (every
setting from the manifest, the shop's value or the default). Without the script (opening the
template on its own) a template should run as a demo; see `emosim/src/store.ts`.

## Store API

Public, no cookies, CORS open. Add `?preview=<token>` to every call while the shop is closed.

| Call | Returns |
| --- | --- |
| `GET {api}` | the shop (same as `store` above) |
| `GET {api}/destinations` | countries with plans: code, name, continent, popular, plans, from_price |
| `GET {api}/destinations/{ISO2}` | a country's plans: its own first, then regional, then global, cheapest first |
| `GET {api}/catalogues` | the catalogues on sale with their plans |
| `GET {api}/plans/{id}` | one plan |
| `POST {api}/quote` `{plan_id, code}` | the price with a promo code, or the best automatic offer |
| `GET {api}/logo`, `{api}/favicon` | the account's images |

Plans carry the account's selling prices only, never costs. Checkout (`checkout: true`) comes in
the next phase.

## Building a template

```bash
cd storefront-templates/emosim      # or lumen, signal
npm install
npm run dev            # demo data; add ?store=<shop> to use a real shop through the dev proxy
npm run package        # builds, writes ../emosim-<version>.zip and the copy KK BSS installs
```

`npm run package` also refreshes `backend/app/storefront_builtin/<key>.zip`, which the API
installs (or upgrades) on start-up unless `INSTALL_BUILTIN_TEMPLATES=false`.

## Security

On the platform's own address (`/s/<shop>/`) the page runs in a CSP sandbox with an opaque
origin, so template code can never use an admin's session. On the sub-domain or the shop's own
domain it is served normally; those hosts never carry admin cookies.
