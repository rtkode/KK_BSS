# Storefront templates

A storefront template is a customer shop design, built outside KK BSS and uploaded as a zip
(Partners > Storefronts > Templates > Upload template, platform admins only). Every partner,
sub-partner or reseller picks one template for its shop and fills in its settings. The same
template serves every shop that uses it; KK BSS puts each shop's own data into the page.

Four templates ship with the platform and install on start-up:

| Folder | Look |
| --- | --- |
| `emosim/` | Bright travel shop, converted from the emosim design |
| `lumen/` | Quiet and elegant: big type, white space, one accent colour |
| `signal/` | Bold mobile-operator style: promo bar, plan finder, deal cards, coverage by continent |
| `studio/` | Built in the **drag-and-drop builder**: 30 blocks, own pages, theme, three starters |

`lumen`, `signal` and `studio` share `_kit/` (reading the shop, the Store API calls, demo data and hash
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
`support_email`, `currency`, `language`, `template`, `open`, `checkout` (true when the shop can take payment), `payment` (`{provider, mode}` or null; mode `test` means no real money), `customer_form` (what the checkout must ask, see below) and `settings` (every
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
| `GET {api}/offers?plan_id=` | the shop's offers running now (at most 3, ending soonest first): name, badge, colour, description, terms, offer and value, code (null when automatic), `ends_at`, conditions; with `plan_id`, `plan` says whether it covers that plan and the price with it |
| `POST {api}/quote` `{plan_id, code?, offer_id?, no_offer?}` | the price with a promo code, the offer picked (`offer_id`), none (`no_offer`), or by default the best automatic offer |
| `GET {api}/visitor` | `{country, allowed, message}`: whether this visitor may buy here, by where they are |
| `POST {api}/checkout` `{plan_id, email, code?, offer_id?, no_offer?, country?, return_url, customer?, kyc?, accept_terms?, marketing?}` | `{order_id, key, number, checkout_url}`: send the customer to `checkout_url` |
| `GET {api}/orders/{id}?key=` | the order: number, status (`pending`, `paid`, `failed`, `expired`, `refunded`), `fulfilment` (`waiting`, `kyc_pending`, `awaiting_stock`, `delivered`, `cancelled`), plan, totals, email, mode |
| `GET {api}/logo`, `{api}/favicon` | the account's images |

Plans carry the account's selling prices only, never costs.

### Checkout and the order page

1. Call `checkout` with the plan, the customer's email and `return_url` (the shop's own address;
   only its `preview` query value is kept). Then `window.location.assign(checkout_url)`.
2. After paying (or cancelling) the customer comes back to `return_url?order=<id>&key=<key>`
   (`&cancelled=1` when cancelled). Read these on load, replace them in the address bar and show
   an order page, polling `orders/{id}` every 2 seconds while the status is `pending`.
3. Keep the order key secret: it is the only way to read the order. `_kit/shop.ts` does all of
   this (`startCheckout`, `useOrder`, the `order` route).
4. Once paid, `fulfilment` says how far the eSIM has got; `_kit/customer.tsx` has `deliveryText`
   for the words. Keep polling while it is `waiting`.

### Offers at checkout

Send the customer's choice from the quote with the checkout (`code`, `offer_id` or `no_offer`):
an offer that has ended or no longer applies is refused (422 with a sentence) rather than
charged at another price. `_kit/offers.tsx` has the whole thing: `useCheckoutOffers` (the
offers on the plan, the one applied, apply / remove / switch / type a code) and
`CheckoutOffers` (the panel), plus `OffersStrip` for the plan pages; style it with
`_kit/offers.css` and the `--kk-off-*` variables.

Both take a `look`: `ticket` (the default), `elegant` (serif headline, quiet outline buttons),
`detailed` (live countdown, time-left bar, every condition shown), `compact` (one radio row per
offer) or `minimal` (plain text lines). The built-in templates read it from the shop settings
`offers_look` and `offers_animate` through `offersLook()`; `animate: false` turns the motion off,
and it is always off for visitors who ask their device for reduced motion. In the demo,
`?offers=elegant` previews a look.

A setting can carry `option_help` (a short line per select option, shown on the option cards in
the admin) and `preview`, a hash route of the template that shows the setting at work. The
admin frames that page beside the setting through a preview link (`?preview=…&embed=1`, the only
way a shop page may be framed) and posts the unsaved values to it as
`{type: "kk-preview-settings", settings}` (and `{type: "kk-preview-replay"}` to play the motion
again). The built-in templates use `#/offers-look`, which renders `OffersLookPreview` from
`_kit/offers.tsx`: sample offers on a sample plan, in the shop's own colours.

### Customer details

Each account decides in KK BSS (Customers > Settings) what a buyer must give, separately for
data-only plans (`service: "data"`) and plans with minutes and SMS (`"full"`). `store.customer_form`:

```json
{ "fields": { "data": [{"key": "first_name", "label": "First name", "type": "text", "required": true}], "full": [...] },
  "kyc": { "data": false, "full": true, "documents": [{"key": "passport", "label": "Passport"}] },
  "allowed_countries": ["GB", "IE"] | null,
  "terms": { "required": true, "url": "https://..." }, "marketing": true }
```

Field types are `text`, `tel`, `date`, `select` (with `options`) and `country` (ISO 3166 alpha-2).
Send the answers with `checkout`: `customer` (`{key: value}`), `kyc`
(`{document_type, document_number, document_country?, document_expiry?}` when `kyc[service]`),
`accept_terms` and `marketing`. The server checks everything again and answers 422 with a
sentence to show when something is missing, or when the buyer's location isn't allowed.
`_kit/customer.tsx` (React only, no other imports) renders the form (`CustomerFields`), checks it
(`missing`) and builds the body (`checkoutBody`); `useVisitor` calls `visitor` so the page can say
up front that the shop doesn't sell where the visitor is.

### Customer accounts

When `store.accounts` is true (the account has the Customers module), customers can sign in with
their email and a 6-digit code sent by email; a new email makes an account. There is no password.
Send the session token as `Authorization: Bearer <token>` (no cookies: the shop may run in a
sandboxed frame). Codes last 10 minutes, allow 5 wrong tries, and at most 5 are sent per email in
15 minutes; a session lasts 30 days.

A sandboxed page (`/s/<shop>/`) has no storage, so a refresh would sign the customer out. The kit
(`_kit/account.tsx`) posts the session as a form to `/s/<shop>/signed-in`, which keeps it in an
HttpOnly cookie sent only to that shop's pages and answers 204 (the page stays). The next page load
carries `<meta name="kk-signed-in" content="<token>" data-email="...">` while the session is valid.

| Call | Returns |
| --- | --- |
| `POST {api}/account/code` `{email}` | `{sent: true}` (always, so it never says whether an email has an account) |
| `POST {api}/account/verify` `{email, code, first_name?, last_name?}` | `{token, created, customer, services, orders, help}`; 400 with a sentence when the code is wrong |
| `GET {api}/account` | `{customer, services, orders, help}` |
| `PUT {api}/account` `{first_name?, last_name?, phone?, marketing_opt_in?}` | the same, after saving |
| `POST {api}/account/services/{id}/resend` | `{message}`: emails the eSIM QR code again |
| `POST {api}/account/sign-out` | `{ok: true}` |

401 `signed_out` means the token is missing, expired or ended (sign in again); 404 `accounts_off`
means the account switched customer accounts off. `services` are the customer's eSIM plans
(status, ICCID, data used, expiry, days left); `orders` link to the order page with `id` and `key`.
`_kit/account.tsx` (React only) is the whole customer area: `CustomerArea` takes a `client`
(`accountClient` from `_kit/store.ts`), the template's button classes and an `onBuy` callback;
`useSignedIn` drives a "Sign in" / "My account" link and `signedInEmail` fills in the checkout.
Style it with `_kit/account.css` and the `--kk-acc-*` variables.

### Subscriber tokens

When the account has tokens on, `store.tokens` describes them (else it is null):

```json
{ "name": "Credits", "symbol": "CR", "icon": "coin", "icon_url": null,
  "value": 1.0, "currency": "USD", "decimals": 0,
  "pay": true, "show_prices": true, "wallets": true,
  "packs": [{"tokens": 25, "bonus": 2, "price": 25.0}],
  "custom": {"min": 5, "max": 200} | null, "max_balance": 500 | null }
```

`name` and `symbol` are shown as the partner typed them (keep their case). `icon` is a built-in
icon (`coin`, `star`, `gem`, `bolt`, `crown`, `heart`, `leaf`, `flame`, `rocket`, `gift`) or
`image`, the partner's own picture at `icon_url` (`GET {api}/token-icon`); `TokenIcon` in
`_kit/tokens.tsx` draws either. `value` is what one token is worth in `currency`; plans carry `token_price` (rounded up to whole
tokens when `decimals` is 0, else to 0.01), shown when `show_prices` is true. Customers hold
tokens in a wallet that belongs to their customer account, so everything below needs a signed-in
customer (`Authorization: Bearer <token>`):

| Call | Returns |
| --- | --- |
| `GET {api}/account` | also `wallet`: `{balance, value, currency, topped_up, spent, frozen, entries, more, token}` (null when tokens are off) |
| `GET {api}/account/wallet?before=` | the wallet with 25 history entries per page (`kind`: `top_up`, `bonus`, `purchase`, `refund`, `reversal`, `adjustment`) |
| `POST {api}/account/wallet/top-ups` `{pack?, tokens?, return_url}` | `{id, number, status, tokens, bonus, amount, checkout_url}`: send the customer to `checkout_url`; they come back to `return_url?topup=<id>` (`&cancelled=1`) |
| `GET {api}/account/wallet/top-ups/{id}` | the top-up, checked with the provider, and the new `balance` |
| `POST {api}/checkout` `{..., pay_with: "tokens"}` | paid at once from the wallet when `pay` is true: `{order_id, key, number, paid: true, tokens, checkout_url: null}`; 401 `signed_out`, 409 with a sentence when the wallet is short, frozen or tokens aren't taken |

Orders paid with tokens say `paid_with: "tokens"` and `tokens`. `_kit/tokens.tsx` has
`TokenTag` (a plan's token price), `usePayChoice` and `PayChoice` (card or tokens at checkout,
with the balance) and `tokenPayError`; `_kit/shop.ts` `startCheckout` takes `payWith` and the
customer's `token` (`accountToken(slug)` from `_kit/account.tsx`). The customer area shows a
Wallet tab with packs, a custom amount and the history, and handles the `?topup=` return by
itself. Style it with `_kit/tokens.css` (imported by `tokens.tsx`) and the `--kk-acc-*` variables.

## The drag-and-drop builder

A template can add a `"builder"` section to `storefront.json`. Shops on that template then get
**Open builder** on their shop page: a full-screen editor where partners drag blocks onto their
pages, edit text in place, pick pictures, set colours and fonts, add pages of their own, and
publish when ready (with a draft, undo, and the last 20 published versions to restore).

The builder is generic: it shows whatever the spec describes, and the template draws it.

```json
"builder": {
  "custom_pages": 8,                       // pages of the partner's own (0-30, default 10)
  "theme":  [ /* fields: colours, fonts, shapes for the whole shop */ ],
  "style":  [ /* fields every block gets on its Style tab: background, spacing, width... */ ],
  "pages": [
    {"key": "home", "label": "Home", "route": "#/"},
    {"key": "destinations", "label": "Destinations", "route": "#/destinations",
     "core": "destination_list"}           // the page's main part: always there, once
  ],
  "blocks": [
    {"type": "hero", "label": "Hero", "group": "Basics", "icon": "sparkles",
     "description": "The big first section", "places": ["page"],   // "top", "page", "bottom"
     "max": 1, "pages": ["home"],           // optional limits
     "fields": [{"key": "title", "label": "Headline", "type": "text", "default": "Hi"}]}
  ],
  "presets": [{"key": "travel", "name": "Travel", "description": "...", "layout": { ... }}]
}
```

Field types are the setting types plus `number` (`min`, `max`, `step`, `unit`), `image`
(an uploaded picture `asset:<name>` or an https link), `country` (ISO code), `catalogue` (one
of the shop's catalogues) and `icon`. Every field can have `group`, `help` and `default`.
Defaults are not stored: the template applies them.

The shop gets the layout in the store info as `layout`:

```json
{"v": 1, "theme": {...}, "top": [blocks], "bottom": [blocks],
 "pages": [{"key": "home", "blocks": [{"id": "b1a2", "type": "hero", "props": {...},
            "style": {...}, "hidden": true}]},
           {"key": "custom", "slug": "about", "title": "About us", "nav": true, "blocks": [...]}]}
```

Until the partner publishes, `layout` is the first preset. Pictures load from
`{api}/media/<name>`. A preview link with `&draft=1` shows the unpublished draft.

Inside the builder the page is framed with `?builder=1` and talks to the editor with
`postMessage` (`kk-builder-*` messages: layout updates, selecting and dragging blocks, inline text
edits, block positions). `studio/src/builder.ts` is the reference implementation;
`studio/scripts/spec.mjs` writes the spec into `public/storefront.json`.

## Building a template

```bash
cd storefront-templates/emosim      # or lumen, signal, studio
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
Safari matches `'self'` in the policy with nothing on a sandboxed page, so the page's own address is
written out next to it (`store_security.page_csp`); keep that when changing the policy.
