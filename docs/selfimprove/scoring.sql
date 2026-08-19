-- =============================================================================
-- Forge self-improve scoring, v2 (Supabase Postgres / pg_cron).
--
-- SHADOW ONLY. This file deliberately never writes forge_generation_weights.
-- Running public.forge_run_feature_scoring() records observations and neutral /
-- bounded *proposals* for review, but cannot change generation behavior. A
-- later promotion must be a separate, reviewed migration after a randomized
-- experiment; do not add an INSERT/UPDATE of forge_generation_weights here.
--
-- Why v2 exists
--   The former query ranked lifetime/latest views with three posts per value.
--   That mostly learned post age, publication timing and account/platform
--   mix. v2 instead:
--     * uses the snapshot nearest 72h, only inside a strict 60h..84h window;
--     * keeps the nearest 24h snapshot only as an audit metric (18h..30h);
--     * normalizes each post inside company + dimension + platform + UTC week;
--     * reserves a deterministic 20% post-level holdout before aggregation;
--     * requires >=16 train / >=4 holdout posts, >=3 / >=2 distinct UTC weeks,
--       two comparable values, direction agreement and bounded score drift;
--     * limits even an eligible shadow proposal to 0.90..1.10;
--     * marks dimensions outside the low-risk subtitle allowlist ineligible.
--
-- This is still observational evidence, not a causal estimate. Fixed-age and
-- cohort normalization remove important confounders; they do not replace
-- randomized assignment. The holdout checks repeatability, not causality.
--
-- Required existing inputs
--   enterprise_social_posts p
--     id, platform, posted_at, original_video_filename, content_tags
--   enterprise_social_post_metric_snapshots s
--     post_id, captured_at, views, likes, comments, shares
--   forge_artifact_features f
--     artifact_filename, company_id, feature columns/jsonb
--   forge_feature_scores
--     legacy score history table used by existing dashboards
--
-- Attribution identity remains original_video_filename first, with the
-- historical `variant:<filename-without-extension>` tag as a fallback.
-- =============================================================================

create table if not exists public.forge_feature_score_audits (
  algorithm_run_id text not null,
  algorithm_version text not null,
  company_id text not null,
  dimension text not null,
  value text not null,
  train_posts integer not null,
  holdout_posts integer not null,
  train_cohorts integer not null,
  holdout_cohorts integer not null,
  median_views_24h numeric,
  median_views_72h numeric,
  train_score numeric,
  holdout_score numeric,
  proposed_weight numeric not null,
  eligible boolean not null,
  eligibility_reason text not null,
  computed_at timestamptz not null,
  primary key (algorithm_run_id, company_id, dimension, value)
);

create index if not exists forge_feature_score_audits_latest_idx
  on public.forge_feature_score_audits
  (company_id, dimension, value, computed_at desc);

alter table public.forge_feature_score_audits enable row level security;
revoke all on table public.forge_feature_score_audits
  from public, anon, authenticated;
grant select, insert on table public.forge_feature_score_audits
  to service_role;

comment on table public.forge_feature_score_audits is
  'Shadow-only fixed-age cohort and deterministic-holdout scoring audit. proposed_weight is never published by forge_run_feature_scoring().';

create or replace function public.forge_run_feature_scoring()
returns void
language sql
security definer
set search_path = public
as $fn$
with run_meta as materialized (
  select
    md5(clock_timestamp()::text || random()::text) as run_id,
    'fixed-age-cohort-holdout-v2'::text as algorithm_version,
    clock_timestamp() as computed_at
),
tagged_posts as (
  select
    p.id as post_id,
    p.platform,
    p.posted_at,
    date_trunc('week', p.posted_at at time zone 'UTC')::date as cohort_week,
    coalesce(
      nullif(regexp_replace(p.original_video_filename, '\.mp4$', '', 'i'), ''),
      substring(tag.value from 'variant:(.*)')
    ) as variant_key,
    case
      -- Stable post-level split: all dimensions/features for one post stay on
      -- the same side, and reruns never reshuffle historical observations.
      when get_byte(decode(md5(p.id::text), 'hex'), 0) % 5 = 0
        then 'holdout'
      else 'train'
    end as sample_split
  from enterprise_social_posts p
  left join lateral (
    select value
    from jsonb_array_elements_text(p.content_tags) as t(value)
    where t.value like 'variant:%'
    limit 1
  ) as tag on true
  where p.posted_at is not null
    and (p.original_video_filename is not null or tag.value is not null)
),
fixed_age_posts as (
  select
    tp.*,
    s24.views as views_24h,
    s72.views as views_72h,
    s72.likes as likes_72h,
    s72.comments as comments_72h,
    s72.shares as shares_72h
  from tagged_posts tp
  -- A 72h observation is mandatory. Never substitute latest/lifetime data,
  -- and never treat a missing snapshot as zero.
  join lateral (
    select s.views, s.likes, s.comments, s.shares, s.captured_at
    from enterprise_social_post_metric_snapshots s
    where s.post_id = tp.post_id
      and s.captured_at >= tp.posted_at + interval '60 hours'
      and s.captured_at <= tp.posted_at + interval '84 hours'
      and s.views is not null
      and s.views >= 0
    order by
      abs(extract(epoch from (s.captured_at - (tp.posted_at + interval '72 hours')))),
      s.captured_at
    limit 1
  ) s72 on true
  -- 24h is diagnostic only and may be absent.
  left join lateral (
    select s.views, s.captured_at
    from enterprise_social_post_metric_snapshots s
    where s.post_id = tp.post_id
      and s.captured_at >= tp.posted_at + interval '18 hours'
      and s.captured_at <= tp.posted_at + interval '30 hours'
      and s.views is not null
      and s.views >= 0
    order by
      abs(extract(epoch from (s.captured_at - (tp.posted_at + interval '24 hours')))),
      s.captured_at
    limit 1
  ) s24 on true
),
post_features as (
  select
    fp.post_id,
    f.company_id,
    coalesce(nullif(fp.platform::text, ''), 'unknown') as platform,
    fp.cohort_week,
    fp.sample_split,
    d.dimension,
    d.value,
    fp.views_24h,
    fp.views_72h,
    coalesce(fp.likes_72h, 0) as likes_72h,
    coalesce(fp.comments_72h, 0) as comments_72h,
    coalesce(fp.shares_72h, 0) as shares_72h
  from fixed_age_posts fp
  join forge_artifact_features f
    on regexp_replace(f.artifact_filename, '\.[^.]+$', '') = fp.variant_key
  cross join lateral (
    values
      ('script_angle', f.script_angle),
      ('hook_family', f.hook_family),
      ('background_series', f.background_series),
      ('subtitle_template', f.features->>'subtitle_template'),
      ('subtitle_position', f.features->>'subtitle_position'),
      ('pipeline', f.pipeline)
  ) as d(dimension, value)
  where d.value is not null
    and d.value <> ''
    and f.company_id is not null
),
cohort_sizes as (
  select
    company_id,
    dimension,
    platform,
    cohort_week,
    sample_split,
    count(*)::integer as cohort_posts,
    count(distinct value)::integer as cohort_values
  from post_features
  group by company_id, dimension, platform, cohort_week, sample_split
),
comparable_posts as (
  -- Weeks without at least four posts and two feature values cannot separate
  -- a value effect from that week's/platform's baseline, so exclude them.
  select pf.*
  from post_features pf
  join cohort_sizes cs
    using (company_id, dimension, platform, cohort_week, sample_split)
  where cs.cohort_posts >= 4
    and cs.cohort_values >= 2
),
rank_inputs as (
  select
    cp.*,
    -- Engagement is evaluated at the exact same 72h snapshot as views.
    (
      coalesce(cp.likes_72h, 0)
      + 2 * coalesce(cp.comments_72h, 0)
      + 3 * coalesce(cp.shares_72h, 0)
    )::numeric / greatest(cp.views_72h, 1) as engagement_72h,
    rank() over cohort_views as views_rank,
    count(*) over cohort_views_tie as views_ties,
    count(*) over cohort_all as cohort_n
  from comparable_posts cp
  window
    cohort_views as (
      partition by company_id, dimension, platform, cohort_week, sample_split
      order by views_72h
    ),
    cohort_all as (
      partition by company_id, dimension, platform, cohort_week, sample_split
    ),
    cohort_views_tie as (
      partition by company_id, dimension, platform, cohort_week, sample_split,
        views_72h
    )
),
cohort_normalized as (
  select
    ri.*,
    rank() over cohort_engagement as engagement_rank,
    count(*) over cohort_engagement_tie as engagement_ties
  from rank_inputs ri
  window
    cohort_engagement as (
      partition by company_id, dimension, platform, cohort_week, sample_split
      order by engagement_72h
    ),
    cohort_engagement_tie as (
      partition by company_id, dimension, platform, cohort_week, sample_split,
        engagement_72h
    )
),
post_scores as (
  select
    *,
    -- Centered mid-ranks put ties at their shared midpoint and keep a cohort
    -- strictly inside [0,1]. Views dominates; engagement is a small check.
    (
      0.8 * ((views_rank + views_ties / 2.0 - 1.0) / cohort_n)
      + 0.2 * ((engagement_rank + engagement_ties / 2.0 - 1.0) / cohort_n)
    )::numeric as post_score
  from cohort_normalized
),
split_stats as (
  select
    company_id,
    dimension,
    value,
    sample_split,
    count(*)::integer as posts,
    count(distinct cohort_week)::integer as cohorts,
    percentile_cont(0.5) within group (order by views_24h) as median_views_24h,
    percentile_cont(0.5) within group (order by views_72h) as median_views_72h,
    percentile_cont(0.9) within group (order by views_72h) as p90_views_72h,
    avg(likes_72h::numeric / nullif(views_72h, 0)) as like_rate_72h,
    avg(comments_72h::numeric / nullif(views_72h, 0)) as comment_rate_72h,
    avg(shares_72h::numeric / nullif(views_72h, 0)) as share_rate_72h,
    percentile_cont(0.5) within group (order by post_score) as score
  from post_scores
  group by company_id, dimension, value, sample_split
),
value_stats as (
  select
    company_id,
    dimension,
    value,
    coalesce(max(posts) filter (where sample_split = 'train'), 0)::integer
      as train_posts,
    coalesce(max(posts) filter (where sample_split = 'holdout'), 0)::integer
      as holdout_posts,
    coalesce(max(cohorts) filter (where sample_split = 'train'), 0)::integer
      as train_cohorts,
    coalesce(max(cohorts) filter (where sample_split = 'holdout'), 0)::integer
      as holdout_cohorts,
    max(median_views_24h) filter (where sample_split = 'train')
      as median_views_24h,
    max(median_views_72h) filter (where sample_split = 'train')
      as median_views_72h,
    max(p90_views_72h) filter (where sample_split = 'train')
      as p90_views_72h,
    max(like_rate_72h) filter (where sample_split = 'train')
      as like_rate_72h,
    max(comment_rate_72h) filter (where sample_split = 'train')
      as comment_rate_72h,
    max(share_rate_72h) filter (where sample_split = 'train')
      as share_rate_72h,
    max(score) filter (where sample_split = 'train') as train_score,
    max(score) filter (where sample_split = 'holdout') as holdout_score
  from split_stats
  group by company_id, dimension, value
),
sample_gated as (
  select
    *,
    count(*) filter (
      where train_posts >= 16
        and holdout_posts >= 4
        and train_cohorts >= 3
        and holdout_cohorts >= 2
    ) over (partition by company_id, dimension) as comparable_values
  from value_stats
),
evaluated as (
  select
    *,
    case
      when dimension not in ('subtitle_template', 'subtitle_position')
        then 'dimension_not_allowlisted'
      when train_posts < 16 then 'insufficient_train_posts'
      when holdout_posts < 4 then 'insufficient_holdout_posts'
      when train_cohorts < 3 then 'insufficient_train_cohorts'
      when holdout_cohorts < 2 then 'insufficient_holdout_cohorts'
      when comparable_values < 2 then 'insufficient_comparable_values'
      when train_score is null or holdout_score is null
        then 'missing_split_score'
      when abs(train_score - 0.5) < 0.05
        or abs(holdout_score - 0.5) < 0.05
        then 'effect_too_small'
      when sign(train_score - 0.5) <> sign(holdout_score - 0.5)
        then 'holdout_direction_mismatch'
      when abs(train_score - holdout_score) > 0.15
        then 'holdout_score_drift'
      else 'eligible_shadow_proposal'
    end as eligibility_reason
  from sample_gated
),
proposals as (
  select
    *,
    eligibility_reason = 'eligible_shadow_proposal' as eligible,
    case
      when eligibility_reason = 'eligible_shadow_proposal' then
        least(1.10, greatest(0.90, 1.0 + 0.2 * (train_score - 0.5)))
      else 1.0
    end::numeric as proposed_weight
  from evaluated
),
audit_write as (
  insert into public.forge_feature_score_audits (
    algorithm_run_id,
    algorithm_version,
    company_id,
    dimension,
    value,
    train_posts,
    holdout_posts,
    train_cohorts,
    holdout_cohorts,
    median_views_24h,
    median_views_72h,
    train_score,
    holdout_score,
    proposed_weight,
    eligible,
    eligibility_reason,
    computed_at
  )
  select
    rm.run_id,
    rm.algorithm_version,
    p.company_id::text,
    p.dimension,
    p.value,
    p.train_posts,
    p.holdout_posts,
    p.train_cohorts,
    p.holdout_cohorts,
    p.median_views_24h,
    p.median_views_72h,
    p.train_score,
    p.holdout_score,
    p.proposed_weight,
    p.eligible,
    p.eligibility_reason,
    rm.computed_at
  from proposals p
  cross join run_meta rm
)
-- Compatibility history for existing dashboards. `median_views` and p90 now
-- intentionally mean fixed-age 72h views; no latest/lifetime metric is read
-- anywhere in this function.
insert into public.forge_feature_scores (
  company_id,
  dimension,
  value,
  posts,
  median_views,
  p90_views,
  median_views_24h,
  median_views_72h,
  like_rate,
  comment_rate,
  share_rate,
  score,
  computed_at
)
select
  company_id,
  dimension,
  value,
  train_posts + holdout_posts,
  median_views_72h,
  p90_views_72h,
  median_views_24h,
  median_views_72h,
  like_rate_72h,
  comment_rate_72h,
  share_rate_72h,
  train_score,
  rm.computed_at
from proposals
cross join run_meta rm;
$fn$;

revoke all on function public.forge_run_feature_scoring()
  from public, anon, authenticated;
grant execute on function public.forge_run_feature_scoring()
  to service_role;

comment on function public.forge_run_feature_scoring() is
  'Records fixed-age cohort + deterministic-holdout Forge score audits. Shadow-only: never writes forge_generation_weights.';

-- -----------------------------------------------------------------------------
-- Optional shadow schedule (still does not publish weights).
--
-- Leave commented until attribution coverage and metric snapshot cadence have
-- been verified. Scheduling this function only creates audit/score history.
--
-- select cron.schedule(
--   'forge-feature-scoring-shadow-v2',
--   '45 3 * * *',  -- daily; the primary outcome matures only once at 72h
--   $$select public.forge_run_feature_scoring()$$
-- );
--
-- Rollback: select cron.unschedule('forge-feature-scoring-shadow-v2');
-- -----------------------------------------------------------------------------
