"""The visitor's country from their IP address, for shops that sell to some countries only.

See customers.locate for when a CDN header (Cloudflare's CF-IPCountry and the like) counts. When
there is none (no CDN in front, a plain server) the IP is looked up in a free country database,
DB-IP Lite (CC BY 4.0, https://db-ip.com), in MaxMind's .mmdb format. The file lives in the
instance folder so it survives restarts; it is fetched on startup when missing or more than 35
days old, and by `python -m app.cli geoip-update`. Without the file, lookups return None.
"""

from __future__ import annotations

import contextlib
import gzip
import ipaddress
import logging
import os
import threading
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import maxminddb

from app.core.config import Settings

log = logging.getLogger(__name__)
FILE = "geoip-country.mmdb"
MAX_AGE = timedelta(days=35)
AGENT = "Mozilla/5.0 (compatible; KK-BSS geoip-update)"
_lock = threading.Lock()
_reader: tuple[Path, float, Any] | None = None  # path, mtime, reader
_updating = False


def path(settings: Settings) -> Path:
    return settings.instance_dir / FILE


def _open(p: Path) -> Any | None:
    """The database, opened once and again when the file changes."""
    global _reader
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return None
    with _lock:
        if _reader is None or _reader[0] != p or _reader[1] != mtime:
            try:
                r = maxminddb.open_database(str(p))
            except (OSError, ValueError, maxminddb.InvalidDatabaseError) as e:
                log.warning("geoip: can't read %s: %s", p, e)
                return None
            if _reader is not None:
                with contextlib.suppress(Exception):  # an old reader that won't close
                    _reader[2].close()
            _reader = (p, mtime, r)
        return _reader[2]


def country(settings: Settings, ip: str | None) -> str | None:
    """ISO 3166 alpha-2 for a public IP address, or None (unknown, private, no database)."""
    if not ip:
        return None
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return None
    if not addr.is_global:
        return None
    r = _open(path(settings))
    if r is None:
        return None
    try:
        rec = r.get(str(addr))
    except ValueError:
        return None
    code = ((rec or {}).get("country") or {}).get("iso_code") if isinstance(rec, dict) else None
    return code.upper() if isinstance(code, str) and len(code) == 2 else None


@dataclass
class Status:
    ready: bool
    updated_at: datetime | None


def status(settings: Settings) -> Status:
    p = path(settings)
    if not p.exists() or _open(p) is None:
        return Status(False, None)
    return Status(True, datetime.fromtimestamp(p.stat().st_mtime, UTC))


def update(settings: Settings, *, timeout: float = 60) -> Path:
    """Download this month's database (or last month's, early in the month) and swap it in."""
    now = datetime.now(UTC)
    tried = []
    for when in (now, now.replace(day=1) - timedelta(days=1)):
        url = settings.geoip_url.format(year=when.year, month=f"{when.month:02d}")
        tried.append(url)
        try:
            # DB-IP refuses Python's default User-Agent with a 403.
            req = urllib.request.Request(url, headers={"User-Agent": AGENT})  # noqa: S310
            with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - https URL
                data = gzip.decompress(resp.read())
        except Exception as e:
            log.info("geoip: %s: %s", url, e)
            continue
        p = path(settings)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_bytes(data)
        try:
            maxminddb.open_database(str(tmp)).close()
        except Exception as e:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"Downloaded file isn't a country database: {e}") from e
        os.replace(tmp, p)
        log.info("geoip: updated from %s", url)
        return p
    raise RuntimeError(
        "Couldn't download the country database (" + ", ".join(tried) + "). Download the "
        "MMDB file from https://db-ip.com/db/download/ip-to-country-lite, unzip it and save "
        f"it as {path(settings)}."
    )


def update_in_background(settings: Settings) -> None:
    """On startup: fetch the database when missing or old, without holding up the app."""
    global _updating
    if not settings.geoip_auto_update or settings.app_env == "test":
        return
    st = status(settings)
    if st.ready and st.updated_at and datetime.now(UTC) - st.updated_at < MAX_AGE:
        return
    if _updating:
        return
    _updating = True

    def run() -> None:
        global _updating
        try:
            update(settings)
        except Exception as e:
            log.warning("geoip: %s", e)
        finally:
            _updating = False

    threading.Thread(target=run, name="geoip-update", daemon=True).start()
