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
| `/opt/parkourforge-deploy-lock` | Persistent deploy/recovery state (the directory remains after unlock) |
| `~/.parkourforge/backups` on the operator Mac | Off-host verified SQLite snapshots |

The release symlinks point to mutable state outside the release tree. This lets
source rollback preserve queue, artifact, audit, and ProjectX state.

VPS and CI runtimes are exact: Node `24.18.0`, pnpm `10.34.0`, Python
`3.12.13`, and uv `0.11.21`. Vercel supports a Node major setting rather than
an exact patch pin; Production and Preview use Node 24.x and enable Corepack so
the repository `packageManager` selects pnpm `10.34.0`. Verify those versions
in every first Preview build after a runtime change.

## What the release command does

1. Acquires `/opt/parkourforge-deploy-lock/active` with a unique owner token.
   The parent is persistent across reboot and is also the application write-gate
   authority.
2. Verifies Git, Vercel SHA, queue idleness, render idleness, and disk headroom.
3. Uploads a `git archive` of the exact commit to an isolated staging path.
   Untracked files, `.env.local`, Mac symlinks, and unrelated worktrees cannot
   enter the release.
4. Provisions checksummed runtimes, installs the frozen pnpm/uv dependency
   graphs, and builds Next.js inside staging without `.env.local`, mutable
   runtime state, generated output, or any live database symlink.
5. Uses SQLite's online backup API for the four live databases, runs integrity
   checks, copies the snapshot off-host, and verifies the copy. It repeats the
   snapshot after every writer is stopped and records that remote recovery
   path plus the Remix auto-sync marker state in the release manifest.
6. Captures prior systemd definitions plus their enabled/active states,
   including every safely named `parkourforge-video-worker-extra-*.service`.
   Every systemd query must return a complete structured state. It then installs
   one permanent `parkourforge-.service.d` `ExecCondition` guard, installs the
   marker-aware Nginx policy, and only then atomically arms the public/write gate.
7. Rechecks `origin/main`, Vercel Production SHA, queue/render idleness, stops
   timers and services in a supervised transient unit, proves each unit is
   explicitly inactive/failed with PID 0, confirms no render process is left,
   and upgrades the gate to the exact database rollback boundary.
8. Renames staging to `/opt/parkourforge-releases/<sha>`, installs tracked
   systemd units, and atomically switches `/opt/parkourforge-current`; each
   mutation runs in a token-scoped `pfdeploy-*` cgroup. Both `OnSuccess` and
   `OnFailure` start a separate `pfdeploy-finalizer@` cgroup, so killing or
   timing out the phase cgroup cannot kill its recovery process.
9. Explicitly migrates and verifies all four authoritative schemas while every
   writer is stopped. The first activation smoke starts providers and Web only;
   business writes return `503`, and consumers/timers must remain inactive.
10. Durably replaces the rollback markers with `activation-committed`, which is
    still a Nginx/application/systemd gate. A bounded supervised phase starts
    writers with a boot/PID/starttime lease, runs the writers-active full smoke
    through a loopback-only Nginx bypass, then stops writers again. After the
    final Git/Vercel identity check, one last supervised phase restarts and
    verifies writers and removes `activation-committed` as its final durable
    mutation. Retention keeps three valid immutable releases in total, including
    the active release and its predecessor.

Before the explicit database rollback boundary, a failure first quiesces every
token-scoped mutation cgroup, restores all four SQLite databases from the
writers-stopped snapshot, restores the Remix marker, old `current` target and
exact captured systemd state, and verifies old services while the gate remains
closed. Only then does that same supervised rollback phase clear the gate. It
never performs a second snapshot restore after an old service has started.
If any cgroup, database, unit definition, stop state, or external-state move
cannot be proven, the lock and `recovery-required` marker remain for manual
recovery. The guard validates persistent markers plus a boot-specific
token/PID/starttime lease, so a stale `/run` authorization, lost SSH session,
or reboot cannot start guarded units mid-transaction.

After activation smoke, database rollback is deliberately disabled before any
consumer starts. A later failure preserves the migrated database and current
release, re-arms `recovery-required`, keeps the application write gate closed,
and stops every managed unit for forward recovery. It never restores a snapshot
over writes made by a newly started consumer.

Nginx is a fail-closed security boundary shared by old and new app versions.
Its installer creates a unique backup and rolls back on command failure,
`INT`, `TERM`, or `HUP`; the surrounding systemd phase also has a bounded
runtime and an independently restarted finalizer. It commits only after
`nginx -t` and reload both pass. While any deploy marker exists, network
clients receive `503`; only socket-level loopback probes can bypass the file
gate for smoke.

Every guarded attempt has two atomically renamed, parent-directory-fsynced
receipts. The phase receipt proves its last durable mutation completed; the
finalizer receipt proves either that it accepted that phase receipt
(`phase-success`) or that the persistent gates were written and all managed
services were stopped (`fail-closed`). Empty, partial or mismatched contents
are always failure. A transport error is accepted as success only when both
success receipts match the same token, phase and attempt. Rollback and cleanup
wait for every independent finalizer and never stop or kill a
`pfdeploy-finalizer@` unit. A durable
`recovery-required` marker is monotonic: even if a success receipt also exists,
a restarted finalizer must complete the fail-closed path and cannot downgrade
that attempt to `phase-success`.

Phase submission and reconnect cleanup share the deployment mutex. Cleanup
first fsyncs a token-bound `submissions-closed` marker, cancels unfinished
submission permits, and only then enumerates PID 1. A submitter that already
owns the mutex must register its transient unit before cleanup can continue;
one queued behind cleanup must abort. Only `rollback-restore` may cross the
closed boundary, using one atomically renamed, parent-directory-fsynced permit
bound to its exact attempt. This
prevents a disconnected SSH shell from registering a late mutating phase after
cleanup has declared the transaction quiescent.

Verified SQLite backup phases use the same mutex and a unique attempt unit.
They conservatively retain the mutex while `systemd-run --wait` captures the
backup manifest, so a disconnected client cannot enqueue a late backup after
quiescence. Every transient phase also has an explicit runtime bound.
Quiescence cross-checks every loaded token-scoped finalizer against its atomic,
parent-directory-fsynced environment file; a missing/corrupt obligation retains
the deployment lock for manual recovery instead of being silently ignored.

The controller's `EXIT` trap explicitly preserves the original failure status
and upgrades an otherwise-successful exit to nonzero when quiescence or remote
unlock cannot be proved. If quiescence itself fails, it retains the lock and
submits a separate `cleanup-failure` finalizer with no success receipt, ensuring
that an independently supervised fail-closed stop is attempted even if the SSH
controller is disappearing. A second connection verifies that `active`, token,
owner and submission-closure state are absent before cleanup is reported as
successful. Failure to remove only an inactive owned stage/release is reported
as a warning (without weakening the already-proved safety unlock), so disk
residue cannot remain silent or surprise a retry of the same SHA.

Any quiescence that observes and stops/kills a nonterminal mutation unit records
`EXTERNAL_RECOVERY_REQUIRED` in the controller. This fact is monotonic even if a
later systemd query sees the now-dead unit as inactive. Without matching phase
and finalizer success receipts, intervention permanently forbids automatic
SQLite/unit restore; rollback itself becoming intervened is retained as an
incomplete recovery and is never retried over potentially changed databases.
Dual-success acceptance and submission reopening both acquire the marker mutex
and require `recovery-required` to be absent. Therefore a concurrent or older
fail-closed finalizer cannot be raced by a successful attempt into reopening
the transaction or reporting a false deployment success.
Every ordinary guarded or backup submission also rejects `recovery-required`
inside that mutex. This marker is a second monotonic late-submit barrier if an
SSH/systemd failure prevents quiescence from publishing `submissions-closed`;
only exact-permit `rollback-restore` may submit while recovery is present.

## Public VPS boundary

The VPS hostname accepts only its configured Host value. Unknown HTTP/TLS Host
values are dropped. Browser and Vercel traffic reaches Next.js; the Python
worker remains loopback-only and requires its server-side shared token.

These legacy public paths are intentionally unavailable:

- `/api/jobs*` returns `404`;
- `/fix*` and `/static/*` return `404`;
- unsigned `/generated/renders*` returns `404`.
- raw `/generated/history*` returns `404` (including Remix authority MP4s,
  SQLite, audit, and bundle state).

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

## First Remix authority activation

The first immutable release deliberately does not import Worker history during
activation or smoke. `generated/history/remix-artifacts-sync.enabled` is
created only after an explicit all-or-nothing import succeeds.

After the new SHA, smoke, and raw-history `404` probe pass:

1. prove the production queue idle and stop the web, production-worker, and
   scheduler writers (leave the loopback video worker available);
2. create and verify a fresh four-database snapshot and copy it off-host;
3. run `pnpm --dir apps/web artifacts:sync-remix` from the active release;
4. require the command to report the expected eligible count and `errors: []`;
5. verify authority/alias counts, signed Range download, and a complete group
   bundle before restarting writers;
6. run full smoke again.

For the July 2026 history set, the verified maintenance dry run is exactly 25
repair-lineage updates plus 3 strict-content duplicates. After applying that
plan and importing 70 Remix outputs, the database stores 419 rows while the
default Library projection contains 416 active rows: Remix 70, Exclusive 309,
Production 37. The active QA projection is 100 pass, 86 repair, 230 unscored
and 100 ready. A result that differs from these numbers must stop the first
authority activation rather than silently updating this checklist.

The importer preflights every eligible file before one SQLite transaction, so
an invalid tail item leaves zero database writes and no marker. Do not delete
or prune video-worker history until a restore rehearsal has proved that the
pre-import database and marker state can be recovered. A rollback to a release
that predates Remix authority must restore the recorded pre-import
`render-artifacts.sqlite`; switching source alone produces duplicate/mislabelled
Library rows.

Artifact availability is additive rollback-compatible state. Reconciliation
must preserve `ready_to_post`, QA, and gate fields when a file disappears or
returns. The current release also removes the two experimental availability
validation triggers, because a source-only rollback could otherwise make old
writers fail while updating an archived row. Before rolling back, verify that
neither trigger remains:

```bash
sqlite3 /data/parkourforge/generated/history/render-artifacts.sqlite \
  "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN \
  ('trg_render_artifacts_validate_availability_insert', \
   'trg_render_artifacts_validate_availability_update');"
```

The command must print no rows. Do not recreate these triggers in a rollback
release; the older application may leave the additive availability columns in
place safely.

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
  'cat /opt/parkourforge-deploy-lock/owner; \
   cat /opt/parkourforge-deploy-lock/recovery-required; \
   cat /opt/parkourforge-deploy-lock/recovery-manifest.json; \
   readlink -f /opt/parkourforge-current; \
   systemctl --no-pager --failed'
```

Use the unit backup path printed by the failed deployment and the verified
off-host SQLite snapshot. The active release manifest records
`rollback.preActivationSnapshot`, `rollback.remixMarkerState`, and
`rollback.previousTarget`. Removing the recovery lock is a manual final step
only after the restored databases, marker state, active source, service
definitions, enablement, activity, and smoke result are all consistent.
