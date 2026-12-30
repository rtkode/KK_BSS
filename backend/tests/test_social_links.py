"""Settings > Social accounts: the account's pages, in campaign emails and on the website."""

from __future__ import annotations

import pytest

from app.services import campaign_render as cr
from app.services import social_links
from tests.conftest import Session

URL = "/api/v1/branding/social"


@pytest.mark.parametrize(
    ("network", "typed", "saved"),
    [
        ("instagram", "@telkolab", "https://www.instagram.com/telkolab"),
        (
            "instagram",
            "https://instagram.com/telkolab/?hl=en",
            "https://www.instagram.com/telkolab",
        ),
        ("facebook", "m.facebook.com/telkolab/about", "https://www.facebook.com/telkolab"),
        (
            "facebook",
            "https://www.facebook.com/profile.php?id=6155&sk=about",
            "https://www.facebook.com/profile.php?id=6155",
        ),
        ("linkedin", "telkolab", "https://www.linkedin.com/company/telkolab"),
        (
            "linkedin",
            "https://www.linkedin.com/company/1234/admin/dashboard/",
            "https://www.linkedin.com/company/1234",
        ),
        ("youtube", "youtube.com/@telkolab/videos", "https://www.youtube.com/@telkolab"),
        ("youtube", "telkolab", "https://www.youtube.com/@telkolab"),
        ("facebook", "  ", None),
    ],
)
def test_typed_addresses_become_the_public_page(
    network: str, typed: str, saved: str | None
) -> None:
    assert social_links.clean(network, typed) == saved


@pytest.mark.parametrize(
    ("network", "typed"),
    [
        ("instagram", "https://www.facebook.com/telkolab"),
        ("instagram", "https://www.instagram.com/"),
        ("instagram", "https://www.instagram.com/p/abc123"),
        ("facebook", "https://facebook.com.evil.example/telkolab"),
        ("facebook", "javascript:alert(1)//facebook.com"),
        ("facebook", "my brand"),
        ("linkedin", "https://www.linkedin.com/feed/"),
        ("youtube", "https://www.youtube.com/watch?v=abc"),
    ],
)
def test_other_addresses_are_refused(network: str, typed: str) -> None:
    with pytest.raises(social_links.SocialLinkError):
        social_links.clean(network, typed)


def test_saved_pages_are_public_and_audited(admin: Session) -> None:
    empty = {"facebook": None, "instagram": None, "linkedin": None, "youtube": None}
    assert admin.client.get(URL).json() == empty
    r = admin.put(URL, json={"instagram": "telkolab", "linkedin": "https://example.com/x"})
    assert r.status_code == 422, r.text
    assert admin.client.get(URL).json() == empty  # nothing half saved

    r = admin.put(URL, json={"instagram": "telkolab"})
    assert r.status_code == 200, r.text
    want = {**empty, "instagram": "https://www.instagram.com/telkolab"}
    assert r.json() == want
    assert admin.client.get("/api/v1/branding/public/social").json() == want
    logs = admin.client.get("/api/v1/audit-logs", params={"action": "branding."}).json()
    assert logs["items"][0]["after"]["social_links"] == {"instagram": want["instagram"]}

    admin.put(URL, json={})
    assert admin.client.get("/api/v1/branding/public/social").json() == empty


def test_signed_in_only(client) -> None:  # type: ignore[no-untyped-def]
    assert client.get(URL).status_code == 401
    assert client.put(URL, json={}).status_code == 401


def test_social_buttons_without_a_link_use_the_saved_page() -> None:
    design = cr.Design.model_validate(
        {
            "blocks": [
                {
                    "id": "b1",
                    "type": "social",
                    "props": {
                        "links": [
                            {"network": "instagram", "url": ""},
                            {"network": "facebook", "url": ""},
                            {"network": "linkedin", "url": "https://www.linkedin.com/company/own"},
                        ]
                    },
                }
            ]
        }
    )
    page = cr.render(
        design,
        subject="Hi",
        track_links=True,
        social_urls={
            "instagram": "https://www.instagram.com/telkolab",
            "linkedin": "https://www.linkedin.com/company/telkolab",
        },
    ).html
    assert 'href="https://www.instagram.com/telkolab"' in page  # straight there, not counted
    assert ">Facebook</a>" not in page  # no page saved
    assert "company/telkolab" not in page  # the button's own link wins
