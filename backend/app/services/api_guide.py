"""The developer guides of the B2B and B2C APIs: one self-contained page each, with the server's
own address filled in. Read in the admin app (Developers > API access) or sent to a client's
developers as a file. Each guide describes its own API only; the platform's full API description
stays unpublished.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape

PATHS = {"b2b": "/partner-api/v1", "b2c": "/store-api/b2c/v1"}


@dataclass(frozen=True)
class Call:
    method: str
    path: str
    title: str
    text: str
    request: str = ""
    answer: str = ""
    scope: str = ""


_CSS = """:root{color-scheme:light}*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1b2430;
font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:50rem;margin:0 auto;padding:2rem 1.25rem 4rem}h1{font-size:1.9rem;line-height:1.2;
margin:0 0 .5rem}h2{font-size:1.3rem;margin:2.5rem 0 .5rem}
h3{font-size:1.05rem;margin:2rem 0 .25rem}
p,ul,ol{margin:.5rem 0}li{margin:.25rem 0}a{color:#0b6b66}
code{font:.875em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#eef2f3;
padding:.1em .35em;border-radius:.3em;overflow-wrap:anywhere}
pre{background:#13212b;color:#e7eef0;padding:1rem;border-radius:.6rem;overflow-x:auto;
font-size:.85rem;line-height:1.5}pre code{background:none;padding:0;font-size:1em;
overflow-wrap:normal}table{border-collapse:collapse;width:100%;font-size:.93rem;margin:.75rem 0}
th,td{text-align:left;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #dde4e6;
vertical-align:top}.m{font:600 .8rem ui-monospace,Menlo,Consolas,monospace;color:#0b6b66}
.scope{color:#5b6874;font-size:.9rem}.wrap{overflow-x:auto}"""


def _pre(text: str) -> str:
    return f"<pre><code>{escape(text.strip(), quote=False)}</code></pre>"


def _table(head: tuple[str, ...], rows: list[tuple[str, ...]]) -> str:
    """Cells are HTML written here, never data."""
    h = "".join(f"<th>{c}</th>" for c in head)
    b = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows)
    return f'<div class="wrap"><table><thead><tr>{h}</tr></thead><tbody>{b}</tbody></table></div>'


def _call(c: Call) -> str:
    out = [f"<h3>{c.title}</h3>",
           f'<p><span class="m">{c.method}</span> <code>{escape(c.path)}</code>'
           + (f' <span class="scope">needs <code>{c.scope}</code></span>' if c.scope else "")
           + "</p>", f"<p>{c.text}</p>"]  # fmt: skip
    if c.request:
        out.append(_pre(c.request))
    if c.answer:
        out += ["<p>Answer:</p>", _pre(c.answer)]
    return "".join(out)


_INSTALL = """{
    "activation_code": "LPA:1$smdp.example.com$ABC-123",
    "smdp_address": "smdp.example.com",
    "matching_id": "ABC-123",
    "ios_install_url": "https://esimsetup.apple.com/..."
  }"""
_INSTALL_NOTE = """<p>Turn <code>activation_code</code> into a QR code for the customer to scan.
On an iPhone with iOS 17.4 or later, <code>ios_install_url</code> installs the eSIM with one
tap.</p>"""

_ERRORS = [
    ("401", "<code>missing_key</code>, <code>invalid_key</code>, <code>key_revoked</code>, "
            "<code>key_expired</code>", "Check the key."),
    ("403", "<code>key_paused</code>", "The key was switched off for now. Ask whoever manages it."),
    ("403", "<code>wrong_api</code>", "A B2B key was sent to the B2C API, or the other way."),
    ("403", "<code>api_not_enabled</code>, <code>live_not_approved</code>, "
            "<code>account_suspended</code>", "Ask your account manager."),
    ("404", "<code>not_found</code>, <code>plan_not_found</code>", "It doesn't exist, or isn't on"
            " sale any more."),
    ("429", "<code>rate_limited</code>", "Wait as long as <code>Retry-After</code>"
            " says, then try again. <code>X-RateLimit-Remaining</code> shows what is left."),
    ("503", "<code>sandbox_unavailable</code>", "Development is down. Production is not"
            " affected."),
]  # fmt: skip


def _errors(more: list[tuple[str, str, str]]) -> str:
    return (
        "<h2>Errors</h2><p>Every refusal has a code to act on and a message to read:</p>"
        + _pre('{"error": {"code": "invalid_key", "message": "The API key is not valid."}}')
        + _table(("Status", "Code", "What to do"), sorted([*_ERRORS, *more]))
        + "<p>A field that is missing or malformed gives status 422 with a <code>detail</code>"
        " list naming the field. Every answer has an <code>X-Request-Id</code> header: quote it"
        " when you ask for help.</p>"
    )


def _b2b(base: str) -> str:
    calls = [
        Call("GET", "/ping", "Check your key", "Also tells you which environment it is for.",
             f'curl {base}/ping \\\n  -H "Authorization: Bearer $API_KEY"',
             '{"ok": true, "environment": "sandbox", "key_name": "Booking system", ...}'),
        Call("GET", "/plans?country=FR", "List plans",
             "Every plan you can order, cheapest first. <code>price</code> is what the order takes"
             " from your wallet; <code>retail_price</code> is the price in your catalogue. Leave"
             " out <code>country</code> for all plans. <code>GET /plans/{id}</code> gives one.",
             answer='[{\n  "id": "5f0c….FR", "name": "France 5 GB", "service": "data",\n'
             '  "data": "5 GB", "data_mb": 5120, "validity_days": 30, "countries": ["FR"],\n'
             '  "currency": "USD", "price": 6.40, "retail_price": 9.90, ...\n}]',
             scope="catalogue.read"),
        Call("POST", "/orders", "Place an order",
             "Pays from your wallet and takes an eSIM at once. <code>reference</code> is your own"
             " order number: sending it again returns the same order and never buys twice, so it"
             " is safe to retry after a timeout. Set <code>email_customer</code> to true to have"
             " the QR code emailed to the customer in your branding.",
             f'curl {base}/orders \\\n  -H "Authorization: Bearer $API_KEY" \\\n'
             '  -H "Content-Type: application/json" \\\n  -d \'{\n    "plan_id": "5f0c….FR",\n'
             '    "reference": "BOOKING-1042",\n'
             '    "customer": {"email": "traveller@example.com", "first_name": "Asha"},\n'
             '    "email_customer": false\n  }\'',
             '{\n  "id": "9b1d…", "number": "ACME-7K3M9Q", "reference": "BOOKING-1042",\n'
             '  "status": "delivered", "price": 6.40, "currency": "USD",\n'
             f'  "iccid": "8944…", "install": {_INSTALL}, ...\n}}', scope="orders.write"),
        Call("GET", "/orders/{id}", "Look up an order",
             "<code>GET /orders</code> lists your API orders, newest first, with"
             " <code>reference</code>, <code>limit</code> (up to 100) and <code>offset</code>.",
             scope="orders.read"),
        Call("POST", "/orders/{id}/cancel", "Cancel an order",
             "Only while it is <code>awaiting_stock</code>. The price goes back to your wallet.",
             scope="orders.write"),
        Call("GET", "/esims/{iccid}", "Read an eSIM and its usage",
             "<code>data_used_mb</code> is null until the network has reported usage.",
             answer='{\n  "iccid": "8944…", "status": "active", "install": {...},\n  "plans": [{\n'
             '    "plan_name": "France 5 GB", "status": "active", "data_mb": 5120,\n'
             '    "data_used_mb": 812.4, "expires_at": "2027-01-27T10:00:00Z", ...\n  }]\n}',
             scope="esim.read"),
        Call("GET", "/wallet", "Read your wallet",
             "Balance and what is available for new orders. <code>GET /wallet/transactions</code>"
             " lists every movement. Both environments show the real wallet; Development never"
             " changes it.", scope="wallet.read"),
        Call("GET", "/account", "Read your account", "Your account, the key's scopes and the"
             " number of calls allowed per minute.", scope="account.read"),
    ]  # fmt: skip
    return (
        "<h1>B2B API guide</h1><p>For your own systems: list plans at your price, order eSIMs from"
        " your prepaid wallet, and follow their usage. If you run your own portal for subscribers"
        " and sell the catalogues opened for B2C, use the B2C API, which has its own keys and"
        " guide.</p>"
        "<h2>Development and Production</h2><p>Both use the same address. The key decides.</p>"
        + _table(("", "Development", "Production"), [
            ("Key starts with", "<code>kk_test_</code>", "<code>kk_live_</code>"),
            ("Plans and prices", "Your real ones", "Your real ones"),
            ("Money", "Nothing is charged", "Paid from your wallet"),
            ("eSIMs", "Made up: they can't be installed", "Real, from stock"),
            ("Emails", "None", "Only with <code>email_customer</code>"),
        ])
        + f"<p>Address:</p>{_pre(base)}"
        "<p>Send the key as <code>Authorization: Bearer &lt;key&gt;</code>. It is a secret: keep it"
        " on your server, never in a web page or app.</p>"
        "<h2>Keep the key safe</h2><ul><li>Store it in your server's secret store, never in code,"
        " a web page or an app.</li><li>Have your servers' addresses put on the key's list, and a"
        " daily limit set, before you go live.</li><li>Production keys last at most a year. When"
        " a key is rolled, the old one can keep working for up to 7 days while you change it."
        "</li><li>If a key may have leaked, stop it at once under API access.</li></ul>"
        "<h2>Start in four steps</h2><ol><li>Get a Development key and call <code>/ping</code>."
        "</li><li>List plans and place a test order.</li><li>Play the cases you must handle: add"
        ' <code>"simulate": "awaiting_stock"</code> or <code>"insufficient_balance"</code> to a'
        " Development order.</li><li>Swap in your Production key. Nothing else changes.</li></ol>"
        "<h2>Calls</h2>" + "".join(_call(c) for c in calls) + _INSTALL_NOTE
        + "<h2>Order statuses</h2>"
        + _table(("Status", "Meaning"), [
            ("<code>delivered</code>", "The eSIM is issued: show it to the customer."),
            ("<code>awaiting_stock</code>", "Paid, but no matching eSIM was in stock. It is issued"
             " once stock arrives. Ask for the order again every few minutes, or cancel it."),
            ("<code>processing</code>", "Paid and being handled. Ask again in a few seconds."),
            ("<code>cancelled</code>", "Cancelled and paid back to the wallet."),
        ])
        + _errors([
            ("402", "<code>insufficient_balance</code>", "Top up the wallet, then send the order"
             " again with the same reference."),
            ("429", "<code>daily_limit_reached</code>", "The key's orders or spending for today"
             " (UTC) are used up. Whoever manages the key can raise the limit."),
            ("403", "<code>ip_not_allowed</code>, <code>scope_missing</code>",
             "Change the key's allowed addresses, or use a key with that scope."),
            ("409", "<code>reference_used</code>", "This reference bought another plan."),
            ("409", "<code>wallet_needed</code>, <code>identity_check_needed</code>,"
             " <code>plan_unavailable</code>", "The order can't be taken for this account or plan."
             " The message says why."),
            ("409", "<code>already_issued</code>, <code>cannot_cancel</code>",
             "The order can't be cancelled."),
        ])
    )  # fmt: skip


def _b2c(base: str) -> str:
    plan = (
        '{\n  "id": "9b1d…", "reference": "ORDER-1042", "status": "active",\n'
        '  "plan_id": "5f0c….FR", "plan_name": "France 5 GB", "iccid": "8944…",\n'
        '  "data_mb": 5120, "data_used_mb": 812.4, "data_left_mb": 4307.6,\n'
        '  "activated_at": "2026-12-28T10:00:00Z", "expires_at": "2027-01-27T10:00:00Z", ...\n}'
    )
    sell = [
        Call("GET", "/ping", "Check your key", "Also tells you which environment it is for."
             " <code>GET /account</code> gives your account's name and currency.",
             f'curl {base}/ping \\\n  -H "X-Api-Key: $B2C_KEY"',
             '{"ok": true, "environment": "sandbox", "key_name": "Our portal", ...}'),
        Call("GET", "/catalogues", "List your catalogues",
             "The ones you opened for B2C, with their countries and lowest price.",
             answer='[{"id": "5f0c…", "name": "Europe", "plans": 24, "countries": ["FR", ...],\n'
             '  "from_price": 4.5, "currency": "USD", ...}]'),
        Call("GET", "/plans?country=FR", "List plans",
             "<code>price</code> is the subscriber's price you set in the catalogue;"
             " <code>cost</code> is what the plan costs you. Narrow the list with"
             " <code>country</code> or <code>catalogue_id</code>. <code>GET /plans/{id}</code>"
             " gives one: ask it just before you take a payment, and don't sell a plan whose"
             " <code>available</code> is false.",
             answer='[{\n  "id": "5f0c….FR", "name": "France 5 GB", "catalogue": "Europe",\n'
             '  "data": "5 GB", "validity_days": 30, "countries": ["FR"],\n'
             '  "currency": "USD", "price": 9.9, "cost": 6.4,\n'
             '  "available": true, "unavailable_reason": null, ...\n}]'),
        Call("POST", "/assigned-plans", "Assign a plan after the payment",
             "Gives the subscriber the plan on an eSIM from your allotted stock."
             " <code>reference</code> is your own order number: sending it again returns the same"
             " plan and never assigns twice, so it is safe to retry after a timeout. Keep"
             " <code>plan.id</code>: it is the id for every later question. Send"
             " <code>iccid</code> to add the plan to an eSIM the subscriber already has.",
             f'curl {base}/assigned-plans \\\n  -H "X-Api-Key: $B2C_KEY" \\\n'
             '  -H "Content-Type: application/json" \\\n  -d \'{\n    "plan_id": "5f0c….FR",\n'
             '    "reference": "ORDER-1042",\n'
             '    "customer": {"email": "traveller@example.com", "first_name": "Asha"}\n  }\'',
             '{\n  "plan": {"id": "9b1d…", "status": "ready", "plan_name": "France 5 GB", ...},\n'
             '  "customer": {"email": "traveller@example.com", "first_name": "Asha", ...},\n'
             f'  "esim": {{"iccid": "8944…", "install": {_INSTALL}, ...}}\n}}'),
    ]  # fmt: skip
    follow = [
        Call("GET", "/details?email=traveller@example.com", "Get the details of a subscriber",
             "Send one of three. <code>email</code>: all their eSIMs, earlier ones too, with every"
             " plan. <code>iccid</code>: that eSIM and its plans. <code>id</code>: that one"
             " assigned plan and its eSIM.",
             answer='{\n  "customer": {"email": "traveller@example.com", ...},\n  "esims": [{\n'
             '    "iccid": "8944…", "status": "active", "active": true, "install": {...},\n'
             '    "plans": [{"id": "9b1d…", "plan_name": "France 5 GB", "status": "active", ...},\n'
             '              {"id": "c07a…", "plan_name": "Spain 1 GB", "status": "ready", ...}]\n'
             '  }],\n  "waiting": []\n}'),
        Call("GET", "/assigned-plans/{id}", "Get the status of a plan",
             "<code>GET /assigned-plans</code> lists the plans you assigned, newest first, with"
             " <code>reference</code>, <code>date</code>, or <code>from</code> and"
             " <code>to</code>.", answer=plan),
        Call("POST", "/assigned-plans/{id}/activate", "Start a plan",
             "For a plan that is <code>ready</code>: its days count from now. If you never call"
             " it, the plan starts by itself with the first usage the network reports."),
        Call("POST", "/assigned-plans/{id}/cancel", "Cancel a plan",
             "Only while it is <code>awaiting_stock</code>. What it took from your wallet goes"
             " back."),
        Call("GET", "/assigned-plans/{id}/usage", "Get the usage of a plan",
             "Totals and per country, for all time or for the days you ask for.",
             answer='{\n  "id": "9b1d…", "iccid": "8944…", "records": 41, "data_used_mb": 812.4,\n'
             '  "countries": [{"country": "FR", "data_used_mb": 812.4, ...}], ...\n}'),
        Call("GET", "/assigned-plans/{id}/cdrs", "Get the CDRs of a plan",
             "The network's usage records of this plan only, newest first. Two plans on one eSIM"
             " each have their own. <code>limit</code> is up to 500, with <code>offset</code>.",
             answer='[{"id": "e2f9…", "type": "data", "started_at": "2026-12-28T10:14:00Z",\n'
             '  "country": "FR", "network": "Orange", "data_mb": 12.5, ...}]'),
    ]  # fmt: skip
    stock = [
        Call(
            "GET",
            "/inventory",
            "Count your eSIMs",
            "How many are available, assigned, active and so on, and how many fit each open"
            " catalogue.",
            answer='{"total": 500, "available": 312, "assigned": 41, "active": 120, ...,\n'
            ' "catalogues": [{"id": "5f0c…", "name": "Europe", "available": 312}]}',
        ),
        Call(
            "GET",
            "/esims?active=false",
            "List your eSIMs",
            "<code>active</code> true or false gives the eSIMs subscribers were given that are"
            " in use now, or not. Also takes <code>status</code> and <code>email</code>. Page"
            " with <code>after</code> = the last ICCID you got.",
        ),
        Call(
            "GET",
            "/esims/{iccid}",
            "Get the status of an eSIM",
            "Its status, who has it, how to install it, and its plans.",
            answer='{"iccid": "8944…", "status": "active", "active": true,\n'
            ' "customer": {...}, "install": {...}, "plans": [...]}',
        ),
    ]
    money = [
        Call("GET", "/wallet", "Get your wallet balance",
             "What you have and what is free for new plans. Both environments show the real"
             " wallet; Development never changes it."),
        Call("GET", "/wallet/transactions?from=2026-12-01&to=2026-12-31", "List transactions",
             "One day with <code>date</code>, or a range with <code>from</code> and"
             " <code>to</code>, both days included. Page with <code>before</code> = the last id"
             " you got. <code>assigned_id</code> is the plan a movement paid for.",
             answer='[{"id": 8123, "created_at": "2026-12-28T10:00:00Z", "type": "sale",\n'
             '  "amount": -6.4, "balance_after": 193.6, "currency": "USD",\n'
             '  "assigned_id": "9b1d…", ...}]'),
    ]  # fmt: skip
    return (
        "<h1>B2C API guide</h1><p>For your own portal, website or app for subscribers. You take"
        " your subscriber's payment and keep their login. After a payment you ask us for the plan,"
        " and get an eSIM from your stock. Later you read everything about it by email, by ICCID"
        " or by id.</p>"
        "<h2>What is on sale</h2><p>Only the catalogues you opened for B2C, and only eSIMs"
        " allotted to your account.</p>"
        "<h2>Development and Production</h2><p>Both use the same address. The key decides.</p>"
        + _table(("", "Development", "Production"), [
            ("Key starts with", "<code>kk_b2c_test_</code>", "<code>kk_b2c_live_</code>"),
            ("Plans and prices", "Your real ones", "Your real ones"),
            ("Money", "Nothing is charged", "If your account uses a prepaid wallet, the plan's"
             " <code>cost</code> is taken from it. Otherwise you are billed for activation and"
             " usage"),
            ("eSIMs", "Made up: they can't be installed", "Real, from your allotted stock"),
            ("Usage", "Three made-up records once a plan is started", "From the network's files"),
            ("Emails", "None", "Only with <code>email_customer</code>"),
        ])
        + f"<p>Address:</p>{_pre(base)}"
        "<p>Send the key in the <code>X-Api-Key</code> header. Dates are days in UTC.</p>"
        "<h2>Keep the key safe</h2><ul><li>Call from your server only. The key opens every"
        " subscriber of your account, so a call from a web page is refused.</li><li>Check on your"
        " side who is signed in before you show details: we don't know your logins.</li><li>Have"
        " your servers' addresses put on the key's list, and a daily limit set, before you go"
        " live.</li><li>Production keys last at most a year. When a key is rolled, the old one can"
        " keep working for up to 7 days.</li><li>If a key may have leaked, stop it at once under"
        " API access.</li></ul>"
        "<h2>Start in four steps</h2><ol><li>Get a Development key and call <code>/ping</code>."
        "</li><li>List plans, assign one, start it, and read its details, usage and CDRs.</li>"
        '<li>Play the cases you must handle: add <code>"simulate": "awaiting_stock"</code> or'
        ' <code>"insufficient_balance"</code> when you assign a plan.</li><li>Swap in your'
        " Production key. Nothing else changes.</li></ol>"
        "<h2>Sell a plan</h2>" + "".join(_call(c) for c in sell) + _INSTALL_NOTE
        + "<h2>Follow a subscriber</h2>" + "".join(_call(c) for c in follow)
        + "<h2>Your eSIMs</h2>" + "".join(_call(c) for c in stock)
        + "<h2>Your wallet</h2>" + "".join(_call(c) for c in money)
        + "<h2>Plan statuses</h2>"
        + _table(("Status", "Meaning"), [
            ("<code>processing</code>", "Being handled. Ask again in a few seconds."),
            ("<code>awaiting_stock</code>", "No eSIM of yours fits. It is assigned by itself once"
             " stock is allotted."),
            ("<code>ready</code>", "On an eSIM, not started yet."),
            ("<code>active</code>", "In use: its days are counting."),
            ("<code>expired</code>", "Its days are over."),
            ("<code>suspended</code>, <code>cancelled</code>", "Paused, or ended early."),
            ("<code>identity_check</code>", "Sold in the hosted shop and waiting for approval."),
        ])
        + _errors([
            ("402", "<code>insufficient_balance</code>", "Top up the wallet, then send the same"
             " request again."),
            ("403", "<code>server_only</code>", "The call came from a web page. Make it from your"
             " server."),
            ("403", "<code>ip_not_allowed</code>", "Change the key's allowed addresses."),
            ("404", "<code>esim_not_found</code>", "This subscriber has no eSIM with that ICCID."),
            ("409", "<code>reference_used</code>", "This reference assigned another plan, or to"
             " another subscriber."),
            ("409", "<code>plan_unavailable</code>, <code>identity_check_needed</code>,"
             " <code>esim_cannot_take_plan</code>, <code>customer_blocked</code>",
             "The plan can't be given. The message says why."),
            ("409", "<code>cannot_activate</code>, <code>already_issued</code>,"
             " <code>cannot_cancel</code>", "The plan's status doesn't allow it."),
            ("422", "<code>invalid_dates</code>, <code>one_search_needed</code>,"
             " <code>invalid_phone</code>", "Fix the field."),
            ("429", "<code>daily_limit_reached</code>", "The key's plans or spending for today"
             " (UTC) are used up. Whoever manages the key can raise the limit."),
        ])
    )  # fmt: skip


def page(api: str, base_url: str) -> str:
    body = (_b2c if api == "b2c" else _b2b)(escape(base_url, quote=True))
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{'B2C' if api == 'b2c' else 'B2B'} API guide</title><style>{_CSS}</style></head>"
        f"<body><main>{body}</main></body></html>"
    )
