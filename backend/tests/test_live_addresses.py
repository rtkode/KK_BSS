"""deploy/live/https.sh: a site's old address sends people to the new one, its API still answers."""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _servers(tmp_path: Path, extra: str) -> dict[str, str]:
    (tmp_path / "key").touch()
    conf = tmp_path / "live.conf"
    conf.write_text(
        f"LIVE_HOST=192.0.2.1\nLIVE_KEY={tmp_path}/key\n"
        f"LIVE_DOMAIN=app.new.test\nDEV_DOMAIN=dev.new.test\n{extra}"
    )
    out = subprocess.run(  # noqa: S603
        ["/bin/bash", str(ROOT / "deploy/live/https.sh"), "--dry-run"],
        env={**os.environ, "KK_LIVE_CONF": str(conf)},
        capture_output=True, text=True, check=True,
    ).stdout  # fmt: skip
    blocks = [b for b in out.split("\nserver {") if "listen 443" in b]
    return {b.split("server_name ")[1].split(";")[0]: b for b in blocks}


def test_old_addresses_move_people_but_keep_the_api(tmp_path: Path) -> None:
    s = _servers(tmp_path, 'LIVE_OLD_DOMAINS="old.test"\nDEV_OLD_DOMAINS="dev.old.test"\n')
    assert set(s) == {"app.new.test", "dev.new.test", "old.test", "dev.old.test"}
    moved = (("old.test", "app.new.test", 8000), ("dev.old.test", "dev.new.test", 8001))
    for old, new, port in moved:
        assert f"return 301 https://{new}$request_uri;" in s[old]
        api = s[old].split("location ~ ^/(api|partner-api|store-api)/ {")[1].split("}")[0]
        assert f"proxy_pass http://127.0.0.1:{port};" in api
        assert "return 301" not in s[new]


def test_without_old_addresses_nothing_redirects(tmp_path: Path) -> None:
    s = _servers(tmp_path, "")
    assert set(s) == {"app.new.test", "dev.new.test"}
    assert not any("return 301" in b for b in s.values())
