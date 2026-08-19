import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "../../..");

async function scoringSql(): Promise<string> {
  return readFile(path.join(repositoryRoot, "docs/selfimprove/scoring.sql"), "utf8");
}

describe("Forge scoring safety contract", () => {
  it("is structurally shadow-only and cannot publish generation weights", async () => {
    const sql = await scoringSql();

    assert.doesNotMatch(
      sql,
      /\b(?:insert\s+into|update)\s+(?:public\.)?forge_generation_weights\b/i,
    );
    assert.match(sql, /forge_feature_score_audits/);
    assert.match(sql, /enable row level security/i);
    assert.match(sql, /from public, anon, authenticated/i);
    assert.match(sql, /'fixed-age-cohort-holdout-v2'/);
    assert.match(sql, /Shadow-only: never writes forge_generation_weights/i);
  });

  it("uses bounded fixed-age snapshots rather than latest or lifetime metrics", async () => {
    const sql = await scoringSql();

    assert.doesNotMatch(sql, /latest_snapshots/i);
    assert.match(sql, /interval '60 hours'/);
    assert.match(sql, /interval '84 hours'/);
    assert.match(sql, /interval '18 hours'/);
    assert.match(sql, /interval '30 hours'/);
    assert.match(
      sql,
      /abs\(extract\(epoch from \(s\.captured_at - \(tp\.posted_at \+ interval '72 hours'\)\)\)\)/,
    );
    assert.match(sql, /A 72h observation is mandatory/);
    assert.doesNotMatch(sql, /coalesce\(\s*(?:\w+\.)?views_72h\s*,\s*0\s*\)/i);
  });

  it("requires cohort comparability, a stable holdout, and conservative samples", async () => {
    const sql = await scoringSql();

    assert.match(sql, /get_byte\(decode\(md5\(p\.id::text\), 'hex'\), 0\) % 5 = 0/);
    assert.match(sql, /platform, cohort_week/);
    assert.match(sql, /cohort_week, sample_split/);
    assert.match(sql, /cohort_posts >= 4/);
    assert.match(sql, /cohort_values >= 2/);
    assert.match(sql, /train_posts >= 16/);
    assert.match(sql, /holdout_posts >= 4/);
    assert.match(sql, /train_cohorts >= 3/);
    assert.match(sql, /holdout_cohorts >= 2/);
    assert.match(sql, /holdout_direction_mismatch/);
    assert.match(sql, /holdout_score_drift/);
    assert.match(sql, /abs\(train_score - holdout_score\) > 0\.15/);
  });

  it("allows only low-risk subtitle proposals and caps them at ten percent", async () => {
    const sql = await scoringSql();

    assert.match(sql, /dimension not in \('subtitle_template', 'subtitle_position'\)/);
    assert.match(sql, /dimension_not_allowlisted/);
    assert.match(sql, /least\(1\.10, greatest\(0\.90,/);
    assert.match(sql, /else 1\.0/);
    assert.match(sql, /eligible_shadow_proposal/);
  });
});
