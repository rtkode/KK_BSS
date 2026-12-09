"""Tata Communications MOVE: subscriptions, add-ons (data plans), people and eSIM profiles.

Sign-in: OAuth 2.0 client credentials. POST {token URL} (form: grant_type, client_id,
client_secret, scope) answers {"access_token", "expires_in"}. Every call then sends:

    Authorization: Bearer <token>
    Ocp-Apim-Subscription-Key: <subscription key>   (the IoT key for MOVE IoT Connect calls)
    InitiatorID: <our initiator id>
    TransactionID: <a new UUID per call>

The token is kept (per connection, in memory) until a minute before it expires, and fetched
again once if Tata answers 401.

Credentials come from the server's .env (TATA_TOKEN_URL, TATA_SCOPE, TATA_CLIENT_ID,
TATA_CLIENT_SECRET, TATA_SUBSCRIPTION_KEY, TATA_INITIATOR_ID, TATA_IOT_SUBSCRIPTION_KEY)
and win over anything saved on the connection (used only where .env is empty).

Endpoints are the ones the previous system (TELEAdminBSS) used against
https://api.move.tatacommunications.com: MOVE SIM Connect RT under /movertapi/v4 and the
eSIM hub under /esimhub-rt/v1. Tata's own reference is behind sign-in on its developer portal;
anything else (MOVE IoT Connect) can be reached with "Custom request".
"""

from __future__ import annotations

import hashlib
import threading
import time
import uuid
from typing import Any, ClassVar
from urllib.parse import urlsplit

from app.integrations.suppliers.base import InputError, Param, SupplierApiError, operation
from app.integrations.suppliers.http import HttpAdapter

DEFAULT_HOST = "https://api.move.tatacommunications.com"
RT = "/movertapi/v4"
ESIM = "/esimhub-rt/v1"
TOKEN_FALLBACK_SECONDS = 30 * 60

_tokens: dict[str, tuple[str, float]] = {}
_lock = threading.Lock()

SUBSCRIPTION = Param(
    "subscriptionId", "Subscription id", required=True,
    help="Tata's subscription id for the SIM (a long id; see ICCID details).",
)  # fmt: skip
ACCOUNT = Param("accountId", "Account id", setting="account_id", required=True)
ICCID = Param("iccid", "ICCID", required=True, placeholder="8991…")
DEEP_GET = Param("deepGet", "Include sub-accounts", "boolean", default=False)
SHOW_EXPIRED = Param("showExpired", "Include expired", "boolean", default=False)
ENTITY_TYPES = ("subscriptionID", "ICCID", "MSISDN")


def clear_token_cache() -> None:
    with _lock:
        _tokens.clear()


def _flag(v: Any) -> str:
    return str(bool(v)).lower()


class TataMoveAdapter(HttpAdapter):
    key = "tata"
    name = "Tata Communications MOVE"
    description = (
        "MOVE SIM Connect: subscriptions, status, add-ons (plans), balances, people and eSIM "
        "profile reservation. Base URL: https://api.move.tatacommunications.com. Sign-in and "
        "keys come from the server's .env (TATA_*); values saved here are used only where it "
        "is empty."
    )
    auth_types = ("oauth2",)
    supplier_names = ("tata",)
    # The server's .env is the source of Tata's credentials: a value set there wins over one
    # saved on the connection (which is only used when .env leaves it empty).
    env_first = True
    env_fallbacks: ClassVar[dict[str, str]] = {
        "token_url": "TATA_TOKEN_URL",
        "scope": "TATA_SCOPE",
        "username": "TATA_CLIENT_ID",
        "secret": "TATA_CLIENT_SECRET",
        "secret:subscription_key": "TATA_SUBSCRIPTION_KEY",
        "secret:iot_subscription_key": "TATA_IOT_SUBSCRIPTION_KEY",
        "setting:initiator_id": "TATA_INITIATOR_ID",
    }
    settings_fields = (
        Param("account_id", "Account id",
              help="Our account at Tata MOVE (account details, IMEI list, eSIM reservations)."),
        Param("initiator_id", "Initiator id",
              help="Sent as InitiatorID on every call. Empty: TATA_INITIATOR_ID from .env."),
        Param("suspend_status", "Status for “Suspend”", placeholder="Suspended",
              help="The lifecycle state Suspend moves a subscription to. Check the names with "
              "“Permitted lifecycle states”."),
        Param("active_status", "Status for “Reactivate”", placeholder="Active",
              help="The lifecycle state Reactivate moves a subscription to."),
    )  # fmt: skip

    # ------------------------------------------------------------ addresses

    def host(self) -> str:
        """Scheme and host of the base URL: paths below are absolute on Tata's API host, so a
        base URL saved with or without /movertapi/v4 works the same."""
        parts = urlsplit((self.config.base_url or "").strip() or DEFAULT_HOST)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise SupplierApiError(f"The base URL should be like {DEFAULT_HOST}.")
        return f"{parts.scheme}://{parts.netloc}"

    def url(self, path: str) -> str:
        if path.startswith(("http://", "https://")):
            return path
        return f"{self.host()}/{path.lstrip('/')}"

    # ------------------------------------------------------------ sign-in

    def _cache_key(self) -> str:
        c = self.config
        raw = f"{c.connection_id}|{c.token_url}|{c.username}|{c.secret}|{c.scope}"
        return hashlib.sha256(raw.encode()).hexdigest()

    def _token(self, *, fresh: bool = False) -> str:
        key = self._cache_key()
        if not fresh:
            with _lock:
                hit = _tokens.get(key)
            if hit and hit[1] > time.time():
                self.masker.add(hit[0])
                return hit[0]
        c = self.config
        if not c.token_url:
            raise SupplierApiError("No token URL: set TATA_TOKEN_URL in .env or on the connection.")
        if not c.username or not c.secret:
            raise SupplierApiError(
                "No client id / secret: set TATA_CLIENT_ID and TATA_CLIENT_SECRET in .env or on "
                "the connection."
            )
        form = {"grant_type": "client_credentials", "client_id": c.username,
                "client_secret": c.secret}  # fmt: skip
        if c.scope:
            form["scope"] = c.scope
        try:
            body = self.send_json(
                "POST", c.token_url, label="Sign in (get token)", signed=False, form_body=form,
                ok_statuses=(200,),
            )  # fmt: skip
        except SupplierApiError as exc:
            if exc.http_status in (400, 401):
                where = ("TATA_CLIENT_SECRET in the server's .env" if "secret" in c.from_env
                         else "the client secret saved on this connection")  # fmt: skip
                exc.message += f" (The secret sent was {where}.)"
            raise
        token = body.get("access_token") if isinstance(body, dict) else None
        if not token:
            raise SupplierApiError("Signed in, but the answer had no access_token.")
        self.masker.add(token)
        try:
            life = float(body.get("expires_in") or TOKEN_FALLBACK_SECONDS)
        except (TypeError, ValueError):
            life = TOKEN_FALLBACK_SECONDS
        with _lock:
            _tokens[key] = (token, time.time() + life - 60)
        return str(token)

    def _key(self, which: str) -> str:
        name = "iot_subscription_key" if which == "iot" else "subscription_key"
        value = self.config.extra_secrets.get(name)
        if not value:
            env = "TATA_IOT_SUBSCRIPTION_KEY" if which == "iot" else "TATA_SUBSCRIPTION_KEY"
            raise SupplierApiError(f"No subscription key: set {env} in .env.")
        return value

    def _headers(self, which: str = "rt") -> dict[str, str]:
        initiator = str(self.config.settings.get("initiator_id") or "").strip()
        if not initiator:
            raise SupplierApiError("No initiator id: set TATA_INITIATOR_ID in .env or on the "
                                   "connection.")  # fmt: skip
        return {
            "Authorization": f"Bearer {self._token()}",
            "Ocp-Apim-Subscription-Key": self._key(which),
            "InitiatorID": initiator,
            "TransactionID": str(uuid.uuid4()),
        }

    def call(self, method: str, path: str, *, label: str, key: str = "rt", **kw: Any) -> Any:
        try:
            return self.send_json(method, path, label=label, headers=self._headers(key),
                                  signed=False, **kw)  # fmt: skip
        except SupplierApiError as exc:
            if exc.http_status != 401:
                raise
        self._token(fresh=True)  # the saved token was refused: sign in again, once
        return self.send_json(method, path, label=f"{label} (after signing in again)",
                              headers=self._headers(key), signed=False, **kw)  # fmt: skip

    # ------------------------------------------------------------ connection

    @operation(
        key="test_connection", label="Test connection", group="Connection",
        description="Gets a token with the client id and secret. With an account id set, also "
        "reads the account, which checks the subscription key and initiator id. Nothing is "
        "changed.",
        method="POST", path="{token URL}", standard="test_connection",
    )  # fmt: skip
    def test_connection(self, p: dict[str, Any]) -> Any:
        self._token(fresh=True)
        missing = [n for n, ok in (
            ("TATA_SUBSCRIPTION_KEY", self.config.extra_secrets.get("subscription_key")),
            ("TATA_INITIATOR_ID", self.config.settings.get("initiator_id")),
        ) if not ok]  # fmt: skip
        if missing:
            raise SupplierApiError(f"Token received, but {' and '.join(missing)} is not set.")
        account = str(self.config.settings.get("account_id") or "").strip()
        if not account:
            return {"_message": "Signed in to Tata MOVE: token received. Set the account id to "
                    "also check the subscription key.", "signed_in": True}  # fmt: skip
        self.call("GET", f"{RT}/accounts/{account}", label="Account details")
        return {"_message": f"Signed in to Tata MOVE and read account {account}.",
                "signed_in": True}  # fmt: skip

    # ------------------------------------------------------------ account

    @operation(
        key="account_details", label="Account details", group="Account",
        description="Our account at Tata MOVE.",
        method="GET", path=f"{RT}/accounts/{{accountId}}", params=(ACCOUNT,),
    )  # fmt: skip
    def account_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/accounts/{p['accountId']}", label="Account details")

    @operation(
        key="account_imei", label="Devices (IMEI) on the account", group="Account",
        description="The IMEIs seen on the account's subscriptions.",
        method="GET", path=f"{RT}/accounts/{{accountId}}/imei", params=(ACCOUNT, DEEP_GET),
    )  # fmt: skip
    def account_imei(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/accounts/{p['accountId']}/imei", label="Account IMEIs",
                         params={"deepGet": _flag(p.get("deepGet"))})  # fmt: skip

    # ------------------------------------------------------------ subscriptions

    @operation(
        key="subscription_details", label="Subscription details", group="Subscriptions",
        description="A subscription's status, SIM, number and plan.",
        method="GET", path=f"{RT}/subscriptions/{{subscriptionId}}",
        params=(SUBSCRIPTION, SHOW_EXPIRED), standard="subscriber_details",
    )  # fmt: skip
    def subscription_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/subscriptions/{p['subscriptionId']}",
                         label="Subscription details",
                         params={"showExpired": _flag(p.get("showExpired"))})  # fmt: skip

    @operation(
        key="subscription_imei", label="Device (IMEI) of a subscription", group="Subscriptions",
        description="The IMEI the SIM was last seen in.",
        method="GET", path=f"{RT}/subscriptions/{{subscriptionId}}/imei",
        params=(SUBSCRIPTION, DEEP_GET),
    )  # fmt: skip
    def subscription_imei(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/subscriptions/{p['subscriptionId']}/imei",
                         label="Subscription IMEI",
                         params={"deepGet": _flag(p.get("deepGet"))})  # fmt: skip

    @operation(
        key="current_balances", label="Current balances", group="Subscriptions",
        description="What is left of a subscription's data, minutes and SMS, by subscription "
        "id, ICCID or number.",
        method="GET", path=f"{RT}/subscriptions/balances/currentBalances",
        params=(Param("entityType", "Look up by", "select", required=True,
                      default="subscriptionID", options=ENTITY_TYPES),
                Param("entityId", "Subscription id, ICCID or number", required=True)),
    )  # fmt: skip
    def current_balances(self, p: dict[str, Any]) -> Any:
        query = {"entityType": p["entityType"], "entityId": p["entityId"]}
        return self.call("GET", f"{RT}/subscriptions/balances/currentBalances",
                         label="Current balances", params=query)  # fmt: skip

    @operation(
        key="permitted_states", label="Permitted lifecycle states", group="Subscriptions",
        description="The states a subscription can be moved to from where it is now.",
        method="GET", path=f"{RT}/subscriptions/{{subscriptionId}}/permittedLifeCycleStates",
        params=(SUBSCRIPTION,),
    )  # fmt: skip
    def permitted_states(self, p: dict[str, Any]) -> Any:
        return self.call(
            "GET", f"{RT}/subscriptions/{p['subscriptionId']}/permittedLifeCycleStates",
            label="Permitted lifecycle states",
        )  # fmt: skip

    def _set_status(self, subscription: str, status: str, label: str) -> Any:
        data = self.call("PUT", f"{RT}/subscriptions/{subscription}/status", label=label,
                         json_body={"status": status})  # fmt: skip
        if not data:
            return {"_message": f"Subscription moved to {status}.", "status": status}
        return data

    @operation(
        key="set_status", label="Change subscription status", group="Subscriptions",
        description="Moves a subscription to another lifecycle state (see “Permitted "
        "lifecycle states” for the names).",
        method="PUT", path=f"{RT}/subscriptions/{{subscriptionId}}/status",
        params=(SUBSCRIPTION, Param("status", "New status", required=True)),
        changes_service=True,
    )  # fmt: skip
    def set_status(self, p: dict[str, Any]) -> Any:
        return self._set_status(p["subscriptionId"], p["status"], "Change status")

    @operation(
        key="suspend", label="Suspend subscription", group="Subscriptions",
        description="Moves a subscription to the connection's suspend status.",
        method="PUT", path=f"{RT}/subscriptions/{{subscriptionId}}/status",
        params=(SUBSCRIPTION,
                Param("status", "Status", setting="suspend_status", required=True,
                      help="Empty: the connection's “Status for Suspend”.")),
        changes_service=True, standard="suspend",
    )  # fmt: skip
    def suspend(self, p: dict[str, Any]) -> Any:
        return self._set_status(p["subscriptionId"], p["status"], "Suspend")

    @operation(
        key="reactivate", label="Reactivate subscription", group="Subscriptions",
        description="Moves a subscription back to the connection's active status.",
        method="PUT", path=f"{RT}/subscriptions/{{subscriptionId}}/status",
        params=(SUBSCRIPTION,
                Param("status", "Status", setting="active_status", required=True,
                      help="Empty: the connection's “Status for Reactivate”.")),
        changes_service=True, standard="reactivate",
    )  # fmt: skip
    def reactivate(self, p: dict[str, Any]) -> Any:
        return self._set_status(p["subscriptionId"], p["status"], "Reactivate")

    # ------------------------------------------------------------ add-ons (plans)

    @operation(
        key="list_addons", label="Add-ons on a subscription", group="Add-ons",
        description="The add-ons (data plans) a subscription has, with their instance ids.",
        method="GET", path=f"{RT}/subscriptions/{{subscriptionId}}/addOns",
        params=(SUBSCRIPTION, SHOW_EXPIRED), standard="list_plans",
    )  # fmt: skip
    def list_addons(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/subscriptions/{p['subscriptionId']}/addOns",
                         label="Add-ons",
                         params={"showExpired": _flag(p.get("showExpired"))})  # fmt: skip

    @operation(
        key="add_addon", label="Add add-on", group="Add-ons",
        description="Gives a subscription an add-on (data plan) from our Tata offer.",
        method="POST", path=f"{RT}/subscriptions/{{subscriptionId}}/addOns",
        params=(SUBSCRIPTION,
                Param("addOn", "Add-on id", required=True,
                      help="The add-on (offer) id at Tata."),
                Param("starting", "Starting", placeholder="2026-12-31T00:00:00Z",
                      help="When it starts. Empty: now."),
                Param("charge", "Charge", help="Optional charge, as Tata expects it.")),
        changes_service=True, standard="assign_plan",
    )  # fmt: skip
    def add_addon(self, p: dict[str, Any]) -> Any:
        body = {k: p[k] for k in ("addOn", "starting", "charge") if p.get(k) not in (None, "")}
        return self.call("POST", f"{RT}/subscriptions/{p['subscriptionId']}/addOns",
                         label="Add add-on", json_body=body)  # fmt: skip

    @operation(
        key="remove_addon", label="Remove add-on", group="Add-ons",
        description="Ends one add-on on a subscription now.",
        method="DELETE",
        path=f"{RT}/subscriptions/{{subscriptionId}}/addOns/{{addOnId}}/{{addOnInstanceId}}",
        params=(SUBSCRIPTION,
                Param("addOnId", "Add-on id", required=True,
                      help="“id” in “Add-ons on a subscription”."),
                Param("addOnInstanceId", "Add-on instance id", required=True,
                      help="“addOnInstanceID” in “Add-ons on a subscription”.")),
        changes_service=True, standard="expire_plan",
    )  # fmt: skip
    def remove_addon(self, p: dict[str, Any]) -> Any:
        path = (f"{RT}/subscriptions/{p['subscriptionId']}/addOns/{p['addOnId']}/"
                f"{p['addOnInstanceId']}")  # fmt: skip
        data = self.call("DELETE", path, label="Remove add-on")
        return data or {"_message": "Add-on removed.", "removed": True}

    # ------------------------------------------------------------ people

    @operation(
        key="create_person", label="Create person", group="People",
        description="Registers an end user (person) at Tata.",
        method="POST", path=f"{RT}/people",
        params=(Param("personRef", "Our reference", required=True),
                Param("firstName", "First name", required=True),
                Param("lastName", "Last name", required=True),
                Param("email", "Email", required=True),
                Param("initials", "Initials"), Param("gender", "Gender"),
                Param("address", "Street"), Param("houseNumber", "House number"),
                Param("postalCode", "Postal code"), Param("city", "City"),
                Param("country", "Country"), Param("phone", "Phone"),
                Param("mobile", "Mobile")),
        changes_service=True,
    )  # fmt: skip
    def create_person(self, p: dict[str, Any]) -> Any:
        return self.call("POST", f"{RT}/people", label="Create person", json_body=p)

    @operation(
        key="person_details", label="Person details", group="People",
        description="A person registered at Tata.",
        method="GET", path=f"{RT}/people/{{personId}}",
        params=(Param("personId", "Person id", required=True),),
    )  # fmt: skip
    def person_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{RT}/people/{p['personId']}", label="Person details")

    # ------------------------------------------------------------ eSIM

    @operation(
        key="iccid_details", label="ICCID details", group="eSIM",
        description="An eSIM profile's details and state by ICCID.",
        method="GET", path=f"{ESIM}/iccidDetails/{{iccid}}", params=(ICCID,),
        standard="sim_details",
    )  # fmt: skip
    def iccid_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"{ESIM}/iccidDetails/{p['iccid']}", label="ICCID details")

    @operation(
        key="reserve_profile", label="Reserve eSIM profile", group="eSIM",
        description="Reserves an eSIM profile (by ICCID or UPID) for download.",
        method="POST", path=f"{ESIM}/profiles/reserveProfile",
        params=(Param("accountId", "Account id", setting="account_id"),
                Param("iccid", "ICCID"), Param("upid", "UPID"), Param("eid", "EID"),
                Param("reservationPeriod", "Reservation period", "integer")),
        changes_service=True,
    )  # fmt: skip
    def reserve_profile(self, p: dict[str, Any]) -> Any:
        if not (p.get("iccid") or p.get("upid")):
            raise InputError("Give an ICCID or a UPID.")
        return self.call("POST", f"{ESIM}/profiles/reserveProfile", label="Reserve profile",
                         json_body=p)  # fmt: skip

    @operation(
        key="release_profile", label="Release eSIM reservation", group="eSIM",
        description="Cancels an eSIM profile reservation.",
        method="DELETE", path=f"{ESIM}/profiles/reserveProfile",
        params=(ICCID, Param("reservationToken", "Reservation token", required=True)),
        changes_service=True,
    )  # fmt: skip
    def release_profile(self, p: dict[str, Any]) -> Any:
        data = self.call("DELETE", f"{ESIM}/profiles/reserveProfile",
                         label="Release reservation", json_body=p)  # fmt: skip
        return data or {"_message": "Reservation released.", "released": True}

    # ------------------------------------------------------------ anything else

    @operation(
        key="custom_request", label="Custom request", group="Other",
        description="Any other MOVE call (for example MOVE IoT Connect) on Tata's API host, "
        "signed like the others. Choose the IoT key for IoT Connect calls.",
        method="ANY", path="/{path}",
        params=(Param("method", "Method", "select", required=True, default="GET",
                      options=("GET", "POST", "PUT", "PATCH", "DELETE")),
                Param("path", "Path", required=True, placeholder="/movertapi/v4/…",
                      help="On https://api.move.tatacommunications.com; starts with /."),
                Param("key", "Subscription key", "select", required=True, default="rt",
                      options=("rt", "iot"),
                      help="rt: TATA_SUBSCRIPTION_KEY · iot: TATA_IOT_SUBSCRIPTION_KEY"),
                Param("query", "Query (JSON)", "json", placeholder='{"showExpired": "false"}'),
                Param("body", "Body (JSON)", "json")),
        changes_service=True,
    )  # fmt: skip
    def custom_request(self, p: dict[str, Any]) -> Any:
        path = str(p["path"]).strip()
        if not path.startswith("/") or path.startswith("//") or "://" in path:
            raise InputError("Path: start with / (it is always on Tata's API host).")
        query = p.get("query")
        if query is not None and not isinstance(query, dict):
            raise InputError('Query (JSON): use an object like {"a": "b"}.')
        kw: dict[str, Any] = {"params": {k: str(v) for k, v in (query or {}).items()} or None}
        if p.get("body") is not None:
            kw["json_body"] = p["body"]
        return self.call(p["method"], path, label=f"{p['method']} {path}", key=p["key"], **kw)
