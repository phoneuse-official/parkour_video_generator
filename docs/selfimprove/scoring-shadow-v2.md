# Forge scoring v2: fixed-age shadow contract

`docs/selfimprove/scoring.sql` is an observation job, not a production weight
publisher. Its function records an immutable run id, sample sizes, cohort
coverage, train/holdout scores, eligibility reason, and a bounded proposed
weight in `forge_feature_score_audits`. It does not insert or update
`forge_generation_weights`.

## What the score means

Only the metric snapshot nearest 72 hours after publication is admitted, and
only when it falls between 60 and 84 hours. A nearest 24-hour snapshot inside
18–30 hours is retained for diagnosis but does not drive the score. Missing
72-hour data is omitted rather than converted to zero.

Posts are split first, then normalized against other posts from the same
train/holdout split, company, feature dimension, platform, and UTC publication
week. A split-cohort must contain at least four posts and two feature values;
holdout outcomes therefore never influence the training normalization. This
prevents a two-month-old post from
beating a two-day-old post merely because it has accumulated more lifetime
views, and reduces platform and calendar-period confounding.

The post id deterministically assigns the whole post—including every feature
dimension—to an 80% training or 20% holdout split. A value cannot become an
eligible shadow proposal unless it has:

- at least 16 training and 4 holdout posts;
- at least 3 training and 2 holdout publication weeks;
- at least one other comparably sampled value in its company/dimension;
- a non-trivial effect in both splits, with the same direction;
- train/holdout score drift of at most 0.15.

Only `subtitle_template` and `subtitle_position` are allowlisted for proposals.
All other dimensions remain visible for diagnosis but are ineligible. An
ineligible proposal is exactly `1.0`; an eligible one is capped to
`0.90..1.10`.

## What this does not prove

The result is observational. Cohort normalization and a holdout can show that
an association repeats; they cannot prove the feature caused the outcome.
Creator/account mix, topic, source quality, posting time within a week, and
selection effects can remain. The feedback loop can also reinforce its own
earlier choices if generation weights influence which values get posted.

For that reason, promotion requires a separate reviewed change and a
prospective randomized experiment with an untouched control arm. Do not add a
write to `forge_generation_weights` to `scoring.sql`, and do not enable
`REMIX_FORGE_GENERATION_WEIGHTS` from this shadow evidence alone.

## Audit and rollout

1. Apply the SQL only in a drained deployment window after the current Remix
   variants finish; it is not part of the running release.
2. Keep the optional pg_cron statement commented until attribution coverage
   and the 24h/72h snapshot cadence are measured.
3. Run `select public.forge_run_feature_scoring();` manually in shadow mode.
4. Review the newest `algorithm_run_id` in
   `forge_feature_score_audits`, including every ineligibility reason and the
   posts/weeks per split.
5. Compare several consecutive runs. Repeated eligibility is a prerequisite
   for an experiment, not permission to publish the proposed weights.
6. Any future publisher must live in a different reviewed migration, use a
   randomized assignment id, retain an untouched holdout, and have an explicit
   kill switch and rollback to neutral `1.0`.

The audit table is append-only. The optional example schedule is daily because
the primary outcome matures once at 72 hours; before enabling it, define a
reviewed archive/retention policy rather than silently deleting evidence from
inside the scoring function.

The static safety contract is pinned by
`apps/web/tests/forge-scoring-contract.test.ts`.
