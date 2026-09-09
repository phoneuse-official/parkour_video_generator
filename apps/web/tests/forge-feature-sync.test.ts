import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  FORGE_MERGE_RPC,
  FORGE_RPC_NOT_INSTALLED_WARNING,
  FORGE_UPSERT_RPC,
  FORGE_FEATURE_SCHEMA_VERSION,
  artifactFilename,
  buildFeatureRow,
  buildJobIndex,
  chunkRows,
  classifyHttpStatus,
  dedupeArtifactsByFilename,
  fetchAllSupabaseRows,
  mapArtifactRow,
  mapJobRow,
  matchJobForArtifact,
  mergeFeaturePatch,
  normalizeBatchDayKey,
  parseCharacterIds,
  parseExclusiveScriptAngle,
  probeForgeRpc,
  readForgeSyncState,
  resolveSupabaseTarget,
  shouldAdvanceSyncCursor,
  upsertFeatureRows,
  type ForgeArtifactSourceRow,
  type ForgeFeatureRow,
  type ForgeJobSourceRow,
} from "../lib/forgeFeatureSync";

describe("forge sync state schema migration", () => {
  it("keeps the rollback-readable v1 envelope and requests one backfill for legacy state", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-state-"));
    const statePath = path.join(root, "state.json");
    try {
      await writeFile(
        statePath,
        JSON.stringify({ version: 1, lastUpdatedAt: "2026-08-01T00:00:00Z" }),
      );
      const state = await readForgeSyncState(statePath);
      assert.equal(state.version, 1);
      assert.equal(state.lastUpdatedAt, "2026-08-01T00:00:00Z");
      assert.equal(state.featureSchemaVersion, 0);
      assert.ok(FORGE_FEATURE_SCHEMA_VERSION > state.featureSchemaVersion);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function exclusiveArtifact(overrides: Partial<ForgeArtifactSourceRow> = {}): ForgeArtifactSourceRow {
  return {
    id: "exclusive:dapital:xlsx-1035-g15-pricing-tricks",
    variantId: "xlsx-1035-g15-pricing-tricks",
    companyId: "dapital",
    pipeline: "exclusive",
    batchId: "dapital-2026-07-28",
    title: "G15 Pricing tricks",
    // Production exclusive basenames embed the company prefix in the FILENAME
    // (generatedPathsCore.ts + variant.ts), not only in the directory — the
    // posting side must tag `variant:dapital-xlsx-...`, matching this PK.
    filePath: "/data/parkourforge/generated/history/renders/dapital/dapital-xlsx-1035-g15-pricing-tricks.mp4",
    durationSec: 42.5,
    qaStatus: "pass",
    gateScore: 91,
    metadata: { scriptNumber: 1035, angle: "G15 Pricing tricks", contractDigest: "abc123" },
    sourceId: null,
    supersededBy: null,
    createdAt: "2026-07-28T09:00:00.000Z",
    updatedAt: "2026-07-28T10:00:00.000Z",
    ...overrides,
  };
}

function exclusiveJob(overrides: Partial<ForgeJobSourceRow> = {}): ForgeJobSourceRow {
  return {
    id: "job-exc-1",
    pipeline: "exclusive",
    companyId: "dapital",
    scriptJson: {
      number: 1035,
      angle: "G15 Pricing tricks",
      script: "Peter: pricing.",
      variantId: "xlsx-1035-g15-pricing-tricks",
    },
    contractJson: null,
    selectedCharacterIds: ["peter", "stewie"],
    remixSourceKey: null,
    batchDayKey: "2026-07-28",
    ...overrides,
  };
}

describe("forge feature filename/angle parsing", () => {
  it("takes the basename as the artifact filename", () => {
    assert.equal(artifactFilename("/a/b/c/dapital-xlsx-042.mp4"), "dapital-xlsx-042.mp4");
  });

  it("parses the gNN token from contract variantIds (4-digit numbers included)", () => {
    assert.equal(parseExclusiveScriptAngle("xlsx-1035-g15-pricing-tricks"), "g15");
    assert.equal(parseExclusiveScriptAngle("xlsx-042-g2"), "g2");
  });

  it("falls back to the whole angle slug for pre-contract variantIds", () => {
    assert.equal(parseExclusiveScriptAngle("xlsx-042-late-market-signal"), "late-market-signal");
  });

  it("strips repair suffixes so repairs score with their parent angle", () => {
    assert.equal(parseExclusiveScriptAngle("xlsx-1035-g15-pricing-tricks-repair1"), "g15");
    assert.equal(parseExclusiveScriptAngle("xlsx-042-late-market-signal-repair2"), "late-market-signal");
  });

  it("returns null for non-exclusive variant ids and empty input", () => {
    assert.equal(parseExclusiveScriptAngle("remix-job-123"), null);
    assert.equal(parseExclusiveScriptAngle(null), null);
    assert.equal(parseExclusiveScriptAngle(""), null);
  });

  it("parses character id arrays from jobs rows and rejects garbage", () => {
    assert.deepEqual(parseCharacterIds('["peter","stewie"]'), ["peter", "stewie"]);
    assert.equal(parseCharacterIds("[]"), null);
    assert.equal(parseCharacterIds("not json"), null);
    assert.equal(parseCharacterIds(null), null);
  });
});

describe("forge feature row building", () => {
  it("builds an exclusive row joined to its job", () => {
    const row = buildFeatureRow(exclusiveArtifact(), exclusiveJob());
    assert.equal(row.artifact_filename, "dapital-xlsx-1035-g15-pricing-tricks.mp4");
    assert.equal(row.variant_id, "xlsx-1035-g15-pricing-tricks");
    assert.equal(row.company_id, "dapital");
    assert.equal(row.pipeline, "exclusive");
    assert.equal(row.script_angle, "g15");
    // ExclusiveJobScript is {number, angle, script, variantId} — no hook
    // metadata exists today, so hook_family must be null, not fabricated.
    assert.equal(row.hook_family, null);
    assert.equal(row.background_series, null);
    assert.deepEqual(row.character_ids, ["peter", "stewie"]);
    assert.equal(row.duration_sec, 42.5);
    assert.equal(row.remix_source_key, null);
    assert.equal(row.batch_day_key, "2026-07-28");
    assert.equal(row.features.qa_status, "pass");
    assert.equal(row.features.gate_score, 91);
    assert.equal(row.features.title, "G15 Pricing tricks");
    assert.equal(row.features.script_number, 1035);
    assert.equal(row.features.contract_digest, "abc123");
  });

  it("surfaces hook_family when a future script_json carries one", () => {
    const job = exclusiveJob({
      scriptJson: { ...exclusiveJob().scriptJson, hookFamily: "pain" },
    });
    assert.equal(buildFeatureRow(exclusiveArtifact(), job).hook_family, "pain");
  });

  it("exports topic-card dimensions from the stamped contract for attribution", () => {
    const job = exclusiveJob({
      contractJson: {
        integrationStyle: "none",
        topicId: "dapital-2026-07-31-02",
        topicNicheFrame: "crypto-market-structure",
        topicScore: 0.91,
      },
    });
    const row = buildFeatureRow(exclusiveArtifact(), job);
    assert.equal(row.features.integration_style, "none");
    assert.equal(row.features.topic_id, "dapital-2026-07-31-02");
    assert.equal(row.features.topic_niche_frame, "crypto-market-structure");
    assert.equal(row.features.topic_score, 0.91);
  });

  it("builds a remix row with the job's source key and day key", () => {
    const artifact = exclusiveArtifact({
      id: "remix:job-rmx-9",
      variantId: "job-rmx-9",
      pipeline: "remix",
      batchId: null,
      metadata: { workerJobId: "job-rmx-9" },
      filePath: "/data/parkourforge/runtime/video-worker/outputs/job-rmx-9.mp4",
    });
    const job = exclusiveJob({
      id: "job-rmx-9",
      pipeline: "remix",
      scriptJson: null,
      selectedCharacterIds: ["peter"],
      subtitleTemplateId: "studio-white",
      subtitlePosition: "safe",
      contractJson: {
        remixRecipe: { weightsVersion: "0123456789abcdef" },
      },
      remixSourceKey: "ig:reel:abc",
      batchDayKey: "2026-07-27",
    });
    const row = buildFeatureRow(artifact, job);
    assert.equal(row.artifact_filename, "job-rmx-9.mp4");
    assert.equal(row.script_angle, null);
    assert.equal(row.remix_source_key, "ig:reel:abc");
    assert.equal(row.batch_day_key, "2026-07-27");
    assert.equal(row.features.worker_job_id, "job-rmx-9");
    assert.equal(row.features.subtitle_template, "studio-white");
    assert.equal(row.features.subtitle_position, "safe");
    assert.equal(row.features.generation_recipe_version, "0123456789abcdef");
  });

  it("falls back to the artifact batch_id, normalized to the plain day key", () => {
    // The worker enforces YYYY-MM-DD; the exclusive batchKey fallback
    // ("dapital-2026-07-28") must land in the same bucket format.
    const row = buildFeatureRow(exclusiveArtifact(), exclusiveJob({ batchDayKey: null }));
    assert.equal(row.batch_day_key, "2026-07-28");
  });

  it("survives a missing job entirely", () => {
    const row = buildFeatureRow(exclusiveArtifact(), null);
    assert.equal(row.script_angle, "g15");
    assert.equal(row.character_ids, null);
    assert.equal(row.remix_source_key, null);
    assert.equal(row.batch_day_key, "2026-07-28");
  });

  it("copies sweep-stamped perceptual hashes into features verbatim", () => {
    // Key names (phash / phashCoverHex) are the auto-attribution matcher's
    // read contract — renaming them breaks match-social-posts silently.
    const artifact = exclusiveArtifact({
      metadata: {
        ...exclusiveArtifact().metadata,
        phash: "00c0ffee00c0ffee",
        phashCoverHex: "8000000000000001",
      },
    });
    const row = buildFeatureRow(artifact, exclusiveJob());
    assert.equal(row.features.phash, "00c0ffee00c0ffee");
    assert.equal(row.features.phashCoverHex, "8000000000000001");
    // The matcher's temporal gate reads the render-registration time, not the
    // Supabase row created_at (which is the sync export time).
    assert.equal(row.features.artifact_created_at, "2026-07-28T09:00:00.000Z");
  });

  it("omits phash keys entirely when the sweep has not stamped them (flag-off parity)", () => {
    const row = buildFeatureRow(exclusiveArtifact(), exclusiveJob());
    assert.equal("phash" in row.features, false);
    assert.equal("phashCoverHex" in row.features, false);
    // artifact_created_at rides WITH phash only — pre-sweep rows must stay
    // byte-identical to pre-phash builds.
    assert.equal("artifact_created_at" in row.features, false);
    // Non-string garbage must not leak into the export either.
    const poisoned = buildFeatureRow(
      exclusiveArtifact({ metadata: { phash: 42, phashCoverHex: { nope: true } } }),
      null,
    );
    assert.equal("phash" in poisoned.features, false);
    assert.equal("phashCoverHex" in poisoned.features, false);
    assert.equal("artifact_created_at" in poisoned.features, false);
  });

  it("drops malformed hash strings instead of exporting them verbatim", () => {
    const row = buildFeatureRow(
      exclusiveArtifact({
        metadata: { phash: "not-a-hash", phashCoverHex: "00C0FFEE00C0FFEE" },
      }),
      null,
    );
    assert.equal("phash" in row.features, false);
    assert.equal("artifact_created_at" in row.features, false);
    // Uppercase hex is not the canonical 16-char lowercase form either.
    assert.equal("phashCoverHex" in row.features, false);
  });

  it("propagates the matcher's metadata.autoAttribution audit key into features (regression: external review P2)", () => {
    // match-post-attribution.ts stamps this locally on an accepted match; the
    // sync is the durable path that gets it into Supabase even when the
    // matcher's direct RPC push failed.
    const stamp = {
      postId: "post-9",
      platform: "instagram",
      distance: 4,
      matchedAt: "2026-07-29T05:00:00.000Z",
    };
    const row = buildFeatureRow(
      exclusiveArtifact({
        metadata: { ...exclusiveArtifact().metadata, autoAttribution: stamp },
      }),
      exclusiveJob(),
    );
    assert.deepEqual(row.features.autoAttribution, stamp);
  });

  it("omits autoAttribution when absent and drops non-object garbage", () => {
    const plain = buildFeatureRow(exclusiveArtifact(), exclusiveJob());
    assert.equal("autoAttribution" in plain.features, false);
    for (const garbage of ["post-9", 42, ["post-9"], null]) {
      const row = buildFeatureRow(
        exclusiveArtifact({ metadata: { autoAttribution: garbage } }),
        null,
      );
      assert.equal("autoAttribution" in row.features, false, JSON.stringify(garbage));
    }
  });

  it("normalizes batch day keys by extracting a trailing date", () => {
    assert.equal(normalizeBatchDayKey("dapital-2026-07-28"), "2026-07-28");
    assert.equal(normalizeBatchDayKey("2026-07-28"), "2026-07-28");
    assert.equal(normalizeBatchDayKey("no-date-here"), "no-date-here");
    assert.equal(normalizeBatchDayKey(null), null);
  });
});

describe("forge artifact -> job matching", () => {
  const index = buildJobIndex([
    exclusiveJob(),
    exclusiveJob({ id: "job-rmx-9", pipeline: "remix", scriptJson: null }),
  ]);

  it("matches remix artifacts by metadata.workerJobId", () => {
    const match = matchJobForArtifact(
      { variantId: "unrelated", sourceId: null, metadata: { workerJobId: "job-rmx-9" } },
      index,
    );
    assert.equal(match?.id, "job-rmx-9");
  });

  it("matches remix artifacts whose variant_id IS the job id", () => {
    const match = matchJobForArtifact({ variantId: "job-rmx-9", sourceId: null, metadata: null }, index);
    assert.equal(match?.id, "job-rmx-9");
  });

  it("matches exclusive artifacts via script_json.variantId", () => {
    const match = matchJobForArtifact(
      { variantId: "xlsx-1035-g15-pricing-tricks", sourceId: null, metadata: null },
      index,
    );
    assert.equal(match?.id, "job-exc-1");
  });

  it("matches exclusive REPAIR artifacts to their parent job by stripping -repairN", () => {
    // Repair variantIds append -repairN but the job keeps the bare contract
    // variantId and repairs carry no metadata.workerJobId.
    const match = matchJobForArtifact(
      { variantId: "xlsx-1035-g15-pricing-tricks-repair2", sourceId: null, metadata: null },
      index,
    );
    assert.equal(match?.id, "job-exc-1");
  });

  it("returns null when nothing links", () => {
    assert.equal(matchJobForArtifact({ variantId: "nope", sourceId: "nope", metadata: null }, index), null);
  });
});

describe("forge artifact dedupe by filename", () => {
  it("keeps only the newest row per basename (PK collision guard)", () => {
    // file_path is UNIQUE but basenames can collide across directories (the
    // reconciler indexes GENERATED_RENDERS_DIR recursively); two same-PK rows
    // in one upsert statement would 21000 the whole batch.
    const older = exclusiveArtifact({
      id: "a-old",
      filePath: "/renders/dir-a/dup.mp4",
      updatedAt: "2026-07-27T00:00:00.000Z",
    });
    const newer = exclusiveArtifact({
      id: "a-new",
      filePath: "/renders/dir-b/dup.mp4",
      updatedAt: "2026-07-28T00:00:00.000Z",
    });
    const other = exclusiveArtifact({ id: "a-other", filePath: "/renders/other.mp4" });
    const deduped = dedupeArtifactsByFilename([older, newer, other]);
    assert.deepEqual(deduped.map((row) => row.id).sort(), ["a-new", "a-other"]);
  });

  it("later input row wins a timestamp tie (input is ordered updated_at ASC)", () => {
    const first = exclusiveArtifact({ id: "a-1", filePath: "/a/dup.mp4", updatedAt: "2026-07-28T00:00:00.000Z" });
    const second = exclusiveArtifact({ id: "a-2", filePath: "/b/dup.mp4", updatedAt: "2026-07-28T00:00:00.000Z" });
    assert.deepEqual(dedupeArtifactsByFilename([first, second]).map((row) => row.id), ["a-2"]);
  });
});

describe("forge sqlite row mapping", () => {
  it("maps raw artifact rows and tolerates missing additive columns", () => {
    const mapped = mapArtifactRow({
      id: "a1",
      file_path: "/x/y.mp4",
      variant_id: "xlsx-001-g1-x",
      metadata_json: '{"scriptNumber":1}',
    });
    assert.equal(mapped?.id, "a1");
    assert.equal(mapped?.durationSec, null);
    assert.equal(mapped?.metadata?.scriptNumber, 1);
    assert.equal(mapArtifactRow({ id: "a2" }), null); // no file_path -> unusable
  });

  it("maps raw job rows including JSON columns", () => {
    const mapped = mapJobRow({
      id: "j1",
      pipeline: "exclusive",
      script_json: '{"variantId":"xlsx-001-g1-x"}',
      selected_character_ids: '["peter"]',
      subtitle_template_id: "signal-yellow",
      subtitle_position: "bottom",
    });
    assert.equal(mapped?.scriptJson?.variantId, "xlsx-001-g1-x");
    assert.deepEqual(mapped?.selectedCharacterIds, ["peter"]);
    assert.equal(mapped?.subtitleTemplateId, "signal-yellow");
    assert.equal(mapped?.subtitlePosition, "bottom");
  });
});

describe("http outcome classification (external review P1)", () => {
  it("treats 400/409/422 as permanent row errors", () => {
    for (const status of [400, 409, 422]) {
      assert.equal(classifyHttpStatus(status), "permanent", String(status));
    }
  });

  it("treats auth/rate-limit/5xx as transient", () => {
    for (const status of [401, 403, 404, 408, 429, 500, 502, 503, 504]) {
      assert.equal(classifyHttpStatus(status), "transient", String(status));
    }
  });

  it("passes 2xx through as ok", () => {
    for (const status of [200, 201, 204]) {
      assert.equal(classifyHttpStatus(status), "ok", String(status));
    }
  });

  it("shouldAdvanceSyncCursor keys on the failure class alone", () => {
    assert.equal(shouldAdvanceSyncCursor({ transientFailure: false }), true);
    assert.equal(shouldAdvanceSyncCursor({ transientFailure: true }), false);
  });
});

describe("forge feature upsert batching (forge_upsert_artifact_features RPC)", () => {
  const target = { url: "https://supabase.example", serviceRoleKey: "svc-key" };
  const makeRows = (count: number) =>
    Array.from({ length: count }, (_, index) => buildFeatureRow(
      exclusiveArtifact({
        id: `a-${index}`,
        filePath: `/renders/a-${index}.mp4`,
      }),
      null,
    ));
  const rowsOf = (init?: RequestInit): Array<{ artifact_filename: string }> => {
    const body = JSON.parse(String(init?.body)) as { rows: Array<{ artifact_filename: string }> };
    assert.ok(Array.isArray(body.rows), "RPC body must be {rows: [...]}");
    return body.rows;
  };

  it("chunks rows into batches of the requested size", () => {
    assert.deepEqual(chunkRows([1, 2, 3, 4, 5], 2).map((chunk) => chunk.length), [2, 2, 1]);
    assert.deepEqual(chunkRows([], 200), []);
  });

  it("posts batches of 200 to the RPC endpoint as {rows: [...]}", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init! });
      return new Response("200", { status: 200 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(450), { ...target, fetchImpl });
    assert.equal(calls.length, 3);
    assert.equal(summary.exported, 450);
    assert.deepEqual(summary.errors, []);
    // DB-side jsonb merge lives behind this RPC (docs/selfimprove/forge-rpc.sql);
    // the raw table endpoint with merge-duplicates REPLACED features wholesale.
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/forge_upsert_artifact_features$/);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.apikey, "svc-key");
    assert.equal(headers.Prefer, undefined);
    assert.equal(rowsOf(calls[0].init).length, 200);
    assert.equal(rowsOf(calls[2].init).length, 50);
  });

  it("records a failed 5xx batch as transient but still sends the remaining batches", async () => {
    let call = 0;
    const fetchImpl = (async () => {
      call += 1;
      if (call === 2) return new Response("boom", { status: 500 });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(450), { ...target, fetchImpl });
    assert.equal(call, 3);
    assert.equal(summary.exported, 250);
    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0], /HTTP 500/);
    // Transient: the caller must freeze the incremental cursor and retry.
    assert.equal(summary.transientFailure, true);
    assert.equal(summary.rejectedRows, 0);
  });

  it("429 on a batch is TRANSIENT: no per-row hammering, no rejected rows, cursor frozen (regression: external review P1)", async () => {
    // Under the old status>=400&&<500 branch a rate-limited batch was retried
    // row-by-row (200 serial calls into a 429ing endpoint) and every row was
    // counted as a permanent rejection — advancing the cursor past rows that
    // were never exported. They were lost forever.
    const calls: number[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(rowsOf(init).length);
      return new Response("slow down", { status: 429 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(10), { ...target, fetchImpl });
    assert.deepEqual(calls, [10]); // ONE batch call, zero per-row retries
    assert.equal(summary.exported, 0);
    assert.equal(summary.rejectedRows, 0);
    assert.equal(summary.transientFailure, true);
    // The cursor-not-advanced contract the sync script keys on:
    assert.equal(shouldAdvanceSyncCursor(summary), false);
  });

  it("401/403 batches are transient too — an auth outage must never drop rows", async () => {
    for (const status of [401, 403]) {
      const fetchImpl = (async () => new Response("denied", { status })) as typeof fetch;
      const summary = await upsertFeatureRows(makeRows(5), { ...target, fetchImpl });
      assert.equal(summary.rejectedRows, 0, String(status));
      assert.equal(summary.transientFailure, true, String(status));
      assert.equal(shouldAdvanceSyncCursor(summary), false, String(status));
    }
  });

  it("tolerates a single thrown network error without aborting the sweep", async () => {
    let call = 0;
    const fetchImpl = (async () => {
      call += 1;
      if (call === 1) throw new Error("ECONNREFUSED");
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(300), { ...target, fetchImpl });
    assert.equal(summary.exported, 100);
    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0], /ECONNREFUSED/);
    assert.equal(summary.transientFailure, true);
  });

  it("bails out after consecutive network failures instead of serially timing out every batch", async () => {
    // Blackhole outage: every batch would burn the full 30s timeout; the
    // sweep must defer the backlog to the next tick, not stall the oneshot
    // scheduler chain for dozens of batches.
    let call = 0;
    const fetchImpl = (async () => {
      call += 1;
      throw new Error("ETIMEDOUT");
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(2000), { ...target, fetchImpl });
    assert.equal(call, 2); // 10 batches queued, only 2 attempted
    assert.equal(summary.exported, 0);
    assert.equal(summary.transientFailure, true);
    assert.match(summary.errors.at(-1)!, /deferred to the next tick/);
  });

  it("retries a permanent (400) batch row-by-row so one poisoned row cannot hold the batch hostage", async () => {
    const calls: unknown[][] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = rowsOf(init);
      calls.push(payload);
      if (payload.length > 1) return new Response("21000 duplicate", { status: 400 });
      if (payload[0].artifact_filename === "a-3.mp4") return new Response("poison", { status: 400 });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(10), { ...target, fetchImpl });
    assert.equal(calls.length, 11); // 1 batch + 10 per-row retries
    assert.equal(summary.exported, 9);
    assert.equal(summary.rejectedRows, 1);
    // Deterministic rejection is NOT transient: the cursor may advance so the
    // poisoned row cannot freeze the export forever.
    assert.equal(summary.transientFailure, false);
    assert.equal(shouldAdvanceSyncCursor(summary), true);
    assert.match(summary.errors.join(" "), /a-3\.mp4 HTTP 400/);
  });

  it("a transient row status (429) during per-row retries is NOT a rejected row (regression: external review P1)", async () => {
    // 5 rows: a-0 is genuinely poisoned (422), a-1 succeeds, a-2 hits a rate
    // limit. Only a-0 may be counted rejected; the 429 freezes the cursor.
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = rowsOf(init);
      if (payload.length > 1) return new Response("bad batch", { status: 400 });
      const name = payload[0].artifact_filename;
      if (name === "a-0.mp4") return new Response("unprocessable", { status: 422 });
      if (name === "a-1.mp4") return new Response(null, { status: 204 });
      return new Response("slow down", { status: 429 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(5), { ...target, fetchImpl });
    assert.equal(summary.rejectedRows, 1);
    assert.equal(summary.exported, 1);
    assert.equal(summary.transientFailure, true);
    assert.equal(shouldAdvanceSyncCursor(summary), false);
  });

  it("bails out of the per-row fallback after 3 consecutive transient failures", async () => {
    const perRowNames: string[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = rowsOf(init);
      if (payload.length > 1) return new Response("bad batch", { status: 400 });
      perRowNames.push(payload[0].artifact_filename);
      throw new Error("ECONNRESET");
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(10), { ...target, fetchImpl });
    // Rows a-0..a-2 attempted, then the fallback must stop serially burning
    // timeouts on the remaining 7.
    assert.deepEqual(perRowNames, ["a-0.mp4", "a-1.mp4", "a-2.mp4"]);
    assert.equal(summary.exported, 0);
    assert.equal(summary.transientFailure, true);
    assert.match(summary.errors.join(" "), /aborted after 3 consecutive transient failures/);
  });

  it("bails out of the per-row fallback when the global deadline passes, deferring the rest", async () => {
    let clock = 0;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = rowsOf(init);
      if (payload.length > 1) return new Response("bad batch", { status: 400 });
      clock += 700; // each serial row retry costs 700 fake ms
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(6), {
      ...target,
      fetchImpl,
    }, { perRowDeadlineMs: 2000, now: () => clock });
    // Rows land until the deadline (700*3 > 2000 after the third), then the
    // remainder defers; unattempted rows force the cursor to freeze.
    assert.equal(summary.exported, 3);
    assert.equal(summary.transientFailure, true);
    assert.equal(shouldAdvanceSyncCursor(summary), false);
    assert.match(summary.errors.join(" "), /exceeded the 2000ms deadline; 3 rows of this batch deferred/);
  });

  it("marks a network failure during per-row retries as transient", async () => {
    let sawBatch = false;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = rowsOf(init);
      if (payload.length > 1) {
        sawBatch = true;
        return new Response("bad", { status: 400 });
      }
      throw new Error("ECONNRESET");
    }) as typeof fetch;
    const summary = await upsertFeatureRows(makeRows(3), { ...target, fetchImpl });
    assert.equal(sawBatch, true);
    assert.equal(summary.exported, 0);
    assert.equal(summary.transientFailure, true);
  });
});

describe("forge rpc probe + single-key merge patch", () => {
  const target = { url: "https://supabase.example", serviceRoleKey: "svc-key" };

  it("probes with the documented no-op arguments and reports installed on 2xx", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response("0", { status: 200 });
    }) as typeof fetch;
    assert.deepEqual(await probeForgeRpc({ ...target, fetchImpl }, FORGE_UPSERT_RPC), { status: "installed" });
    assert.deepEqual(await probeForgeRpc({ ...target, fetchImpl }, FORGE_MERGE_RPC), { status: "installed" });
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/forge_upsert_artifact_features$/);
    assert.deepEqual(calls[0].body, { rows: [] });
    assert.match(calls[1].url, /\/rest\/v1\/rpc\/forge_merge_features$/);
    assert.deepEqual(calls[1].body, { p_filename: "", p_patch: {} });
  });

  it("reports missing on 404 (PGRST202) — the exit-0 'run forge-rpc.sql' path", async () => {
    const fetchImpl = (async () =>
      new Response('{"code":"PGRST202","message":"function not found"}', { status: 404 })
    ) as typeof fetch;
    assert.deepEqual(await probeForgeRpc({ ...target, fetchImpl }, FORGE_UPSERT_RPC), { status: "missing" });
    // The operator-facing string every script logs on this outcome:
    assert.equal(FORGE_RPC_NOT_INSTALLED_WARNING, "RPC not installed — run docs/selfimprove/forge-rpc.sql");
  });

  it("reports error (never missing) on auth failures and thrown fetches", async () => {
    const denied = await probeForgeRpc(
      { ...target, fetchImpl: (async () => new Response("denied", { status: 401 })) as typeof fetch },
      FORGE_UPSERT_RPC,
    );
    assert.equal(denied.status, "error");
    const down = await probeForgeRpc(
      {
        ...target,
        fetchImpl: (async () => {
          throw new Error("ENOTFOUND");
        }) as typeof fetch,
      },
      FORGE_MERGE_RPC,
    );
    assert.equal(down.status, "error");
  });

  it("mergeFeaturePatch posts {p_filename, p_patch} and classifies outcomes", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const ok = await mergeFeaturePatch(
      {
        ...target,
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
          return new Response("1", { status: 200 });
        }) as typeof fetch,
      },
      "vid-a.mp4",
      { phash: "00c0ffee00c0ffee" },
    );
    assert.deepEqual(ok, { outcome: "merged" });
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/forge_merge_features$/);
    assert.deepEqual(calls[0].body, { p_filename: "vid-a.mp4", p_patch: { phash: "00c0ffee00c0ffee" } });

    const rejected = await mergeFeaturePatch(
      { ...target, fetchImpl: (async () => new Response("bad", { status: 422 })) as typeof fetch },
      "vid-a.mp4",
      { phash: "x" },
    );
    assert.equal(rejected.outcome, "rejected");

    const throttled = await mergeFeaturePatch(
      { ...target, fetchImpl: (async () => new Response("slow", { status: 429 })) as typeof fetch },
      "vid-a.mp4",
      { phash: "00c0ffee00c0ffee" },
    );
    assert.equal(throttled.outcome, "transient");

    const down = await mergeFeaturePatch(
      {
        ...target,
        fetchImpl: (async () => {
          throw new Error("ETIMEDOUT");
        }) as typeof fetch,
      },
      "vid-a.mp4",
      { phash: "00c0ffee00c0ffee" },
    );
    assert.equal(down.outcome, "transient");
  });
});

describe("concurrent-writer jsonb merge (mocked RPC semantics, regression: external review P1)", () => {
  const target = { url: "https://supabase.example", serviceRoleKey: "svc-key" };

  /** In-memory stand-in for forge_artifact_features implementing EXACTLY the
   * forge-rpc.sql semantics: scalar columns replaced, features = old || new.
   * The pre-RPC PostgREST merge-duplicates path replaced features wholesale —
   * this fixture is what proves the fix. */
  function fakeSupabase() {
    const table = new Map<string, Record<string, unknown>>();
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (url.endsWith(`/rest/v1/rpc/${FORGE_UPSERT_RPC}`)) {
        const rows = body.rows as Array<Record<string, unknown>>;
        for (const row of rows) {
          const key = String(row.artifact_filename);
          const existing = table.get(key);
          const existingFeatures = (existing?.features ?? {}) as Record<string, unknown>;
          const incomingFeatures = (row.features ?? {}) as Record<string, unknown>;
          table.set(key, {
            ...row,
            features: { ...existingFeatures, ...incomingFeatures },
          });
        }
        return new Response(String(rows.length), { status: 200 });
      }
      if (url.endsWith(`/rest/v1/rpc/${FORGE_MERGE_RPC}`)) {
        const filename = String(body.p_filename ?? "");
        const patch = (body.p_patch ?? {}) as Record<string, unknown>;
        if (!filename.trim() || Object.keys(patch).length === 0) return new Response("0", { status: 200 });
        const existing = table.get(filename);
        const existingFeatures = (existing?.features ?? {}) as Record<string, unknown>;
        table.set(filename, {
          ...(existing ?? { artifact_filename: filename }),
          features: { ...existingFeatures, ...patch },
        });
        return new Response("1", { status: 200 });
      }
      return new Response("unexpected endpoint", { status: 500 });
    }) as typeof fetch;
    return { table, fetchImpl };
  }

  const exporterRow = (): ForgeFeatureRow => buildFeatureRow(exclusiveArtifact(), exclusiveJob());

  it("a matcher autoAttribution patch survives a later exporter upsert", async () => {
    const { table, fetchImpl } = fakeSupabase();
    const rpcTarget = { ...target, fetchImpl };
    const filename = exporterRow().artifact_filename;
    // Matcher stamps first (its local metadata write raced AFTER the exporter
    // read the artifact row, so the exporter's payload lacks the key).
    const patched = await mergeFeaturePatch(rpcTarget, filename, {
      autoAttribution: { postId: "post-1", platform: "instagram", distance: 2, matchedAt: "2026-07-29T00:00:00Z" },
    });
    assert.deepEqual(patched, { outcome: "merged" });
    const summary = await upsertFeatureRows([exporterRow()], rpcTarget);
    assert.equal(summary.exported, 1);
    const row = table.get(filename)!;
    const features = row.features as Record<string, unknown>;
    // The exporter's own keys landed...
    assert.equal(features.qa_status, "pass");
    assert.equal(features.gate_score, 91);
    assert.equal(row.company_id, "dapital");
    // ...and the concurrent writer's key was NOT wholesale-erased.
    assert.deepEqual(features.autoAttribution, {
      postId: "post-1",
      platform: "instagram",
      distance: 2,
      matchedAt: "2026-07-29T00:00:00Z",
    });
  });

  it("a sweep phash patch on a not-yet-exported artifact survives the first export", async () => {
    const { table, fetchImpl } = fakeSupabase();
    const rpcTarget = { ...target, fetchImpl };
    const filename = exporterRow().artifact_filename;
    // Sweep pushes before the exporter has ever created the row (stub row).
    await mergeFeaturePatch(rpcTarget, filename, {
      phash: "00c0ffee00c0ffee",
      artifact_created_at: "2026-07-28T09:00:00.000Z",
    });
    await upsertFeatureRows([exporterRow()], rpcTarget);
    const features = table.get(filename)!.features as Record<string, unknown>;
    assert.equal(features.phash, "00c0ffee00c0ffee");
    assert.equal(features.artifact_created_at, "2026-07-28T09:00:00.000Z");
    assert.equal(features.qa_status, "pass");
  });

  it("order independence: exporter first, patch second also keeps both key sets", async () => {
    const { table, fetchImpl } = fakeSupabase();
    const rpcTarget = { ...target, fetchImpl };
    const filename = exporterRow().artifact_filename;
    await upsertFeatureRows([exporterRow()], rpcTarget);
    await mergeFeaturePatch(rpcTarget, filename, {
      autoAttribution: { postId: "post-2", platform: "tiktok", distance: 4, matchedAt: "2026-07-29T01:00:00Z" },
    });
    const features = table.get(filename)!.features as Record<string, unknown>;
    assert.equal(features.qa_status, "pass");
    assert.equal((features.autoAttribution as Record<string, unknown>).postId, "post-2");
  });
});

describe("forge supabase paged reads", () => {
  const target = { url: "https://supabase.example", serviceRoleKey: "svc-key" };

  it("caps runaway pagination instead of looping forever in the tick chain", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      // Misbehaving endpoint: always a full page.
      return new Response(JSON.stringify(Array.from({ length: 2 }, () => ({}))), { status: 200 });
    }) as typeof fetch;
    await assert.rejects(
      fetchAllSupabaseRows("forge_generation_weights", { ...target, fetchImpl }, { pageSize: 2, maxPages: 5 }),
      /exceeded 5 pages/,
    );
    assert.equal(calls, 5);
  });
});

describe("supabase target resolution", () => {
  it("keeps '=' characters inside the service role key", () => {
    const resolved = resolveSupabaseTarget({
      SUPABASE_URL: "https://x.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "eyJhbGciOi=payload==",
    } as unknown as NodeJS.ProcessEnv);
    assert.equal(resolved?.url, "https://x.supabase.co");
    assert.equal(resolved?.serviceRoleKey, "eyJhbGciOi=payload==");
  });

  it("falls back to NEXT_PUBLIC_SUPABASE_URL (the repo's existing Supabase env name)", () => {
    const resolved = resolveSupabaseTarget({
      NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "svc",
    } as unknown as NodeJS.ProcessEnv);
    assert.equal(resolved?.url, "https://x.supabase.co");
  });

  it("prefers bare SUPABASE_URL over the NEXT_PUBLIC fallback", () => {
    const resolved = resolveSupabaseTarget({
      SUPABASE_URL: "https://service.supabase.co",
      NEXT_PUBLIC_SUPABASE_URL: "https://public.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "svc",
    } as unknown as NodeJS.ProcessEnv);
    assert.equal(resolved?.url, "https://service.supabase.co");
  });

  it("returns null when unconfigured", () => {
    assert.equal(resolveSupabaseTarget({} as unknown as NodeJS.ProcessEnv), null);
  });
});
