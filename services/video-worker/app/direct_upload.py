from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit


HARD_AD_DIRECT_UPLOAD_PATH = "/api/direct-upload/hard-ad"
SOURCE_DIRECT_UPLOAD_PATH = "/api/direct-upload/source"
HARD_AD_UPLOAD_SCOPE = "hard-ad-upload"
SOURCE_UPLOAD_SCOPE = "source-upload"
HARD_AD_UPLOAD_MAX_BYTES = 1_000_000_000
HARD_AD_UPLOAD_MAX_TTL_SECONDS = 5 * 60
HARD_AD_UPLOAD_CLOCK_SKEW_SECONDS = 30
HARD_AD_UPLOAD_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}


class DirectUploadTicketError(ValueError):
    pass


def _base64url_decode(value: str) -> bytes:
    padding = "=" * ((4 - len(value) % 4) % 4)
    return base64.urlsafe_b64decode(f"{value}{padding}".encode("ascii"))


def _base64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _normalized_origin(value: str) -> str:
    try:
        parsed = urlsplit(str(value or "").strip())
    except Exception:
        return ""
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return ""
    default_port = 80 if parsed.scheme == "http" else 443
    port = parsed.port
    host = parsed.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    authority = host if not port or port == default_port else f"{host}:{port}"
    return f"{parsed.scheme}://{authority}"


def _expected_audience() -> str:
    keys = ["NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE", "PUBLIC_GENERATED_ORIGIN", "PRODUCTION_WORKER_BASE_URL"]
    if os.getenv("NODE_ENV", "").strip().lower() != "production":
        keys.extend(["NEXT_PUBLIC_VIDEO_WORKER_BASE", "VIDEO_WORKER_BASE"])
    for key in keys:
        origin = _normalized_origin(os.getenv(key, ""))
        if origin:
            return origin
    return ""


def _ticket_secret() -> bytes:
    secret = os.getenv("HARD_AD_UPLOAD_TICKET_SECRET", "").strip()
    if len(secret) < 32:
        raise DirectUploadTicketError("Hard-ad upload ticket signing is unavailable.")
    return secret.encode("utf-8")


def _verify_upload_ticket(
    authorization: str,
    *,
    request_origin: str,
    content_type: str,
    content_length: int | None,
    now_epoch: int | None = None,
    expected_scope: str = HARD_AD_UPLOAD_SCOPE,
    label_required: bool = True,
    noun: str = "Hard-ad",
) -> dict[str, Any]:
    prefix = "Bearer "
    if not str(authorization or "").startswith(prefix):
        raise DirectUploadTicketError(f"{noun} upload authorization is missing.")
    token = str(authorization)[len(prefix):].strip()
    parts = token.split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise DirectUploadTicketError(f"{noun} upload ticket is malformed.")
    payload, supplied_signature = parts
    expected_signature = _base64url_encode(hmac.new(_ticket_secret(), payload.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(supplied_signature, expected_signature):
        raise DirectUploadTicketError(f"{noun} upload ticket signature is invalid.")
    try:
        claims = json.loads(_base64url_decode(payload).decode("utf-8"))
    except Exception as exc:
        raise DirectUploadTicketError(f"{noun} upload ticket payload is invalid.") from exc
    if not isinstance(claims, dict):
        raise DirectUploadTicketError(f"{noun} upload ticket payload is invalid.")
    now = int(time.time() if now_epoch is None else now_epoch)
    try:
        expires = int(claims.get("exp"))
        file_bytes = int(claims.get("fileBytes"))
    except (TypeError, ValueError) as exc:
        raise DirectUploadTicketError(f"{noun} upload ticket numbers are invalid.") from exc
    if claims.get("v") != 1 or claims.get("scope") != expected_scope:
        raise DirectUploadTicketError(f"{noun} upload ticket scope is invalid.")
    if expires < now - HARD_AD_UPLOAD_CLOCK_SKEW_SECONDS:
        raise DirectUploadTicketError(f"{noun} upload ticket has expired.")
    if expires > now + HARD_AD_UPLOAD_MAX_TTL_SECONDS + HARD_AD_UPLOAD_CLOCK_SKEW_SECONDS:
        raise DirectUploadTicketError(f"{noun} upload ticket lifetime is invalid.")
    jti = str(claims.get("jti") or "")
    if not re.fullmatch(r"[a-f0-9]{32}", jti):
        raise DirectUploadTicketError(f"{noun} upload ticket id is invalid.")
    origin = _normalized_origin(str(claims.get("origin") or ""))
    if not origin or origin != _normalized_origin(request_origin):
        raise DirectUploadTicketError(f"{noun} upload origin is invalid.")
    audience = _normalized_origin(str(claims.get("aud") or ""))
    expected_audience = _expected_audience()
    if not audience or not expected_audience or audience != expected_audience:
        raise DirectUploadTicketError(f"{noun} upload audience is invalid.")
    if file_bytes <= 0 or file_bytes > HARD_AD_UPLOAD_MAX_BYTES:
        raise DirectUploadTicketError(f"{noun} upload file size is invalid.")
    if content_length is None or content_length != file_bytes:
        raise DirectUploadTicketError(f"{noun} upload Content-Length does not match the signed file size.")
    signed_content_type = str(claims.get("contentType") or "application/octet-stream")
    if str(content_type or "").split(";", 1)[0].strip().lower() != signed_content_type.split(";", 1)[0].strip().lower():
        raise DirectUploadTicketError(f"{noun} upload content type does not match the ticket.")
    file_name = Path(str(claims.get("fileName") or "")).name
    if not file_name or len(file_name) > 180 or Path(file_name).suffix.lower() not in HARD_AD_UPLOAD_SUFFIXES:
        raise DirectUploadTicketError(f"{noun} upload filename is invalid.")
    label = str(claims.get("label") or "").strip()
    if label_required and (not label or len(label) > 120):
        raise DirectUploadTicketError("Hard-ad upload name is invalid.")
    claims["fileName"] = file_name
    claims["label"] = label
    claims["brand"] = str(claims.get("brand") or "").strip()[:120]
    claims["variant"] = str(claims.get("variant") or "").strip()[:120]
    claims["fileBytes"] = file_bytes
    claims["exp"] = expires
    claims["origin"] = origin
    claims["aud"] = audience
    return claims


def verify_hard_ad_upload_ticket(
    authorization: str,
    *,
    request_origin: str,
    content_type: str,
    content_length: int | None,
    now_epoch: int | None = None,
) -> dict[str, Any]:
    return _verify_upload_ticket(
        authorization,
        request_origin=request_origin,
        content_type=content_type,
        content_length=content_length,
        now_epoch=now_epoch,
    )


def verify_source_upload_ticket(
    authorization: str,
    *,
    request_origin: str,
    content_type: str,
    content_length: int | None,
    now_epoch: int | None = None,
) -> dict[str, Any]:
    return _verify_upload_ticket(
        authorization,
        request_origin=request_origin,
        content_type=content_type,
        content_length=content_length,
        now_epoch=now_epoch,
        expected_scope=SOURCE_UPLOAD_SCOPE,
        label_required=False,
        noun="Source",
    )
