"""External contacts: people from another system (the app's user base), loaded for campaigns.

The other system sends one row per app account / eSIM: subscriber id, user id, last activity
date, activity category and, once they bought, the ICCID, plus the email. The category says
where the person stopped and so what a campaign should ask them to do next.

**One email, several rows.** A person can have two app accounts or two eSIMs, so the same email
comes in more than one category. We keep one person per email and pick the row that is
furthest along the way to buying again (``RANK``: recharged > used > installed > bought, not
installed > registered), because that is the next step that person really has left: someone who
already used an eSIM should not get the "finish signing up" mail sent to brand-new sign-ups.
Between rows of the same step, the latest activity wins (so its 0-60 / 60-120 / 120+ day window
is the current one); then the row with an ICCID. The rows not kept stay listed on the person
(``seen``) and the import tells how many emails had duplicates and how each was resolved.

Each person is also a campaign contact of the account (source "external") tagged ``external``
and ``ext.<category>`` (e.g. ``ext.not_installed_60_120_days``), and the contact's attributes
carry subscriber_id, iccid, last_activity and activity_category for templates. A "replace" load
is the whole list: people missing from it lose the tags (and their contact goes if it was only
ever an external one that got no email).
"""

from __future__ import annotations

import csv
import io
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, insert, select, update
from sqlalchemy.orm import Session

from app.models import (
    CampaignContact,
    CampaignUnsubscribe,
    ExternalContact,
    ExternalContactImport,
)
from app.models.base import utcnow
from app.models.supplier import new_id

TAG = "external"
TAG_PREFIX = "ext."
MAX_ROWS = 300_000


@dataclass(frozen=True)
class Category:
    key: str  # lower case, as stored
    code: str  # as the other system writes it
    stage: str  # registered | not_installed | installed | used | recharged
    window: str  # last activity: d60 (0-60 days) | d60_120 | d120 (over 120)


CATEGORIES: tuple[Category, ...] = (
    Category("registered_but_no_action", "registered_but_no_action", "registered", "d60"),
    Category(
        "registered_but_no_action_61_120_days",
        "registered_but_no_action_61_120_days",
        "registered",
        "d60_120",
    ),
    Category(
        "registered_but_no_action_120+_days",
        "registered_but_no_action_120+_days",
        "registered",
        "d120",
    ),
    Category("not_installed", "not_installed", "not_installed", "d60"),
    Category("not_installed_60_120_days", "not_installed_60_120_days", "not_installed", "d60_120"),
    Category("installed_but_not_activate", "Installed_but_not_activate", "installed", "d60"),
    Category("used_but_never_recharged", "Used_but_never_recharged", "used", "d60"),
    Category("recharged", "Recharged", "recharged", "d60"),
    Category("recharged_60_120_days", "Recharged_60_120_days", "recharged", "d60_120"),
)
BY_KEY = {c.key: c for c in CATEGORIES}
STAGES = ("registered", "not_installed", "installed", "used", "recharged")
RANK = {s: i for i, s in enumerate(STAGES)}


def category_of(raw: str | None) -> Category | None:
    k = (raw or "").strip().lower().replace(" ", "_").replace("-", "_")
    k = k.replace("_120_plus_days", "_120+_days").replace("120plus", "120+")
    return BY_KEY.get(k)


def tag_of(category: str) -> str:
    return f"{TAG_PREFIX}{category}"[:40]


EXT_TAGS = {tag_of(c.key) for c in CATEGORIES} | {TAG}

# ------------------------------------------------------------------------------ reading a file

# Column names the other system may use, after lower-casing and removing spaces/dashes.
COLUMNS: dict[str, tuple[str, ...]] = {
    "email": ("email", "emailid", "email_id", "mail", "e_mail"),
    "category": ("activity_category", "activitycategory", "category", "activity"),
    "last_activity": ("last_activity_date", "last_activity", "lastactivity", "last_activity_at"),
    "subscriber_id": ("subscriber_id", "subid", "sub_id", "subscriberid", "subscriber"),
    "user_id": ("user_id", "userid", "user"),
    "iccid": ("iccid", "icc_id", "sim_iccid"),
}
NULLS = {"", "\\n", "null", "none", "nan", "n/a"}


@dataclass
class Row:
    line: int
    email: str
    category: Category
    last_activity: datetime | None
    subscriber_id: str | None
    user_id: str | None
    iccid: str | None


@dataclass
class Parsed:
    rows: list[Row] = field(default_factory=list)
    invalid: list[str] = field(default_factory=list)
    invalid_count: int = 0
    missing: list[str] = field(default_factory=list)


def _val(v: str | None, size: int) -> str | None:
    s = (v or "").strip()
    return None if s.lower() in NULLS else s[:size]


def _when(v: str | None) -> datetime | None:
    s = _val(v, 40)
    if not s:
        return None
    for f in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d",
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y",
    ):
        try:
            return datetime.strptime(s[:19], f).replace(tzinfo=UTC)
        except ValueError:
            continue
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=UTC)
    except ValueError:
        return None


def _email(v: str | None) -> str | None:
    from email_validator import EmailNotValidError, validate_email

    s = (v or "").strip()
    if not s or s.lower() in NULLS:
        return None
    try:
        return validate_email(s, check_deliverability=False).normalized.lower()
    except EmailNotValidError:
        return None


def _bad(p: Parsed, msg: str) -> None:
    p.invalid_count += 1
    if len(p.invalid) < 50:
        p.invalid.append(msg)


def read_rows(raw: list[dict[str, Any]], *, first_line: int = 2) -> Parsed:
    """Rows as dicts (CSV lines or JSON from the other system) -> checked rows."""
    p = Parsed()
    if not raw:
        return p
    keys = {
        "".join(ch for ch in str(k).strip().lower() if ch.isalnum() or ch == "_"): k for k in raw[0]
    }
    col: dict[str, Any] = {}
    for name, options in COLUMNS.items():
        for o in options:
            if o in keys:
                col[name] = keys[o]
                break
    p.missing = [n for n in ("email", "category") if n not in col]
    if p.missing:
        return p
    for i, r in enumerate(raw, start=first_line):
        email = _email(r.get(col["email"]))
        cat = category_of(r.get(col["category"]))
        if email is None:
            _bad(p, f"Row {i}: email {str(r.get(col['email']) or '(empty)')[:60]}")
            continue
        if cat is None:
            _bad(p, f"Row {i}: activity category {str(r.get(col['category']) or '(empty)')[:60]}")
            continue

        def get(name: str, size: int, r: dict[str, Any] = r) -> str | None:
            return _val(str(r.get(col[name]) or ""), size) if name in col else None

        p.rows.append(
            Row(
                line=i,
                email=email,
                category=cat,
                last_activity=_when(get("last_activity", 40)),
                subscriber_id=get("subscriber_id", 64),
                user_id=get("user_id", 64),
                iccid=get("iccid", 32),
            )
        )
    return p


def read_csv(data: bytes) -> Parsed:
    text = data.decode("utf-8-sig", errors="replace")
    sample = text[:4096]
    try:
        dialect: Any = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    rows = []
    for n, r in enumerate(reader):
        if n >= MAX_ROWS:
            break
        rows.append(r)
    return read_rows(rows)


# ------------------------------------------------------------------------------ duplicates


def _order(r: Row) -> tuple[int, float, int]:
    return (
        RANK[r.category.stage],
        r.last_activity.timestamp() if r.last_activity else 0.0,
        1 if r.iccid else 0,
    )


def why(kept: Row, others: list[Row]) -> str:
    """Why `kept` was chosen over the other rows of the same email (short, for people)."""
    if all(o.category.key == kept.category.key for o in others):
        return "same_category"
    if any(RANK[o.category.stage] == RANK[kept.category.stage] for o in others) and all(
        RANK[o.category.stage] <= RANK[kept.category.stage] for o in others
    ):
        return "furthest_latest"
    return "furthest"


@dataclass
class Person:
    kept: Row
    others: list[Row]

    @property
    def reason(self) -> str:
        return why(self.kept, self.others) if self.others else ""


def pick(rows: list[Row]) -> dict[str, Person]:
    """One person per email: the row furthest along, then latest activity, then with ICCID."""
    by: dict[str, list[Row]] = {}
    for r in rows:
        by.setdefault(r.email, []).append(r)
    out: dict[str, Person] = {}
    for email, rs in by.items():
        rs = sorted(rs, key=_order, reverse=True)
        out[email] = Person(rs[0], rs[1:])
    return out


@dataclass
class Check:
    rows: int
    people: int
    invalid: int
    invalid_rows: list[str]
    missing: list[str]
    # Category -> rows in the file / people kept in it.
    rows_by: dict[str, int]
    people_by: dict[str, int]
    duplicates: int
    # (category set seen, kept category) -> emails
    pairs: list[dict[str, Any]]
    samples: list[dict[str, Any]]


def check(parsed: Parsed, people: dict[str, Person] | None = None) -> Check:
    people = people if people is not None else pick(parsed.rows)
    dups = [p for p in people.values() if p.others]
    pairs: Counter[tuple[tuple[str, ...], str]] = Counter()
    for p in dups:
        cats = tuple(sorted({p.kept.category.key, *(o.category.key for o in p.others)}))
        pairs[(cats, p.kept.category.key)] += 1
    samples = [
        {
            "email": p.kept.email,
            "kept": p.kept.category.key,
            "others": [o.category.key for o in p.others],
            "reason": p.reason,
        }
        for p in sorted(dups, key=lambda p: p.kept.email)[:20]
    ]
    return Check(
        rows=len(parsed.rows) + parsed.invalid_count,
        people=len(people),
        invalid=parsed.invalid_count,
        invalid_rows=parsed.invalid,
        missing=parsed.missing,
        rows_by=dict(Counter(r.category.key for r in parsed.rows)),
        people_by=dict(Counter(p.kept.category.key for p in people.values())),
        duplicates=len(dups),
        pairs=[
            {"categories": list(cats), "kept": kept, "emails": n}
            for (cats, kept), n in pairs.most_common()
        ],
        samples=samples,
    )


# ------------------------------------------------------------------------------ loading


@dataclass
class Loaded:
    record: ExternalContactImport
    check: Check


def _seen(rows: list[Row]) -> list[dict[str, Any]]:
    return [
        {
            "category": r.category.key,
            "last_activity": r.last_activity.isoformat() if r.last_activity else None,
            "subscriber_id": r.subscriber_id,
            "user_id": r.user_id,
            "iccid": r.iccid,
        }
        for r in rows[:20]
    ]


def _attrs(r: Row) -> dict[str, str]:
    a = {"activity_category": r.category.code}
    if r.subscriber_id:
        a["subscriber_id"] = r.subscriber_id
    if r.iccid:
        a["iccid"] = r.iccid
    if r.last_activity:
        a["last_activity"] = r.last_activity.strftime("%Y-%m-%d")
    return a


ATTR_KEYS = ("activity_category", "subscriber_id", "iccid", "last_activity")


def _strip(tags: list[str] | None) -> list[str]:
    return [t for t in (tags or []) if t not in EXT_TAGS]


def _ts(d: datetime | None) -> float | None:
    if d is None:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=UTC)).timestamp()


def _differs(e: ExternalContact, row: dict[str, Any]) -> bool:
    for k in ("contact_id", "category", "subscriber_id", "user_id", "iccid", "records", "seen"):
        if getattr(e, k) != row[k]:
            return True
    return _ts(e.last_activity_at) != _ts(row["last_activity_at"])


def load(
    db: Session,
    tenant_id: uuid.UUID,
    parsed: Parsed,
    *,
    mode: str = "replace",
    consent: bool = False,
    file_name: str | None = None,
    by: str | None = None,
) -> Loaded:
    """Store the people (one per email) and their campaign contacts; returns what it did."""
    people = pick(parsed.rows)
    result = check(parsed, people)
    now = utcnow()
    rec = ExternalContactImport(
        id=new_id(),
        tenant_id=tenant_id,
        file_name=(file_name or None) and file_name[:200],
        mode=mode,
        rows=result.rows,
        people=result.people,
        duplicates=result.duplicates,
        invalid=result.invalid,
        counts=result.people_by,
        created_by=by,
        created_at=now,
    )
    db.add(rec)

    E, C = ExternalContact, CampaignContact
    have_ext = {e.email: e for e in db.scalars(select(E).where(E.tenant_id == tenant_id))}
    contacts = {c.email: c for c in db.scalars(select(C).where(C.tenant_id == tenant_id))}
    gone = set(
        db.scalars(
            select(CampaignUnsubscribe.email).where(CampaignUnsubscribe.tenant_id == tenant_id)
        )
    )

    new_contacts: list[dict[str, Any]] = []
    contact_changes: list[dict[str, Any]] = []
    new_ext: list[dict[str, Any]] = []
    ext_changes: list[dict[str, Any]] = []
    added = updated = 0
    for email, p in people.items():
        r = p.kept
        tags = [TAG, tag_of(r.category.key)]
        c = contacts.get(email)
        if c is None:
            cid = new_id()
            sub = consent and email not in gone
            new_contacts.append(
                {
                    "id": cid,
                    "tenant_id": tenant_id,
                    "email": email,
                    "source": "external",
                    "customer_state": "none",
                    "is_active": False,
                    "subscribed": sub,
                    "consent_at": now if sub else None,
                    "tags": sorted(tags),
                    "attributes": _attrs(r),
                    "emails_sent": 0,
                    "emails_opened": 0,
                    "created_at": now,
                    "updated_at": now,
                }
            )
        else:
            cid = c.id
            want_tags = sorted({*_strip(c.tags), *tags})
            want_attrs = {
                **{k: v for k, v in (c.attributes or {}).items() if k not in ATTR_KEYS},
                **_attrs(r),
            }
            ch: dict[str, Any] = {}
            if want_tags != sorted(c.tags or []):
                ch["tags"] = want_tags
            if want_attrs != (c.attributes or {}):
                ch["attributes"] = want_attrs
            # Loading never re-subscribes someone who unsubscribed.
            if consent and not c.subscribed and c.unsubscribed_at is None and email not in gone:
                ch["subscribed"], ch["consent_at"] = True, now
            if ch:
                # Bulk updates need the same keys in every row.
                contact_changes.append(
                    {
                        "id": c.id,
                        "tags": want_tags,
                        "attributes": want_attrs,
                        "subscribed": ch.get("subscribed", c.subscribed),
                        "consent_at": ch.get("consent_at", c.consent_at),
                        "updated_at": now,
                    }
                )
        row = {
            "contact_id": cid,
            "category": r.category.key,
            "subscriber_id": r.subscriber_id,
            "user_id": r.user_id,
            "iccid": r.iccid,
            "last_activity_at": r.last_activity,
            "records": 1 + len(p.others),
            "seen": _seen(p.others),
            "import_id": rec.id,
            "updated_at": now,
        }
        e = have_ext.get(email)
        if e is None:
            new_ext.append(
                {"id": new_id(), "tenant_id": tenant_id, "email": email, "created_at": now, **row}
            )
            added += 1
        elif _differs(e, row):
            ext_changes.append({"id": e.id, **row})
            updated += 1

    def chunks(xs: list[dict[str, Any]], n: int = 2000) -> Any:
        for i in range(0, len(xs), n):
            yield xs[i : i + n]

    for part in chunks(new_contacts):
        db.execute(insert(C), part)
    for part in chunks(contact_changes):
        db.execute(update(C), part)
    db.flush()
    for part in chunks(new_ext):
        db.execute(insert(E), part)
    for part in chunks(ext_changes):
        db.execute(update(E), part)

    removed = 0
    if mode == "replace":
        leaving = [e for email, e in have_ext.items() if email not in people]
        removed = len(leaving)
        drop_contacts: list[str] = []
        untag: list[dict[str, Any]] = []
        for e in leaving:
            c = contacts.get(e.email)
            if c is None:
                continue
            if (
                c.source == "external"
                and not c.emails_sent
                and c.customer_id is None
                and not _strip(c.tags)
            ):
                drop_contacts.append(c.id)
            else:
                untag.append(
                    {
                        "id": c.id,
                        "tags": _strip(c.tags),
                        "attributes": {
                            k: v for k, v in (c.attributes or {}).items() if k not in ATTR_KEYS
                        },
                        "updated_at": now,
                    }
                )
        ids = [e.id for e in leaving]
        for i in range(0, len(ids), 2000):
            db.execute(delete(E).where(E.id.in_(ids[i : i + 2000])))
        for part in chunks(untag):
            db.execute(update(C), part)
        for i in range(0, len(drop_contacts), 2000):
            db.execute(delete(C).where(C.id.in_(drop_contacts[i : i + 2000])))

    rec.added, rec.updated, rec.removed = added, updated, removed
    db.flush()
    db.expire_all()
    # Emails that already bought from the shop are linked to their customer record at once.
    from app.services import campaigns as campaigns_svc

    campaigns_svc.sync_customers(db, [tenant_id])
    return Loaded(rec, result)


def clear(db: Session, tenant_id: uuid.UUID) -> int:
    """Remove every external contact of the account (and the tags from campaign contacts)."""
    return load(db, tenant_id, Parsed(), mode="replace", file_name="(cleared)").record.removed
