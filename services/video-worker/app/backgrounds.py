from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .config import ENV_FILE, MINECRAFT_BACKGROUND, MINECRAFT_BACKGROUNDS, REPO_ROOT, RUNTIME_DIR


SUPABASE_BACKGROUND_BUCKET_DEFAULT = "minecraft_parkour_backgrounds"
SUPABASE_BACKGROUND_CONFIG = REPO_ROOT / "apps" / "web" / "config" / "backgroundVideos.supabase.ts"
SUPABASE_BACKGROUND_CACHE_DIR = RUNTIME_DIR / "supabase_backgrounds"
SUPABASE_BACKGROUND_INDEX_CACHE = RUNTIME_DIR / "supabase_backgrounds_index.json"
LOCAL_BACKGROUND_CONFIG = REPO_ROOT / "apps" / "web" / "config" / "backgroundVideos.local.ts"
LOCAL_GENERATED_BACKGROUNDS_DIR = REPO_ROOT / "apps" / "web" / "public" / "generated" / "backgrounds"
MIN_BACKGROUND_CACHE_BYTES = 1024 * 1024
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm"}


def _read_env_values(path: Path | None = None) -> dict[str, str]:
    path = path or ENV_FILE
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip("'\"")
    return values


def _env_value(name: str, env_values: dict[str, str] | None = None) -> str:
    value = os.getenv(name, "").strip()
    if value:
        return value
    env_values = env_values if env_values is not None else _read_env_values()
    return str(env_values.get(name, "")).strip()


def _env_bool(name: str, default: bool, env_values: dict[str, str] | None = None) -> bool:
    raw = _env_value(name, env_values)
    if not raw:
        return default
    return raw.strip().lower() not in {"0", "false", "no", "off"}


def _safe_slug(value: str, fallback: str = "background") -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(value or "").strip()).strip("-._")
    return slug[:96] or fallback


def _encoded_storage_path(path: str) -> str:
    return "/".join(urllib.parse.quote(part, safe="") for part in str(path).strip("/").split("/"))


def _supabase_project_url(env_values: dict[str, str] | None = None) -> str:
    for key in ("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "SUPABASE_PROJECT_URL"):
        value = _env_value(key, env_values).rstrip("/")
        if value:
            return value
    return ""


def _supabase_api_keys(env_values: dict[str, str] | None = None) -> list[str]:
    keys: list[str] = []
    for key in (
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_PUBLISHABLE_KEY",
        "NEXT_PUBLIC_SUPABASE_ANON_KEY",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
    ):
        value = _env_value(key, env_values)
        if value and value not in keys:
            keys.append(value)
    return keys


def _join_object_path(prefix: str, name: str) -> str:
    clean_prefix = str(prefix or "").strip("/")
    clean_name = str(name or "").strip("/")
    if not clean_prefix:
        return clean_name
    if clean_name == clean_prefix or clean_name.startswith(f"{clean_prefix}/"):
        return clean_name
    return f"{clean_prefix}/{clean_name}"


def _storage_list(
    *,
    project_url: str,
    bucket: str,
    api_key: str,
    prefix: str,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    url = f"{project_url}/storage/v1/object/list/{urllib.parse.quote(bucket, safe='')}"
    body = json.dumps(
        {
            "prefix": prefix,
            "limit": limit,
            "offset": offset,
            "sortBy": {"column": "name", "order": "asc"},
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "apikey": api_key,
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "ParkourForge video-worker",
        },
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.loads(response.read().decode("utf-8") or "[]")
    if not isinstance(payload, list):
        raise RuntimeError("Supabase Storage list response was not a list.")
    return [dict(item) for item in payload if isinstance(item, dict)]


def _dynamic_cache_ttl_sec(env_values: dict[str, str] | None = None) -> int:
    raw = _env_value("SUPABASE_BACKGROUND_LIST_CACHE_TTL_SEC", env_values)
    if not raw:
        return 300
    try:
        return max(0, min(86_400, int(raw)))
    except ValueError:
        return 300


def _read_dynamic_index_cache(
    *,
    project_url: str,
    bucket: str,
    ttl_sec: int,
) -> list[dict[str, Any]] | None:
    if ttl_sec <= 0 or not SUPABASE_BACKGROUND_INDEX_CACHE.exists():
        return None
    try:
        payload = json.loads(SUPABASE_BACKGROUND_INDEX_CACHE.read_text(encoding="utf-8"))
        if str(payload.get("project_url") or "") != project_url or str(payload.get("bucket") or "") != bucket:
            return None
        cached_at = float(payload.get("cached_at") or 0.0)
        if time.time() - cached_at > ttl_sec:
            return None
        objects = payload.get("objects")
        if not isinstance(objects, list):
            return None
        return [dict(item) for item in objects if isinstance(item, dict)]
    except Exception:
        return None


def _write_dynamic_index_cache(*, project_url: str, bucket: str, objects: list[dict[str, Any]]) -> None:
    try:
        SUPABASE_BACKGROUND_INDEX_CACHE.parent.mkdir(parents=True, exist_ok=True)
        SUPABASE_BACKGROUND_INDEX_CACHE.write_text(
            json.dumps(
                {
                    "project_url": project_url,
                    "bucket": bucket,
                    "cached_at": time.time(),
                    "objects": objects,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass


def _list_dynamic_prefix(
    *,
    project_url: str,
    bucket: str,
    api_key: str,
    prefix: str,
    depth: int,
    seen_prefixes: set[str],
) -> list[dict[str, Any]]:
    if depth > 5:
        return []
    clean_prefix = prefix.strip("/")
    if clean_prefix in seen_prefixes:
        return []
    seen_prefixes.add(clean_prefix)

    objects: list[dict[str, Any]] = []
    limit = 1000
    offset = 0
    while True:
        rows = _storage_list(
            project_url=project_url,
            bucket=bucket,
            api_key=api_key,
            prefix=clean_prefix,
            limit=limit,
            offset=offset,
        )
        for row in rows:
            name = str(row.get("name") or "").strip()
            if not name:
                continue
            object_path = _join_object_path(clean_prefix, name)
            suffix = Path(object_path).suffix.lower()
            metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
            if suffix in VIDEO_EXTENSIONS:
                try:
                    duration = float(metadata.get("durationSec") or metadata.get("duration_sec") or 0.0)
                except Exception:
                    duration = 0.0
                objects.append(
                    {
                        "id": _safe_slug(Path(object_path).stem, "background"),
                        "object_path": object_path,
                        "durationSec": duration,
                        "size": int(metadata.get("size") or 0),
                        "updated_at": str(row.get("updated_at") or ""),
                        "discovery": "dynamic",
                    }
                )
            elif not suffix:
                objects.extend(
                    _list_dynamic_prefix(
                        project_url=project_url,
                        bucket=bucket,
                        api_key=api_key,
                        prefix=object_path,
                        depth=depth + 1,
                        seen_prefixes=seen_prefixes,
                    )
                )
        if len(rows) < limit:
            break
        offset += limit
    return objects


def dynamic_supabase_background_objects(
    env_values: dict[str, str] | None = None,
    *,
    use_cache: bool = True,
) -> list[dict[str, Any]]:
    env_values = env_values if env_values is not None else _read_env_values()
    if not _env_bool("SUPABASE_BACKGROUND_DYNAMIC_LIST", True, env_values):
        return []
    project_url = _supabase_project_url(env_values)
    api_keys = _supabase_api_keys(env_values)
    if not project_url or not api_keys:
        return []
    bucket = _env_value("SUPABASE_BACKGROUND_BUCKET", env_values) or SUPABASE_BACKGROUND_BUCKET_DEFAULT
    ttl_sec = _dynamic_cache_ttl_sec(env_values)
    if use_cache:
        cached = _read_dynamic_index_cache(project_url=project_url, bucket=bucket, ttl_sec=ttl_sec)
        if cached is not None:
            return cached

    prefixes_raw = _env_value("SUPABASE_BACKGROUND_PREFIXES", env_values)
    prefixes = [item.strip().strip("/") for item in prefixes_raw.split(",") if item.strip()] if prefixes_raw else [""]
    result: list[dict[str, Any]] = []
    for api_key in api_keys:
        seen: set[str] = set()
        objects: list[dict[str, Any]] = []
        try:
            for prefix in prefixes:
                objects.extend(
                    _list_dynamic_prefix(
                        project_url=project_url,
                        bucket=bucket,
                        api_key=api_key,
                        prefix=prefix,
                        depth=0,
                        seen_prefixes=seen,
                    )
                )
        except Exception:
            continue
        deduped: dict[str, dict[str, Any]] = {}
        for item in objects:
            object_path = str(item.get("object_path") or "").strip()
            if object_path:
                deduped[object_path] = item
        result = sorted(deduped.values(), key=lambda item: str(item.get("object_path") or ""))
        if result:
            break

    if not result:
        return []
    if use_cache:
        _write_dynamic_index_cache(project_url=project_url, bucket=bucket, objects=result)
    return result


def supabase_background_index_cache_payload(env_values: dict[str, str] | None = None) -> dict[str, Any] | None:
    env_values = env_values if env_values is not None else _read_env_values()
    project_url = _supabase_project_url(env_values)
    if not project_url:
        return None
    bucket = _env_value("SUPABASE_BACKGROUND_BUCKET", env_values) or SUPABASE_BACKGROUND_BUCKET_DEFAULT
    objects = dynamic_supabase_background_objects(env_values, use_cache=False)
    if not objects:
        return None
    return {
        "project_url": project_url,
        "bucket": bucket,
        "cached_at": time.time(),
        "objects": objects,
    }


def static_supabase_background_objects(config_path: Path = SUPABASE_BACKGROUND_CONFIG) -> list[dict[str, Any]]:
    if not config_path.exists():
        return []
    text = config_path.read_text(encoding="utf-8", errors="ignore")
    pattern = re.compile(
        r'\{\s*id:\s*"(?P<id>[^"]+)"\s*,\s*path:\s*"(?P<path>[^"]+)"\s*,\s*durationSec:\s*(?P<duration>[0-9.]+)\s*,?\s*\}',
        re.MULTILINE,
    )
    objects: list[dict[str, Any]] = []
    for match in pattern.finditer(text):
        try:
            duration = float(match.group("duration"))
        except ValueError:
            duration = 0.0
        objects.append(
            {
                "id": match.group("id"),
                "object_path": match.group("path"),
                "durationSec": duration,
                "discovery": "static",
            }
        )
    return objects


def supabase_background_objects(env_values: dict[str, str] | None = None, *, use_cache: bool = True) -> list[dict[str, Any]]:
    dynamic = dynamic_supabase_background_objects(env_values, use_cache=use_cache)
    return dynamic if dynamic else static_supabase_background_objects()


def supabase_background_candidates(env_values: dict[str, str] | None = None) -> list[dict[str, Any]]:
    explicit_env = env_values is not None
    env_values = env_values if env_values is not None else _read_env_values()
    project_url = _supabase_project_url(env_values)
    if not project_url:
        return []
    bucket = _env_value("SUPABASE_BACKGROUND_BUCKET", env_values) or SUPABASE_BACKGROUND_BUCKET_DEFAULT
    candidates: list[dict[str, Any]] = []
    for item in supabase_background_objects(env_values, use_cache=not explicit_env):
        object_path = str(item.get("object_path") or "").strip()
        background_id = str(item.get("id") or "").strip()
        if not object_path or not background_id:
            continue
        digest = hashlib.sha256(object_path.encode("utf-8")).hexdigest()[:10]
        filename = f"{_safe_slug(background_id)}-{digest}.mp4"
        url = (
            f"{project_url}/storage/v1/object/public/"
            f"{urllib.parse.quote(bucket, safe='')}/{_encoded_storage_path(object_path)}"
        )
        candidates.append(
            {
                "id": background_id,
                "source": "supabase",
                "url": url,
                "object_path": object_path,
                "durationSec": float(item.get("durationSec") or 0.0),
                "size": int(item.get("size") or 0),
                "updated_at": str(item.get("updated_at") or ""),
                "discovery": str(item.get("discovery") or "static"),
                "cache_path": SUPABASE_BACKGROUND_CACHE_DIR / filename,
            }
        )
    return candidates


def generated_local_background_candidates(
    config_path: Path | None = None,
    backgrounds_dir: Path | None = None,
) -> list[dict[str, Any]]:
    config_path = config_path or LOCAL_BACKGROUND_CONFIG
    backgrounds_dir = backgrounds_dir or LOCAL_GENERATED_BACKGROUNDS_DIR
    if not backgrounds_dir.exists():
        return []

    configured: dict[str, float] = {}
    if config_path.exists():
        text = config_path.read_text(encoding="utf-8", errors="ignore")
        pattern = re.compile(r'\[\s*"(?P<id>[^"]+)"\s*,\s*(?P<duration>[0-9.]+)\s*\]')
        for match in pattern.finditer(text):
            try:
                configured[match.group("id")] = float(match.group("duration"))
            except ValueError:
                configured[match.group("id")] = 0.0

    candidates: list[dict[str, Any]] = []
    seen: set[Path] = set()
    for background_id, duration_sec in configured.items():
        path = backgrounds_dir / f"{background_id}.mp4"
        if not path.exists():
            continue
        seen.add(path)
        candidates.append(
            {
                "id": background_id,
                "source": "local-generated",
                "path": path,
                "durationSec": duration_sec,
            }
        )

    if candidates:
        return candidates

    for path in sorted(backgrounds_dir.glob("*.mp4")):
        if path in seen:
            continue
        candidates.append(
            {
                "id": path.stem,
                "source": "local-generated",
                "path": path,
                "durationSec": 0.0,
            }
        )
    return candidates


def local_background_candidates() -> list[dict[str, Any]]:
    generated = generated_local_background_candidates()
    if generated:
        return generated

    existing = [path for path in MINECRAFT_BACKGROUNDS if path.exists()]
    paths = existing or [MINECRAFT_BACKGROUND]
    return [
        {
            "id": path.stem,
            "source": "local",
            "path": path,
            "durationSec": 0.0,
        }
        for path in paths
    ]


def minecraft_background_candidates() -> list[dict[str, Any]]:
    local = local_background_candidates()
    if any(str(item.get("source") or "") == "local-generated" for item in local):
        return local
    remote = supabase_background_candidates()
    return remote if remote else local_background_candidates()


def background_source_summary() -> dict[str, Any]:
    local = [item for item in local_background_candidates() if Path(str(item.get("path") or "")).exists()]
    if any(str(item.get("source") or "") == "local-generated" for item in local):
        return {
            "source": "local",
            "count": len(local),
            "cached": len(local),
            "ok": True,
            "message": f"{len(local)} local generated background clip(s) are available.",
        }

    remote = supabase_background_candidates()
    if remote:
        dynamic_count = sum(1 for item in remote if item.get("discovery") == "dynamic")
        cached = sum(
            1
            for item in remote
            if Path(str(item.get("cache_path") or "")).exists()
            and Path(str(item.get("cache_path") or "")).stat().st_size >= MIN_BACKGROUND_CACHE_BYTES
        )
        return {
            "source": "supabase",
            "count": len(remote),
            "dynamic": dynamic_count,
            "cached": cached,
            "ok": True,
            "message": (
                f"{len(remote)} Supabase Minecraft background(s) are available"
                f" ({dynamic_count} discovered dynamically); {cached} cached locally."
            ),
        }

    if local:
        return {
            "source": "local",
            "count": len(local),
            "cached": len(local),
            "ok": True,
            "message": f"{len(local)} local Minecraft background file(s) are available.",
        }
    return {
        "source": "fallback",
        "count": 0,
        "cached": 0,
        "ok": False,
        "message": "Configure Supabase backgrounds or add at least one Minecraft background under vendor/media/backgrounds.",
    }


def _candidate_index(selection_key: str | None, length: int) -> int:
    if length <= 1:
        return 0
    key = (selection_key or "").strip()
    if not key:
        return 0
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") % length


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _valid_cached_file(path: Path) -> bool:
    return path.exists() and path.is_file() and path.stat().st_size >= MIN_BACKGROUND_CACHE_BYTES


def ensure_minecraft_background_candidate(candidate: dict[str, Any]) -> Path:
    if str(candidate.get("source") or "") != "supabase":
        return Path(str(candidate.get("path") or MINECRAFT_BACKGROUND))

    cache_path = Path(str(candidate.get("cache_path") or ""))
    if _valid_cached_file(cache_path):
        try:
            os.utime(cache_path, None)
        except OSError:
            pass
        return cache_path

    url = str(candidate.get("url") or "").strip()
    if not url:
        raise RuntimeError("Supabase background URL is missing.")

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = cache_path.with_suffix(cache_path.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "ParkourForge video-worker"})
    try:
        with urllib.request.urlopen(request, timeout=900) as response, tmp_path.open("wb") as handle:
            shutil.copyfileobj(response, handle)
        if not _valid_cached_file(tmp_path):
            raise RuntimeError(f"Downloaded Supabase background is too small: {tmp_path.stat().st_size} bytes")
        tmp_path.replace(cache_path)
        return cache_path
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass


def select_minecraft_background(selection_key: str | None = None) -> Path:
    remote = supabase_background_candidates()
    if remote:
        start = _candidate_index(selection_key, len(remote))
        max_attempts = min(len(remote), _env_int("SUPABASE_BACKGROUND_DOWNLOAD_ATTEMPTS", 3, 1, 12))
        for offset in range(max_attempts):
            candidate = remote[(start + offset) % len(remote)]
            try:
                return ensure_minecraft_background_candidate(candidate)
            except Exception:
                continue

    local = local_background_candidates()
    return ensure_minecraft_background_candidate(local[_candidate_index(selection_key, len(local))])


def available_minecraft_backgrounds() -> list[Path]:
    return [
        ensure_minecraft_background_candidate(item)
        for item in local_background_candidates()
        if Path(str(item.get("path") or "")).exists()
    ]
