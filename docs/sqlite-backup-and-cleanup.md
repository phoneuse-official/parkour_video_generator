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

Never test restoration by overwriting a live database. Copy one complete
snapshot into an isolated directory, open each copy read-only, run
`PRAGMA integrity_check`, and start the relevant service against the isolated
path. A production restore requires stopping all writers before atomically
replacing the selected database.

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
