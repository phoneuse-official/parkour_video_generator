-- =============================================================================
-- Forge feature-write RPCs (Supabase Postgres, service-role only).
--
-- WHY THIS EXISTS (external review, P1): the exporter previously upserted
-- forge_artifact_features through PostgREST table POST with
-- `Prefer: resolution=merge-duplicates`, which REPLACES the `features` jsonb
-- column wholesale. Any key another writer had merged into `features`
-- (matcher autoAttribution stamp, phash-sweep push) between two exports was
-- silently destroyed. These RPCs move the merge into the database so it is
-- atomic: scalar columns are replaced by the newest export, `features` is
-- `old || new` — concurrent writers can only add/overwrite keys, never
-- wholesale-erase each other.
--
-- Callers (all switch to these RPCs; each probes at startup and exits 0 with
-- "RPC not installed — run docs/selfimprove/forge-rpc.sql" until this file is
-- applied):
--   - apps/web/scripts/sync-forge-features.ts   -> forge_upsert_artifact_features
--   - apps/web/scripts/sweep-artifact-phash.ts  -> forge_merge_features
--   - apps/web/scripts/match-post-attribution.ts-> forge_merge_features
--
-- Probe contract (must stay side-effect free):
--   forge_upsert_artifact_features({"rows": []})            -> returns 0
--   forge_merge_features({"p_filename": "", "p_patch": {}}) -> returns 0
--
-- Semantics notes:
--   - `features` keys are add/overwrite-only. A key deleted from the local
--     metadata will PERSIST in Supabase until removed manually
--     (`update ... set features = features - 'key'`). This is the accepted
--     trade for never losing a concurrent writer's key.
--   - Column types are inherited from the live table via
--     jsonb_populate_recordset(null::public.forge_artifact_features, ...),
--     so this file does not hard-code guesses for character_ids/duration_sec.
--   - created_at / any trigger-maintained columns are never listed, so table
--     defaults and triggers keep working.
--
-- Apply with the service role / SQL editor:  \i docs/selfimprove/forge-rpc.sql
-- =============================================================================

-- One batch upsert. `rows` is a jsonb ARRAY of ForgeFeatureRow objects
-- (apps/web/lib/forgeFeatureSync.ts buildFeatureRow shape). Returns the
-- number of rows inserted or updated. Rows without a usable
-- artifact_filename are dropped (they could never be keyed). A non-array
-- `rows` raises -> PostgREST 400 -> classified as a permanent payload error
-- by the exporter, which is correct: it can never succeed on retry.
create or replace function public.forge_upsert_artifact_features(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  upserted integer := 0;
begin
  insert into public.forge_artifact_features as t (
    artifact_filename,
    variant_id,
    company_id,
    pipeline,
    script_angle,
    hook_family,
    background_series,
    character_ids,
    duration_sec,
    remix_source_key,
    batch_day_key,
    features
  )
  select
    r.artifact_filename,
    r.variant_id,
    r.company_id,
    r.pipeline,
    r.script_angle,
    r.hook_family,
    r.background_series,
    r.character_ids,
    r.duration_sec,
    r.remix_source_key,
    r.batch_day_key,
    coalesce(r.features, '{}'::jsonb)
  from jsonb_populate_recordset(null::public.forge_artifact_features, rows) as r
  where r.artifact_filename is not null
    and length(trim(r.artifact_filename)) > 0
  on conflict (artifact_filename) do update set
    variant_id        = excluded.variant_id,
    company_id        = excluded.company_id,
    pipeline          = excluded.pipeline,
    script_angle      = excluded.script_angle,
    hook_family       = excluded.hook_family,
    background_series = excluded.background_series,
    character_ids     = excluded.character_ids,
    duration_sec      = excluded.duration_sec,
    remix_source_key  = excluded.remix_source_key,
    batch_day_key     = excluded.batch_day_key,
    -- THE POINT OF THIS FILE: DB-side atomic jsonb merge, never a wholesale
    -- replace. Keys written by concurrent single-key patchers survive the
    -- exporter, and vice versa.
    features = coalesce(t.features, '{}'::jsonb) || coalesce(excluded.features, '{}'::jsonb);
  get diagnostics upserted = row_count;
  return upserted;
end;
$fn$;

comment on function public.forge_upsert_artifact_features(jsonb) is
  'Batch upsert for forge_artifact_features with DB-side atomic jsonb merge of the features column (old || new). Service-role only; called by sync-forge-features.ts.';

-- Single-artifact features patch for the single-key patchers (phash sweep:
-- {phash, phashCoverHex, artifact_created_at}; matcher: {autoAttribution}).
-- Upserts so a patch landing before the exporter has created the row is not
-- lost: a features-only stub row is created and the next export fills the
-- scalar columns around it (merging, not replacing, features).
-- Returns 1 when a row was written, 0 for the no-op/probe inputs.
create or replace function public.forge_merge_features(p_filename text, p_patch jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  written integer := 0;
begin
  -- Probe/no-op guards: empty filename, non-object patch, or empty patch all
  -- return 0 WITHOUT touching the table (the startup probe relies on this).
  if p_filename is null or length(trim(p_filename)) = 0 then
    return 0;
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    return 0;
  end if;
  insert into public.forge_artifact_features as t (artifact_filename, features)
  values (trim(p_filename), p_patch)
  on conflict (artifact_filename) do update set
    features = coalesce(t.features, '{}'::jsonb) || p_patch;
  get diagnostics written = row_count;
  return written;
end;
$fn$;

comment on function public.forge_merge_features(text, jsonb) is
  'Atomic single-artifact jsonb merge into forge_artifact_features.features (old || patch). Service-role only; called by sweep-artifact-phash.ts and match-post-attribution.ts.';

-- Service-role only: these run as definer and write production feature rows.
revoke all on function public.forge_upsert_artifact_features(jsonb) from public, anon, authenticated;
revoke all on function public.forge_merge_features(text, jsonb) from public, anon, authenticated;
grant execute on function public.forge_upsert_artifact_features(jsonb) to service_role;
grant execute on function public.forge_merge_features(text, jsonb) to service_role;
