# ParkourForge VPS production release runbook

The only supported production entry point is:

```bash
scripts/deploy-vps.sh
```

Do not run `scripts/sync-vps.sh`, `rsync`, `pnpm build`, or `systemctl restart`
as an ad-hoc production deployment. `sync-vps.sh` is an internal staging step;
it deliberately cannot update the active tree.

## Release invariants

`deploy-vps.sh` refuses to proceed unless all of these are true:

- the local branch is `main` and has no tracked changes;
- local `HEAD` equals `origin/main`;
- Vercel Production reports the same Git SHA;
- the authenticated production queue and VPS render-process checks are idle;
- the target immutable release does not already exist;
- `/opt` has at least 12 GiB free;
- the operator credential file exists.

The script checks workload idleness again after the build, immediately before
the maintenance window. Never bypass either idle check.

Default operator credentials:

```text
~/.parkourforge/operator-credentials.env
```

Override only through the documented `PARKOURFORGE_*` environment variables in
`scripts/deploy-vps.sh`. Secrets are sent to the login endpoint over stdin and
are not exported into child processes.

## Production layout

| Path | Purpose |
|---|---|
| `/opt/parkourforge-releases/<git-sha>` | Immutable tracked source, locked dependencies, Next build, runtime links |
| `/opt/parkourforge-current` | Atomic symlink to the active release |
| `/opt/parkourforge/.env.local` | VPS-only secrets; never copied from Git or a Mac working tree |
| `/opt/parkourforge-runtimes` | Content-addressed Node, pnpm, uv, and Python runtimes |
| `/opt/parkourforge-runtime/web-local` | Mutable web runtime state shared across releases |
| `/opt/parkourforge-runtime/projectx` | Mutable ProjectX runtime state shared across releases |
| `/data/parkourforge/runtime/video-worker` | Mutable video-worker state and SQLite |
| `/data/parkourforge/assets/backgrounds` | External 25 GB background pool |
| `/data/parkourforge/generated` | Generated artifacts and authoritative history databases |
| `/opt/parkourforge-db-backups` | On-host verified SQLite snapshots |
| `~/.parkourforge/backups` on the operator Mac | Off-host verified SQLite snapshots |

The release symlinks point to mutable state outside the release tree. This lets
source rollback preserve queue, artifact, audit, and ProjectX state.

VPS and CI runtimes are exact: Node `24.18.0`, pnpm `10.34.0`, Python
`3.12.13`, and uv `0.11.21`. Vercel supports a Node major setting rather than
an exact patch pin; Production and Preview use Node 24.x and enable Corepack so
the repository `packageManager` selects pnpm `10.34.0`. Verify those versions
in every first Preview build after a runtime change.

## What the release command does

1. Acquires `/run/lock/parkourforge-deploy` with a unique owner token.
2. Verifies Git, Vercel SHA, queue idleness, render idleness, and disk headroom.
3. Uploads a `git archive` of the exact commit to an isolated staging path.
   Untracked files, `.env.local`, Mac symlinks, and unrelated worktrees cannot
   enter the release.
4. Provisions checksummed runtimes, installs the frozen pnpm/uv dependency
   graphs, and builds Next.js inside staging.
5. Uses SQLite's online backup API for the four live databases, runs integrity
   checks, copies the snapshot off-host, and verifies the copy.
6. Captures prior systemd definitions plus their enabled/active states.
7. Rechecks idleness, stops timers and services, confirms no render process is
   left, and finishes one-time external-state migration.
8. Renames staging to `/opt/parkourforge-releases/<sha>`, transactionally
   installs the fail-closed Nginx boundary, installs tracked systemd units, and
   atomically switches `/opt/parkourforge-current`.
9. Starts providers before consumers, enables the safe backup/cleanup timers,
   and runs the full VPS smoke suite. After smoke, retention keeps the active
   release, its predecessor, and three valid immutable releases in total.

Any failure after the maintenance boundary stops new processes, restores the
old `current` target and exact captured systemd state, and removes only the
failed release owned by that invocation. If rollback cannot be proven, the
deploy lock is intentionally retained with a `recovery-required` marker. Do
not delete that lock until the current target and every captured unit state
have been inspected and recovered.

Nginx is a fail-closed security boundary shared by old and new app versions.
Its installer creates a unique backup and rolls back on command failure,
`INT`, `TERM`, or `HUP`; it commits only after `nginx -t` and reload both pass.

## Public VPS boundary

The VPS hostname accepts only its configured Host value. Unknown HTTP/TLS Host
values are dropped. Browser and Vercel traffic reaches Next.js; the Python
worker remains loopback-only and requires its server-side shared token.

These legacy public paths are intentionally unavailable:

- `/api/jobs*` returns `404`;
- `/fix*` and `/static/*` return `404`;
- unsigned `/generated/renders*` returns `404`.

Operators use authenticated same-origin routes under `/api/worker/*` and
short-lived signed Library download URLs. Never restore a direct Nginx proxy
to the Python worker.

The login route has an Nginx IP rate limit in addition to application-level
credential-failure limits. The Vercel edge rule is managed separately and must
remain scoped to `/api/auth/login`.

## Database backup and cleanup

See `docs/sqlite-backup-and-cleanup.md` for exact snapshot, restore, retention,
and integrity-check commands.

The cleanup timer must run the tracked `scripts/cleanup_vps_storage.py`. It may
delete only explicitly enumerated ephemeral paths. Never use a broad command
such as `find /data/parkourforge/generated/history -mtime ... -delete`; the
history directory contains authoritative SQLite databases, WAL/SHM files,
audit state, and completed artifacts.

## Verification

After every release, reboot, systemd change, Nginx change, or VPS environment
change, run:

```bash
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 \
  'PARKOURFORGE_ROOT=/opt/parkourforge-current \
   PARKOURFORGE_ENV=/opt/parkourforge/.env.local \
   bash /opt/parkourforge-current/scripts/vps-smoke.sh'
```

The smoke suite verifies active units/timers, listeners, exact runtimes,
process environments from `/proc/<MainPID>/environ`, external state links,
media pools, referenced files, absence of Mac paths, disk headroom, Nginx,
Host rejection, worker-token rejection, unsigned-render blocking, and the
authenticated Vercel-to-VPS seam.

Also verify the four-way release identity:

```text
local main == origin/main == Vercel Production health SHA
           == /opt/parkourforge-current/.release-manifest.json SHA
```

## Controlled reboot acceptance

Schedule a quiet window and prove the queue idle before rebooting. After SSH
returns:

1. wait for systemd to finish startup;
2. run the complete smoke command above;
3. verify the four-way SHA identity;
4. verify the cleanup and SQLite-backup timers are active;
5. verify a new SQLite snapshot completes and passes integrity checks;
6. run the authenticated read-only UI/API probes before allowing new work.

Do not combine the first immutable-release migration, a credential rotation,
and a reboot into one unobservable action. Complete and verify each boundary
before moving to the next.

## Recovery lock

If a deployment reports `rollback incomplete`, inspect before doing anything
else:

```bash
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 \
  'cat /run/lock/parkourforge-deploy/owner; \
   cat /run/lock/parkourforge-deploy/recovery-required; \
   readlink -f /opt/parkourforge-current; \
   systemctl --no-pager --failed'
```

Use the unit backup path printed by the failed deployment and the verified
off-host SQLite snapshot. Removing the recovery lock is a manual final step
only after the active source, service definitions, enablement, activity, and
smoke result are all consistent.
