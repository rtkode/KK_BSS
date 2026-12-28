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
        " your prepaid wallet, and follow their usage. If customers should pay on your website"
        " through our checkout, use the B2C API, which has its own keys and guide.</p>"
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
    calls = [
        Call("GET", "/ping", "Check your key", "Also tells you which environment it is for.",
             f'curl {base}/ping -H "X-Api-Key: $B2C_KEY"',
             '{"ok": true, "environment": "sandbox", "key_name": "My website", ...}'),
        Call("GET", "/store", "Read the store",
             "The currency, whether checkout is open, and <code>customer_form</code>: the fields,"
             " identity documents and terms your checkout must ask for, per kind of plan."),
        Call("GET", "/destinations", "List destinations",
             "Each country on sale, how many plans it has and the lowest price.",
             answer='[{"code": "FR", "name": "France", "plans": 6, "from_price": 4.5,'
             ' "currency": "USD", ...}]'),
        Call("GET", "/plans?country=FR", "List plans",
             "Leave out <code>country</code> for all plans. <code>GET /plans/{id}</code> gives one"
             " with the countries it covers. Don't offer a plan whose <code>in_stock</code> is"
             " false: its checkout is refused.",
             f'const r = await fetch("{base}/plans?country=FR", {{\n'
             '  headers: { "X-Api-Key": B2C_KEY },\n});\nconst plans = await r.json();',
             '[{"id": "5f0c….FR", "name": "France 5 GB", "data": "5 GB", "validity_days": 30,\n'
             '  "price": 9.9, "currency": "USD", "in_stock": true, ...}]'),
        Call("POST", "/quote", "Price a plan with a promo code",
             "Without <code>code</code> you get the best offer running now, the same as checkout"
             " applies. <code>final</code> is the price to pay.",
             '{"plan_id": "5f0c….FR", "code": "SUMMER10"}',
             '{"ok": true, "price": 9.9, "discount": 0.99, "final": 8.91, "currency": "USD", ...}'),
        Call("POST", "/checkout", "Start a checkout",
             "Send the customer's browser to <code>checkout_url</code> to pay. Keep"
             " <code>order_id</code> and <code>key</code>. <code>return_url</code> must be on one"
             " of the key's websites; the customer comes back to it with"
             " <code>?order=…&amp;key=…</code> added, and <code>&amp;cancelled=1</code> if they"
             " gave up. From your own server, add <code>customer_ip</code> so country rules look"
             " at the customer and not at your server.",
             '{\n  "plan_id": "5f0c….FR",\n  "email": "traveller@example.com",\n'
             '  "return_url": "https://www.your-shop.com/thank-you",\n'
             '  "customer": {"first_name": "Asha", "last_name": "Verma"},\n'
             '  "accept_terms": true\n}',
             '{"order_id": "9b1d…", "key": "u3Xk…", "number": "ACME-7K3M9Q",\n'
             ' "checkout_url": "https://checkout…"}'),
        Call("GET", "/orders/{order_id}?key={key}", "Show the order and the eSIM",
             "Call it on your return page. Being sent back doesn't prove the payment: trust only"
             " <code>status</code>. Keep the key private to the customer, because whoever has it"
             " can install the eSIM.",
             answer='{\n  "status": "paid", "delivery": "delivered", "number": "ACME-7K3M9Q",\n'
             f'  "iccid": "8944…", "install": {_INSTALL},\n'
             '  "usage": {"data_mb": 5120, "data_used_mb": null, ...}, ...\n}'),
    ]  # fmt: skip
    esim = (
        '{\n  "iccid": "8944…", "status": "active", "install": {...},\n  "plans": [{\n'
        '    "id": "c41e…", "plan_name": "France 5 GB", "status": "active",\n'
        '    "data_mb": 5120, "data_used_mb": 812.4, "validity_days": 30,\n'
        '    "activated_at": "2026-12-28T10:00:00Z", "expires_at": "2027-01-27T10:00:00Z", ...\n'
        '  }],\n  "customer": {"email": "traveller@example.com", "first_name": "Asha", ...}\n}'
    )
    mine = [
        Call("POST", "/customer/code", "Email a sign-in code",
             "The answer is the same whether or not you know the email. In Development nothing is"
             " emailed and the code comes back as <code>test_code</code>.",
             '{"email": "traveller@example.com"}', '{"sent": true}'),
        Call("POST", "/customer/verify", "Sign in with the code",
             "Keep <code>token</code> for this customer only. It ends after 30 days, or 7 days"
             " without use. A new email creates the customer.",
             '{"email": "traveller@example.com", "code": "482913"}',
             '{"token": "p0Zr…", "created": false, "customer": {...}}'),
        Call("GET", "/customer", "Read the customer's details",
             "Name, phone, email choice and identity check."
             " <code>PUT /customer</code> changes the name, phone or email choice.",
             f'curl {base}/customer -H "X-Api-Key: $B2C_KEY" \\\n'
             '  -H "Authorization: Bearer $CUSTOMER_TOKEN"',
             '{"email": "traveller@example.com", "first_name": "Asha", "last_name": "Verma",\n'
             ' "phone": "+44 7700 900123", "marketing_opt_in": false, "identity_check": "none"}'),
        Call("GET", "/customer/orders", "List the customer's orders",
             "Newest first. Open one with its <code>id</code> and <code>key</code>."),
        Call("GET", "/esims", "List the customer's eSIMs",
             "Every eSIM the customer holds, in the same form as the next call."),
        Call("GET", "/esims/{iccid}", "Look up an eSIM by ICCID",
             "Its status, how to install it, each plan's usage and dates, and the customer. Only"
             " the customer who holds the eSIM can see it. <code>data_used_mb</code> comes from"
             " the network's usage records, so it can lag, and is null until there are any.",
             answer=esim),
        Call("POST", "/esims/{iccid}/plans/{plan_id}/activate", "Activate a plan",
             "Starts a plan whose status is <code>ready</code>: its days count from now, and this"
             " can't be undone. Call it when the customer starts using the eSIM, not at purchase."
             " It answers with the eSIM. Calling it again changes nothing."),
        Call("POST", "/esims/{iccid}/resend", "Email the QR code again",
             "Goes to the customer's own address only.", answer='{"sent": true}'),
    ]  # fmt: skip
    return (
        "<h1>B2C API guide</h1><p>For your own storefront, website or app: show your plans, take"
        " payment on your payment page, and give the customer their eSIM. If you collect the money"
        " yourself and only need eSIMs, use the B2B API, which has its own keys and guide.</p>"
        "<h2>What is on sale</h2><p>Only the catalogues opened for B2C, and only eSIMs allotted to"
        " your account. When your allotted stock runs out, plans show <code>in_stock</code> false"
        " and checkout is refused until more is allotted.</p>"
        "<h2>Development and Production</h2><p>Both use the same address. The key decides.</p>"
        + _table(("", "Development", "Production"), [
            ("Key starts with", "<code>kk_b2c_test_</code>", "<code>kk_b2c_live_</code>"),
            ("Plans and prices", "Your real ones", "Your real ones"),
            ("Payment", "A test page with Pay, Decline and Cancel", "Your own payment page"),
            ("eSIMs", "Made up: they can't be installed", "Real, from your allotted stock"),
            ("Emails", "None", "Order and QR code emails in your branding"),
            ("Websites", "The key's websites, and <code>localhost</code>",
             "The key's websites only"),
        ])
        + f"<p>Address:</p>{_pre(base)}"
        "<p>Send the key in the <code>X-Api-Key</code> header. It may be used in a web page,"
        " because by itself it can only sell, and browsers can only use it from the websites on"
        " its list."
        "</p><h2>Start in four steps</h2><ol><li>Get a Development key and call"
        " <code>/ping</code> from your page on localhost.</li><li>Show plans, then start a"
        " checkout.</li><li>On the test payment page, try Pay, Decline and Cancel, and show the"
        " order when the customer is back.</li><li>Swap in your Production key. Nothing else"
        " changes.</li></ol><h2>Calls</h2>" + "".join(_call(c) for c in calls) + _INSTALL_NOTE
        + "<h2>Customers and their eSIMs</h2><p>The key alone never opens a customer's data,"
        " because anyone can read it in your page. The customer signs in with a code sent to their"
        " email, and you send the token you get as <code>Authorization: Bearer …</code>, together"
        " with the key.</p><p><b>To add a plan to an eSIM the customer already has</b>, send its"
        " <code>iccid</code> in <code>/checkout</code> with the customer's token. The plan must be"
        " from the same network supplier as the eSIM.</p>" + "".join(_call(c) for c in mine)
        + "<h2>Order statuses</h2>"
        + _table(("Field", "Values"), [
            ("<code>status</code>", "<code>pending</code>, <code>paid</code>, <code>failed</code>,"
             " <code>expired</code> (not paid in time), <code>refunded</code>"),
            ("<code>delivery</code>", "Once paid: <code>processing</code>,"
             " <code>identity_check</code> (waiting for approval), <code>awaiting_stock</code>,"
             " <code>delivered</code>, <code>cancelled</code>"),
        ])
        + _errors([
            ("403", "<code>website_not_allowed</code>", "Add the website to the key."),
            ("401", "<code>signed_out</code>", "Sign the customer in again."),
            ("403", "<code>customers_off</code>", "Ask your account manager to switch on customer"
             " accounts."),
            ("409", "<code>cannot_activate</code>", "The plan is not in the <code>ready</code>"
             " status."),
            ("422", "<code>wrong_code</code>", "Show the message, or send a new code."),
            ("409", "<code>out_of_stock</code>, <code>plan_unavailable</code>",
             "Offer the customer another plan."),
            ("409", "<code>checkout_closed</code>", "The account's payment gateway isn't ready."),
            ("422", "<code>checkout_refused</code>", "Show the message to the customer: a field, a"
             " promo code or an identity detail needs fixing."),
            ("422", "<code>return_url_not_allowed</code>, <code>invalid_customer_ip</code>",
             "Fix the field."),
            ("502", "<code>checkout_refused</code>", "The payment page couldn't be opened. Try"
             " again shortly."),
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
