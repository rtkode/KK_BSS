"""Application settings, read from environment variables (or a .env file).

Secrets never live in code. Anything sensitive comes from the environment or from the
encrypted instance configuration written by the setup wizard (see core/instance.py).
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: Literal["development", "test", "production"] = "production"
    app_name: str = "KK BSS"

    # Used to derive encryption keys (instance config, TOTP secrets). Must be long and random.
    app_secret_key: SecretStr = Field(min_length=32)

    # Optional: when all DB_* values are set, the setup wizard is skipped.
    db_host: str | None = None
    db_port: int = 3306
    db_user: str | None = None
    db_password: SecretStr | None = None
    db_name: str | None = None

    # Partner API sandbox: a separate database with the same schema, on the same server.
    # Defaults to "<db_name>_sandbox". Sandbox calls return 503 if it cannot be reached.
    sandbox_db_name: str | None = None
    partner_api_rate_limit_per_minute: int = 120

    # The previous system's database (tele2), read-only: countries, regions and later more are
    # imported from it (Master data > Countries > Import). Nothing is ever written to it.
    legacy_db_host: str | None = None
    legacy_db_port: int = 3306
    legacy_db_user: str | None = None
    legacy_db_password: SecretStr | None = None
    legacy_db_name: str | None = None

    # Address of the admin site, used for links in emails (e.g. https://admin.example.com).
    # An account's custom domain wins; without either, the address of the current request.
    public_base_url: str | None = None
    # Optional: give each partner sign-in page its own sub-domain, e.g. with "kkbss.com" the
    # partner "acme" signs in at https://acme.kkbss.com (needs a wildcard DNS record and
    # certificate). Without it partner pages live at <public address>/p/<partner short name>.
    # An account's own custom domain always wins. "localhost" works for trying it out locally
    # (http://acme.localhost:5173).
    partner_login_domain: str | None = None
    # Customer shops (Partners > Storefronts). With "shops.example.com" the partner "acme" gets
    # its shop at https://acme.shops.example.com (wildcard DNS and certificate, pointed at the
    # storefront server). Without it shops live at <public address>/s/<partner short name>. A
    # shop's own domain always wins.
    store_domain: str | None = None
    # A partner's own domain bought elsewhere (Storefront > "Connect your own domain"): the host
    # name a sub-domain (shop.acme.com) CNAMEs to, e.g. shops.kkbss.com, and the server's fixed
    # public address (an Elastic IP) a root domain (acme.com) points its A record at. Unset: the
    # admin site's own address (PUBLIC_BASE_URL) is shown.
    store_dns_target: str | None = None
    store_server_ip: str | None = None
    store_rate_limit_per_minute: int = 600
    # Websites outside this platform whose pages may call a shop's Store API from the browser,
    # as a JSON list of full origins, e.g. ["https://www.acme.com"]. A shop's own pages always
    # may; any other website is refused.
    store_allowed_origins: list[str] = []
    # The Next.js storefront server (storefront-next/), for shops that pick Next.js as their
    # front end, e.g. http://127.0.0.1:3000. Unset: Next.js shops show their template instead (or
    # a "starting" page without one). NEXTJS_STORE_SECRET is shared with that server so its
    # page-rendering calls to the Store API are not rate-limited as one visitor.
    nextjs_store_url: str | None = None
    nextjs_store_secret: SecretStr | None = None
    # Set only by ./dev.sh (local work): its folder (.dev/). It turns on the super admin's
    # "Update the app" button, which asks dev.sh to pull the code and restart. Never set it on
    # a server.
    dev_tools_dir: str | None = None
    # Install the templates shipped in app/storefront_builtin on startup (emosim).
    install_builtin_templates: bool = True
    # Payment providers' API addresses (changed only to point tests at a fake server).
    stripe_api_base: str = "https://api.stripe.com"
    # Where providers send payment events (webhooks). Must be reachable from the internet over
    # https; without it, PUBLIC_BASE_URL. The path /store-api/v1/payments/... is added.
    payments_webhook_base_url: str | None = None
    # Prepaid wallets only see live sales. Set to also hold and charge test-mode payments (to
    # try wallets out end to end with a provider's test keys; never in production).
    wallet_charge_test_orders: bool = False
    # Where a shop's visitor is, for shops that only sell to some countries: request headers
    # holding the visitor's country code, set by the CDN or proxy in front (Cloudflare sends
    # CF-IPCountry; nginx with the GeoIP2 module can set X-Country-Code). First one found wins.
    # Anyone can send such a header, so they are trusted first only when the Super Admin picks
    # "CDN header" (Customers > settings); otherwise the visitor's address is looked up first.
    geo_country_headers: str = "cf-ipcountry,x-country-code,x-geo-country,cloudfront-viewer-country"
    # For trying location rules on a laptop (no CDN in front): every visitor is in this country.
    # Never set it in production.
    geo_test_country: str | None = None
    # Without a CDN header, the visitor's IP is looked up in a free country database (DB-IP
    # Lite, CC BY 4.0), kept as <instance_dir>/geoip-country.mmdb. It is downloaded on startup
    # when missing or older than 35 days, and by `python -m app.cli geoip-update`. Off: header only.
    geoip_auto_update: bool = True
    geoip_url: str = "https://download.db-ip.com/free/dbip-country-lite-{year}-{month}.mmdb.gz"
    # Outgoing mail: refuse SMTP servers on private addresses for accounts below the platform
    # (stops a partner using the mail test to probe the internal network).
    mail_allow_private_hosts_for_partners: bool = False

    instance_dir: Path = Path("instance")
    media_dir: Path = Path("media")
    # Uploaded storefront templates, one folder per version.
    storefront_dir: Path = Path("storefronts")
    # Largest template zip accepted (bytes).
    max_template_bytes: int = 60 * 1024 * 1024
    # Database backups made from Settings > Database server.
    backup_dir: Path = Path("backups")
    # Sample the database once a minute for the control panel (off in tests).
    db_monitor: bool = True
    # Send scheduled marketing campaigns in the background (Campaigns module; off in tests).
    campaign_worker: bool = True
    # Raises alarms for paid orders that got no eSIM and runs their timers (esim_rescue.py).
    esim_rescue_worker: bool = True
    # API keys: warns about blocked calls and keys about to expire, and clears old call logs
    # (services/api_guard.py). Days the calls of the B2B and B2C APIs are kept.
    api_guard_worker: bool = True
    api_log_days: int = 180
    # Customer Service: the monitoring agent and idle-chat closing run once a minute (off in
    # tests), and the AI key bots use when their account has none of its own (optional).
    service_worker: bool = True
    # Runs the automation agents on their schedule (Automation module).
    automation_worker: bool = True
    # Scheduled CDR syncs from suppliers' sFTP servers (app/services/cdr_import.py).
    cdr_worker: bool = True
    # Renews MVNO subscriptions: reminders, saved cards, suspensions (app/services/mvno_billing.py).
    mvno_worker: bool = True
    # Sends the automatic emails of Customers > Engagement (app/services/engagement.py).
    engagement_worker: bool = True
    anthropic_api_key: SecretStr | None = None

    # Tata Communications MOVE (Suppliers > API console, "Tata Communications MOVE" integration).
    # A Tata connection that leaves its client id, secret, token URL or scope empty uses these;
    # the subscription keys and initiator id always come from here unless the connection sets
    # them. Leave empty when Tata is not used.
    tata_token_url: str | None = None
    tata_scope: str | None = None
    tata_client_id: str | None = None
    tata_client_secret: SecretStr | None = None
    tata_subscription_key: SecretStr | None = None
    tata_initiator_id: str | None = None
    tata_iot_subscription_key: SecretStr | None = None

    # Setup wizard protection. If unset, a random token is generated and logged at startup.
    setup_token: SecretStr | None = None

    # First-run Super Admin. Used once; ignored after bootstrap has completed.
    bootstrap_admin_email: str | None = None
    bootstrap_admin_password: SecretStr | None = None
    bootstrap_admin_name: str = "Super Admin"

    session_ttl_hours: int = 12
    session_idle_minutes: int = 60
    session_cookie_name: str = "kk_session"
    cookie_secure: bool = True

    require_mfa_for_super_admin: bool = True
    # Partners and sub-partners need an active license to work (services/licensing). The Super
    # Admin can also switch this off in License Management; off here wins.
    licensing_enforced: bool = True
    # A shop opens only once onboarding is in place: active supplier, rate card from the account
    # above, payment gateway (services/partners.shop_needs). Tests switch it off except their own.
    shop_onboarding_enforced: bool = True
    login_max_failures: int = 5
    login_lockout_minutes: int = 15
    login_rate_limit_per_minute: int = 20

    max_upload_bytes: int = 1_048_576
    cors_origins: list[str] = []

    @field_validator("instance_dir", "media_dir", "backup_dir", "storefront_dir")
    @classmethod
    def _absolute(cls, v: Path) -> Path:
        return v.resolve()

    @property
    def env_database_configured(self) -> bool:
        return bool(self.db_host and self.db_user and self.db_name and self.db_password)


@lru_cache
def get_settings() -> Settings:
    return Settings()
