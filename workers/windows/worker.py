from __future__ import annotations

import json
import hashlib
import os
import shutil
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[2]
ENV_PATH = ROOT / ".env.worker"
VERSION = "2026-07-10.1"


def load_env(path: Path) -> dict[str, str]:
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


ENV = load_env(ENV_PATH)
for key, value in ENV.items():
    os.environ.setdefault(key, value)

def env_value(name: str, default: str = "") -> str:
    value = os.getenv(name, "").strip()
    return value or default


def env_int(name: str, default: int, minimum: int = 1) -> int:
    try:
        value = int(env_value(name, str(default)))
    except ValueError:
        return default
    return max(minimum, value)


VIDEO_WORKER_ROOT = Path(env_value("VIDEO_WORKER_ROOT_DIR", str(ROOT / "services" / "video-worker")))
PROJECTX_ROOT = Path(env_value("PROJECTX_ROOT_DIR", str(ROOT / "services" / "projectX")))
if not VIDEO_WORKER_ROOT.is_absolute():
    VIDEO_WORKER_ROOT = ROOT / VIDEO_WORKER_ROOT
if not PROJECTX_ROOT.is_absolute():
    PROJECTX_ROOT = ROOT / PROJECTX_ROOT
RUNTIME_DIR = Path(env_value("PARKOURFORGE_RUNTIME_DIR", ".worker-runtime"))
if not RUNTIME_DIR.is_absolute():
    RUNTIME_DIR = ROOT / RUNTIME_DIR
os.environ["CODEX_VIDEO_RUNTIME_DIR"] = str(RUNTIME_DIR)
os.environ.setdefault("VIDEO_WORKER_RUNTIME_DIR", str(RUNTIME_DIR))
os.environ.setdefault("PROJECTX_ROOT_DIR", str(PROJECTX_ROOT))
os.environ.setdefault("CODEX_DISABLE_LOCAL_WORKERS", "1")
os.environ.setdefault("PARKOURFORGE_REMOTE_WORKER", "1")

sys.path.insert(0, str(VIDEO_WORKER_ROOT))
sys.path.insert(0, str(ROOT / "vendor" / "Minecraft"))

from app import pipeline as p  # noqa: E402
from app.db import connect, delete_job, get_job_row, init_db, insert_job  # noqa: E402


API_BASE = env_value("PARKOURFORGE_API_BASE").rstrip("/")
TOKEN = env_value("PARKOURFORGE_WORKER_TOKEN")
WORKER_ID = env_value("PARKOURFORGE_WORKER_ID") or f"{socket.gethostname()}-{uuid.uuid4().hex[:6]}"
LANE = env_value("PARKOURFORGE_WORKER_LANE", "any")
POLL_SECONDS = env_int("PARKOURFORGE_POLL_SECONDS", 5)
COMPLETE_TIMEOUT_SECONDS = env_int("PARKOURFORGE_COMPLETE_TIMEOUT_SEC", 900)
REMOTE_COMPLETION_RECEIPT_NAME = "remote_completion_receipt.json"


def log(message: str) -> None:
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}", flush=True)


def api_url(path: str) -> str:
    normalized = path if path.startswith("/") else "/" + path
    # Public deployments usually expose the Codex API through Next.js at
    # /api/codex/*, while direct local deployments expose /api/*.
    if urllib.parse.urlparse(API_BASE).path.rstrip("/").endswith("/api/codex") and normalized.startswith("/api/"):
        normalized = "/" + normalized[len("/api/") :]
    return f"{API_BASE}{normalized}"


def request_json(
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    *,
    timeout_sec: int = 60,
) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        api_url(path),
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-Worker-Token": TOKEN,
        },
    )
    with urllib.request.urlopen(req, timeout=max(1, int(timeout_sec))) as response:
        body = response.read().decode("utf-8")
    return json.loads(body) if body else {}


def sync_runtime_config() -> None:
    try:
        config = request_json("GET", "/api/worker/runtime-config")
    except Exception as exc:
        log(f"runtime config sync skipped: {exc}")
        return

    env = config.get("env") if isinstance(config, dict) else {}
    if isinstance(env, dict) and env:
        env_path = ROOT / ".env.local"
        env_path.parent.mkdir(parents=True, exist_ok=True)
        existing = load_env(env_path)
        existing.update({str(key): str(value) for key, value in env.items() if str(value)})
        env_path.write_text(
            "\n".join(f"{key}={value}" for key, value in sorted(existing.items())) + "\n",
            encoding="utf-8",
        )
        for key, value in existing.items():
            os.environ.setdefault(key, value)

    files = config.get("files") if isinstance(config, dict) else {}
    if isinstance(files, dict):
        for relative, value in files.items():
            rel = Path(str(relative).replace("\\", "/"))
            if rel.is_absolute() or ".." in rel.parts:
                continue
            target = ROOT / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(str(value).strip() + "\n", encoding="utf-8")
    log("runtime config synced")


def download_file(path_or_url: str, target: Path) -> None:
    url = path_or_url if path_or_url.startswith("http") else api_url(path_or_url)
    target.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"X-Worker-Token": TOKEN})
    with urllib.request.urlopen(req, timeout=600) as response, target.open("wb") as handle:
        shutil.copyfileobj(response, handle)


def upload_file(job_id: str, kind: str, path: Path, relative_path: str | None = None) -> dict[str, Any]:
    boundary = f"----parkourforge-{uuid.uuid4().hex}"
    fields = {
        "kind": kind,
        "relativePath": relative_path or path.name,
    }
    chunks: list[bytes] = []
    for key, value in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8"))
        chunks.append(str(value).encode("utf-8") + b"\r\n")
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode("utf-8")
    )
    chunks.append(path.read_bytes())
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(chunks)
    req = urllib.request.Request(
        api_url(f"/api/worker/jobs/{job_id}/upload"),
        data=body,
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Content-Length": str(len(body)),
            "Accept": "application/json",
            "X-Worker-Token": TOKEN,
        },
    )
    with urllib.request.urlopen(req, timeout=900) as response:
        return json.loads(response.read().decode("utf-8"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def write_completion_receipt(job_id: str, work_dir: Path, final_path: Path) -> Path:
    if not final_path.exists() or not final_path.is_file():
        raise RuntimeError("Cannot write completion receipt: final video is missing")
    duration_sec = float(p.ffprobe_duration(str(final_path)))
    if duration_sec <= 0.0:
        raise RuntimeError("Cannot write completion receipt: final video has no valid duration")
    creator_commit = work_dir / "creator_contamination_commit.json"
    payload = {
        "version": 1,
        "jobId": str(job_id),
        "workerId": WORKER_ID,
        "finalFile": final_path.name,
        "finalBytes": final_path.stat().st_size,
        "finalSha256": sha256_file(final_path),
        "finalDurationSec": round(duration_sec, 6),
        "creatorCommitFile": creator_commit.name if creator_commit.exists() else None,
        "creatorCommitSha256": sha256_file(creator_commit) if creator_commit.exists() else None,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    receipt = work_dir / REMOTE_COMPLETION_RECEIPT_NAME
    staged = receipt.with_name(f".{receipt.name}.{uuid.uuid4().hex}.tmp")
    try:
        staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        staged.replace(receipt)
    finally:
        staged.unlink(missing_ok=True)
    return receipt


def zip_work_dir(job_id: str, work_dir: Path) -> Path:
    target = RUNTIME_DIR / "bundles" / f"{job_id}_bundle.zip"
    target.parent.mkdir(parents=True, exist_ok=True)
    allowed = {".json", ".mp4", ".txt", ".srt", ".jpg", ".jpeg", ".png", ".ass"}
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        for path in sorted(work_dir.rglob("*")):
            if not path.is_file() or path.suffix.lower() not in allowed:
                continue
            archive.write(path, path.relative_to(work_dir).as_posix())
    return target


def extract_bundle(bundle: Path, target_dir: Path) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(bundle) as archive:
        root = target_dir.resolve()
        for member in archive.infolist():
            target = (target_dir / member.filename).resolve()
            if root not in target.parents and target != root:
                raise RuntimeError(f"Unsafe bundle path: {member.filename}")
        archive.extractall(target_dir)


def as_insert_payload(raw: dict[str, Any]) -> dict[str, Any]:
    payload = dict(raw)
    payload.setdefault("project_mode", "growth")
    payload.setdefault("video_style_id", "educational")
    payload.setdefault("script_input_mode", "topic")
    payload.setdefault("subtitle_position", "bottom")
    payload.setdefault("resolution", "1080x1920")
    payload.setdefault("editor_state_json", None)
    payload.setdefault("hard_ad_id", None)
    payload.setdefault("parent_job_id", None)
    payload.setdefault("variant_index", None)
    return payload


def delete_local_job_records(job_id: str) -> None:
    delete_job(job_id)
    with connect() as conn:
        tables = {
            str(row["name"])
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "transactions" in tables:
            conn.execute(
                "DELETE FROM transactions WHERE id IN (?, ?)",
                (f"txn_{job_id}", f"txn_refund_{job_id}"),
            )


def find_original(work_dir: Path) -> Path | None:
    sanitized = sorted(
        work_dir.glob("**/*_creator_sanitized.mp4"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )
    if sanitized:
        return sanitized[0]
    matches = sorted(work_dir.glob("**/*_original.mp4"), key=lambda item: item.stat().st_mtime, reverse=True)
    return matches[0] if matches else None


def mirror_source_original(
    job: dict[str, Any],
    source_original_url: str,
    *,
    preappended_hard_ad: bool = False,
) -> Path | None:
    if not source_original_url:
        return None
    job_id = str(job["id"])
    source_type = str(job.get("source_type") or "video")
    source_ref = str(job.get("source_ref") or "")
    seed = str(job.get("poster_seed") or job.get("source_video_id") or job_id)
    stem = "".join(ch if ch.isalnum() or ch in {"_", "-"} else "_" for ch in seed).strip("_") or job_id
    has_preappended_hard_ad = bool(preappended_hard_ad)
    target_dir = p.JOBS_DIR / job_id if has_preappended_hard_ad else p.JOBS_DIR / job_id / "source_download"
    suffix = Path(urllib.parse.urlparse(source_ref).path).suffix if source_type == "upload" else ".mp4"
    if suffix.lower() not in {".mp4", ".mov", ".m4v"}:
        suffix = ".mp4"
    target = (
        target_dir / f"{job_id}_source_with_hard_ad.mp4"
        if has_preappended_hard_ad
        else target_dir / f"{stem}_original{suffix}"
    )
    if not target.exists() or target.stat().st_size <= 0:
        download_file(source_original_url, target)
    return target


def find_final(work_dir: Path) -> Path | None:
    candidates = sorted(work_dir.glob("**/*_subtitled.mp4"), key=lambda item: item.stat().st_mtime, reverse=True)
    if candidates:
        return candidates[0]
    candidates = sorted(work_dir.glob("**/*_final.mp4"), key=lambda item: item.stat().st_mtime, reverse=True)
    return candidates[0] if candidates else None


def mirror_uploaded_source(job: dict[str, Any]) -> None:
    if str(job.get("source_type") or "") != "upload":
        return
    source_ref = str(job.get("source_ref") or "").strip()
    if not source_ref:
        return
    name = Path(urllib.parse.urlparse(source_ref).path).name or Path(source_ref).name
    if not name:
        return
    target = p.UPLOADS_DIR / name
    if target.exists():
        return
    download_path = source_ref if source_ref.startswith("/") else f"/api/uploads/{name}"
    download_file(download_path, target)


def prepare_local_job(
    job: dict[str, Any],
    parent: dict[str, Any] | None,
    parent_bundle_url: str,
    source_original_url: str = "",
    source_original_preappended_hard_ad: bool = False,
) -> None:
    init_db()
    job_id = str(job["id"])
    delete_local_job_records(job_id)

    parent_local_work_dir: Path | None = None
    parent_original: Path | None = None
    if parent:
        parent_id = str(parent["id"])
        delete_local_job_records(parent_id)
        parent_local_work_dir = p.JOBS_DIR / parent_id
        if parent_bundle_url:
            bundle = RUNTIME_DIR / "downloaded_bundles" / f"{parent_id}_bundle.zip"
            download_file(parent_bundle_url, bundle)
            if parent_local_work_dir.exists():
                shutil.rmtree(parent_local_work_dir)
            extract_bundle(bundle, parent_local_work_dir)
        parent_original = find_original(parent_local_work_dir)
        parent_payload = as_insert_payload(parent)
        parent_payload["status"] = "COMPLETED"
        parent_payload["work_dir"] = str(parent_local_work_dir)
        if parent_original:
            parent_payload["original_path"] = str(parent_original)
        parent_final = find_final(parent_local_work_dir)
        if parent_final:
            parent_payload["final_path"] = str(parent_final)
        insert_job(parent_payload)

    source_original = mirror_source_original(
        job,
        source_original_url,
        preappended_hard_ad=source_original_preappended_hard_ad,
    )
    mirror_uploaded_source(job)
    local_payload = as_insert_payload(job)
    local_payload["status"] = "QUEUED"
    local_payload["work_dir"] = str(p.JOBS_DIR / job_id)
    if source_original:
        local_payload["original_path"] = str(source_original)
    job_hard_ad_id = str(job.get("hardAdId") or job.get("hard_ad_id") or "").strip()
    parent_hard_ad_id = str(
        (parent or {}).get("hardAdId") or (parent or {}).get("hard_ad_id") or ""
    ).strip()
    if (
        parent_original
        and local_payload.get("parent_job_id")
        and job_hard_ad_id == parent_hard_ad_id
    ):
        local_payload["original_path"] = str(parent_original)
    insert_job(local_payload)


def heartbeat_loop(job_id: str, stop_event: threading.Event) -> None:
    while not stop_event.wait(5):
        row = get_job_row(job_id)
        if row is not None:
            try:
                request_json(
                    "POST",
                    f"/api/worker/jobs/{job_id}/progress",
                    {
                        "workerId": WORKER_ID,
                        "phase": row["phase"],
                        "progress": int(row["progress"] or 0),
                    },
                )
            except Exception as exc:
                log(f"progress update failed: {exc}")
        send_heartbeat(job_id)


def send_heartbeat(current_job_id: str = "") -> None:
    free = shutil.disk_usage(RUNTIME_DIR).free / (1024 ** 3)
    request_json(
        "POST",
        "/api/worker/heartbeat",
        {
            "workerId": WORKER_ID,
            "hostname": socket.gethostname(),
            "version": VERSION,
            "currentJobId": current_job_id,
            "capacity": 1,
            "freeDiskGb": round(free, 2),
        },
    )


def run_claimed_job(claim: dict[str, Any]) -> None:
    job = dict(claim["job"])
    parent = claim.get("parentJob")
    parent_bundle_url = str(claim.get("parentBundleUrl") or "")
    source_original_url = str(claim.get("sourceOriginalUrl") or "")
    source_original_preappended_hard_ad = bool(claim.get("sourceOriginalPreappendedHardAd"))
    job_id = str(job["id"])
    log(f"claimed {job_id}: {job.get('title')}")
    prepare_local_job(
        job,
        parent,
        parent_bundle_url,
        source_original_url,
        source_original_preappended_hard_ad,
    )

    stop_event = threading.Event()
    reporter = threading.Thread(target=heartbeat_loop, args=(job_id, stop_event), daemon=True)
    reporter.start()
    try:
        p.process_queued_job(job_id)
    finally:
        stop_event.set()
        reporter.join(timeout=2)

    row = get_job_row(job_id)
    if row is None or row["status"] != "COMPLETED" or not row["final_path"]:
        error = row["error_message"] if row is not None else "local job disappeared"
        raise RuntimeError(error or "local render did not complete")

    final = Path(str(row["final_path"]))
    work_dir = Path(str(row["work_dir"] or p.JOBS_DIR / job_id))
    write_completion_receipt(job_id, work_dir, final)
    final_upload = upload_file(job_id, "final", final, final.name)
    bundle = zip_work_dir(job_id, work_dir)
    bundle_upload = upload_file(job_id, "bundle", bundle, f"{job_id}_bundle.zip")
    request_json(
        "POST",
        f"/api/worker/jobs/{job_id}/complete",
        {
            "workerId": WORKER_ID,
            "finalUploadPath": final_upload["serverPath"],
            "bundleUploadPath": bundle_upload["serverPath"],
            "phase": row["phase"] or "Ready to review",
        },
        timeout_sec=COMPLETE_TIMEOUT_SECONDS,
    )
    log(f"completed {job_id}")


def main() -> int:
    if not API_BASE or not TOKEN:
        print("Fill PARKOURFORGE_API_BASE and PARKOURFORGE_WORKER_TOKEN in .env.worker", file=sys.stderr)
        return 2
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    log(f"worker {WORKER_ID} started, lane={LANE}, api={API_BASE}")
    sync_runtime_config()
    while True:
        try:
            send_heartbeat("")
            claim = request_json("POST", "/api/worker/claim", {"workerId": WORKER_ID, "lane": LANE})
            if not claim.get("claimed"):
                time.sleep(POLL_SECONDS)
                continue
            try:
                run_claimed_job(claim)
            except Exception as exc:
                job = claim.get("job") or {}
                job_id = str(job.get("id") or "")
                detail = "".join(traceback.format_exception(exc))[-4000:]
                log(f"failed {job_id}: {exc}")
                if job_id:
                    request_json(
                        "POST",
                        f"/api/worker/jobs/{job_id}/fail",
                        {"workerId": WORKER_ID, "phase": "Worker failed", "error": detail},
                    )
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="ignore")[:1000]
            log(f"server error HTTP {exc.code}: {body}")
            time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            log("stopped")
            return 0
        except Exception as exc:
            log(f"loop error: {exc}")
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    raise SystemExit(main())
