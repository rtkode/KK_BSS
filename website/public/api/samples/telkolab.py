"""telko.lab library for Python, version 1.0.0. One file, nothing to install. Python 3.9 or later.

For your server only: never ship it, or the key, in an app.
Guides: https://telkolab.com/APIs/Documentation
A search word that is a reserved word in Python gets a line behind it: from_="2026-12-01".
"""

import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request


class TelkolabError(Exception):
    """An answer that is not a success. Build on code. request_id helps us to find the call."""

    def __init__(self, status, code, message, request_id=None, detail=None):
        super().__init__(message)
        self.status, self.code, self.request_id, self.detail = status, code, request_id, detail


def _part(value):
    if value is None or value == "":
        raise ValueError("An id is missing.")
    return urllib.parse.quote(str(value), safe="")


class _Stay(urllib.request.HTTPRedirectHandler):
    """The key never follows a redirect to another address."""

    def redirect_request(self, *args, **kwargs):
        return None


class _Client:
    _path = _header = _before = ""

    def __init__(self, address, key, timeout=30, retries=3):
        """address: from the page where you made the key. timeout in seconds.
        retries: how often to try again after a lost connection, a 429 or a 5xx."""
        if not address or not key:
            raise ValueError("Give the address and the key.")
        url = urllib.parse.urlsplit(address)
        if url.scheme != "https" and url.hostname not in ("localhost", "127.0.0.1"):
            raise ValueError("The address must start with https://")
        self.base = f"{url.scheme}://{url.netloc}{self._path}"
        self.timeout, self.retries = timeout, retries
        self._heads = {self._header: self._before + key, "Accept": "application/json", "User-Agent": "telkolab-python/1.0.0"}
        self._web = urllib.request.build_opener(_Stay)

    def call(self, method, path, query=None, body=None):
        """Every call can be sent again safely: an order with the same reference is made once."""
        words = {k.rstrip("_"): str(v).lower() if isinstance(v, bool) else v for k, v in (query or {}).items() if v is not None}
        url = self.base + path + ("?" + urllib.parse.urlencode(words) if words else "")
        heads, sends = dict(self._heads), None
        if body is not None:
            heads["Content-Type"], sends = "application/json", json.dumps(body).encode()
        turn = 0
        while True:
            last = turn >= self.retries
            try:
                with self._web.open(urllib.request.Request(url, sends, heads, method=method), timeout=self.timeout) as answer:
                    status, seen, text = answer.status, answer.headers, answer.read()
            except urllib.error.HTTPError as error:
                status, seen, text = error.code, error.headers, error.read()
            except (OSError, http.client.HTTPException):
                if last:
                    raise
                time.sleep(0.5 * 2**turn)
                turn += 1
                continue
            try:
                data, known = json.loads(text), True
            except ValueError:
                data, known = None, False  # not from the API
            if 200 <= status < 300 and known:
                return data
            said = data if isinstance(data, dict) else {}
            error = said.get("error") or {}
            code = error.get("code") or ("detail" if said.get("detail") else "http_error")
            if not last and ((status == 429 and code != "daily_limit_reached") or status >= 500):
                pause = seen.get("Retry-After", "")
                time.sleep(int(pause) if pause.isdigit() else 0.5 * 2**turn)
                turn += 1
                continue
            raise TelkolabError(status, code, error.get("message") or f"The API answered {status}.", seen.get("X-Request-Id"), said.get("detail"))


class B2B(_Client):
    """The B2B API. You charge your customers yourself. Your system buys each plan from your prepaid wallet."""

    _path, _header, _before = "/partner-api/v1", "Authorization", "Bearer "

    def ping(self):
        """Says whether the key works and which environment it belongs to."""
        return self.call("GET", "/ping")

    def account(self):
        """The account behind the key, and what the key may do."""
        return self.call("GET", "/account")

    def wallet(self):
        """What is left for new orders. Read it on a timer to warn yourself in time."""
        return self.call("GET", "/wallet")

    def plans(self, **query):
        """Every plan you can buy, cheapest first."""
        return self.call("GET", "/plans", query=query)

    def plan(self, plan_id):
        """One plan and its price now. A last check before you buy."""
        return self.call("GET", f"/plans/{_part(plan_id)}")

    def place_order(self, body):
        """Buys one plan for one customer and takes the price from your wallet."""
        return self.call("POST", "/orders", body=body)

    def order(self, order_id):
        """The order as it is now. Read it until it is delivered or cancelled."""
        return self.call("GET", f"/orders/{_part(order_id)}")

    def orders(self, **query):
        """Your orders, newest first, or the one with your own reference."""
        return self.call("GET", "/orders", query=query)

    def cancel(self, order_id):
        """Stops an order that still waits for stock. The money goes back to the wallet."""
        return self.call("POST", f"/orders/{_part(order_id)}/cancel")

    def esim(self, iccid):
        """The state of an eSIM, its plans and what was used."""
        return self.call("GET", f"/esims/{_part(iccid)}")

    def transactions(self, **query):
        """Every movement of the wallet, newest first, to match with your books."""
        return self.call("GET", "/wallet/transactions", query=query)


class B2C(_Client):
    """The B2C API. You run your own portal, take the payment and keep your subscribers’ logins. We give each one their eSIM and plan."""

    _path, _header, _before = "/store-api/b2c/v1", "X-Api-Key", ""

    def ping(self):
        """Says whether the key works and which environment it belongs to."""
        return self.call("GET", "/ping")

    def account(self):
        """The account behind the key, and its currency."""
        return self.call("GET", "/account")

    def catalogues(self):
        """The catalogues you opened for B2C."""
        return self.call("GET", "/catalogues")

    def plans(self, **query):
        """The plans on sale, for one country, for one catalogue or for all."""
        return self.call("GET", "/plans", query=query)

    def plan(self, plan_id):
        """Ask this just before you take the payment, so nobody pays for a plan you cannot give."""
        return self.call("GET", f"/plans/{_part(plan_id)}")

    def assign(self, body):
        """After a successful payment, gives the subscriber the plan and answers with the eSIM."""
        return self.call("POST", "/assigned-plans", body=body)

    def activate(self, id):
        """Starts the days of a plan that is ready."""
        return self.call("POST", f"/assigned-plans/{_part(id)}/activate")

    def cancel(self, id):
        """Stops a plan that still waits for stock. What it took from your wallet goes back."""
        return self.call("POST", f"/assigned-plans/{_part(id)}/cancel")

    def details(self, **query):
        """A subscriber with their eSIMs and plans. Ask by email, by ICCID or by id."""
        return self.call("GET", "/details", query=query)

    def assigned(self, id):
        """One assigned plan as it is now."""
        return self.call("GET", f"/assigned-plans/{_part(id)}")

    def assigned_list(self, **query):
        """The plans you assigned, newest first, or the one with your own order number."""
        return self.call("GET", "/assigned-plans", query=query)

    def usage(self, id, **query):
        """What was used on one plan, in total and for each country."""
        return self.call("GET", f"/assigned-plans/{_part(id)}/usage", query=query)

    def cdrs(self, id, **query):
        """The network’s usage records of this plan only. Another plan on the same eSIM has its own."""
        return self.call("GET", f"/assigned-plans/{_part(id)}/cdrs", query=query)

    def inventory(self):
        """How many eSIMs you have in each state, and how many fit each catalogue."""
        return self.call("GET", "/inventory")

    def esims(self, **query):
        """Your eSIMs by ICCID. With active, only the ones subscribers were given: in use now, or not."""
        return self.call("GET", "/esims", query=query)

    def esim(self, iccid):
        """Its status, who has it, how to install it and its plans."""
        return self.call("GET", f"/esims/{_part(iccid)}")

    def wallet(self):
        """What is left for new plans. Read it on a timer to warn yourself in time."""
        return self.call("GET", "/wallet")

    def transactions(self, **query):
        """Every movement of the wallet on one day, in a range of days, or all of them."""
        return self.call("GET", "/wallet/transactions", query=query)
