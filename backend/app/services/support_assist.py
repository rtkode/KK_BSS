"""The ticket assistant: what a complaint is about, and how to fix it.

Everything here is worked out from the account's own data, without AI:

- `classify` puts a customer's message in a category (network, data, eSIM / QR code, billing,
  ...) from the words in it, and `urgency` reads how pressing it is.
- `diagnose` looks at the ticket's customer: their eSIMs (status, where they work, data left,
  when they end), where the customer is now, the networks we have there, their orders and
  payments, and other tickets. It returns the facts an agent needs at a glance and a ranked list
  of suggested fixes. Each suggestion can carry one-click actions (send the eSIM email again,
  issue the eSIM, send the how-to guide, switch a paused plan back on), a reply the agent can
  send as it is, plans to offer, or help articles.
- Suggestions that fixed similar tickets before (the `fix_key` saved when a ticket is resolved)
  and got good ratings rank higher: the assistant learns what works for each account.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    Customer,
    CustomerService,
    GeoCountry,
    GeoNetwork,
    KnowledgeArticle,
    StoreOrder,
    SupplierRate,
    SupplierRateCard,
    SupportCategory,
    SupportTicket,
)
from app.models.base import utcnow
from app.services import fulfilment as ful
from app.services import service_bot as sb

# ---------------------------------------------------------------- what it is about

KIND_WORDS: dict[str, tuple[str, ...]] = {
    "network": (
        "no signal",
        "no network",
        "no service",
        "coverage",
        "roaming",
        "cant connect",
        "can't connect",
        "cannot connect",
        "not connecting",
        "wont connect",
        "sos only",
        "emergency calls only",
        "no bars",
        "network",
        "signal",
        "operator",
        "carrier",
        "senal",
        "cobertura",
        "sin servicio",
        "no conecta",
        "red movil",
        "operador",
    ),
    "data": (
        "slow",
        "speed",
        "no internet",
        "internet",
        "mobile data",
        "data not working",
        "no data",
        "data is not working",
        "data isn't working",
        "data stopped",
        "sin datos",
        "used up",
        "ran out",
        "data finished",
        "data gone",
        "lento",
        "velocidad",
        "sin internet",
        "datos moviles",
        "se acabaron",
    ),
    "esim": (
        "qr",
        "qr code",
        "scan",
        "install",
        "installation",
        "activation code",
        "lpa",
        "deleted the esim",
        "removed the esim",
        "deleted my esim",
        "didn't get",
        "did not get",
        "not received",
        "never received",
        "no email",
        "codigo qr",
        "escanear",
        "instalar",
        "no recibi",
        "no me llego",
    ),
    "activation": (
        "activate",
        "activation",
        "not active",
        "switch on",
        "turn on",
        "pending",
        "kyc",
        "identity",
        "verification",
        "passport",
        "activar",
        "activacion",
        "pendiente",
        "identidad",
        "pasaporte",
    ),
    "billing": (
        "charged",
        "charge",
        "payment",
        "paid",
        "pay",
        "invoice",
        "receipt",
        "card",
        "double",
        "twice",
        "billing",
        "bank",
        "declined",
        "cobro",
        "cobrado",
        "pago",
        "pague",
        "factura",
        "tarjeta",
        "dos veces",
        "rechazada",
    ),
    "refund": (
        "refund",
        "money back",
        "cancel my order",
        "chargeback",
        "reembolso",
        "devolucion",
        "devolver",
        "cancelar mi pedido",
    ),
    "plan": (
        "top up",
        "topup",
        "top-up",
        "renew",
        "extend",
        "more data",
        "upgrade",
        "another plan",
        "recargar",
        "recarga",
        "renovar",
        "ampliar",
        "mas datos",
    ),
    "account": (
        "login",
        "log in",
        "sign in",
        "password",
        "code",
        "change my email",
        "account",
        "cuenta",
        "contrasena",
        "iniciar sesion",
        "codigo de acceso",
    ),
}
URGENT_WORDS = (
    "urgent",
    "emergency",
    "asap",
    "immediately",
    "right now",
    "stranded",
    "stuck at",
    "airport",
    "help!!",
    "urgente",
    "emergencia",
    "ahora mismo",
    "aeropuerto",
)
PRIORITY_RANK = {"low": 0, "normal": 1, "high": 2, "urgent": 3}


def _has(text: str, phrase: str) -> bool:
    return re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", text) is not None


def kind_scores(text: str, categories: list[SupportCategory] | None = None) -> dict[str, float]:
    ft = sb.fold(text).replace("\u2019", "'")
    scores: dict[str, float] = {}
    for kind, words in KIND_WORDS.items():
        s = sum(1 + phrase.count(" ") for phrase in words if _has(ft, phrase))
        if s:
            scores[kind] = float(s)
    for c in categories or []:
        extra = sum(2.0 for w in c.keywords or [] if w and _has(ft, sb.fold(w)))
        if extra:
            scores[c.kind] = scores.get(c.kind, 0.0) + extra
    return scores


@dataclass
class Classified:
    kind: str
    category: SupportCategory | None
    subcategory: str | None
    confidence: float


def classify(text: str, categories: list[SupportCategory]) -> Classified:
    """The best category for a customer's message (and a subcategory when one is named)."""
    active = [c for c in categories if c.active]
    scores = kind_scores(text, active)
    # A category's own keywords decide between two categories of the same kind.
    ft = sb.fold(text)
    by_cat = {c.id: sum(2 for w in c.keywords or [] if w and _has(ft, sb.fold(w))) for c in active}
    if not scores:
        other = next((c for c in active if c.kind == "other"), None)
        return Classified("other", other, None, 0.0)
    kind = max(scores, key=lambda k: scores[k])
    total = sum(scores.values())
    same = [c for c in active if c.kind == kind]
    cat = max(same, key=lambda c: (by_cat.get(c.id, 0), -c.sort_order)) if same else None
    if cat is None:
        cat = next((c for c in active if c.kind == "other"), None)
    sub = None
    if cat is not None:
        best = 0
        for name in cat.subcategories or []:
            hits = sum(1 for w in sb.terms(name) if w in set(sb.terms(text)))
            if hits > best:
                best, sub = hits, name
    return Classified(kind, cat, sub, round(scores[kind] / total, 2))


def urgency(text: str) -> str | None:
    """ "urgent" or "high" when the message says so (words, shouting, an angry tone)."""
    ft = sb.fold(text)
    mood = sb.sentiment(text)
    if any(_has(ft, w) for w in URGENT_WORDS) and mood < 0:
        return "urgent"
    if any(_has(ft, w) for w in URGENT_WORDS) or mood <= -0.5 or text.count("!") >= 3:
        return "high"
    return None


def higher(a: str, b: str | None) -> str:
    if b is None:
        return a
    return a if PRIORITY_RANK.get(a, 1) >= PRIORITY_RANK.get(b, 1) else b


# ---------------------------------------------------------------- the customer's data


def pick_service(customer: Customer | None, text: str = "") -> CustomerService | None:
    """The eSIM the complaint is most likely about: one named by its ICCID, else the one in use."""
    if customer is None or not customer.services:
        return None
    digits = set(re.findall(r"\d{6,}", text))
    for s in customer.services:
        if s.iccid and any(s.iccid.endswith(d[-6:]) for d in digits):
            return s
    order = {
        "active": 0,
        "ready": 1,
        "suspended": 2,
        "awaiting_stock": 3,
        "pending_kyc": 4,
        "expired": 5,
        "cancelled": 6,
    }
    return sorted(
        customer.services, key=lambda s: (order.get(s.status, 9), -s.created_at.timestamp())
    )[0]


def customer_orders(db: Session, t: SupportTicket, limit: int = 8) -> list[StoreOrder]:
    who = [StoreOrder.email == t.customer_email]
    if t.customer_id:
        who.append(StoreOrder.customer_id == t.customer_id)
    return list(
        db.scalars(
            select(StoreOrder)
            .where(StoreOrder.tenant_id == t.tenant_id, or_(*who))
            .order_by(StoreOrder.created_at.desc())
            .limit(limit)
        )
    )


def country_name(db: Session, iso2: str | None) -> str:
    if not iso2:
        return ""
    g = db.get(GeoCountry, iso2.upper())
    return g.name if g else iso2.upper()


def networks_in(db: Session, iso2: str, supplier_id: str | None) -> list[str]:
    """Networks the eSIM can use in a country: the supplier's rate card lines there, else the
    country's known networks."""
    names: list[str] = []
    if supplier_id:
        rows = db.execute(
            select(SupplierRate.network)
            .join(SupplierRateCard, SupplierRateCard.id == SupplierRate.card_id)
            .where(
                SupplierRateCard.supplier_id == supplier_id,
                SupplierRateCard.status == "published",
                SupplierRate.country_iso2 == iso2,
                SupplierRate.network != "",
            )
            .distinct()
        ).all()
        names = sorted({r[0] for r in rows})
    if not names:
        for n in db.scalars(
            select(GeoNetwork).where(
                GeoNetwork.country_iso2 == iso2, GeoNetwork.is_active.is_(True)
            )
        ):
            tech = "/".join(n.technologies or [])
            names.append(f"{n.name} ({tech})" if tech else n.name)
    return names[:6]


def _mb(v: Decimal | None) -> str:
    if v is None:
        return "?"
    mb = float(v)
    return f"{mb / 1024:.1f} GB" if mb >= 1024 else f"{mb:.0f} MB"


# ---------------------------------------------------------------- suggestions


@dataclass
class Action:
    key: str
    label: str
    service_id: str | None = None


@dataclass
class Suggestion:
    key: str
    title: str
    detail: str
    tone: str = "info"  # bad, warn, ok, info
    score: float = 0.0
    actions: list[Action] = field(default_factory=list)
    reply: str | None = None
    # Ask the customer something: sending the reply puts the ticket on "waiting for customer".
    asks: bool = False
    plans: list[dict[str, Any]] = field(default_factory=list)
    url: str | None = None
    fixed: int = 0
    fixed_rating: float | None = None


@dataclass
class Fact:
    label: str
    value: str
    tone: str = "info"


@dataclass
class Similar:
    id: str
    number: str
    subject: str
    resolution: str | None
    rating: int | None


@dataclass
class Diagnosis:
    kind: str
    country: str | None
    country_name: str
    country_source: str | None
    facts: list[Fact]
    suggestions: list[Suggestion]
    orders: list[dict[str, Any]]
    services: list[dict[str, Any]]
    similar: list[Similar]
    outage: int


ROAMING_STEPS = (
    "1. Open Settings > Mobile data (Cellular) and choose the travel eSIM for mobile data.\n"
    "2. Turn on Data roaming for that eSIM.\n"
    "3. Restart your phone.\n"
)

KIND_WEIGHT = {
    # suggestion key prefix -> kinds it answers best
    "not_covered": ("network", "data"),
    "manual_network": ("network", "data"),
    "outage": ("network", "data"),
    "ask_location": ("network", "data"),
    "supplier_gap": ("network",),
    "data_used_up": ("data", "network", "plan"),
    "expired": ("data", "network", "plan", "activation"),
    "resend_esim": ("esim", "activation"),
    "issue_esim": ("esim", "activation", "billing"),
    "send_how_to": ("esim", "activation", "network", "data"),
    "esim_deleted": ("esim",),
    "kyc_pending": ("activation", "esim"),
    "resume_service": ("network", "data", "activation"),
    "double_charge": ("billing", "refund"),
    "payment_failed": ("billing",),
    "payment_pending": ("billing", "esim"),
    "refund_check": ("refund", "billing"),
    "no_orders": ("billing", "refund", "esim", "account"),
    "offer_plan": ("plan", "data"),
    "login_help": ("account",),
    "kb": (),
}


def _fix_history(db: Session, handler: uuid.UUID, kind: str) -> dict[str, tuple[int, float | None]]:
    rows = db.execute(
        select(SupportTicket.fix_key, func.count(), func.avg(SupportTicket.rating))
        .where(
            SupportTicket.handler_tenant_id == handler,
            SupportTicket.kind == kind,
            SupportTicket.fix_key.is_not(None),
            SupportTicket.status.in_(("resolved", "closed")),
        )
        .group_by(SupportTicket.fix_key)
    ).all()
    return {k: (int(n), float(r) if r is not None else None) for k, n, r in rows if k}


def written_for(
    rows: list[KnowledgeArticle], cat_name: str | None, kind: str | None, sub: str | None
) -> list[KnowledgeArticle]:
    """Help articles written for a problem: in its category (by name, or tagged with the
    category's kind, as the standard library articles are), and tagged with its choice ("No
    signal") when there are such articles."""
    names = {x.lower() for x in (cat_name, kind) if x}
    if not names:
        return []
    same = [
        a
        for a in rows
        if (a.category or "").lower() in names or {x.lower() for x in a.tags or []} & names
    ]
    sub = (sub or "").strip().lower()
    exact = [a for a in same if sub and sub in {x.lower() for x in a.tags or []}]
    return exact or same


def diagnose(db: Session, settings: Settings, t: SupportTicket) -> Diagnosis:
    customer = db.get(Customer, t.customer_id) if t.customer_id else None
    service = db.get(CustomerService, t.service_id) if t.service_id else None
    if service is None:
        service = pick_service(customer, f"{t.subject} {t.description}")
    now = utcnow()
    facts: list[Fact] = []
    out: list[Suggestion] = []
    kind = t.kind

    # Where the customer is.
    country, source = t.country_iso2, "ticket" if t.country_iso2 else None
    if not country and customer is not None and customer.last_ip_country:
        country, source = customer.last_ip_country, "last_visit"
    if not country:
        found = sb.find_country(db, f"{t.subject} {t.description}")
        if found is not None:
            country, source = found.iso2, "message"
    cname = country_name(db, country)

    # ---- customer and service at a glance
    if customer is not None:
        facts.append(
            Fact(
                "kyc",
                customer.kyc_status,
                "bad"
                if customer.kyc_status == "rejected"
                else "warn"
                if customer.kyc_status == "submitted"
                else "info",
            )
        )
        facts.append(Fact("esims", str(len(customer.services))))
    else:
        facts.append(Fact("customer", "not_found", "warn"))
    if country:
        facts.append(Fact("location", cname))
    if service is not None:
        tone = {
            "active": "ok",
            "ready": "info",
            "expired": "bad",
            "cancelled": "bad",
            "suspended": "warn",
            "pending_kyc": "warn",
            "awaiting_stock": "bad",
        }.get(service.status, "info")
        facts.append(Fact("plan", service.plan_name))
        facts.append(Fact("service_status", service.status, tone))
        if service.data_mb is not None:
            used = Decimal(service.data_used_mb or 0)
            pct = float(used / Decimal(service.data_mb) * 100) if service.data_mb else 0.0
            facts.append(
                Fact(
                    "data_used",
                    f"{_mb(used)} / {_mb(service.data_mb)}",
                    "bad" if pct >= 98 else "warn" if pct >= 85 else "ok",
                )
            )
        if service.expires_at is not None:
            left = (service.expires_at - now).days
            facts.append(
                Fact(
                    "expires",
                    service.expires_at.date().isoformat(),
                    "bad" if left < 0 else "warn" if left <= 2 else "ok",
                )
            )

    # ---- the eSIM itself
    if service is not None:
        st = service.status
        if st == "pending_kyc":
            out.append(
                Suggestion(
                    "kyc_pending",
                    "Identity check not done",
                    "The eSIM is issued as soon as the customer's identity check is approved"
                    f" (now: {customer.kyc_status if customer else 'unknown'}). Approve it in"
                    " Customers, or ask the customer to finish it.",
                    "bad",
                    60,
                    reply="Your eSIM will be issued as soon as we've confirmed your identity."
                    " Please"
                    " finish the identity check in your account (it takes a minute), and we'll send"
                    " the QR code straight away.",
                    asks=True,
                )
            )
        elif st == "awaiting_stock":
            out.append(
                Suggestion(
                    "issue_esim",
                    "eSIM not issued yet",
                    "The order is paid but no eSIM was in stock. Issue it now: the customer gets"
                    " the QR code by email.",
                    "bad",
                    80,
                    [Action("issue_esim", "Issue the eSIM now", service.id)],
                    reply="We've now issued your eSIM: the QR code is on its way to your email."
                    " Sorry for the wait!",
                )
            )
        elif service.esim_sent_at is None and (
            st == "ready"
            # an eSIM that's been used was clearly installed, whatever the email log says
            or (st == "active" and service.activated_at is None and not service.data_used_mb)
        ):
            out.append(
                Suggestion(
                    "resend_esim",
                    "The eSIM email was never sent",
                    "The eSIM is issued but its QR code wasn't emailed. Send it now.",
                    "bad",
                    80,
                    [Action("resend_esim", "Send the QR code email", service.id)],
                    reply="We've just emailed you the QR code for your eSIM. Scan it while on"
                    " Wi-Fi,"
                    " then switch it on when you arrive.",
                )
            )
        elif st == "ready":
            sent = service.esim_sent_at.date().isoformat() if service.esim_sent_at else "?"
            out.append(
                Suggestion(
                    "resend_esim",
                    "Installed? Not connected yet",
                    f"The QR code was emailed on {sent} to {t.customer_email}, but the eSIM has"
                    " never connected. Send it again (check spam), with the how-to guide.",
                    "warn",
                    45,
                    [
                        Action("resend_esim", "Send the QR code again", service.id),
                        Action("send_how_to", "Send the how-to guide", service.id),
                    ],
                    reply="We've sent your eSIM QR code again (please check your spam folder too)."
                    " Scan it on Wi-Fi from Settings > Mobile data > Add eSIM. If it says the code"
                    " was already used, the eSIM is already on your phone: look for it in the list"
                    " of SIMs and switch it on.",
                )
            )
            out.append(
                Suggestion(
                    "esim_deleted",
                    "Deleted the eSIM?",
                    "A QR code installs once. If the customer deleted the eSIM from the phone, it"
                    " can't be installed again: a new eSIM has to be issued (supplier).",
                    "info",
                    10,
                    reply="An eSIM QR code can only be installed once. If you removed the eSIM from"
                    " your phone, please tell us and we'll arrange a replacement.",
                    asks=True,
                )
            )
        elif st == "suspended":
            note = f": {service.status_note}" if service.status_note else ""
            out.append(
                Suggestion(
                    "resume_service",
                    "The plan is paused",
                    f"This eSIM is paused{note}."
                    " Switch it back on if there's no reason to keep it paused.",
                    "bad",
                    70,
                    [Action("resume_service", "Switch the plan back on", service.id)],
                    reply="Your plan was paused; we've switched it back on. Please restart your"
                    " phone and it should connect within a few minutes.",
                )
            )
        expired = st == "expired" or (service.expires_at is not None and service.expires_at < now)
        if expired:
            ended = f" on {service.expires_at.date().isoformat()}" if service.expires_at else ""
            out.append(
                Suggestion(
                    "expired",
                    "The plan has ended",
                    f"{service.plan_name} ended{ended}. Offer a new plan.",
                    "bad",
                    75,
                    plans=sb.plans_for(db, t.tenant_id, country, None, 3) if country else [],
                    reply=f"Your {service.plan_name} plan has ended, which is why it no longer"
                    " connects. You can buy a new plan for your destination in our shop, and it"
                    " installs in minutes.",
                )
            )
        if (
            service.data_mb
            and service.data_used_mb is not None
            and Decimal(service.data_used_mb) >= Decimal(service.data_mb) * Decimal("0.98")
        ):
            out.append(
                Suggestion(
                    "data_used_up",
                    "All the data is used",
                    f"{_mb(service.data_used_mb)} of {_mb(service.data_mb)} used. A top-up or a new"
                    " plan fixes it.",
                    "bad",
                    75,
                    plans=sb.plans_for(db, t.tenant_id, country, None, 3) if country else [],
                    reply="You've used all the data in your plan, so the connection stops. You can"
                    " add a new plan in our shop and keep the same phone settings.",
                )
            )

    # ---- coverage and networks
    if service is not None and service.status not in ("cancelled",):
        covered = [c.upper() for c in service.countries or []]
        if not country:
            out.append(
                Suggestion(
                    "ask_location",
                    "Where is the customer?",
                    "We don't know which country the customer is in. Ask, to check coverage.",
                    "warn",
                    30,
                    reply="Which country are you in right now? Then we can check the networks your"
                    " eSIM can use there.",
                    asks=True,
                )
            )
        elif covered and country.upper() not in covered:
            cnames = [country_name(db, x) for x in covered]
            where = ", ".join(cnames) if len(cnames) <= 3 else f"{len(cnames)} countries"
            out.append(
                Suggestion(
                    "not_covered",
                    f"Not covered in {cname}",
                    f"{service.plan_name} works in {where}, not in {cname}."
                    f" Offer a plan for {cname}.",
                    "bad",
                    90,
                    plans=sb.plans_for(db, t.tenant_id, country, None, 3),
                    reply=f"Your {service.plan_name} plan doesn't include {cname}, which is why"
                    f" there's no signal. We have plans for {cname} in our shop that you can"
                    f" install"
                    " right away.",
                )
            )
        else:
            nets = networks_in(db, country.upper(), service.supplier_id)
            names = ", ".join(n.split(" (")[0] for n in nets[:4])
            facts.append(Fact("coverage", f"{cname}: covered", "ok"))
            out.append(
                Suggestion(
                    "manual_network",
                    f"Covered in {cname}: pick a network",
                    f"{cname} is in the plan. Networks there: {', '.join(nets) or 'not listed'}."
                    " Data roaming on and a network chosen by hand fixes most cases.",
                    "ok",
                    55,
                    [Action("send_how_to", "Send the how-to guide", service.id)],
                    reply="Your eSIM works in "
                    + cname
                    + ". Please check:\n"
                    + ROAMING_STEPS
                    + "4. If it still doesn't connect, go to Mobile network > Network selection,"
                    " turn off Automatic and pick "
                    + (names or "another network")
                    + ".\nLet us know how it goes.",
                )
            )
            if service.supplier_id and not networks_in(db, country.upper(), service.supplier_id):
                out.append(
                    Suggestion(
                        "supplier_gap",
                        "No network on the supplier's rate card",
                        f"The plan lists {cname}, but the supplier's rate card has no network"
                        f" there."
                        " Check with the supplier.",
                        "warn",
                        20,
                    )
                )
    if country and kind in ("network", "data"):
        since = now - timedelta(hours=24)
        n = (
            db.scalar(
                select(func.count())
                .select_from(SupportTicket)
                .where(
                    SupportTicket.handler_tenant_id == t.handler_tenant_id,
                    SupportTicket.kind.in_(("network", "data")),
                    SupportTicket.country_iso2 == country,
                    SupportTicket.created_at >= since,
                    SupportTicket.id != t.id,
                )
            )
            or 0
        )
        if n >= 2:
            out.append(
                Suggestion(
                    "outage",
                    f"Possible outage in {cname}",
                    f"{n} other customers in {cname} reported network problems in the last 24"
                    f" hours."
                    " Check with the supplier before troubleshooting one by one.",
                    "bad",
                    85,
                    reply=f"Other customers in {cname} are seeing the same problem, and we're"
                    " checking it with the network now. We'll update you here as soon as we know"
                    " more.",
                )
            )
    else:
        n = 0

    # ---- payments
    orders = customer_orders(db, t)
    if not orders and kind in ("billing", "refund", "esim", "account"):
        out.append(
            Suggestion(
                "no_orders",
                "No orders under this email",
                f"No orders for {t.customer_email}. Ask for the order number or the email used.",
                "warn",
                40,
                reply="We can't find an order under this email address. Could you send us the"
                " order number (in your confirmation email) or the email address you paid with?",
                asks=True,
            )
        )
    paid = [o for o in orders if o.status in ("paid", "refunded")]
    for i, a in enumerate(paid):
        for b in paid[i + 1 :]:
            if (
                a.plan_name == b.plan_name
                and a.total == b.total
                and abs((a.created_at - b.created_at).total_seconds()) < 1800
            ):
                out.append(
                    Suggestion(
                        "double_charge",
                        "Paid twice?",
                        f"Orders {b.number} and {a.number}: same plan and amount ({a.total}"
                        f" {a.currency}) within 30 minutes. Refund one if only one eSIM is needed.",
                        "bad",
                        90,
                        reply=f"You're right: you were charged twice ({b.number} and {a.number})."
                        " We're refunding one of them; it shows on your card in 5 to 10 days.",
                    )
                )
                break
    failed = next((o for o in orders if o.status == "failed"), None)
    if failed is not None and kind in ("billing", "esim"):
        out.append(
            Suggestion(
                "payment_failed",
                "A payment failed",
                f"Order {failed.number}: {failed.failure_message or 'the payment was declined'}."
                " Nothing was charged.",
                "warn",
                50,
                reply="Your payment didn't go through"
                + (f" ({failed.failure_message})" if failed.failure_message else "")
                + ", so nothing was charged. Please try again with another card, or check with"
                " your bank that online payments are allowed.",
            )
        )
    pending = next((o for o in orders if o.status == "pending"), None)
    if pending is not None and kind in ("billing", "esim"):
        out.append(
            Suggestion(
                "payment_pending",
                "A payment wasn't finished",
                f"Order {pending.number} was never paid, so no eSIM was issued.",
                "warn",
                35,
                reply="Your order wasn't paid, so the eSIM wasn't issued. You can buy it again in"
                " our shop; it only takes a minute.",
            )
        )
    if kind == "refund" and service is not None:
        unused = service.activated_at is None and service.status in (
            "ready",
            "awaiting_stock",
            "pending_kyc",
        )
        out.append(
            Suggestion(
                "refund_check",
                "Refund: was it used?",
                (
                    "The eSIM has never connected: a refund is usually fine."
                    if unused
                    else "The eSIM has been used (it connected): check the refund policy."
                ),
                "ok" if unused else "warn",
                45,
            )
        )
    if kind == "plan" and country:
        out.append(
            Suggestion(
                "offer_plan",
                f"Plans for {cname}",
                "Plans the customer can buy now.",
                "info",
                40,
                plans=sb.plans_for(db, t.tenant_id, country, None, 3),
            )
        )
    if kind == "account":
        out.append(
            Suggestion(
                "login_help",
                "Sign-in help",
                "Customers sign in with a code sent to their email (no password).",
                "info",
                35,
                reply="To sign in, enter your email on the shop's sign-in page and we'll email"
                " you a"
                " 6-digit code. If it doesn't arrive in a minute, check your spam folder.",
            )
        )

    # ---- help articles
    rows = list(
        db.scalars(
            select(KnowledgeArticle).where(
                KnowledgeArticle.tenant_id == t.tenant_id, KnowledgeArticle.published.is_(True)
            )
        )
    )
    query = f"{t.subject} {t.description}"
    cat = db.get(SupportCategory, t.category_id) if t.category_id else None
    mine = written_for(rows, cat.name if cat else None, t.kind, t.subcategory)
    hits = sb.search_knowledge(mine, query, limit=1)
    hits += [
        h
        for h in sb.search_knowledge(rows, query, limit=2)
        if all(h.article.id != x.article.id for x in hits)
    ]
    for i, h in enumerate(hits[:2]):
        # An article written for this problem (its category and choice) comes first.
        bonus = 10 if i == 0 and h.article in mine else 0
        out.append(
            Suggestion(
                f"kb:{h.article.id}",
                h.article.title,
                h.snippet[:240],
                "info",
                15 + min(h.score, 10) + bonus,
                reply=h.snippet + (f"\n\nMore: {h.article.url}" if h.article.url else ""),
                url=h.article.url,
            )
        )

    # ---- rank: what the ticket is about, then what fixed similar tickets before
    history = _fix_history(db, t.handler_tenant_id, kind)
    total_fixed = sum(n for n, _ in history.values()) or 1
    seen: set[str] = set()
    ranked: list[Suggestion] = []
    for s in out:
        base = s.key.split(":")[0]
        if s.key in seen:
            continue
        seen.add(s.key)
        if kind in KIND_WEIGHT.get(base, ()):
            s.score += 25
        n_fixed, rating = history.get(s.key, (0, None))
        s.fixed, s.fixed_rating = n_fixed, rating
        s.score += 30 * n_fixed / total_fixed + (5 * (rating - 3) if rating else 0)
        ranked.append(s)
    ranked.sort(key=lambda s: -s.score)

    similar = [
        Similar(x.id, x.number, x.subject, x.resolution, x.rating)
        for x in db.scalars(
            select(SupportTicket)
            .where(
                SupportTicket.handler_tenant_id == t.handler_tenant_id,
                SupportTicket.kind == kind,
                SupportTicket.status.in_(("resolved", "closed")),
                SupportTicket.resolution.is_not(None),
                SupportTicket.id != t.id,
            )
            .order_by(SupportTicket.rating.desc(), SupportTicket.resolved_at.desc())
            .limit(3)
        )
    ]
    return Diagnosis(
        kind=kind,
        country=country,
        country_name=cname,
        country_source=source,
        facts=facts,
        suggestions=ranked[:8],
        orders=[
            {
                "number": o.number,
                "status": o.status,
                "fulfilment": o.fulfilment,
                "plan": o.plan_name,
                "total": f"{Decimal(o.total):.2f}",
                "currency": o.currency,
                "provider": o.provider,
                "paid_at": o.paid_at.isoformat() if o.paid_at else None,
                "created_at": o.created_at.isoformat(),
                "failure": o.failure_message,
            }
            for o in orders
        ],
        services=[
            {
                **card,
                "countries": len(s.countries or []),
                "covers_here": (country.upper() in [c.upper() for c in s.countries or []])
                if country and s.countries
                else None,
                "esim_sent_at": s.esim_sent_at.isoformat() if s.esim_sent_at else None,
                "selected": service is not None and s.id == service.id,
            }
            for card, s in zip(
                sb.account_summary(db, customer, "en") if customer else [],
                sorted(customer.services, key=lambda s: s.created_at, reverse=True)[:6]
                if customer
                else [],
                strict=False,
            )
        ],
        similar=similar,
        outage=n,
    )


# ---------------------------------------------------------------- one-click fixes

ACTIONS = ("resend_esim", "issue_esim", "send_how_to", "resume_service")


class ActionError(ValueError):
    pass


def run_action(
    db: Session, settings: Settings, send: ful.Send, service: CustomerService, key: str, actor: str
) -> str:
    """Run a fix; returns what happened, for the ticket's history."""
    try:
        if key == "resend_esim":
            if service.status in ("cancelled", "expired"):
                raise ActionError("This plan has ended: its eSIM can't be sent again.")
            order = db.get(StoreOrder, service.order_id) if service.order_id else None
            ok = ful.send_esim(db, settings, send, service, service.customer, order, how_to=False)
            if not ok:
                raise ActionError("The email couldn't be sent: check Settings > Email.")
            return f"eSIM QR code emailed again to {service.customer.email}."
        if key == "issue_esim":
            if not ful.retry(db, settings, send, service):
                raise ActionError("Still no matching eSIM in stock: load stock and try again.")
            return f"eSIM {service.iccid} issued and emailed to {service.customer.email}."
        if key == "send_how_to":
            if not ful.send_how_to(db, send, service):
                raise ActionError("The email couldn't be sent: check Settings > Email.")
            return f"How-to guide emailed to {service.customer.email}."
        if key == "resume_service":
            ful.set_status(db, service, "active", "Switched back on from a support ticket", actor)
            return f"{service.plan_name} switched back on."
    except ful.FulfilmentError as e:
        raise ActionError(str(e)) from None
    raise ActionError("Unknown action.")
