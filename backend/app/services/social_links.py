"""The account's own pages on Facebook, Instagram, LinkedIn and YouTube.

One address per network, kept on the account's branding. Campaign emails use them for social
buttons without a link of their own, and the telko.lab website shows the platform's.
"""

from __future__ import annotations

import re
import uuid
from urllib.parse import parse_qs, urlsplit

from sqlalchemy.orm import Session

from app.models import Branding

NETWORKS = ("facebook", "instagram", "linkedin", "youtube")
LABELS = {
    "facebook": "Facebook",
    "instagram": "Instagram",
    "linkedin": "LinkedIn",
    "youtube": "YouTube",
}
_HOSTS = {
    "facebook": ("facebook.com", "fb.com"),
    "instagram": ("instagram.com",),
    "linkedin": ("linkedin.com",),
    "youtube": ("youtube.com",),
}
_NAME = re.compile(r"^[\w.\-]{1,100}$")
# Pages of the sites themselves, never somebody's account.
_NOT_ACCOUNTS = {
    "accounts", "ads", "business", "explore", "events", "feed", "groups", "help", "home", "jobs",
    "login", "marketplace", "messages", "p", "photo", "posts", "reel", "reels", "results",
    "search", "share", "signup", "stories", "watch",
}  # fmt: skip


class SocialLinkError(ValueError):
    pass


def clean(network: str, value: str) -> str | None:
    """The public address of the page from what was typed: a full address, one copied from the
    page's own admin area, or only the account name. None when left empty."""
    raw = value.strip()
    if not raw:
        return None
    bad = SocialLinkError(f"That doesn't look like a {LABELS[network]} page address.")
    if "/" not in raw and not raw.lower().endswith(".com"):
        path, query = [raw.removeprefix("@")], ""
        if network == "linkedin":
            path = ["company", *path]
        elif network == "youtube":
            path = [f"@{path[0]}"]
    else:
        parts = urlsplit(raw if "://" in raw else f"https://{raw}")
        host = (parts.hostname or "").lower()
        if parts.scheme not in ("http", "https") or not any(
            host == h or host.endswith(f".{h}") for h in _HOSTS[network]
        ):
            raise bad
        path, query = [p for p in parts.path.split("/") if p], parts.query
    if not path:
        raise bad
    first = path[0].lower()

    if network == "facebook" and first == "profile.php":  # a Page without a username yet
        page_id = parse_qs(query).get("id", [""])[0]
        if not page_id.isdigit():
            raise bad
        return f"https://www.facebook.com/profile.php?id={page_id}"
    if network == "linkedin":
        if first not in ("company", "showcase", "school", "in") or len(path) < 2:
            raise bad
        keep = [first, path[1]]
    elif network == "youtube" and first in ("channel", "c", "user"):
        if len(path) < 2:
            raise bad
        keep = [first, path[1]]
    elif network == "facebook" and first in ("people", "pages") and len(path) >= 3:
        keep = path[:3]
    elif first in _NOT_ACCOUNTS or (network == "youtube" and not first.startswith("@")):
        raise bad
    else:
        keep = path[:1]
    if not all(_NAME.match(p.removeprefix("@")) for p in keep):
        raise bad
    return f"https://www.{_HOSTS[network][0]}/{'/'.join(keep)}"


def of(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    """The account's saved pages, in the usual order. Never those of the account above."""
    b = db.get(Branding, tenant_id)
    saved = (b.social_links if b else None) or {}
    return {n: saved[n] for n in NETWORKS if saved.get(n)}
