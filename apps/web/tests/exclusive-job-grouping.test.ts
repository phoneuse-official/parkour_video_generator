import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildExclusiveRackItems,
  buildRemixJobDayGroups,
  buildRemixJobGroups,
  exclusiveCompanyLabel,
  isExclusiveJob,
  normalizeJob,
} from "@/components/create/remix-panel-model";
import type { Job } from "@/types";

function job(overrides: Partial<Job> & { id: string }): Job {
  return {
    title: overrides.id,
    status: "QUEUED",
    phase: "",
    progress: 0,
    selectedCharacterIds: [],
    subtitleTemplateId: "signal-yellow",
    subtitlePosition: "safe",
    resolution: "1080x1920",
    projectMode: "ad",
    createdAt: "2026-07-27T10:00:00.000Z",
    updatedAt: "2026-07-27T10:00:00.000Z",
    ...overrides,
  } as Job;
}

function exclusiveJob(overrides: Partial<Job> & { id: string }): Job {
  return job({ pipeline: "exclusive", companyId: "dapital", ...overrides });
}

describe("normalizeJob exclusive fields", () => {
  it("parses camelCase pipeline, companyId, and batchDayKey", () => {
    const parsed = normalizeJob({
      id: "job_1",
      pipeline: "exclusive",
      companyId: "dapital",
      batchDayKey: "2026-07-27",
    });
    assert.equal(parsed.pipeline, "exclusive");
    assert.equal(parsed.companyId, "dapital");
    assert.equal(parsed.batchDayKey, "2026-07-27");
  });

  it("parses snake_case company_id and batch_day_key from the worker feed", () => {
    const parsed = normalizeJob({
      id: "job_1",
      pipeline: "exclusive",
      company_id: "cluely",
      batch_day_key: "2026-07-27",
    });
    assert.equal(parsed.companyId, "cluely");
    assert.equal(parsed.batchDayKey, "2026-07-27");
  });

  it("leaves the fields undefined on legacy remix rows", () => {
    const parsed = normalizeJob({ id: "job_1", title: "Remix" });
    assert.equal(parsed.pipeline, undefined);
    assert.equal(parsed.companyId, undefined);
    assert.equal(parsed.batchDayKey, undefined);
    assert.equal(isExclusiveJob(parsed), false);
  });
});

describe("exclusive company/day grouping", () => {
  it("groups sibling exclusive jobs of the same company and UTC day", () => {
    const groups = buildRemixJobGroups([
      exclusiveJob({ id: "ex_1" }),
      exclusiveJob({ id: "ex_2" }),
      exclusiveJob({ id: "ex_3", companyId: "cluely" }),
    ]);
    assert.equal(groups.length, 2);
    const dapital = groups.find((group) => group.companyId === "dapital");
    const cluely = groups.find((group) => group.companyId === "cluely");
    assert.ok(dapital && cluely);
    assert.equal(dapital.id, "exclusive:dapital:2026-07-27");
    assert.equal(dapital.jobs.length, 2);
    assert.equal(dapital.title, "Dapital");
    assert.equal(dapital.pipeline, "exclusive");
    assert.equal(cluely.title, "Cluely");
  });

  it("uses UTC day keys, never the local-timezone remix keys", () => {
    // 23:30 UTC falls on the next local day in any UTC+ timezone; the
    // exclusive key must stay on the UTC day to match Library exday grouping.
    const groups = buildRemixJobGroups([
      exclusiveJob({ id: "ex_1", createdAt: "2026-07-27T23:30:00.000Z", updatedAt: "2026-07-27T23:30:00.000Z" }),
    ]);
    assert.equal(groups[0]?.dayKey, "2026-07-27");
    assert.equal(groups[0]?.id, "exclusive:dapital:2026-07-27");
    const dayGroups = buildRemixJobDayGroups(groups);
    assert.equal(dayGroups[0]?.id, "day:2026-07-27");
  });

  it("prefers the feed-stamped batch_day_key over createdAt", () => {
    const groups = buildRemixJobGroups([
      exclusiveJob({ id: "ex_1", batchDayKey: "2026-07-26", createdAt: "2026-07-27T01:00:00.000Z" }),
    ]);
    assert.equal(groups[0]?.id, "exclusive:dapital:2026-07-26");
    assert.equal(groups[0]?.dayKey, "2026-07-26");
  });

  it("splits different UTC days into different groups", () => {
    const groups = buildRemixJobGroups([
      exclusiveJob({ id: "ex_1", createdAt: "2026-07-26T10:00:00.000Z" }),
      exclusiveJob({ id: "ex_2", createdAt: "2026-07-27T10:00:00.000Z" }),
    ]);
    assert.equal(groups.length, 2);
  });

  it("keeps remix grouping byte-identical (no dayKey, same keys)", () => {
    const parent = job({ id: "parent_1", title: "Reel A" });
    const variant = job({ id: "variant_1", parentJobId: "parent_1", variantIndex: 1 });
    const groups = buildRemixJobGroups([parent, variant]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.id, "job:parent_1");
    assert.equal(groups[0]?.pipeline, undefined);
    assert.equal(groups[0]?.dayKey, undefined);
    assert.equal(groups[0]?.jobs.length, 2);
  });

  it("tolerates nonzero failed counts in exclusive day groups", () => {
    const groups = buildRemixJobGroups([
      exclusiveJob({ id: "ex_1", status: "COMPLETED" }),
      exclusiveJob({ id: "ex_2", status: "FAILED" }),
      exclusiveJob({ id: "ex_3", status: "PROCESSING" }),
    ]);
    const dayGroups = buildRemixJobDayGroups(groups);
    assert.equal(groups[0]?.failedCount, 1);
    assert.equal(dayGroups[0]?.failedCount, 1);
    assert.equal(dayGroups[0]?.completedCount, 1);
    assert.equal(dayGroups[0]?.processingCount, 1);
  });
});

describe("buildExclusiveRackItems", () => {
  it("maps real per-job progress instead of synthetic slots", () => {
    const items = buildExclusiveRackItems([
      exclusiveJob({ id: "ex_1", status: "COMPLETED", createdAt: "2026-07-27T10:00:00.000Z" }),
      exclusiveJob({
        id: "ex_2",
        status: "PROCESSING",
        progress: 42,
        phase: "Rendering",
        createdAt: "2026-07-27T10:01:00.000Z",
      }),
      exclusiveJob({ id: "ex_3", status: "FAILED", createdAt: "2026-07-27T10:02:00.000Z" }),
      exclusiveJob({ id: "ex_4", status: "PAUSED", createdAt: "2026-07-27T10:03:00.000Z" }),
      exclusiveJob({ id: "ex_5", status: "QUEUED", createdAt: "2026-07-27T10:04:00.000Z" }),
    ]);
    assert.deepEqual(
      items.map((item) => ({ n: item.n, status: item.status, jobId: item.jobId })),
      [
        { n: 1, status: "done", jobId: "ex_1" },
        { n: 2, status: "running", jobId: "ex_2" },
        { n: 3, status: "failed", jobId: "ex_3" },
        { n: 4, status: "paused", jobId: "ex_4" },
        { n: 5, status: "queued", jobId: "ex_5" },
      ],
    );
    assert.equal(items[1]?.progress, 42);
    assert.equal(items[1]?.label, "Rendering");
    assert.equal(items[0]?.progress, undefined);
  });

  it("numbers tiles by group position so same-day requests never collide", () => {
    // variantIndex is a per-request ordinal (unique only per request_key), so
    // two requests for the same company/day both carry variantIndex 1..N. The
    // rack must not reuse it: duplicate ns mean duplicate React keys and the
    // n-based tile selection resolving to the wrong job.
    const items = buildExclusiveRackItems([
      exclusiveJob({ id: "req1_v1", variantIndex: 1, createdAt: "2026-07-27T10:00:00.000Z" }),
      exclusiveJob({ id: "req1_v2", variantIndex: 2, createdAt: "2026-07-27T10:01:00.000Z" }),
      exclusiveJob({ id: "req2_v1", variantIndex: 1, createdAt: "2026-07-27T14:00:00.000Z" }),
    ]);
    assert.deepEqual(
      items.map((item) => ({ n: item.n, jobId: item.jobId })),
      [
        { n: 1, jobId: "req1_v1" },
        { n: 2, jobId: "req1_v2" },
        { n: 3, jobId: "req2_v1" },
      ],
    );
    assert.equal(new Set(items.map((item) => item.n)).size, items.length);
  });
});

describe("exclusiveCompanyLabel", () => {
  it("labels known clients and capitalizes unknown ids", () => {
    assert.equal(exclusiveCompanyLabel("dapital"), "Dapital");
    assert.equal(exclusiveCompanyLabel("cluely"), "Cluely");
    assert.equal(exclusiveCompanyLabel("acme"), "Acme");
    assert.equal(exclusiveCompanyLabel(undefined), "Exclusive");
  });
});
