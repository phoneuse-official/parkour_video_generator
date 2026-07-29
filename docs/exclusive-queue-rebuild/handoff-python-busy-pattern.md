# Handoff: python video-worker busy-pattern integration (A8/A10)

Owner of this note: ops/rollout workstream (deploy scripts + ps patterns).
Integrator: python-queue workstream (owns `services/video-worker/**`).

## Landed process topology (verified against the tree, not the map's draft)

The node workstream landed the A1 design with the render running IN-PROCESS
inside the resident claimer — there is **no per-job child CLI**:

- Resident claimer argv: `node --conditions=react-server --import tsx
  /opt/parkourforge-current/apps/web/scripts/exclusive-worker.ts`
  (unit `parkourforge-exclusive-worker.service`).
- Per-job scratch: `mkdtemp(os.tmpdir() + "/cli-render-batch-")`
  (`apps/web/scripts/exclusive-worker.ts:123`). `os.tmpdir()` follows
  `TMPDIR`, and the unit loads `/etc/parkourforge/tmpdir-ram.env` LAST — on
  tmpfs-provisioned hosts scratch dirs are
  `/data/parkourforge/tmp-ram/cli-render-batch-…`, and even the non-tmpfs
  case is `/data/parkourforge/tmp/cli-render-batch-…` (runtime.env `TMPDIR`),
  which matches the literal `/tmp/cli-render-batch-` default only by the
  accident of that path ending in `/tmp`.

Consequence: python's in-code busy-pattern defaults in
`_variant_busy_process_patterns()` (`services/video-worker/app/pipeline.py:343-352`)
have **ZERO exclusive-render coverage on tmpfs-scratch hosts** — the
`/tmp/cli-render-batch-` entry does not substring-match
`/data/parkourforge/tmp-ram/cli-render-batch-…`, and the claimer argv is
deliberately unmatched, so the remix variant lane would not yield to an
active exclusive render there (A8 violated one-way: box oversubscription).
The TMPDIR-agnostic anchors used by `scripts/count_render_processes.py`
(`cli-render-batch` regex, :14) and `apps/web/lib/vpsRenderScheduler.ts`
(`cli-render-batch` substring in ffmpeg args, :1092) do not have this hole.

## The exact change requested (two entries, TMPDIR-agnostic + forward-compat)

`services/video-worker/app/pipeline.py`, `_variant_busy_process_patterns()`
default list — add TWO entries, keeping every existing one:

```python
    if not parts:
        parts = [
            "scripts/cli-render-batch.ts",
            "/tmp/cli-render-batch-",
            "cli-render-batch-",                 # <-- ADD (TMPDIR-agnostic scratch anchor; covers tmpfs hosts)
            "scripts/render-one-exclusive.ts",   # <-- ADD (exclusive per-job render CLI, if/when extracted)
            "scripts/scheduled-production-run.ts",
        ]
```

`"cli-render-batch-"` is the load-bearing fix: it substring-matches the
scratch path in every remotion/ffmpeg child argv regardless of where TMPDIR
points (it subsumes the legacy `/tmp/cli-render-batch-` entry, kept for
clarity). It cannot match the resident claimer (`exclusive-worker.ts` argv
carries no scratch path) nor the legacy CLI name
(`scripts/cli-render-batch.ts` ends in `.ts`, not `-`).

Why also add a pattern that matches nothing today: the architecture map
(Q1/A10) reserves `scripts/render-one-exclusive.ts` as the name of a per-job
render CLI if the in-process render is ever extracted into a child process,
and A10 requires ps-pattern updates to ship BEFORE the process shape that
needs them. The matching additions are already in place on the ops side
(`scripts/count_render_processes.py`, `vpsRenderScheduler.ts:1074-1105`), so
landing the python lines now keeps all four pattern sites in lockstep. Per A8
they must be in-code defaults, not env values — deploys never rewrite
`CODEX_VARIANT_SHARED_BUSY_PATTERNS`, so env-only additions vanish on hosts
where the operator has set the variable.

## What must NOT be added

Do NOT add `scripts/exclusive-worker.ts`. The resident claimer is a permanent
daemon once the lane is enabled; matching it would make the remix variant
lane believe a heavy external render is always active, and (symmetrically
with the deploy idle proof and scheduler admission gate, which also exclude
it) would deadlock adaptive concurrency.

## Invariants the python workstream must not break

- Keep the `cli-render-batch-` scratch prefix reap rules in
  `cleanup_vps_storage.py` unchanged — exclusive work dirs rely on them.
- If anyone renames the per-job scratch prefix or extracts/renames a per-job
  CLI, all four pattern sites must change in the SAME release:
  `pipeline.py` defaults, `scripts/count_render_processes.py`,
  `apps/web/lib/vpsRenderScheduler.ts`, and this note.

## Rollout audit (one-time, rollout step 3)

Check `/opt/parkourforge/.env.local` on the VPS for a
`CODEX_VARIANT_SHARED_BUSY_PATTERNS` override. A non-empty value bypasses the
in-code defaults entirely; if present it must contain at least the
TMPDIR-agnostic `cli-render-batch-` anchor (a bare `/tmp/cli-render-batch-`
value has zero exclusive coverage on tmpfs-scratch hosts — see topology
above) and should gain `scripts/render-one-exclusive.ts` alongside the
in-code addition.
