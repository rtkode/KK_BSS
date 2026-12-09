"""Roamability: eSIM / SIM provisioning, prepaid packages, zones and reporting.

Sign-in: POST {token URL} (default {base URL}/auth) with {"userName", "password"} answers
{"jwt": "..."}; every other call sends "Authorization: Bearer <jwt>". The token is kept
(per connection, in memory) until shortly before it expires, and fetched again once if the
supplier answers 401.

Account values that differ per contract are connection settings, not code: the reseller id,
the default destination zone for package templates, the entity id for sales graphs, the time
zone for reports and the SMS sender name.

Endpoints are the ones the previous system used (paths relative to the base URL).
"""

from __future__ import annotations

import base64
import hashlib
import json
import threading
import time
from typing import Any

from app.integrations.suppliers.base import Param, SupplierApiError, operation
from app.integrations.suppliers.http import HttpAdapter

_tokens: dict[str, tuple[str, float]] = {}
_lock = threading.Lock()
TOKEN_FALLBACK_SECONDS = 15 * 60

SUBSCRIBER = Param(
    "subscriberId", "Subscriber id", "integer", required=True,
    help="Roamability's subscriber (subscription) id for the SIM.",
)  # fmt: skip
ICCID = Param("iccid", "ICCID", required=True, placeholder="8910…")
IMEI = Param("imei", "IMEI", required=True)
FROM_DATE = Param("fromDate", "From", "date", required=True)
TO_DATE = Param("toDate", "To", "date", required=True)


def clear_token_cache() -> None:
    with _lock:
        _tokens.clear()


def _jwt_expiry(token: str) -> float | None:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        exp = json.loads(base64.urlsafe_b64decode(payload)).get("exp")
        return float(exp) if exp else None
    except (IndexError, ValueError, TypeError, AttributeError):
        return None


class RoamabilityAdapter(HttpAdapter):
    key = "roamability"
    name = "Roamability"
    description = "eSIM provisioning, prepaid packages, location zones and reseller reports."
    auth_types = ("token",)
    supplier_names = ("roamability",)
    settings_fields = (
        Param("reseller_id", "Reseller id", "integer", required=True,
              help="Our reseller account number at Roamability (financials, location zones)."),
        Param("destination_zone_id", "Default destination zone id", "integer",
              help="Used for new package templates when none is given."),
        Param("entity_id", "Entity id (reports)", "integer",
              help="The entity the sales graphs are drawn for."),
        Param("time_zone", "Report time zone", default="UTC", placeholder="Asia/Kolkata"),
        Param("sms_sender", "SMS sender name", placeholder="YourBrand",
              help="Shown as the sender of SMS sent to subscribers."),
    )  # fmt: skip

    # ------------------------------------------------------------ sign-in

    def _cache_key(self) -> str:
        c = self.config
        raw = f"{c.connection_id}|{c.token_url}|{c.username}|{c.secret}"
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
        # Roamability's sign-in sits at {base}/auth (e.g. .../portal -> .../portal/auth).
        token_url = c.token_url or f"{c.base_url.rstrip('/')}/auth"
        if not c.username or not c.secret:
            raise SupplierApiError("Set the username and password on this connection.")
        body = self.send_json(
            "POST", token_url, label="Sign in (get token)", signed=False,
            json_body={"userName": c.username, "password": c.secret}, ok_statuses=(200, 201),
        )  # fmt: skip
        token = None
        if isinstance(body, dict):
            data = body.get("data")
            nested: dict[str, Any] = data if isinstance(data, dict) else {}
            for k in ("jwt", "token", "accessToken", "access_token"):
                token = token or body.get(k) or nested.get(k)
        if not token or not isinstance(token, str):
            raise SupplierApiError(
                "The sign-in answered, but without a token (jwt). See the response below."
            )
        self.masker.add(token)
        expires = (_jwt_expiry(token) or time.time() + TOKEN_FALLBACK_SECONDS + 60) - 60
        with _lock:
            _tokens[key] = (token, expires)
        return str(token)

    def auth_headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._token()}"}

    def call(self, method: str, path: str, *, label: str, **kw: Any) -> Any:
        try:
            return self.send_json(method, path, label=label, **kw)
        except SupplierApiError as exc:
            if exc.http_status != 401:
                raise
        self._token(fresh=True)  # the saved token was refused: sign in again, once
        return self.send_json(method, path, label=f"{label} (after signing in again)", **kw)

    # ------------------------------------------------------------ connection

    @operation(
        key="test_connection", label="Test connection", group="Connection",
        description="Signs in with the saved username and password and checks a token comes "
        "back. Nothing is changed.",
        method="POST", path="{token URL}", standard="test_connection",
    )  # fmt: skip
    def test_connection(self, p: dict[str, Any]) -> Any:
        token = self._token(fresh=True)
        exp = _jwt_expiry(token)
        left = f", valid for about {int((exp - time.time()) / 60)} minutes" if exp else ""
        return {"_message": f"Signed in to Roamability: token received{left}.", "signed_in": True}

    # ------------------------------------------------------------ SIMs and subscribers

    @operation(
        key="sim_details", label="SIM card details", group="SIMs and subscribers",
        description="A SIM's details by ICCID, including its subscriber id.",
        method="GET", path="/sim-cards/{iccid}", params=(ICCID,), standard="sim_details",
    )  # fmt: skip
    def sim_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"/sim-cards/{p['iccid']}", label="SIM card details")

    @operation(
        key="subscriber_details", label="Subscriber details", group="SIMs and subscribers",
        description="A subscriber's status, services and plan.",
        method="GET", path="/subscribers/{subscriberId}", params=(SUBSCRIBER,),
        standard="subscriber_details",
    )  # fmt: skip
    def subscriber_details(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"/subscribers/{p['subscriberId']}", label="Subscriber details")

    @operation(
        key="device_by_imei", label="Device by IMEI", group="SIMs and subscribers",
        description="The device and subscriber seen with an IMEI.",
        method="GET", path="/subscriber-info/devices/{imei}", params=(IMEI,),
    )  # fmt: skip
    def device_by_imei(self, p: dict[str, Any]) -> Any:
        return self.call("GET", f"/subscriber-info/devices/{p['imei']}", label="Device by IMEI")

    @operation(
        key="network_events", label="Network events", group="SIMs and subscribers",
        description="Signalling events for a device (attach, location updates, data sessions).",
        method="POST", path="/subscriber-info/network-events/{imei}",
        params=(IMEI, FROM_DATE, TO_DATE,
                Param("eventType", "Event type", "select", required=True, default="S6A",
                      options=("SS7", "CCR", "S6A", "HTTP_MODULE")),
                Param("pageNumber", "Page", "integer", default=0),
                Param("pageSize", "Page size", "integer", default=20)),
    )  # fmt: skip
    def network_events(self, p: dict[str, Any]) -> Any:
        body = {
            "paging": {"pageNumber": p.get("pageNumber", 0), "pageSize": p.get("pageSize", 20)},
            "fromDate": p["fromDate"], "toDate": p["toDate"], "eventType": p["eventType"],
        }  # fmt: skip
        return self.call(
            "POST", f"/subscriber-info/network-events/{p['imei']}", label="Network events",
            json_body=body,
        )  # fmt: skip

    @operation(
        key="allowed_networks", label="Allowed networks", group="SIMs and subscribers",
        description="The networks a subscriber may use, searchable.",
        method="POST", path="/subscribers/{subscriberId}/allowed-networks",
        params=(SUBSCRIBER,
                Param("searchBy", "Search by", "select",
                      options=("COUNTRY_NAME", "NETWORK_NAME", "TADIG_CODE",
                               "ALLOWED_LIST_NAME", "MCC_MNC")),
                Param("searchKey", "Search for"),
                Param("sortBy", "Sort by", default="countryName"),
                Param("sortDir", "Sort", "select", default="ASC", options=("ASC", "DESC")),
                Param("pageNumber", "Page", "integer", default=0),
                Param("pageSize", "Page size", "integer", default=20)),
    )  # fmt: skip
    def allowed_networks(self, p: dict[str, Any]) -> Any:
        body: dict[str, Any] = {
            "paging": {"pageNumber": p.get("pageNumber", 0), "pageSize": p.get("pageSize", 20)},
            "sortDir": p.get("sortDir", "ASC"), "sortBy": p.get("sortBy", "countryName"),
            "searchKey": p.get("searchKey", ""),
        }  # fmt: skip
        if p.get("searchBy"):
            body["searchBy"] = p["searchBy"]
        return self.call(
            "POST", f"/subscribers/{p['subscriberId']}/allowed-networks",
            label="Allowed networks", json_body=body,
        )  # fmt: skip

    # ------------------------------------------------------------ service state

    @operation(
        key="set_services", label="Switch services on / off", group="Service",
        description="Turns data, outgoing / incoming calls and SMS on or off for a subscriber.",
        method="POST", path="/subscriber-info/api/service-activation",
        params=(SUBSCRIBER,
                Param("dataAllowed", "Data", "boolean", default=True),
                Param("mocallowed", "Outgoing calls", "boolean", default=False),
                Param("mtcallowed", "Incoming calls", "boolean", default=False),
                Param("mosmsallowed", "Outgoing SMS", "boolean", default=False),
                Param("mtsmsallowed", "Incoming SMS", "boolean", default=False)),
        changes_service=True, standard="set_services",
    )  # fmt: skip
    def set_services(self, p: dict[str, Any]) -> Any:
        body = {k: p[k] for k in ("subscriberId", "mocallowed", "mtcallowed", "mosmsallowed",
                                  "mtsmsallowed", "dataAllowed")}  # fmt: skip
        return self.call(
            "POST", "/subscriber-info/api/service-activation", label="Service activation",
            json_body=body,
        )  # fmt: skip

    @operation(
        key="update_permissions", label="Update service permissions", group="Service",
        description="Sets a subscriber's permissions (calls, data, SMS) on the subscriber record.",
        method="POST", path="/subscriber-info/{subscriberId}",
        params=(SUBSCRIBER,
                Param("allowedDATA", "Data", "boolean", default=True),
                Param("allowedMOC", "Outgoing calls", "boolean", default=False),
                Param("allowedMTC", "Incoming calls", "boolean", default=False),
                Param("allowedMOSMS", "Outgoing SMS", "boolean", default=False),
                Param("allowedMTSMS", "Incoming SMS", "boolean", default=False)),
        changes_service=True,
    )  # fmt: skip
    def update_permissions(self, p: dict[str, Any]) -> Any:
        perms = {k: p[k] for k in ("allowedMOC", "allowedMTC", "allowedDATA", "allowedMOSMS",
                                   "allowedMTSMS")}  # fmt: skip
        return self.call(
            "POST", f"/subscriber-info/{p['subscriberId']}", label="Update permissions",
            json_body={"permissions": perms},
        )  # fmt: skip

    @operation(
        key="suspend", label="Suspend subscriber", group="Service",
        description="Stops service for a subscriber until it is reactivated.",
        method="POST", path="/subscriber-info/api/suspend", params=(SUBSCRIBER,),
        changes_service=True, standard="suspend",
    )  # fmt: skip
    def suspend(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/subscriber-info/api/suspend", label="Suspend",
            json_body={"subscriberId": p["subscriberId"]},
        )  # fmt: skip

    @operation(
        key="reactivate", label="Reactivate subscriber", group="Service",
        description="Brings a suspended subscriber back into service.",
        method="POST", path="/subscriber-info/api/reactivate", params=(SUBSCRIBER,),
        changes_service=True, standard="reactivate",
    )  # fmt: skip
    def reactivate(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/subscriber-info/api/reactivate", label="Reactivate",
            json_body={"subscriberId": p["subscriberId"]},
        )  # fmt: skip

    @operation(
        key="disconnect", label="Disconnect subscriber", group="Service",
        description="Ends a subscriber's service for good. This cannot be undone.",
        method="POST", path="/subscriber-info/api/disconnect", params=(SUBSCRIBER,),
        changes_service=True, standard="terminate",
    )  # fmt: skip
    def disconnect(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/subscriber-info/api/disconnect", label="Disconnect",
            json_body={"subscriberId": p["subscriberId"]},
        )  # fmt: skip

    @operation(
        key="set_pricing_plan", label="Change pricing plan", group="Service",
        description="Moves a subscriber to another pricing plan.",
        method="POST", path="/subscriber-info/api/pricing-plan",
        params=(SUBSCRIBER,
                Param("pricingPlanId", "Pricing plan id", "integer", required=True),
                Param("internationalPricingPlanId", "International pricing plan id", "integer",
                      required=True)),
        changes_service=True,
    )  # fmt: skip
    def set_pricing_plan(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/subscriber-info/api/pricing-plan", label="Pricing plan", json_body=p
        )

    @operation(
        key="send_sms", label="Send SMS", group="Service",
        description="Sends a text message to a subscriber.",
        method="POST", path="/subscribers/{subscriberId}/sms",
        params=(SUBSCRIBER,
                Param("text", "Message", "text", required=True),
                Param("sender", "Sender", setting="sms_sender", required=True)),
        changes_service=True, standard="send_sms",
    )  # fmt: skip
    def send_sms(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", f"/subscribers/{p['subscriberId']}/sms", label="Send SMS",
            json_body={"text": p["text"], "sender": p["sender"]},
        )  # fmt: skip

    # ------------------------------------------------------------ prepaid packages

    @operation(
        key="list_packages", label="Packages on a subscriber", group="Packages",
        description="The prepaid packages a subscriber has, with what is left of each.",
        method="GET", path="/pre-paid-packages/list/{subscriberId}",
        params=(SUBSCRIBER, Param("show_expired", "Include expired", "boolean", default=True)),
        standard="list_plans",
    )  # fmt: skip
    def list_packages(self, p: dict[str, Any]) -> Any:
        return self.call(
            "GET", f"/pre-paid-packages/list/{p['subscriberId']}", label="Packages",
            params={"show_expired": str(p.get("show_expired", True)).lower()},
        )  # fmt: skip

    @operation(
        key="assign_package", label="Assign package", group="Packages",
        description="Gives a subscriber a package from one of our package templates.",
        method="POST", path="/pre-paid-packages/assign",
        params=(SUBSCRIBER,
                Param("prePaidPackageTemplateId", "Package template id", "integer",
                      required=True)),
        changes_service=True, standard="assign_plan",
    )  # fmt: skip
    def assign_package(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/pre-paid-packages/assign", label="Assign package",
            json_body={"subscriberId": p["subscriberId"],
                       "prePaidPackageTemplateId": p["prePaidPackageTemplateId"]},
        )  # fmt: skip

    @operation(
        key="expire_package", label="Expire package", group="Packages",
        description="Ends one of a subscriber's packages now.",
        method="POST", path="/pre-paid-packages/api/expire",
        params=(SUBSCRIBER,
                Param("subscriberPrePaidPackageId", "Subscriber package id", "integer",
                      required=True, help="The id of the package on the subscriber, from "
                      "\"Packages on a subscriber\".")),
        changes_service=True, standard="expire_plan",
    )  # fmt: skip
    def expire_package(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/pre-paid-packages/api/expire", label="Expire package",
            json_body={"subscriberId": p["subscriberId"],
                       "subscriberPrePaidPackageId": p["subscriberPrePaidPackageId"]},
        )  # fmt: skip

    @operation(
        key="create_package_template", label="Create package template", group="Packages",
        description="A new package template (data, minutes, SMS, validity, price) to assign "
        "to subscribers.",
        method="POST", path="/pre-paid-packages/templates",
        params=(Param("prePaidPackageTemplateName", "Name", required=True),
                Param("locationZoneId", "Location zone id", "integer", required=True),
                Param("destinationZoneId", "Destination zone id", "integer",
                      setting="destination_zone_id", required=True),
                Param("validityPeriodDays", "Validity (days)", "integer", required=True),
                Param("dataByte", "Data (bytes)", "integer", required=True,
                      help="1 GB = 1073741824 bytes."),
                Param("mocSecond", "Outgoing call seconds", "integer", default=0),
                Param("mtcSecond", "Incoming call seconds", "integer", default=0),
                Param("moSmsNumber", "Outgoing SMS", "integer", default=0),
                Param("mtSmsNumber", "Incoming SMS", "integer", default=0),
                Param("prePaidPackagePrice", "Price", "integer", default=0),
                Param("currency", "Currency", default="USD"),
                Param("priority", "Priority", "integer", default=1),
                Param("dailyResetSlices", "Reset slices daily", "boolean", default=False),
                Param("dataSlices", "Data slices (JSON)", "json", default=[],
                      placeholder='[{"dataByte": 1073741824, "order": 1, "bitRate": 0}]'),
                Param("key1", "Our reference 1"), Param("key2", "Our reference 2")),
        changes_service=True,
    )  # fmt: skip
    def create_package_template(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/pre-paid-packages/templates", label="Create package template", json_body=p
        )

    @operation(
        key="pricing_plans", label="Pricing plans", group="Packages",
        description="The pricing plans on our account.",
        method="GET", path="/pricing-plans", standard="plan_catalogue",
    )  # fmt: skip
    def pricing_plans(self, p: dict[str, Any]) -> Any:
        return self.call("GET", "/pricing-plans", label="Pricing plans")

    @operation(
        key="create_location_zone", label="Create location zone", group="Packages",
        description="A group of countries a package works in.",
        method="POST", path="/zones/location-zones",
        params=(Param("name", "Name", required=True),
                Param("countries", "Country ids", required=True,
                      help="Roamability country ids, separated by commas."),
                Param("resellerId", "Reseller id", "integer", setting="reseller_id",
                      required=True),
                Param("key1", "Our reference 1"), Param("key2", "Our reference 2"),
                Param("key3", "Our reference 3")),
        changes_service=True,
    )  # fmt: skip
    def create_location_zone(self, p: dict[str, Any]) -> Any:
        ids = [x.strip() for x in str(p["countries"]).split(",") if x.strip()]
        body = {**p, "countries": [{"id": x} for x in ids]}
        return self.call("POST", "/zones/location-zones", label="Create zone", json_body=body)

    # ------------------------------------------------------------ account and reports

    @operation(
        key="reseller_financials", label="Reseller financials", group="Account and reports",
        description="Our balance and credit with Roamability.",
        method="GET", path="/reseller-info/{resellerId}/financials",
        params=(Param("resellerId", "Reseller id", "integer", setting="reseller_id",
                      required=True),),
        standard="account_balance",
    )  # fmt: skip
    def reseller_financials(self, p: dict[str, Any]) -> Any:
        return self.call(
            "GET", f"/reseller-info/{p['resellerId']}/financials", label="Reseller financials"
        )

    def _graph(self, endpoint: str, p: dict[str, Any]) -> Any:
        body = {
            "countryCode": [], "customerCode": [], "accountCode": [], "operatorCode": [],
            "vendorCode": [], "showCost": p.get("showCost", False), "scope": "ALL",
            "timeAgoList": [0], "timeRangeType": "CUSTOM",
            "usageTypes": ["DATA", "MO_CALL", "MT_CALL", "MT_SMS", "MO_SMS"],
            "timeZone": p.get("timeZone") or "UTC", "entityId": p["entityId"],
            "fromDate": p["fromDate"], "toDate": p["toDate"],
        }  # fmt: skip
        return self.call("POST", f"/graphs/{endpoint}/", label=f"Graph: {endpoint}",
                         json_body=body)  # fmt: skip

    _GRAPH_PARAMS = (
        FROM_DATE, TO_DATE,
        Param("entityId", "Entity id", "integer", setting="entity_id", required=True),
        Param("timeZone", "Time zone", setting="time_zone"),
        Param("showCost", "Show cost", "boolean", default=False),
    )  # fmt: skip

    @operation(
        key="sales_graph", label="Sales over time", group="Account and reports",
        description="Usage and sales by day for a date range.",
        method="POST", path="/graphs/sales/", params=_GRAPH_PARAMS,
    )  # fmt: skip
    def sales_graph(self, p: dict[str, Any]) -> Any:
        return self._graph("sales", p)

    @operation(
        key="sales_total", label="Sales totals", group="Account and reports",
        description="Usage and sales totals for a date range.",
        method="POST", path="/graphs/salesTotal/", params=_GRAPH_PARAMS,
    )  # fmt: skip
    def sales_total(self, p: dict[str, Any]) -> Any:
        return self._graph("salesTotal", p)

    @operation(
        key="esim_status_notification", label="Send eSIM status notification",
        group="Account and reports",
        description="Asks Roamability to send an eSIM status notification (as its webhook "
        "would) for a subscriber. Useful to test our callback address.",
        method="POST", path="/notifications/customer-url/webhooks/esim-status",
        params=(Param("subscriberId", "Subscriber id", "integer"),
                Param("body", "Notification body (JSON)", "json", required=True,
                      placeholder='{"iccid": "...", "notificationPointId": 1, '
                                  '"notificationPointStatus": {"status": "Executed-Success"}}')),
    )  # fmt: skip
    def esim_status_notification(self, p: dict[str, Any]) -> Any:
        return self.call(
            "POST", "/notifications/customer-url/webhooks/esim-status",
            label="eSIM status notification", json_body=p,
        )  # fmt: skip
