"""An MVNO partner with an open shop, and a payment provider that keeps its state."""

from __future__ import annotations

import json
import threading
import urllib.parse
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from sqlalchemy import select

from app.models import MvnoCharge, MvnoSim, MvnoSubscription
from app.models.base import utcnow
from app.modules.mvno import store
from app.services import mvno_billing
from tests.conftest import Session, sign_in_new_user
from tests.test_customers import _shop
from tests.test_inventory import iccid
from tests.test_payments import GOOD, LIVE
from tests.test_storefronts import PARTNERS, STORE
from tests.test_supply_types import _types
from tests.test_tokens import _event, _sign_in

API = "/api/v1/mvno"
MAIL = "ann@example.com"
ADDRESS = {"name": "Ann Lee", "line1": "1 Main St", "city": "Leeds", "postcode": "LS1 1AA",
           "country": "GB"}  # fmt: skip


class Provider:
    """The parts of Stripe that subscriptions use: payment pages, payments and saved cards."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, list[str]]]] = []
        self.sessions: dict[str, dict[str, Any]] = {}
        self.payments: dict[str, dict[str, Any]] = {}
        self.refuse: str | None = None  # why the saved card is refused
        self.down = False
        self.n = 0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_: Any) -> None:
                pass

            def _handle(self, method: str) -> None:
                n = int(self.headers.get("Content-Length") or 0)
                form = urllib.parse.parse_qs(self.rfile.read(n).decode()) if n else {}
                path = self.path.split("?")[0]
                key = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
                code, body = fake.answer(method, path, form, key)
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                self._handle("GET")

            def do_POST(self) -> None:
                self._handle("POST")

            def do_DELETE(self) -> None:
                self._handle("DELETE")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def answer(self, method: str, path: str, form: dict[str, list[str]],
               key: str) -> tuple[int, dict[str, Any]]:  # fmt: skip
        self.calls.append((method, path, form))
        if key not in (GOOD, LIVE):
            return 401, {"error": {"message": "Invalid API Key provided"}}
        if path == "/v1/account":
            return 200, {"id": "acct_1", "country": "NL", "default_currency": "usd",
                         "charges_enabled": True, "details_submitted": True,
                         "business_profile": {"name": "Wanderly"}}  # fmt: skip
        if path == "/v1/webhook_endpoints":
            return 200, {"id": "we_1", "secret": "whsec_fake_signing_0001"}
        if self.down:
            return 503, {"error": {"message": "Down"}}
        parts = path.split("/")[2:]
        if parts[0] == "checkout":
            return self._checkout(method, parts[2:], form)
        if parts[0] == "payment_intents":
            return self._payment(method, parts[1:], form)
        if parts[0] == "setup_intents":
            return 200, {"id": parts[1], "payment_method": "pm_new", "customer": "cus_1"}
        if parts[0] == "payment_methods":
            last = "1881" if parts[1] == "pm_new" else "4242"
            return 200, {"id": parts[1], "card": {"brand": "visa", "last4": last,
                                                  "exp_month": 4, "exp_year": 2031}}  # fmt: skip
        return 404, {"error": {"message": "Unrecognized request URL"}}

    def _checkout(self, method: str, rest: list[str],
                  form: dict[str, list[str]]) -> tuple[int, dict[str, Any]]:  # fmt: skip
        if not rest:
            self.n += 1
            sid = f"cs_{self.n}"
            self.sessions[sid] = {
                "id": sid, "url": f"https://checkout.stripe.test/c/pay/{sid}", "status": "open",
                "payment_status": "unpaid", "form": form,
                "metadata": {k[9:-1]: v[0] for k, v in form.items() if k.startswith("metadata[")},
            }  # fmt: skip
            return 200, self.sessions[sid]
        s = self.sessions[rest[0]]
        if rest[1:] == ["expire"]:
            if s["status"] != "open":
                return 400, {"error": {"message": "Only open sessions can be expired"}}
            s["status"] = "expired"
        return 200, s

    def _payment(self, method: str, rest: list[str],
                 form: dict[str, list[str]]) -> tuple[int, dict[str, Any]]:  # fmt: skip
        if not rest:
            self.n += 1
            p = {"id": f"pi_{self.n}", "status": "requires_confirmation", "form": form,
                 "payment_method": None}  # fmt: skip
            self.payments[str(p["id"])] = p
            return 200, p
        p = self.payments[rest[0]]
        if rest[1:] == ["confirm"]:
            if self.refuse:
                p["status"] = "requires_payment_method"
                return 402, {"error": {"message": self.refuse, "code": "card_declined"}}
            p["status"] = "succeeded"
        return 200, p

    def pay(self, url: str) -> dict[str, Any]:
        """The customer finishes a payment (or card) page."""
        s = self.sessions[url.rsplit("/", 1)[1]]
        assert s["status"] == "open", "the page is closed"
        s["status"], s["customer"] = "complete", "cus_1"
        if s["form"]["mode"] == ["setup"]:
            s["setup_intent"], s["payment_status"] = "seti_1", "no_payment_required"
        else:
            self.n += 1
            pid = f"pi_{self.n}"
            self.payments[pid] = {"id": pid, "status": "succeeded", "payment_method": "pm_first"}
            s["payment_status"], s["payment_intent"] = "paid", pid
        return {k: v for k, v in s.items() if k != "form"}

    def confirms(self) -> int:
        return sum(1 for _, p, _ in self.calls if p.endswith("/confirm"))


class Post:
    """Every email that would go out."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, str]]] = []

    def __call__(self, tenant_id: Any, key: str, recipients: list[tuple[str, str]],
                 values: dict[str, str] | None = None) -> bool:  # fmt: skip
        self.sent.append((key, dict(values or {})))
        return True

    def keys(self) -> list[str]:
        """The subscriptions' own emails, in order (setting up the partner sends others)."""
        pre = "customer_mvno_"
        return [k.removeprefix(pre) for k, _ in self.sent if k.startswith(pre)]

    def last(self, key: str) -> dict[str, str]:
        return next(v for k, v in reversed(self.sent) if k == f"customer_mvno_{key}")


def package(sid: str, code: str = "UK2", **over: Any) -> dict[str, Any]:
    return {"supplier_id": sid, "code": code, "name": f"UK {code}", "countries": ["GB"],
            "currency": "USD", "costs": {"1": 10, "12": 100}, "data_mb": 2048,
            "voice_minutes": 100, "sms_count": 200, **over}  # fmt: skip


ROAMING = {"currency": "USD", "rows": [
    {"country_iso2": "FR", "data_mb": "0.01", "call_out": "0.20", "call_in": "0.05", "sms": "0.04"},
    {"country_iso2": "TR", "data_mb": "0.02", "call_out": "0.50"},
]}  # fmt: skip


def lines(pkg: str, one: float = 20, year: float = 20) -> list[dict[str, Any]]:
    return [{"package_id": pkg, "term": 1, "margin_type": "percent", "margin_value": one},
            {"package_id": pkg, "term": 12, "margin_type": "percent", "margin_value": year},
            ]  # fmt: skip


def plans_body(pkg: str, **over: Any) -> dict[str, Any]:
    return {
        "status": "live", "currency": "USD", "title": "SIM plans", "intro": None,
        "roaming_margin": 50, "show_roaming": True, "allow_esim": True, "allow_psim": True,
        "allow_port_in": True, "confirm_live": True,
        "plans": [{"package_id": pkg, "name": "Starter", "tagline": "2 GB a month",
                   "popular": True, "active": True,
                   "prices": {"1": {"type": "price", "value": 20},
                              "12": {"type": "percent", "value": 50}}}],
        **over,
    }  # fmt: skip


def sim_file(first: int, count: int, form: str = "eSIM") -> bytes:
    rows = ["ICCID,MSISDN,SIM Type,Activation Code,PIN1,PUK1"]
    for i in range(first, first + count):
        code = f"LPA:1$smdp.example.com$M{i}" if form == "eSIM" else ""
        rows.append(f"{iccid(i)},+4477009{i:05d},{form},{code},1234,{10000000 + i}")
    return "\n".join(rows).encode()


def load_sims(admin: Session, sid: str, first: int, count: int, form: str = "eSIM",
              **data: Any) -> Any:  # fmt: skip
    return admin.post(f"{API}/sims/import", data={"supplier_id": sid, "apply": "true", **data},
                      files={"file": ("sims.csv", sim_file(first, count, form), "text/csv")},
                      )  # fmt: skip


def make_mvno(admin: Session, pid: str, sid: str) -> None:
    """The partner sells MVNO as well as travel, on a supplier that offers both."""
    r = _types(admin, sid, ["travel", "local"])
    assert r.status_code == 200, r.text
    d = admin.get(f"{PARTNERS}/{pid}").json()
    r = admin.put(f"{PARTNERS}/{pid}/basics", json={
        "business_types": ["mvno", "travel", "retail"], "name": d["name"],
        "code": d["profile"]["code"]})  # fmt: skip
    assert r.status_code == 200, r.text


def market(admin: Session, sims: int = 5) -> dict[str, Any]:
    """A shop that sells both travel eSIMs and MVNO plans."""
    shop = _shop(admin)
    pid, sid = shop["pid"], shop["sid"]
    make_mvno(admin, pid, sid)
    r = admin.post(f"{API}/packages", json=package(sid))
    assert r.status_code == 201, r.text
    pkg = r.json()["id"]
    r = admin.put(f"{API}/suppliers/{sid}/roaming", json=ROAMING)
    assert r.status_code == 200, r.text
    r = admin.put(f"{API}/rate-cards/{pid}", json={
        "currency": "USD", "status": "active", "roaming_margin": 20, "lines": lines(pkg),
        "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    r = admin.put(f"{API}/plans", params={"tenant_id": pid}, json=plans_body(pkg))
    assert r.status_code == 200, r.text
    if sims:
        r = load_sims(admin, sid, 1, sims)
        assert r.status_code == 200, r.text
    return {**shop, "pkg": pkg, "plan": r.json().get("plans", [{}])[0].get("id")
            if not sims else admin.get(f"{API}/plans", params={"tenant_id": pid})
            .json()["plans"][0]["id"]}  # fmt: skip


def partner_user(admin: Session, pid: str, role: str) -> Session:
    roles = admin.get("/api/v1/roles", params={"tenant_id": pid}).json()
    rid = next(r["id"] for r in roles if r["key"] == role)
    email = f"{role.replace('_', '-')}@nova.example.com"
    r = admin.post("/api/v1/users", json={
        "email": email, "full_name": "Nova Person", "tenant_id": pid, "role_ids": [rid],
    })  # fmt: skip
    assert r.status_code == 201, r.text
    return sign_in_new_user(admin.client, email, r.json()["temporary_password"])


class Shopper:
    """A customer signed in at the shop."""

    def __init__(self, admin: Session, shop: dict[str, Any], stripe: Provider, monkeypatch: Any,
                 email: str = MAIL) -> None:  # fmt: skip
        self.c, self.shop, self.stripe = admin.client, shop, stripe
        self.head = _sign_in(admin.client, shop["slug"], email, monkeypatch)
        self.base = f"{STORE}/stores/{shop['slug']}"

    def subscribe(self, **over: Any) -> Any:
        body = {"plan_id": self.shop["plan"], "term": 1, "form": "esim", "auto_debit": False,
                "customer": {"first_name": "Ann", "last_name": "Lee"}, "accept_terms": True,
                **over}  # fmt: skip
        return self.c.post(f"{self.base}/mvno/subscribe", json=body, headers=self.head)

    def buy(self, **over: Any) -> str:
        r = self.subscribe(**over)
        assert r.status_code == 200, r.text
        self.finish(r.json()["checkout_url"])
        return str(r.json()["subscription_id"])

    def finish(self, url: str) -> None:
        """Pay the page; the provider tells us with its webhook."""
        obj = self.stripe.pay(url)
        r = self.c.post(f"/store-api/v1/payments/webhooks/stripe/{self.shop['tg']}",
                        **_event(self.shop, "checkout.session.completed", obj))  # fmt: skip
        assert r.status_code == 200, r.text

    def do(self, sub: str, what: str = "", **body: Any) -> Any:
        url = f"{self.base}/account/subscriptions/{sub}" + (f"/{what}" if what else "")
        return self.c.post(url, json=body, headers=self.head)

    def mine(self) -> list[dict[str, Any]]:
        r = self.c.get(f"{self.base}/account/subscriptions", headers=self.head)
        assert r.status_code == 200, r.text
        return list(r.json())


class Clock:
    """Moves the subscriptions' clock, and runs a round of the worker at that time."""

    def __init__(self, admin: Session, monkeypatch: Any, post: Post) -> None:
        self.app: Any = admin.client.app
        self.now = utcnow()
        self.post = post
        for module in (mvno_billing, store):
            monkeypatch.setattr(module, "utcnow", lambda: self.now)

    def to(self, when: datetime) -> None:
        self.now = when
        with self.app.state.database.session() as db:
            mvno_billing.run(db, self.app.state.settings, self.post, "https://x.example.com")

    def days_to_end(self, sub: str, days: float) -> None:
        self.to(self.end(sub) - timedelta(days=days))

    def end(self, sub: str) -> datetime:
        s = self.sub(sub)
        assert s.period_end is not None
        return mvno_billing.as_utc(s.period_end)

    def sub(self, sub: str) -> MvnoSubscription:
        with self.app.state.database.session() as db:
            s = db.get(MvnoSubscription, sub)
            assert s is not None
            db.expunge(s)
            return s  # type: ignore[no-any-return]

    def bills(self, sub: str) -> list[MvnoCharge]:
        with self.app.state.database.session() as db:
            rows = list(db.scalars(select(MvnoCharge).where(MvnoCharge.subscription_id == sub)
                                   .order_by(MvnoCharge.created_at, MvnoCharge.number)
                                   ))  # fmt: skip
            for r in rows:
                db.expunge(r)
            return rows

    def sim(self, sub: str) -> MvnoSim | None:
        with self.app.state.database.session() as db:
            s = db.get(MvnoSubscription, sub)
            sim = db.get(MvnoSim, s.sim_id) if s and s.sim_id else None
            if sim is not None:
                db.expunge(sim)
            return sim
