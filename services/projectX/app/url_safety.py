from __future__ import annotations

import ipaddress
import socket
import urllib.parse
import urllib.request
from collections.abc import Iterable


class PublicUrlError(ValueError):
    pass


def _public_ip_addresses(hostname: str) -> set[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    try:
        return {
            ipaddress.ip_address(item[4][0])
            for item in socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
        }
    except OSError as exc:
        raise PublicUrlError("URL host could not be resolved.") from exc


def validate_public_http_url(url: str) -> str:
    cleaned = str(url or "").strip()
    try:
        parsed = urllib.parse.urlsplit(cleaned)
    except ValueError as exc:
        raise PublicUrlError("Provide a valid http(s) URL.") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise PublicUrlError("Provide a full public http(s) URL.")
    try:
        parsed.port
    except ValueError as exc:
        raise PublicUrlError("URL port is invalid.") from exc

    hostname = parsed.hostname.strip().lower()
    if hostname in {"localhost", "localhost.localdomain"} or hostname.endswith((".localhost", ".local")):
        raise PublicUrlError("URL must point to a public internet host.")
    try:
        address = ipaddress.ip_address(hostname)
        addresses = {address}
    except ValueError:
        addresses = _public_ip_addresses(hostname)
    if not addresses or any(not address.is_global for address in addresses):
        raise PublicUrlError("URL must point to a public internet host.")
    return cleaned


class _PublicUrlRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_public_http_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_public_url(request: urllib.request.Request, *, timeout: int):
    validate_public_http_url(request.full_url)
    opener = urllib.request.build_opener(_PublicUrlRedirectHandler)
    response = opener.open(request, timeout=timeout)
    validate_public_http_url(str(response.geturl() or request.full_url))
    return response


def download_public_bytes(
    url: str,
    *,
    timeout: int,
    max_bytes: int,
    content_type_prefixes: Iterable[str] = (),
) -> bytes:
    """Download an untrusted URL after public-host checks, with a hard streaming cap."""
    if max_bytes <= 0:
        raise ValueError("max_bytes must be positive")
    safe_url = validate_public_http_url(url)
    request = urllib.request.Request(safe_url, headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
    with open_public_url(request, timeout=timeout) as response:
        final_url = str(response.geturl() or safe_url)
        validate_public_http_url(final_url)
        raw_length = str(response.headers.get("Content-Length") or "").strip()
        if raw_length:
            try:
                declared_length = int(raw_length)
            except ValueError:
                declared_length = None
            if declared_length is not None and declared_length > max_bytes:
                raise PublicUrlError("Remote download is larger than the configured limit.")
        content_type = str(response.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        prefixes = tuple(str(prefix).lower() for prefix in content_type_prefixes)
        if prefixes and content_type and not any(content_type.startswith(prefix) for prefix in prefixes):
            raise PublicUrlError(f"Remote download returned an unexpected content type: {content_type}.")
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = response.read(min(1024 * 1024, max_bytes - total + 1))
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise PublicUrlError("Remote download exceeded the configured limit.")
            chunks.append(chunk)
        if total == 0:
            raise PublicUrlError("Remote download returned an empty body.")
        return b"".join(chunks)
