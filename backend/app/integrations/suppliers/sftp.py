"""sFTP: the server a supplier drops usage files (CDRs) on.

A connection with protocol "sftp" has an address like sftp://cdr.supplier.com:22/outgoing,
a username, and either a password ("basic") or a private key ("ssh_key", whose passphrase,
if any, is the connection's secret).

The server's host key is checked against the "host_key_fingerprint" setting when one is
saved (SHA256:..., as `ssh-keygen -lf` prints it). Without one, the test shows the
fingerprint it saw so it can be saved, and later connections must match it.

A sync (app/services/cdr_import.py) downloads new files into the connection's local folder
("local_folder" setting) with download_new(), then reads them into usage_records. The schedule
("sync_every", minutes) is run by the CDR worker; "Sync now" runs it by hand.
"""

from __future__ import annotations

import base64
import hashlib
import io
import socket
import stat
import time
from datetime import UTC, datetime
from typing import Any
from urllib.parse import unquote, urlparse

from app.integrations.suppliers.base import (
    Exchange,
    Param,
    SupplierAdapter,
    SupplierApiError,
    operation,
)


def fingerprint(key: Any) -> str:
    digest = hashlib.sha256(key.asbytes()).digest()
    return "SHA256:" + base64.b64encode(digest).decode().rstrip("=")


def _close(transport: Any) -> None:
    if transport is not None:
        transport.close()


def _load_key(text: str, passphrase: str | None) -> Any:
    import paramiko

    for cls in (paramiko.Ed25519Key, paramiko.ECDSAKey, paramiko.RSAKey):
        try:
            return cls.from_private_key(io.StringIO(text.strip() + "\n"), password=passphrase)
        except paramiko.PasswordRequiredException as exc:
            raise SupplierApiError("The private key needs its passphrase (the secret).") from exc
        except (paramiko.SSHException, ValueError):
            continue
    raise SupplierApiError("The private key could not be read (OpenSSH or PEM format).")


# "" = off; otherwise minutes between scheduled syncs.
SYNC_EVERY = ("", "15", "60", "360", "720", "1440")


class SftpAdapter(SupplierAdapter):
    key = "sftp"
    name = "sFTP (usage files)"
    description = "The supplier's sFTP server for CDR / usage files."
    auth_types = ("basic", "ssh_key")
    protocols = ("sftp",)
    settings_fields = (
        Param("host_key_fingerprint", "Host key fingerprint", placeholder="SHA256:…",
              help="The server's key. Leave empty to see it on the first test, then save it."),
        Param("file_pattern", "File name contains", placeholder="CDRTrafficDetail",
              help="Only files whose name contains this are listed."),
        Param("local_folder", "Local folder", placeholder="/var/kkbss/cdr/supplier",
              help="Folder on the server the CDR files are downloaded to, then read into the "
                   "database. Each supplier needs its own. Empty: the instance folder's "
                   "cdr/<supplier code>."),
        Param("sync_every", "Sync every", "select", options=SYNC_EVERY,
              help="Download and import new files on a schedule (minutes). Off: by hand only."),
        Param("move_to", "Move downloaded files to", placeholder="CDR/processed",
              help="Folder on the sFTP server each file is moved to once downloaded, when the "
                   "supplier asks for it (Roamability: CDR/processed). Empty: files stay."),
        Param("data_unit", "Data volume unit", "select", options=("bytes", "KB", "MB"),
              help="Unit of a data column that does not say it (bytes, KB or MB)."),
    )  # fmt: skip

    def _target(self) -> tuple[str, int, str]:
        u = urlparse(self.config.base_url)
        if u.scheme.lower() != "sftp" or not u.hostname:
            raise SupplierApiError("Use an address like sftp://host:22/folder for sFTP.")
        return u.hostname, u.port or 22, unquote(u.path) or "."

    def _open(self, label: str) -> tuple[Any, Any, Exchange, str]:
        import paramiko

        host, port, folder = self._target()
        c = self.config
        ex = Exchange(
            label=label, method="SFTP", url=f"sftp://{host}:{port}{folder}",
            request_headers={"user": c.username or "", "auth": c.auth_type},
        )  # fmt: skip
        self.exchanges.append(ex)
        if not c.username:
            ex.error = "Set the username on this connection."
            raise SupplierApiError(ex.error)
        started = time.monotonic()
        transport = None
        try:
            sock = socket.create_connection((host, port), timeout=min(c.timeout_seconds, 30))
            transport = paramiko.Transport(sock)
            transport.banner_timeout = transport.auth_timeout = min(c.timeout_seconds, 30)
            transport.start_client(timeout=min(c.timeout_seconds, 30))
            seen = fingerprint(transport.get_remote_server_key())
            pinned = str(c.settings.get("host_key_fingerprint") or "").strip()
            if pinned and pinned.rstrip("=") != seen:
                raise SupplierApiError(
                    f"The server's host key ({seen}) does not match the saved fingerprint. "
                    "Do not connect until the supplier confirms the key changed."
                )
            if c.auth_type == "ssh_key":
                if not c.private_key:
                    raise SupplierApiError("Set the private key on this connection.")
                transport.auth_publickey(c.username, _load_key(c.private_key, c.secret))
            else:
                if not c.secret:
                    raise SupplierApiError("Set the password on this connection.")
                transport.auth_password(c.username, c.secret)
            client = paramiko.SFTPClient.from_transport(transport)
            if client is None:
                raise SupplierApiError("The server did not open an sFTP session.")
        except SupplierApiError as exc:
            ex.error = exc.message
            _close(transport)
            raise
        except paramiko.AuthenticationException as exc:
            ex.error = "The server refused the sign-in (username, password or key)."
            _close(transport)
            raise SupplierApiError(ex.error) from exc
        except TimeoutError as exc:
            ex.error = "The server did not answer in time."
            _close(transport)
            raise SupplierApiError(ex.error) from exc
        except socket.gaierror as exc:
            ex.error = "The server name could not be found (DNS)."
            raise SupplierApiError(ex.error) from exc
        except (OSError, paramiko.SSHException) as exc:
            ex.error = self.masker.text(f"Could not connect: {str(exc)[:200]}")
            _close(transport)
            raise SupplierApiError(ex.error) from exc
        finally:
            ex.duration_ms = int((time.monotonic() - started) * 1000)
        ex.status = 0
        ex.response_headers = {"host_key": seen}
        return transport, client, ex, folder

    def _list(self, client: Any, folder: str, limit: int) -> list[dict[str, Any]]:
        pattern = str(self.config.settings.get("file_pattern") or "").strip()
        files = []
        for a in client.listdir_attr(folder):
            if stat.S_ISDIR(a.st_mode or 0) or (pattern and pattern not in a.filename):
                continue
            files.append({
                "name": a.filename, "size": a.st_size,
                "modified": datetime.fromtimestamp(a.st_mtime or 0, UTC).isoformat(),
            })  # fmt: skip
        files.sort(key=lambda f: f["modified"], reverse=True)
        return files[:limit]

    @operation(
        key="test_connection", label="Test connection", group="Connection",
        description="Signs in to the sFTP server, checks the host key and opens the folder. "
        "Nothing is changed.",
        method="SFTP", path="{folder}", standard="test_connection",
    )  # fmt: skip
    def test_connection(self, p: dict[str, Any]) -> Any:
        transport, client, ex, folder = self._open("Sign in and open folder")
        try:
            files = self._list(client, folder, 5)
        except OSError as exc:
            ex.error = f"Signed in, but the folder {folder} could not be read: {exc}"
            raise SupplierApiError(ex.error) from exc
        finally:
            client.close()
            transport.close()
        seen = ex.response_headers["host_key"]
        pinned = bool(self.config.settings.get("host_key_fingerprint"))
        ex.response_body = {"latest_files": files}
        note = "" if pinned else f" Save the host key fingerprint {seen} to pin it."
        return {
            "_message": f"Signed in and opened {folder}.{note}", "host_key": seen,
            "host_key_pinned": pinned, "latest_files": files,
        }  # fmt: skip

    @operation(
        key="list_files", label="List files", group="Usage files",
        description="The newest files in the folder (CDRs waiting to be loaded).",
        method="SFTP", path="{folder}", standard="list_files",
        params=(Param("folder", "Folder", help="Leave empty for the connection's folder."),
                Param("limit", "How many", "integer", default=50)),
    )  # fmt: skip
    def list_files(self, p: dict[str, Any]) -> Any:
        transport, client, ex, folder = self._open("List files")
        folder = p.get("folder") or folder
        try:
            files = self._list(client, folder, max(1, min(int(p.get("limit", 50)), 500)))
        except OSError as exc:
            ex.error = f"The folder {folder} could not be read: {exc}"
            raise SupplierApiError(ex.error) from exc
        finally:
            client.close()
            transport.close()
        ex.response_body = {"files": len(files)}
        return {"_message": f"{len(files)} file(s) in {folder}.", "folder": folder,
                "files": files}  # fmt: skip

    def download_new(
        self, dest: Any, known: dict[str, int], limit: int = 500
    ) -> tuple[int, list[dict[str, Any]]]:
        """Download the files of the folder not in `known` ({name: size}, or a file whose size
        changed) into `dest` (a pathlib.Path). Each lands as <name>.part and is renamed when
        complete, so a half-copied file is never read. Returns (files found, downloaded:
        [{"name", "size", "modified", "remote_path", "local_path"}]). Files on the server are
        left alone, unless the "move_to" setting names a folder to move them to once
        downloaded."""
        transport, client, ex, folder = self._open("Download new files")
        move_to = str(self.config.settings.get("move_to") or "").strip().rstrip("/")
        got: list[dict[str, Any]] = []
        not_moved: list[str] = []
        try:
            files = self._list(client, folder, 100_000)
            todo = [f for f in files if known.get(f["name"]) != f["size"]]
            todo.sort(key=lambda f: f["modified"])  # oldest first
            for f in todo[:limit]:
                name = safe_name(f["name"])
                if not name:
                    continue
                remote = f"{folder.rstrip('/')}/{f['name']}"
                part = dest / f"{name}.part"
                client.get(remote, str(part))
                final = dest / name
                part.replace(final)
                got.append({**f, "remote_path": remote, "local_path": str(final)})
                if move_to:
                    try:
                        client.rename(remote, f"{move_to}/{f['name']}")
                    except OSError:
                        not_moved.append(f["name"])
        except OSError as exc:
            ex.error = f"Could not download from {folder}: {exc}"
            raise SupplierApiError(ex.error) from exc
        finally:
            client.close()
            transport.close()
        ex.response_body = {"found": len(files), "downloaded": [g["name"] for g in got][:50]}
        if not_moved:
            ex.response_body["not_moved"] = not_moved[:50]
            ex.error = f"{len(not_moved)} file(s) downloaded but not moved to {move_to}"
        return len(files), got


def safe_name(name: str) -> str:
    """A remote file name usable in the local folder: no folders, no leading dots."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1].strip().lstrip(".")
    return "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*')[:200]
