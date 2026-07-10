# SQLite backup and cleanup operations

ParkourForge treats these databases as authoritative state:

- `${RENDER_ARTIFACT_DB_PATH:-$GENERATED_DIR/history/render-artifacts.sqlite}`
- `${PRODUCTION_DB_PATH:-$GENERATED_DIR/history/production.sqlite}`
- `${PUBLISHING_DB_PATH:-$GENERATED_DIR/history/publishing.sqlite}`
- `${VIDEO_WORKER_DB_PATH:-$VIDEO_WORKER_RUNTIME_DIR/codex_video.sqlite}`

## Verified online backup

Run without stopping services:

```bash
cd /opt/parkourforge-current
set -a
. /opt/parkourforge/.env.local
set +a
python3 scripts/backup_sqlite.py
```

The command fails if any database is missing or if SQLite `integrity_check`,
snapshot size, SHA-256, `user_version`, or table-count verification fails. Each
successful run creates an immutable, versioned snapshot directory and manifest
under `${PARKOURFORGE_SQLITE_BACKUP_DIR:-/var/backups/parkourforge/sqlite}`.
Retention defaults to 30 days while always keeping at least 30 snapshots.

For an independently mounted backup target, configure both settings; the job
then fails closed if the mirrored, re-verified copy cannot be produced:

```dotenv
PARKOURFORGE_SQLITE_BACKUP_MIRROR_DIR=/mnt/parkourforge-offsite/sqlite
PARKOURFORGE_SQLITE_BACKUP_REQUIRE_MIRROR=1
```

Create a `.parkourforge-backup-target` marker at the mounted target root. The
backup job never creates the target directory or marker itself, so an absent
mount cannot silently turn into a same-disk directory.

Install and enable the daily timer:

```bash
install -m 0644 deploy/systemd/parkourforge-sqlite-backup.service /etc/systemd/system/
install -m 0644 deploy/systemd/parkourforge-sqlite-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now parkourforge-sqlite-backup.timer
systemctl start parkourforge-sqlite-backup.service
journalctl -u parkourforge-sqlite-backup.service -n 100 --no-pager
```

The oneshot retries a transient failure up to the unit start-limit window
(`Restart=on-failure`, 15-second delay, three starts per five minutes). Every
attempt creates a new partial snapshot and publishes it only after all four
databases and the manifest pass verification; a failed attempt is never
treated as a usable backup. A 15-minute start timeout converts an abnormal hang
into the same bounded retry/failure path instead of leaving the daily backup
permanently active.

Never test restoration by overwriting a live database. Copy one complete
snapshot into an isolated directory, open each copy read-only, run
`PRAGMA integrity_check`, and start the relevant service against the isolated
path. A production restore requires stopping all writers before atomically
replacing the selected database. `scripts/restore_sqlite_snapshot.py` is the
fail-closed release helper: it re-verifies the complete manifest, stages all
four files, preserves DB ownership/mode, moves WAL/SHM aside, restores every
database, re-verifies the live targets, and restores the Remix marker state.
If any replacement fails it attempts to put every original DB and WAL/SHM file
back; callers must keep services stopped and retain the recovery lock on any
non-zero exit.

## Schema migration and health

The release command runs schema migration only after all writers stop and the
pre-activation snapshot is verified:

```bash
GENERATED_DIR=/data/parkourforge/generated \
VIDEO_WORKER_RUNTIME_DIR=/data/parkourforge/runtime/video-worker \
pnpm --filter @parkourforge/web db:schema:migrate
```

This initializes the production, publishing, and video-worker schemas, migrates
`render-artifacts.sqlite` to the tracked schema version, and then requires all
four databases to pass `integrity_check`, `foreign_key_check`, and required
table/index/trigger/column checks. A database newer than the code's supported
render-artifact version is rejected rather than downgraded.

Smoke and reboot checks use the non-mutating command:

```bash
pnpm --filter @parkourforge/web db:schema:check
```

Do not replace the release-time migration with a first Library request; lazy
migration happens outside the rollback boundary and can make an otherwise
successful deployment fail later.

## Allowlisted cleanup

`scripts/cleanup_vps_storage.py` only traverses aged files in:

- `$GENERATED_DIR/audio`
- `$GENERATED_DIR/props`
- `$VIDEO_WORKER_RUNTIME_DIR/previews`
- `$VIDEO_WORKER_RUNTIME_DIR/page_captures`
- `$VIDEO_WORKER_RUNTIME_DIR/page_clips`
- known ParkourForge temporary-work prefixes

It never traverses `history`, `renders`, `broll`, or `backgrounds`, and refuses
to delete database or NDJSON files even if one appears inside an allowlisted
cache. The default minimum age is 14 days and can be changed with
`PARKOURFORGE_CLEANUP_MAX_AGE_HOURS`. Preview a cleanup with:

```bash
python3 scripts/cleanup_vps_storage.py --dry-run
```

Install `deploy/systemd/parkourforge-cleanup.{service,timer}` only after the dry
run output shows the expected generated and video-worker runtime roots.
