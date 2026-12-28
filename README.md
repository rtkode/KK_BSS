# KK BSS

Multi-tenant, white-label BSS platform for eSIM and physical SIM providers, their partners,
sub-partners and resellers.

This repository is a fresh build. The previous system (TELEAdminBSS + NEW_ADMIN_TOOL_UI) is
used only as a reference for business rules; no code is copied from it.

## Status: Milestone 2, partner network and API access

| Area | What works |
| --- | --- |
| Setup | First-run wizard tests a MySQL 8 connection, then saves it encrypted on the server. Nothing else works until it passes. |
| Super Admin | Created once from environment values. Must change the password and enrol 2FA at first sign-in. |
| Security | Argon2id passwords, TOTP 2FA (replay-protected), server-side sessions in httpOnly cookies, CSRF tokens, lockout and rate limits. |
| Branding | Per account: name, logo, favicon, colours, sign-in text and a custom domain. New accounts start with their parent's look. |
| Partner sign-in pages | Each partner has its own sign-in page with its own address, logo and colours, and its people can sign in only there (platform staff only on the platform's page). Addresses, in order of preference: the partner's **custom domain** (`portal.acme.com`, set under Settings > Branding, DNS CNAME to the platform), a **sub-domain** `acme.<PARTNER_LOGIN_DOMAIN>` (needs wildcard DNS and certificate), or always **`/p/<short name>`** on the platform's address. Someone who signs in with the right password on another page is told which page is theirs, with a link; a stranger learns nothing. Partners straight under the platform get their own page; sub-partners and resellers use their partner's page until given their own (partner page > Overview > Sign-in page, or their Settings > Branding). Emails link to the recipient's own page, and signing out returns there. |
| Audit log | Every sign-in and every change, with before/after values. |
| Partner network | Partners, sub-partners at any depth and resellers. Create, suspend (blocks the whole branch), and switch modules on or off (switching off cascades down). |
| Users and roles | Users per account with one-time temporary passwords, built-in and custom roles. Nobody can grant a permission they don't hold. |
| B2B API | `/partner-api/v1`, for an account's own systems: plans, orders paid from the prepaid wallet, eSIMs and usage. Secret keys `kk_test_` (Development) and `kk_live_` (Production, after approval by the account above) with scopes, IP allowlist, daily order and spending limits. |
| B2C API | `/store-api/b2c/v1`, for an account's own subscriber portal, called from its server. The portal takes the payment and keeps its subscribers' logins. It reads the catalogues opened for B2C, assigns a plan on an eSIM allotted to the account, and reads details by email, ICCID or plan id, inventory, eSIM and plan status, usage and CDRs per plan, wallet balance and transactions. An account on wallet billing pays the plan's price when it is assigned; others are billed for activation and usage. Secret keys `kk_b2c_test_` and `kk_b2c_live_` with IP allowlist and daily limits; calls from a web page are refused. |
| API keys | Making, rolling, resuming or loosening a Production key asks for the password (and two-factor code). Keys can be stopped at once, one by one or all together. `services/api_guard.py` emails about blocked calls and keys about to expire, and clears call logs after `API_LOG_DAYS` (180). |
| Database server move | Super Admin wizard (Database server): test a new empty MySQL 8 server, copy all data while the platform is read-only, compare row counts, then switch. Copy and switch each need the password and a 2FA code; cancel works until the switch. The old database is never changed. Only for installs set up through the setup wizard (not `DB_*` environment variables). |
| System email | Settings > Email. Send through Gmail / Google Workspace (app password) or any SMTP server (presets for Microsoft 365, Zoho, SendGrid, Mailgun, Amazon SES, Brevo), with a connection test that runs on save and a test send. Passwords are encrypted at rest. Email design (logo, header, colours, font and sizes, button, footer, text below the footer) with preset looks and a live desktop/phone preview. Editable wording for each automated message (new user, password reset, 2FA reset, account suspended/reactivated, live API approved, live key created), each can be switched off. Accounts without their own settings use the nearest account above. A sent-mail log keeps who/what/result, never message bodies. Set `PUBLIC_BASE_URL` so links in emails point at the right address; with an https address the logo is linked from the site (shown in the message, never listed as an attachment), otherwise it travels inside the message. Partner mail servers on private addresses are refused unless `MAIL_ALLOW_PRIVATE_HOSTS_FOR_PARTNERS=true`. |
| Master data | Shared by every account, so new partners and resellers start with it. **Countries:** all 250 ISO 3166 countries with 2- and 3-letter and numeric codes, official name, capital, continent and subregion, map position and bounds (map view), area, neighbours, calling codes, currencies, languages, web domain, time zones (with the current UTC offset and local time), MCC codes, "for sale" and "popular" switches and notes. **Regions:** groups of countries for regional eSIM packages (Global, Europe, European Union, Asia, Middle East, Africa, North America, Latin America, Caribbean, South America, Oceania to start), many-to-many, with names per language, icon and colour. **Import from the old system:** set `LEGACY_DB_*` and use Master data > Countries > Import. It reads the old database in a read-only session, shows what would change, then copies old ids, on/off state, MCC codes and areas (as regions). Only the platform's own admins can change master data. Reference data from [world-countries](https://github.com/mledoze/countries) (ODbL), flags from [flag-icons](https://github.com/lipis/flag-icons) (MIT). |
| Suppliers | Suppliers & Inventory > Suppliers (platform admins only). Network providers for eSIM / pSIM, set up in 7 saved steps: company (names, short name, unique code, other names, type, address, registration and tax numbers), contacts (main email/phone, support desk, people by role), services (the plans it offers: data only, full service with voice and SMS, or **both**, which carries through to SIM stock, catalogues and the shop; eSIM/pSIM, 2G-5G/LTE-M/NB-IoT, SM-DP+ address, APN, currency, billing, payment terms, contract dates), countries (add whole regions or single countries; per country data/voice/SMS, 3G/4G/5G and partner networks with MCC-MNC), API connections per environment (base URL, version, sign-in by API key, OAuth 2, basic, bearer, HMAC or mTLS, callback URL and signing secret, supplier IPs, reachability check), portals (address, user, password, where the 2FA lives), then review and activate. A supplier stays a draft until the required items are in place. Ids are text UUIDs like the old system's. Keys and passwords are encrypted at rest, only shown masked, and showing one in full needs `suppliers.secrets` and is written to the audit log. **Import from the old system:** Suppliers > Import reads `suppliers`, `destination_suppliers`, `destination_supplier_providers` and `country_network` read-only, keeps the old supplier ids, and only adds what is missing on later runs. |
| Supplier rate cards | Suppliers > (a supplier) > Rate card, and Suppliers & Inventory > Rate comparison. Rates per country, optionally per network (name / MCC-MNC): data per MB, SMS, voice out and voice in per minute, in the version's currency. Kept as versions with an effective date: a **full price list** replaces the card, **changes only** updates the countries listed (a line with no rates ends that country). Versions are drafts until published; published ones never change, a scheduled one can be withdrawn before its date. Import CSV or Excel (columns found by name, header row may sit under a title block, an Effective Date column makes one version per date) with a check step that lists every bad row and shows exactly what goes up, down, new or removed. Download any version or the rates in force on any day as Excel or CSV. **Import template** (next to Import, and on the import dialog) downloads a file for that supplier: a row per country it serves and per partner network, today's rates already filled in, ready to edit and import back; rows left with no rates are skipped. Rate cards has a blank example template. View as a table or a world map coloured by any rate; click a country for its history. Rate comparison puts every supplier side by side per country with the cheapest marked, as a table or map. Importing and publishing need `suppliers.rates`. **Import from the old system:** reads `supplier_rates` read-only into published versions (one per supplier and date), keeping old row ids; run the supplier import first. |
| Partner rate cards | Partners > (a partner) > Rate cards, and a "Rate card" step in partner setup. What each partner pays, per country and network, with the **cost and margin kept on every line**. **Build** a draft from the partner's assigned suppliers' rate cards in force today (several suppliers in a priority order; same currency), or further down the network from the parent partner's active card, with a starting margin as a % on cost or a fixed amount, rounding and the services to sell. **Edit** in a margin view: average and lowest margin, lines below cost, at cost or with no cost, a margin-band bar to filter by, region / supplier / search filters, one service at a time with cost, price, margin and how each price was set. Type `20%`, `+0.002` or a price in any cell, or change many at once (ticked rows or everything shown, chosen services): margin % or amount on cost, set price, raise / lower by % or amount, sell at cost, round, stop selling, with a preview and undo. **Import** selling prices from CSV / Excel (supplier rate file columns; costs filled in from the suppliers, warnings for below cost or no cost) and **download** any card (prices only, never costs). Several cards per partner, **one active**: activating one retires the last; active and retired cards never change (copy to a new draft); selling below cost must be confirmed; a live partner can't be left without one. Costs that move at the supplier are flagged per line and a draft can refresh them (prices set by a margin follow). **A partner can't be activated without an active rate card**, and partners without one are flagged in the partner list (column, KPI tile, filter) and on their page. Permission `tenants.rates`; an account never sees its own card (it would show the costs above it). Every change is in the audit log. |
| Partner logos and onboarding | Each partner, sub-partner and reseller can have a **logo** (PNG, JPG or WebP), added in the first setup step or changed later; without one, its initials are shown on a coloured tile. The logo appears in the partner list, on the partner page and setup, under Accounts below and on the catalogue cards. While the partner's sign-in page still shows the logo it inherited (or none), the new logo goes there too. Each partner page opens on an **onboarding dashboard**: a progress ring and every item grouped as Profile, Commercial, Access and Go live, done or still to do, required ones marked (the same ones activation checks, including the active rate card), each linking to where it is done. Items for modules the partner doesn't have (catalogues, SIM stock, partner API) are left out. The Partner network page opens as **cards**: one per partner straight below you with its logo, status, country, rate card, onboarding progress, counts and its whole branch (sub-partners and resellers, with their own progress); **Tree** switches to the table view, and the choice is remembered. |
| Catalogues | Partners > Catalogues (and a Catalogues tab on each partner). The packages a partner, sub-partner or reseller sells, costed from **its own active rate card** (what it pays, never the costs above it). A catalogue has a name, image address, icon, Popular / Favourite tags, status (draft, on sale, off sale), a supplier from the rate card and a **type**: single country (one), regional (two or more, add whole regions in a click) or global (countries on more than one continent). Only countries the supplier prices for data are offered, each with its rate per MB / GB, voice and SMS. **Bundles** are data only or full service (data plus voice minutes and SMS), whichever the supplier offers (a shop stops selling a bundle whose supplier no longer offers its service), with a size in MB or GB (1 GB = 1024 MB) and a validity in days; quick add makes sizes x validities at once. **Cost** = the per-unit rate averaged over the catalogue's countries x the amount (India 0.10/MB and China 0.20/MB give 0.15/MB, so 1 GB costs 153.60); a single country uses its own rate; full service adds the averaged voice-out and SMS rates. The editor shows the averaged base rates with their spread, every country's rate with the dearest marked, the cost if a bundle were used entirely in the dearest country, margin and price per GB, and a customer preview. Prices: type `30%` (margin on cost), `+2` (amount) or a price, or price every bundle at a margin with optional .99 endings; prices set by a margin follow the cost. Putting a catalogue on sale needs priced bundles and a confirmation if any sells below cost; costs that change on the rate card are flagged and can be refreshed. Permissions `catalogue.view`, `catalogue.manage` (module Catalogue and pricing). Every change is in the audit log. |
| Promotions | Partners > Promotions (and a Promotions tab on each partner). Promo offers a partner, sub-partner or reseller runs on **its own catalogues**. How customers get it: **one shared code** (`SUMMER20`), a **batch of single-use codes** with a prefix (`GIFT-7KQ2-XD9P`, more on demand, CSV download) or **automatic** (no code; the biggest automatic discount wins). Offer: **% off** with an optional cap, **amount off**, **set price** or **bonus data** (same price, more data). Applies to **everything on sale** or the **catalogues and single bundles picked**, narrowed by service (data / full) and a minimum price. Runs between dates, optionally on chosen weekdays (UTC), with limits in all, per customer and first purchase only. A five-step editor (basics, offer, applies to, when & limits, review) shows a live ticket preview and the **impact on every bundle**: price, discount, price after, the account's cost from its rate card and the margin before and after; going live with bundles under cost must be confirmed. The review has a **checkout tester** (try a code on a bundle now, nothing recorded), usage figures and the codes. States: draft, scheduled, live, paused, used up, ended. Used promotions can't be deleted or change how they're given out. Uses are recorded by the orders module (`services/promotions.redeem`). **Shop offers:** a promotion with one shared code or an automatic discount can be shown in the account's shop as an offer (Black Friday, New Year, any sale for a while), with its own small print. At checkout the customer sees how many offers there are (and how many fit the plan), opens each one's details (what it gives, conditions, when it ends, with a countdown) and applies one, takes it off or switches to another; one offer per order, a typed code replaces it, an automatic one starts applied. The plan pages show a strip with the offer ending soonest. At most 3 offers run in a shop at once (live or scheduled), and one leaves the shop by itself when it ends. Permissions `promo.view`, `promo.manage` (module Catalogue and pricing, part Promotions). Every change is in the audit log. |
| Storefronts | Partners > Storefronts (and a Storefront tab on each partner). A **customer shop** for each partner, sub-partner or reseller, selling its catalogue plans at its own prices. **Templates** are designed separately and uploaded as a zip with a `storefront.json` manifest (platform admins, permission `storefront.templates`); each upload with a higher version is kept as a version, shops stay on theirs until moved up (shops on a built-in template move up automatically when a newer built-in version ships), unused versions can be deleted, a template can be withdrawn from offer. See `storefront-templates/README.md` for the template contract. **Each shop:** pick a template and version from a gallery, a shop name, an optional **own domain bought elsewhere**, connected in a "Connect your own domain" window (it lists the DNS records to add at the registrar: CNAME to `STORE_DNS_TARGET` for a sub-domain, A record to `STORE_SERVER_IP` for a root domain, and a Check button that looks the domain up and asks it for `/store-api/v1/domain-check`), and the template's own settings grouped in tabs (texts, lists, colours, links). A **preview link** shows the shop for 4 hours before it opens; opening needs a template, a catalogue on sale and an active account. **Addresses**, in order: the shop's own domain, `<short name>.<STORE_DOMAIN>` (wildcard DNS and certificate, served by the storefront server on port 8081), and always `/s/<short name>/` on the platform's address (sandboxed). The **Store API** (`/store-api/v1`, public, no cookies) gives templates the shop, destinations, plans and promo quotes; never costs. **Shop logo and browser-tab icon** of its own (else the account's branding). Three templates ship built in: **emosim**, **Lumen** (minimal and elegant) and **Signal** (bold operator style). **Front end** per shop: the current framework (its template) or **Next.js** (pages rendered on the server for search engines, see `storefront-next/README.md`; needs the Next.js storefront server, `NEXTJS_STORE_URL`). Checkout takes payment through the account's payment gateway (see Payments) and shows "coming soon" while none is switched on. Permissions `storefront.view`, `storefront.manage`, `storefront.customer_data` (each shop's customer data settings; a part of the module that can be switched off per partner, then the account above sets them). Every change is in the audit log. |
| Payment gateways | Master data > Payment gateways (platform admins, permission `payments.gateways`). A gateway is set up in 4 saved steps: **provider**, **requirements** (what each provider needs to be switched on: the keys and where to find them, key prefixes per mode, webhook and its events, links to the provider's docs), **options** (allowed modes, currencies, payment methods, notes) and **review**, then activated. **Stripe** works today; Razorpay and PayPal are listed with their requirements and come next. |
| Payments | Partners > Payments (and a Payments tab on each partner, module "Payments and billing"). The platform assigns a gateway to an account; the account then enters **its own** keys (test or live), **verifies** them with the provider (Stripe account name, country, currency, whether it can take payments), **connects the webhook** in one click (or pastes one it made) and **switches on**. Money goes straight to the account's own Stripe account. Keys are encrypted, only their last four characters are shown again, and never written to the audit log. Shop checkout sends customers to Stripe's hosted payment page and back to an order page; orders are confirmed by the webhook, or by asking Stripe when the customer returns. A closed shop's preview link can only take test payments. Recent payments are listed per account. eSIM delivery after payment comes next (orders wait with "eSIM delivery comes next"). Webhooks need a public https address: `PUBLIC_BASE_URL` or `PAYMENTS_WEBHOOK_BASE_URL`. Permissions `payments.view`, `payments.manage`. |
| Subscriber tokens | Partners > Tokens (and a Tokens tab on each partner; module "Payments and billing", part "Subscriber tokens"). A partner can give its shop its **own prepaid currency**: it names it (Credits, coins, eCash..., kept exactly as typed), picks a symbol and an icon (10 built-in ones, or its own uploaded picture) and sets what **one token is worth** in the shop's currency (1 token = 1 USD, or more or less), and whether token prices round to whole tokens or to 0.01. When on, plans show their price in money **and** tokens (in the shop and in the catalogue editor; token prices always round up). Signed-in customers **top up** their token wallet by card in the customer area, from **packs** the partner offers (up to 6, each with optional free bonus tokens) or an amount of their own between set limits, with an optional most a wallet may hold; and they **pay for plans with tokens** at checkout. A plan paid with tokens is an ordinary paid order (provider "tokens"), so costs, partner wallet holds, financial reports and eSIM delivery work as for a card sale; a top-up is not a sale (it is money taken in advance) and shows only in the token report. The partner sees every customer wallet (balance, bought, spent), the latest activity and top-ups (CSV), a report per month of money in from top-ups, tokens spent on plans, bonus, refunds and what customers still hold, and on each customer page the wallet with **add or remove tokens** (with a reason), **freeze** and **refund a plan to the wallet**. A card refund of a top-up at Stripe takes the tokens back out. Tokens work only when the shop's currency is the token's currency, customer accounts are on (for the wallet) and card payments are set up (for top-ups); the page says what is missing. Permissions `tokens.view`, `tokens.manage`. Every change is in the audit log. |
| Dashboard sales and payments | The dashboard (platform and partners) shows **Sales** for the last 30 days of live payments, with the reports' rule that you only see your own sale: your sales, cost, profit and orders against the 30 days before, today's sales, a daily chart, where your sales came from and the latest sales (permission `reports.view`). **Payments** (permission `payments.view`) shows open shops taking live or test payments and any open shop with no gateway on, gateways that failed their last check, checkout outcomes (order counts only) and the gateways switched on. |
| Financial reports | Reports > Financial reports (module "Reports and analytics", permission `reports.view`). Built from paid shop orders. **Costs are frozen at the sale:** each order keeps how its money split along the chain (supplier rate, what each partner paid the account above at its rate card, what the customer paid), so changing a rate card later never rewrites past figures; orders made before this existed are costed once from the rates in force and marked estimated. **Each account sees only its own sales:** for an order sold in its own shop, what the customer paid; for an order sold further down, what it billed the account straight below it at that account's rate card. Its cost is what it pays the account above (the platform: the supplier's rate). What a partner charges its customers, or the accounts under it, is that partner's revenue and shows only in its own reports; nobody sees the figures above them either. Reports: **Overview** (your sales, cost, profit and average sale against the period before, a sales/profit chart, top plans and partners), **Sales** (every order with your sale, cost and profit, and who you sold to; promo codes and customer emails only for your own shop), **Profit and loss** (per month, week or day: shop sales, sales to partners below, cost of sales, gross profit), **Consolidated** (your sales and profit by source, meaning your own shop and each account straight below you, per period), **Products** (by plan, catalogue, country, supplier or who you sold to) and **Partners** (what you billed each account straight below you, your cost and profit; click one to see every report for its branch). Filters: date range with presets (UTC), live / test / all payments (live by default, with a note when test payments are left out), currency, account branch. Every report downloads as CSV. Refunded orders are shown as refunds and earn nothing. |
| Transactions | Accounts > Transactions (module "Reports and analytics", part "Transactions"; permissions `accounts.view`, `accounts.manage`). Money an account books by hand outside the shop's sales: an **expense** (debit: promotion, printed brochures, staff, rent ...) or extra **income** (credit: a corporate client paying for a customised plan, services, commission received ...), with a date, amount and currency, a category, who was paid or paid, a reference and a note. An account books for itself or for any account below it, and sees the transactions of its branch with totals, a breakdown by category, filters and a CSV download. **Categories:** shared ones every account gets (the platform keeps them; 14 come built in) and an account's own; a used category can be hidden but not deleted. In **Reports > Financial reports** a transaction counts only in the books of the account it belongs to, on its date, with live payments (not test): the profit and loss adds **Other income** and **Expenses** (each split by category) below the gross profit and shows the **Net profit** and net margin, and the overview shows the net profit against the period before. Every change is in the audit log. |
| SIM inventory | Suppliers & Inventory > SIM inventory. Every eSIM and pSIM bought from a supplier, kept by ICCID (unique across all stock) with MSISDN (up to 3), IMSI, the supplier's subscription id, service type (F full service / D data only, only the kinds its supplier offers; a file from a supplier with one kind of plan needs no Service Type column), SM-DP+, EID, lot, received / expiry dates and unit cost. Status: available, reserved, assigned, active, suspended, faulty, terminated, with who has it (partner, free text, order, subscriber id for the coming customer profile) and a full history per SIM. **Load a supplier's file** (CSV or Excel; only ICCID required; the supplier's own headings such as Subscriptionid, servicetype, QR_CODE, MSISDN1 are understood; unknown columns are kept as extra fields): pick the supplier, check every row (ICCID length and check digit, Excel number cells that lost digits, repeats, SIMs another supplier already has, numbers, PIN/PUK) with nothing saved, then load; a load can be undone while its SIMs are untouched. Activation codes, confirmation codes, PIN and PUK are encrypted; showing them (with the eSIM QR) needs `inventory.secrets` and is logged. Overview: stock per supplier and SIM type, SIMs going out per day over 30 days, days of stock left, low-stock levels and alerts, expiring stock, stock value. Bulk status changes by selection or pasted ICCIDs; downloads as Excel or CSV. Permissions `inventory.view`, `inventory.manage`, `inventory.secrets`. **Import from the old system:** reads `simcardinventory` and `esim_inventory` read-only, matching providers to suppliers by name. |
| View as partner | Support tool: see the app exactly as an account below sees it. **Partner page > View as partner**, or **(your name) > View as a partner** for a searchable list of every account below you. View as the account's admin (everything its modules allow) or as one named person of it (needs `users.view` too). Platform admins can view any partner, sub-partner or reseller; a partner admin only its own branch, never itself, its parent or a sibling. While viewing, every screen is scoped to that account: its menu, module switches, branding, catalogues, rate card prices, wallet, reports and audit log, with the same rules its own people get, so the costs, notes and suppliers above it stay hidden. Rights are never more than the viewer's own. **Read-only:** every change is refused (`view_as_read_only`), apart from leaving the view and signing out (and pure previews such as the promotion checkout tester); a guard on the database session also refuses any write that slips through. A purple strip on every page names who is being viewed, says it is read-only, shows when it ends, and has **Exit view**. Start and end (with the reason: exit, expired, right removed) are in the viewer's audit log. A view ends by itself after 2 hours, or at once if the viewer loses the right or the account leaves their branch. Permission `tenants.view_as` (Partner network > Partners and resellers; in Partner admin by default). |
| Automation | Opened from the **Agents** button at the top right of the header (module "Automation", switchable per partner; kept out of the sidebar, its pages are still in quick search). The robot icon moves while agents are on and sits still, crossed out, when they are all off; a badge counts open issues (red when one is critical), and the button opens a panel with every agent, links to Agents, Issues and Agent settings, and the master switch. Nine **monitoring agents**, each watching one area and running its own **sub-tasks** (checks) on a schedule: **Customer onboarding** (ID checks waiting, paid orders without an eSIM, sign-ups falling), **Support desk** (overdue tickets, urgent ones nobody took, critical chat alerts, poor ratings), **Campaigns** (emails failing, templates waiting for approval), **Partner health** (stuck in onboarding, live without a rate card, nobody signed in), **SIM stock** (low supplier stock, partners running out, expiring, faulty), **Wallets** (running low, sales paused), **Supplier APIs** (failure rate, failing in a row, slow, connection checks; platform only), **Payments** (failure spikes, gateway checks, open shops that can't take payments) and **Platform** (database alerts, backups, partner API errors, failing emails; platform only). The page is a flow board in three lanes (customer journey, partner network, supply/money/platform) with a **mini report card** per agent: status tick, grade A-F from a 0-100 score, key figures and its sub-tasks with what each found; click one for the full card (score trend, run history, open issues, run now, switch off). Findings become **issues** (Automation > Issues: critical / warning / info, counted when found again, acknowledge and resolve, closed by themselves once the agent no longer finds them, filter by agent, severity and account). A **master switch** (All agents on/off) on the Agents and Agent settings pages stops every agent at once and closes the open issues; switching back on returns each agent to its own setting. **Agent settings:** switch agents and single checks on or off, how often each runs (5 min to a day) and every limit; **email alerts** for new issues to the people who can see the agents (from a chosen severity, extra addresses). A partner's agents watch its own account and, unless the account above switches the part "Watch accounts below" off, its sub-partners and resellers; the part "Email alerts" can be switched off the same way. A dashboard panel shows the health score and every agent's grade. Runs are kept 30 days and resolved issues 90 days; Fresh start can clear issues and runs, and separately the agent settings. Permissions `automation.view`, `automation.manage`, `automation.issues`. Background worker on by default (`AUTOMATION_WORKER=false` to switch it off). |
| Sandbox | A separate database (`<DB_NAME>_sandbox`, or `SANDBOX_DB_NAME`) with the same schema. Sandbox keys can only reach it. If it can't be created, only sandbox calls fail (503). |

## Layout

```
backend/    Python 3.12, FastAPI, SQLAlchemy 2, Alembic, MySQL 8
  app/core/       config, database, security, permissions catalog, request dependencies
  app/models/     database tables
  app/services/   tenancy, sessions, audit, bootstrap, media
  app/modules/    one folder per API area (setup, auth, branding, audit, system)
  migrations/     Alembic migrations (every schema change is one)
  tests/          pytest against a real MySQL
frontend/   React 18, TypeScript, Vite, Tailwind, TanStack Query
  src/api/        typed client generated from the backend's OpenAPI schema
  src/modules/    one folder per screen area, matching the backend
```

## Run locally

Needs Python 3.12+, [uv](https://docs.astral.sh/uv/), Node 22 and a MySQL 8 server.

Once set up, `./dev.sh` does everything in one window: pulls the combined branch, updates the
backend (packages + migrations), the admin app and the Next.js shop server, then runs all three
(API :8000, admin :5173, Next.js :3000) with tagged output. Ctrl+C stops them. `./dev.sh --no-pull`
skips the pull; `./dev.sh --quick` just starts them. Settings come from `backend/.env`. While it
runs, the super admin's account menu has **Update the app**: dev.sh pulls and updates again in
its window, restarts the servers and the page reloads. That button only exists under dev.sh. With
`aws/live.conf` on the computer, **Settings > Run updates** runs the server setup scripts
(`deploy/live/shop-domains.sh`, `https.sh`, `shop-https.sh`) after a password check. It runs only
those scripts, never typed commands: a new one is added to `SETUP_SCRIPTS`
(`backend/app/modules/devtools/router.py`) and to `setup_script()` in `dev.sh`.

First time:

```bash
# 1. Database (once)
mysql -uroot -e "CREATE DATABASE kkbss; CREATE USER 'kkbss'@'localhost' IDENTIFIED BY 'choose-a-password';
                 GRANT ALL ON kkbss.* TO 'kkbss'@'localhost';"

# 2. API on :8000
cd backend
uv sync
export APP_ENV=development COOKIE_SECURE=false
export APP_SECRET_KEY="$(python -c 'import secrets;print(secrets.token_urlsafe(48))')"
export BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='Temporary-Passw0rd!'
uv run uvicorn --factory app.main:factory --reload --port 8000

# 3. Web app on :5173 (proxies /api to :8000)
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. With no `DB_*` variables set you get the setup wizard; the setup
token is printed in the API log. Keep `APP_SECRET_KEY` the same between restarts: it decrypts
the saved database settings and 2FA secrets.

## Run with Docker

```bash
cp .env.example .env   # fill in APP_SECRET_KEY, DB_PASSWORD, MYSQL_ROOT_PASSWORD, BOOTSTRAP_ADMIN_*
docker compose up -d --build
```

The app is on http://localhost:8080. Put it behind HTTPS before real use. Customer shops on their own domain or `<shop>.<STORE_DOMAIN>` are served on port 8081 (point that host name there), and on port 80 too: any address that isn't a shop's gets the admin app (the API answers 421 for it, see `frontend/nginx.conf`). `/s/<shop>/` always works on the app's own address.

### What protects the shops

- The Store API is public by design (a shop's prices are on its pages), but in a browser only the shop's own pages may call it; other websites are refused unless listed in `STORE_ALLOWED_ORIGINS`. Orders open only with their key, customer areas only with a signed-in session (7 days unused ends it).
- A shop's own domain serves the shop only: the admin and partner APIs answer 404 there. `/openapi.json` and `/docs` are off when `APP_ENV=production` or `PUBLIC_BASE_URL` is https, and nginx answers 404 for them; they work on your own computer.
- Every shop page carries a Content-Security-Policy that runs scripts only from the shop's own address. Templates that load scripts or fonts from other websites won't get them.
- `tests/test_store_security.py` keeps the list of addresses that answer without a sign-in. A new public address fails the test until it is added there on purpose.
- The server tells the API the address that really connected, so faked `X-Forwarded-For` headers don't get round the limits. Behind a CDN, see the note in `frontend/nginx.conf`.
- HTTPS for shops on their own domains: `./deploy/live/shop-https.sh` (certificates by themselves, every 15 minutes).

### Shop customers and eSIM delivery

What a shop asks its buyers (names, address, country, identity check, terms) is set per shop,
so one partner's onboarding can differ from another's: Storefronts > the shop > **Customer data**
(also the Storefront tab on a partner). A shop without its own settings uses the account above's;
the platform's, under Storefronts > **Customer data defaults**, are the default for every shop.
`storefront.view` / `storefront.customer_data` reach these settings as well as `customers.view` /
`customers.settings`. Switching off the Storefronts part "Customer data settings" for a partner
makes them read-only for it. Fresh start keeps them by default (group "Customer data settings"). After payment the order is
fulfilled on its own: the buyer's eSIM is taken from stock (the seller's, then the accounts
above, then unassigned stock) and emailed with its QR code. eSIMs need an activation code in
their secret fields to be issued. Each eSIM goes to one customer only, even when many people
pay at the same moment: the SIM is claimed with a locked, conditional update, and the
`customer_sims` table (the SIM is its key) makes the database refuse a second owner.

Shop customers can **sign in** (Sign in / My account in the shop's header) with their email and
a 6-digit code sent by email; a new email makes an account, and there is no password. Signed in,
they see their eSIMs (status, ICCID, data used, days left, "Email my eSIM again"), their orders,
their details and a help page, and can buy another plan. The code email is the "Customer sign-in
code" template under Mail templates, with the account's branding. Sign-in follows the Customers
module: when it is off for an account, its shops hide the link. Blocking a customer or changing
their email signs them out everywhere.

Selling to some countries only needs the visitor's country. The platform picks where it comes
from in Storefronts > Customer data defaults > "Where the shops get the visitor's country":

- **IP lookup**: the visitor's IP in a free country database (DB-IP Lite, CC BY 4.0) kept as
  `instance/geoip-country.mmdb`. It downloads on startup when missing or older than 35 days
  (`GEOIP_AUTO_UPDATE=false` to stop that), from the settings page ("Update now"), or with
  `uv run python -m app.cli geoip-update`. Behind the bundled nginx the real client IP is used.
- **CDN header**: the CDN or proxy in front sends the country (Cloudflare's `CF-IPCountry` and
  others; the header names can be changed on the same page).
- **IP lookup, else CDN header** (the default). Visitors can send such a header themselves, so
  it only counts when their address isn't known. Behind a CDN, pick **CDN header**.

On localhost there is no public IP to look up and no CDN, so set `GEO_TEST_COUNTRY=IN` (any ISO
code, in `backend/.env` or the environment) to try the rules. Never set it in production.

### Supplier API credentials

Supplier usernames, passwords and keys live in the server's `.env`, not in the database. On
the supplier screen (setup step "API connections") you enter only the variable names, e.g.
`ROAM_USERNAME` and `ROAM_PASSWORD`, and the values go in `.env`:

```
ROAM_USERNAME=your-reseller-user
ROAM_PASSWORD=your-password
```

Restart the backend after changing `.env`, then use **Check connection** on the supplier or
**Suppliers > API console > Test connection**. The screens show whether each variable is set,
never its value. The platform's own settings (`DB_*`, `APP_*`, ...) can not be used as
supplier variables. Values saved in the database before this change keep working until a
variable name replaces them.

## Tests and checks

```bash
cd backend
# Uses TEST_DB_HOST / TEST_DB_USER / TEST_DB_PASSWORD / TEST_DB_NAME (the database is recreated).
# Four files at a time, each worker with its own database (TEST_DB_NAME_gw0 ...): add -n 4 --dist loadfile
uv run pytest
uv run ruff check . && uv run mypy app

cd frontend
npm run check:i18n && npm run build
```

CI runs all of this on every pull request against MySQL 8.4.

## Common tasks

| Task | Command (in `backend/`) |
| --- | --- |
| New migration after changing models | `uv run alembic revision --autogenerate -m "what changed"` |
| Apply migrations | `uv run python -m app.cli migrate` |
| Reset a user's 2FA | `uv run python -m app.cli reset-mfa user@example.com` |
| Switch two-factor sign-in off/on for everyone (development) | `uv run python -m app.cli two-factor off` (or Settings > Security) |
| Clear a sign-in lockout | `uv run python -m app.cli unlock user@example.com` |
| Refresh the web client after API changes | `uv run python -m app.cli openapi openapi.json`, then `npm run gen:api` in `frontend/` |

## Languages

The app ships in English and Spanish. Each person picks a language from the account menu
(or on the sign-in page); people who haven't picked one get the account's default language
from Settings > Branding, and English when nothing is set. Emails go out in the recipient's
language, and each message's wording can be edited per language under Settings > Email.

To add a language, for example French (`fr`):

1. Copy `frontend/src/i18n/locales/es.json` to `fr.json`, set `_meta.name` to `Français` and
   translate the values. Keep `{placeholders}` as they are. `menu` and `server` translate
   built-in menu names and server messages by their English text.
2. Copy `backend/app/locales/es.json` to `fr.json` and translate it (the language name and the
   built-in email wording). Anything left out falls back to English.
3. Run `npm run check:i18n` in `frontend/`: it lists missing keys and placeholder mismatches.

Nothing else changes: the language pickers list every file they find.

## Adding a module

1. Add the module and its permission keys to `backend/app/core/catalog.py` (synced to the DB at startup).
2. Add models, then an Alembic migration. Every tenant-owned table gets a `tenant_id`.
3. Add `backend/app/modules/<name>/router.py`; protect routes with `require("<permission>")` and
   scope queries with `visible_tenant_ids()`.
4. Write tests, regenerate the OpenAPI client, and add the screens under `frontend/src/modules/<name>/`.

## App version

The sign-in page shows the app version, e.g. `v1.0.340`. The first two parts come from
`VERSION` at the repo root: raise them by hand for a release (`1.0` → `1.1`, or `2.0` for a big one).
The last part is the build number, the count of commits, so it goes up by itself with every update.
Hover over it to see the commit and when the admin app was built.
