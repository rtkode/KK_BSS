"""A shop on a domain the partner bought somewhere else (GoDaddy, Namecheap, Cloudflare...).

The partner types the domain in the storefront's "Connect your own domain" window. We tell them
which DNS records to add at their registrar (`plan`), and `check` looks the domain up and asks it
for /store-api/v1/domain-check to see that it reaches this platform and picks the right shop.

Where the records point:
- STORE_DNS_TARGET: a host name shops CNAME to (e.g. shops.kkbss.com). A sub-domain
  (shop.acme.com) gets a CNAME to it, so moving the server only means changing that one name.
- STORE_SERVER_IP: the server's public address, for a root domain (acme.com), which can't have a
  CNAME. Needs a fixed address (an AWS Elastic IP); a changing one breaks every shop's domain.
Without them we use the admin site's own address (PUBLIC_BASE_URL, else the request's).
"""

from __future__ import annotations

import contextlib
import ipaddress
import socket
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from typing import Literal

import httpx

from app.core.config import Settings
from app.services.login_portal import clean_host

# Two-label endings sold as one (acme.co.uk is a root domain, like acme.com).
_SECOND_LEVEL = {
    "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "ac.uk", "gov.uk",
    "com.au", "net.au", "org.au", "id.au", "asn.au",
    "co.nz", "net.nz", "org.nz", "co.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in",
    "co.za", "org.za", "web.za", "com.sg", "net.sg", "org.sg", "com.my", "net.my",
    "co.jp", "ne.jp", "or.jp", "co.kr", "or.kr", "com.br", "net.br", "org.br",
    "com.mx", "com.ar", "com.co", "com.pe", "com.cn", "net.cn", "org.cn", "com.hk", "com.tw",
    "com.tr", "com.sa", "com.eg", "com.ng", "co.ke", "co.id", "co.th", "com.ph", "com.vn",
    "com.pk", "com.bd", "co.il", "com.es", "com.pl", "co.at", "ae.org", "com.ua",
}  # fmt: skip

LOOKUP_SECONDS = 5.0
Status = Literal["not_set", "waiting", "pointing", "connected"]


@dataclass
class Record:
    type: Literal["A", "CNAME"]
    host: str  # what to type in the registrar's "Host"/"Name" box ("@" = the root domain)
    value: str | None  # None: the server address isn't set up yet
    required: bool = True


@dataclass
class Plan:
    domain: str
    root: str  # the domain as bought (acme.com for shop.acme.com)
    is_root: bool
    records: list[Record]
    target_host: str | None
    target_ip: str | None


@dataclass
class Check:
    status: Status
    found_ips: list[str] = field(default_factory=list)
    found_alias: str | None = None
    expected_ips: list[str] = field(default_factory=list)
    dns_ok: bool = False
    reaches: bool = False
    https: bool = False
    message: str = ""


def _is_ip(host: str | None) -> bool:
    try:
        ipaddress.ip_address(host or "")
        return True
    except ValueError:
        return False


def _public(host: str | None) -> bool:
    """Something the internet can reach (not localhost or a private address)."""
    if not host:
        return False
    if _is_ip(host):
        ip = ipaddress.ip_address(host)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified)
    return host != "localhost" and not host.endswith((".localhost", ".local", ".test"))


def root_of(domain: str) -> str:
    labels = domain.split(".")
    n = 3 if len(labels) >= 3 and ".".join(labels[-2:]) in _SECOND_LEVEL else 2
    return ".".join(labels[-n:])


def targets(settings: Settings, platform_host: str | None) -> tuple[str | None, str | None]:
    """(host name to CNAME to, IP address for A records)."""
    host = clean_host(settings.store_dns_target) or None
    ip = (settings.store_server_ip or "").strip() or None
    platform = clean_host(platform_host)
    if host is None and platform and not _is_ip(platform) and _public(platform):
        host = platform
    if ip is None and _is_ip(platform) and _public(platform):
        ip = platform
    return host, ip


def plan(settings: Settings, domain: str, platform_host: str | None) -> Plan:
    host, ip = targets(settings, platform_host)
    root = root_of(domain)
    is_root = domain == root
    if is_root:
        records = [
            Record("A", "@", ip),
            Record("CNAME", "www", host, required=False) if host
            else Record("A", "www", ip, required=False),
        ]  # fmt: skip
    else:
        name = domain[: -len(root) - 1]
        records = [Record("CNAME", name, host) if host else Record("A", name, ip)]
    return Plan(domain, root, is_root, records, host, ip)


def _lookup(name: str) -> tuple[str, list[str], list[str]]:
    """(canonical name, aliases, IPv4 addresses); raises OSError when the name doesn't resolve."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            return pool.submit(socket.gethostbyname_ex, name).result(timeout=LOOKUP_SECONDS)
        except FutureTimeout:
            raise OSError("timed out") from None


def _expected(p: Plan) -> set[str]:
    want = {p.target_ip} if p.target_ip else set()
    if p.target_host:
        with contextlib.suppress(OSError):
            want.update(_lookup(p.target_host)[2])
    return want


def _asks(url: str, domain: str) -> bool:
    try:
        r = httpx.get(
            url, params={"domain": domain}, timeout=LOOKUP_SECONDS, follow_redirects=False
        )
    except httpx.HTTPError:
        return False
    try:
        return r.status_code == 200 and r.json().get("ok") is True
    except ValueError:
        return False


def check(settings: Settings, domain: str, platform_host: str | None) -> Check:
    p = plan(settings, domain, platform_host)
    want = _expected(p)
    out = Check(status="waiting", expected_ips=sorted(want))
    try:
        canonical, _aliases, ips = _lookup(domain)
    except OSError:
        out.message = "not_found"
        return out
    out.found_ips = sorted(ips)
    out.found_alias = canonical if canonical != domain else None
    out.dns_ok = bool(ips) and (not want or set(ips) <= want)
    if not out.dns_ok:
        out.message = "elsewhere"
        return out
    # Only a domain that points here is asked anything (we never call other people's servers).
    path = "/store-api/v1/domain-check"
    out.reaches = _asks(f"http://{domain}{path}", domain)
    out.https = _asks(f"https://{domain}{path}", domain)
    out.status = "connected" if out.reaches or out.https else "pointing"
    out.message = "" if out.status == "connected" else "no_answer"
    return out
