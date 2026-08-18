-- =============================================================================
-- Forge self-improve scoring job (pg_cron, Supabase Postgres).
--
-- NOT ENABLED YET. The cron.schedule() call at the bottom stays commented out
-- until the posting side stamps every published post's content_tags with
-- 'variant:<artifact filename sans extension>' — without that tag the
-- posts <-> forge_artifact_features join below matches nothing and the job
-- would only churn neutral weights.
--
-- Inputs
--   enterprise_social_posts p
--     - p.content_tags: assumed jsonb array of text tags; one tag is
--       'variant:<filename-sans-ext>'. If content_tags is text[], swap
--       jsonb_array_elements_text(p.content_tags) for unnest(p.content_tags).
--     - p.posted_at (published timestamp) and p.id are assumed.
--   enterprise_social_post_metric_snapshots s
--     - s.post_id, s.captured_at, s.views, s.likes, s.comments, s.shares.
--     - "latest" = max captured_at per post; the 24h/72h reads take the first
--       snapshot at/after posted_at + 24h/72h (early-velocity signals).
--   forge_artifact_features f (written by sync-forge-features.ts).
--
-- Outputs
--   forge_feature_scores: one row per (company_id, dimension, value) per run.
--   forge_generation_weights: refreshed multiplier per (company, dim, value):
--     weight = clamp(0.5 + 1.5 * score, 0.5, 2.0) when the value has >= 3
--     posts AND its (company, dimension) partition has >= 2 distinct values
--     to rank against; else neutral 1.0. score is 0..1 (centered mid-rank of
--     median views blended 70/30 with mid-rank of like_rate). Mid-ranks —
--     (rank - 0.5) / n, not percent_rank — keep small partitions off the
--     0/1 extremes: a two-value dimension scores 0.25/0.75 (weights
--     0.875/1.625), not the hard floor/ceiling.
-- =============================================================================

create or replace function public.forge_run_feature_scoring()
returns void
language sql
security definer
set search_path = public
as $fn$
with tagged_posts as (
  -- One row per attributed post. Preferred identity is the immutable
  -- enterprise_social_posts.original_video_filename column (2026-07-29
  -- attribution contract, views-enterprise PR #3); the content_tags
  -- 'variant:' tag is kept as a fallback for rows written before the
  -- column existed. Both normalize to the filename without extension.
  select
    p.id as post_id,
    p.posted_at,
    coalesce(
      nullif(regexp_replace(p.original_video_filename, '\.mp4$', '', 'i'), ''),
      substring(tag.value from 'variant:(.*)')
    ) as variant_key
  from enterprise_social_posts p
  left join lateral (
    select value from jsonb_array_elements_text(p.content_tags) as t(value)
    where t.value like 'variant:%' limit 1
  ) as tag on true
  where p.original_video_filename is not null or tag.value is not null
),
latest_snapshots as (
  select distinct on (s.post_id)
    s.post_id, s.views, s.likes, s.comments, s.shares, s.captured_at
  from enterprise_social_post_metric_snapshots s
  order by s.post_id, s.captured_at desc
),
snap_24h as (
  select distinct on (s.post_id)
    s.post_id, s.views as views_24h
  from enterprise_social_post_metric_snapshots s
  join tagged_posts tp on tp.post_id = s.post_id
  where s.captured_at >= tp.posted_at + interval '24 hours'
  order by s.post_id, s.captured_at asc
),
snap_72h as (
  select distinct on (s.post_id)
    s.post_id, s.views as views_72h
  from enterprise_social_post_metric_snapshots s
  join tagged_posts tp on tp.post_id = s.post_id
  where s.captured_at >= tp.posted_at + interval '72 hours'
  order by s.post_id, s.captured_at asc
),
post_features as (
  -- Unpivot the scoreable dimensions. pipeline is always present; the others
  -- drop out per-row when null so absent metadata never scores.
  select
    tp.post_id,
    f.company_id,
    d.dimension,
    d.value,
    ls.views, ls.likes, ls.comments, ls.shares,
    s24.views_24h, s72.views_72h
  from tagged_posts tp
  join forge_artifact_features f
    on regexp_replace(f.artifact_filename, '\.[^.]+$', '') = tp.variant_key
  join latest_snapshots ls on ls.post_id = tp.post_id
  left join snap_24h s24 on s24.post_id = tp.post_id
  left join snap_72h s72 on s72.post_id = tp.post_id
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
    and f.company_id is not null
),
value_stats as (
  select
    company_id,
    dimension,
    value,
    count(*)::int as posts,
    percentile_cont(0.5) within group (order by coalesce(views, 0)) as median_views,
    percentile_cont(0.9) within group (order by coalesce(views, 0)) as p90_views,
    percentile_cont(0.5) within group (order by coalesce(views_24h, 0)) as median_views_24h,
    percentile_cont(0.5) within group (order by coalesce(views_72h, 0)) as median_views_72h,
    avg(likes::numeric / nullif(views, 0)) as like_rate,
    avg(comments::numeric / nullif(views, 0)) as comment_rate,
    avg(shares::numeric / nullif(views, 0)) as share_rate
  from post_features
  group by company_id, dimension, value
),
ranked as (
  -- Robust score: rank-normalize within (company, dimension) so one viral
  -- outlier cannot saturate the scale, then blend median-views rank with
  -- like-rate rank 70/30.
  --
  -- Ranks are CENTERED mid-ranks ((rank - 0.5) / n), NOT percent_rank():
  -- percent_rank over a single-row partition returns 0, and `posts` counts
  -- posts (not distinct values), so a single-valued dimension — pipeline is
  -- single-valued per company today — would clear the >= 3 posts threshold
  -- immediately and be written at the hard minimum weight 0.5 forever.
  -- Mid-rank puts a lone value at 0.5, a two-value dimension at 0.25/0.75
  -- (instead of the extremes 0/1), and converges to percent_rank as n grows.
  -- Ties share the min rank (both tied values score low); acceptable noise
  -- at this sample size.
  select
    *,
    count(*) over (partition by company_id, dimension) as value_count,
    (0.7 * ((rank() over (partition by company_id, dimension order by median_views) - 0.5)
            / count(*) over (partition by company_id, dimension))
     + 0.3 * ((rank() over (partition by company_id, dimension order by coalesce(like_rate, 0)) - 0.5)
              / count(*) over (partition by company_id, dimension))
    )::numeric as score
  from value_stats
),
inserted as (
  -- Data-modifying CTE: executes exactly once even though nothing below
  -- references it (the weights insert reads `ranked` directly because it
  -- also needs value_count, which forge_feature_scores does not store).
  insert into forge_feature_scores (
    company_id, dimension, value, posts,
    median_views, p90_views, median_views_24h, median_views_72h,
    like_rate, comment_rate, share_rate, score, computed_at
  )
  select
    company_id, dimension, value, posts,
    median_views, p90_views, median_views_24h, median_views_72h,
    like_rate, comment_rate, share_rate, score, now()
  from ranked
)
insert into forge_generation_weights (company_id, dimension, value, weight, updated_at)
select
  company_id,
  dimension,
  value,
  case
    -- Neutral until the data can actually rank: >= 3 posts AND >= 2 distinct
    -- values in the (company, dimension) partition. A single value has
    -- nothing to be ranked against, however many posts it has.
    when posts < 3 or value_count < 2 then 1.0
    else least(2.0, greatest(0.5, 0.5 + 1.5 * score))
  end as weight,
  now()
from ranked
on conflict (company_id, dimension, value)
do update set weight = excluded.weight, updated_at = excluded.updated_at;
$fn$;

-- -----------------------------------------------------------------------------
-- Enablement (run manually, ONLY after the posting side stamps
-- 'variant:<filename-sans-ext>' content_tags on published posts — see header):
--
-- select cron.schedule(
--   'forge-feature-scoring',
--   '45 */6 * * *',  -- every 6h, offset from the metric snapshot pulls
--   $$select public.forge_run_feature_scoring()$$
-- );
--
-- Rollback: select cron.unschedule('forge-feature-scoring');
-- -----------------------------------------------------------------------------
