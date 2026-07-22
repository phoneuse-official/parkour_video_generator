from __future__ import annotations

import ipaddress
import functools
import http.client
import socket
import urllib.parse
import urllib.request
from collections.abc import Iterable


class PublicUrlError(ValueError):
    pass


_BLOCKED_PUBLIC_SHAPED_NETWORKS = (
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("2001::/32"),
    ipaddress.ip_network("2002::/16"),
)


def _is_safe_public_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if not address.is_global or any(address in network for network in _BLOCKED_PUBLIC_SHAPED_NETWORKS):
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        return _is_safe_public_address(address.ipv4_mapped)
    return True


def _public_ip_addresses(hostname: str) -> tuple[ipaddress.IPv4Address | ipaddress.IPv6Address, ...]:
    try:
        addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        for item in socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM):
            address = ipaddress.ip_address(item[4][0])
            if address not in addresses:
                addresses.append(address)
        return tuple(addresses)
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
    if not addresses or any(not _is_safe_public_address(address) for address in addresses):
        raise PublicUrlError("URL must point to a public internet host.")
    return cleaned


class _PublicUrlRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_public_http_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _pinned_addresses_for_url(url: str) -> tuple[str, ...]:
    safe_url = validate_public_http_url(url)
    parsed = urllib.parse.urlsplit(safe_url)
    hostname = str(parsed.hostname or "")
    try:
        literal = ipaddress.ip_address(hostname)
        addresses = (literal,)
    except ValueError:
        addresses = _public_ip_addresses(hostname)
    if not addresses or any(not _is_safe_public_address(address) for address in addresses):
        raise PublicUrlError("URL must point to a public internet host.")
    return tuple(str(address) for address in addresses)


class _PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, *args, pinned_addresses: tuple[str, ...], **kwargs):
        self._pinned_addresses = pinned_addresses
        super().__init__(*args, **kwargs)

    def connect(self) -> None:
        last_error: OSError | None = None
        for address in self._pinned_addresses:
            try:
                self.sock = socket.create_connection(
                    (address, self.port),
                    self.timeout,
                    self.source_address,
                )
                return
            except OSError as exc:
                last_error = exc
        if last_error:
            raise last_error
        raise OSError("No validated address was available.")


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args, pinned_addresses: tuple[str, ...], **kwargs):
        self._pinned_addresses = pinned_addresses
        super().__init__(*args, **kwargs)

    def connect(self) -> None:
        last_error: OSError | None = None
        for address in self._pinned_addresses:
            sock = None
            try:
                sock = socket.create_connection(
                    (address, self.port),
                    self.timeout,
                    self.source_address,
                )
                self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
                return
            except OSError as exc:
                if sock is not None:
                    sock.close()
                last_error = exc
        if last_error:
            raise last_error
        raise OSError("No validated address was available.")


class _PinnedHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, request):
        connection = functools.partial(
            _PinnedHTTPConnection,
            pinned_addresses=_pinned_addresses_for_url(request.full_url),
        )
        return self.do_open(connection, request)


class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, request):
        connection = functools.partial(
            _PinnedHTTPSConnection,
            pinned_addresses=_pinned_addresses_for_url(request.full_url),
        )
        return self.do_open(
            connection,
            request,
            context=self._context,
            check_hostname=self._check_hostname,
        )


def open_public_url(request: urllib.request.Request, *, timeout: int):
    validate_public_http_url(request.full_url)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _PinnedHTTPHandler,
        _PinnedHTTPSHandler,
        _PublicUrlRedirectHandler,
    )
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
