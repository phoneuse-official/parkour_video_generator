from __future__ import annotations

import ipaddress
import socket
import urllib.parse
import urllib.request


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
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is None:
            return None
        old_origin = urllib.parse.urlsplit(req.full_url)
        new_origin = urllib.parse.urlsplit(newurl)
        if (old_origin.scheme, old_origin.hostname, old_origin.port) != (
            new_origin.scheme,
            new_origin.hostname,
            new_origin.port,
        ):
            # urllib otherwise copies unredirected headers such as Cookie to
            # an unrelated redirect target. External fetchers may carry
            # provider session cookies, so strip all credential-bearing
            # headers whenever the origin changes.
            for name in ("Authorization", "Cookie", "Proxy-Authorization"):
                redirected.remove_header(name)
        return redirected


def open_public_url(request: urllib.request.Request, *, timeout: float):
    validate_public_http_url(request.full_url)
    opener = urllib.request.build_opener(_PublicUrlRedirectHandler)
    response = opener.open(request, timeout=timeout)
    validate_public_http_url(str(response.geturl() or request.full_url))
    return response
