"""HTTP for REST adapters: one place that sends, times, logs (masked) and explains failures."""

from __future__ import annotations

import json
import time
from typing import Any
from urllib.parse import urlencode

import httpx

from app.integrations.suppliers.base import (
    Exchange,
    SupplierAdapter,
    SupplierApiError,
    body_for_log,
)

USER_AGENT = "KK-BSS/1.0"

# Tests swap in an httpx.MockTransport here; None means the real network.
transport_override: httpx.BaseTransport | None = None


class HttpAdapter(SupplierAdapter):
    """An adapter that talks JSON over HTTPS."""

    def url(self, path: str) -> str:
        base = self.config.base_url.rstrip("/")
        return path if path.startswith(("http://", "https://")) else f"{base}/{path.lstrip('/')}"

    def auth_headers(self) -> dict[str, str]:
        """Headers that sign a request in. Adapters with a sign-in flow override this."""
        return {}

    def send(
        self,
        method: str,
        path: str,
        *,
        label: str,
        json_body: Any = None,
        form_body: dict[str, str] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        signed: bool = True,
        ok_statuses: tuple[int, ...] = (200, 201, 202, 204),
    ) -> httpx.Response:
        url = self.url(path)
        shown_url = f"{url}?{urlencode(params)}" if params else url
        hdrs = {"Accept": "application/json", "User-Agent": USER_AGENT}
        if json_body is not None:
            hdrs["Content-Type"] = "application/json"
        elif form_body is not None:
            hdrs["Content-Type"] = "application/x-www-form-urlencoded"
        if signed:
            hdrs.update(self.auth_headers())
        hdrs.update(headers or {})
        ex = Exchange(
            label=label, method=method, url=self.masker.text(shown_url),
            request_headers=self.masker.headers(hdrs),
            request_body=self.masker.value(json_body if json_body is not None else form_body),
        )  # fmt: skip
        self.exchanges.append(ex)
        started = time.monotonic()
        try:
            with httpx.Client(
                timeout=self.config.timeout_seconds, transport=transport_override,
                follow_redirects=False,
            ) as client:  # fmt: skip
                resp = client.request(
                    method, url, json=json_body, data=form_body, params=params, headers=hdrs
                )
        except httpx.TimeoutException as exc:
            ex.error = "The supplier did not answer in time."
            raise SupplierApiError(ex.error) from exc
        except httpx.ConnectError as exc:
            ex.error = _connect_error(exc)
            raise SupplierApiError(ex.error) from exc
        except httpx.HTTPError as exc:
            ex.error = self.masker.text(f"Could not reach the supplier: {str(exc)[:200]}")
            raise SupplierApiError(ex.error) from exc
        finally:
            ex.duration_ms = int((time.monotonic() - started) * 1000)
        ex.status = resp.status_code
        ex.response_headers = self.masker.headers(
            {k: v for k, v in resp.headers.items() if k.lower() not in ("set-cookie",)}
        )
        ex.response_body = body_for_log(resp.content, self.masker)
        if resp.status_code not in ok_statuses:
            raise SupplierApiError(
                f"The supplier answered HTTP {resp.status_code}: {_reason(resp, self)}",
                http_status=resp.status_code,
            )
        return resp

    def send_json(self, method: str, path: str, **kw: Any) -> Any:
        resp = self.send(method, path, **kw)
        if not resp.content:
            return {}
        try:
            return resp.json()
        except ValueError:
            return {"raw": self.masker.text(resp.text[:4000])}


def _connect_error(exc: httpx.ConnectError) -> str:
    text = str(exc).lower()
    if "certificate" in text or "ssl" in text:
        return "The supplier's TLS certificate is not valid."
    if "name or service" in text or "nodename" in text or "getaddrinfo" in text:
        return "The supplier's server name could not be found (DNS)."
    if "refused" in text:
        return "The supplier's server refused the connection."
    return f"Could not connect to the supplier: {str(exc)[:200]}"


def _reason(resp: httpx.Response, adapter: SupplierAdapter) -> str:
    """The most useful line of an error answer."""
    try:
        body = resp.json()
    except ValueError:
        text = resp.text.strip()[:200]
        return adapter.masker.text(text) or resp.reason_phrase
    if isinstance(body, dict):
        for key in ("message", "error_description", "error", "detail", "resultMessage",
                    "resultCode", "title"):  # fmt: skip
            if body.get(key):
                v = body[key]
                return adapter.masker.text(v if isinstance(v, str) else json.dumps(v)[:200])
    return adapter.masker.text(json.dumps(body)[:200])
