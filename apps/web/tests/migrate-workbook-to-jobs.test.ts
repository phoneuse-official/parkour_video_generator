import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ExclusiveScriptRow } from "../lib/exclusiveBatchWorkbook";
import { WORKER_PROXY_TOKEN_HEADER } from "../lib/workerProxyAccess";
import {
  buildExclusiveMigrationCreates,
  exclusiveMigrationRequestKey,
  postExclusiveMigrationCreates,
  requireExclusiveWorkersEnabled,
  responseShowsSeedPersistence,
  utcDayKey,
} from "../scripts/migrate-workbook-to-jobs";

/** A create response whose job set proves the worker persisted the seed. */
function seededJobsResponse(created: boolean): Response {
  return new Response(JSON.stringify({
    ok: true,
    created,
    jobs: [{ id: "job_1", script_json: "{\"number\":7}", contract_json: "{\"referenceId\":\"G01\"}" }],
  }), { status: 200 });
}

const contract = { referenceId: "G01" } as unknown as NonNullable<ExclusiveScriptRow["qualityContract"]>;

function row(overrides: Partial<ExclusiveScriptRow> = {}): ExclusiveScriptRow {
  return {
    number: 7,
    angle: "G01 cost anxiety",
    script: "line one\nline two",
    variantId: "xlsx-007-g01-cost-anxiety",
    qualityContract: contract,
    ...overrides,
  };
}

describe("migrate-workbook-to-jobs", () => {
  it("refuses to run while CODEX_EXCLUSIVE_WORKERS is unset, 0, or malformed", () => {
    for (const value of [undefined, "", "0", "-1", "no", "1.5"]) {
      assert.throws(
        () => requireExclusiveWorkersEnabled({ CODEX_EXCLUSIVE_WORKERS: value }),
        /CODEX_EXCLUSIVE_WORKERS is unset\/0/,
        `expected refusal for ${JSON.stringify(value)}`,
      );
    }
    assert.equal(requireExclusiveWorkersEnabled({ CODEX_EXCLUSIVE_WORKERS: "3" }), 3);
  });

  it("derives a stable request key from the variantId", () => {
    assert.equal(
      exclusiveMigrationRequestKey("dapital", "xlsx-007-g01-cost-anxiety"),
      "exclusive:dapital:xlsx-007-g01-cost-anxiety",
    );
  });

  it("fails closed on a request key the worker would truncate at 128 chars", () => {
    // Server-side `[:128]` truncation would silently collapse two long keys
    // into one job set, skipping the second row without any error.
    const longVariantId = `xlsx-007-${"a".repeat(120)}`;
    assert.throws(
      () => exclusiveMigrationRequestKey("dapital", longVariantId),
      /truncates at 128/,
    );
    // Exactly at the limit is fine.
    const atLimit = "v".repeat(128 - "exclusive:dapital:".length);
    assert.equal(
      exclusiveMigrationRequestKey("dapital", atLimit).length,
      128,
    );
  });

  it("builds one worker-shaped create per producible row with a plain UTC day", () => {
    const creates = buildExclusiveMigrationCreates("dapital", [row()], "2026-07-28");
    assert.equal(creates.length, 1);
    const body = creates[0]!;
    assert.equal(body.companyId, "dapital");
    assert.equal(body.count, 1);
    assert.equal(body.requestKey, "exclusive:dapital:xlsx-007-g01-cost-anxiety");
    // The worker validates batchDayKey as exactly YYYY-MM-DD.
    assert.match(body.batchDayKey, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(body.batchDayKey, "2026-07-28");
    assert.equal(body.seed.variantId, "xlsx-007-g01-cost-anxiety");
    assert.deepEqual(body.seed.script, { number: 7, angle: "G01 cost anxiety", text: "line one\nline two" });
    assert.equal(body.seed.qualityContract, contract);
  });

  it("falls back to the deterministic workbook variantId when the row has none", () => {
    const creates = buildExclusiveMigrationCreates("cluely", [row({ variantId: undefined })], "2026-07-28");
    assert.equal(creates[0]!.seed.variantId, "xlsx-007-g01-cost-anxiety");
  });

  it("fails closed on a producible row without a rebuilt contract", () => {
    assert.throws(
      () => buildExclusiveMigrationCreates("dapital", [row({ qualityContract: undefined })]),
      /no rebuilt quality contract/,
    );
  });

  it("maps created:true, created:false, and error statuses per row", async () => {
    const creates = buildExclusiveMigrationCreates(
      "dapital",
      [
        row(),
        row({ number: 8, variantId: "xlsx-008-b" }),
        row({ number: 9, variantId: "xlsx-009-c" }),
      ],
      "2026-07-28",
    );
    const seen: { url: string; token: string | undefined; body: string }[] = [];
    const responses = [
      seededJobsResponse(true),
      // Idempotent replay: the request_key already owns a (seeded) job set.
      seededJobsResponse(false),
      // Cross-company request-key conflict is a hard failure, not a skip.
      new Response("conflict", { status: 409 }),
    ];
    const result = await postExclusiveMigrationCreates(creates, {
      baseUrl: "http://127.0.0.1:8789/",
      proxyToken: "secret-token",
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        seen.push({
          url: String(url),
          token: headers[WORKER_PROXY_TOKEN_HEADER],
          body: String(init?.body),
        });
        return responses[seen.length - 1]!;
      }) as typeof fetch,
    });
    assert.deepEqual(result.created, ["xlsx-007-g01-cost-anxiety"]);
    assert.deepEqual(result.alreadyExisted, ["xlsx-008-b"]);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0]!.variantId, "xlsx-009-c");
    assert.match(result.failed[0]!.detail, /HTTP 409/);
    assert.ok(seen.every((call) => call.url === "http://127.0.0.1:8789/api/exclusive/jobs"));
    assert.ok(seen.every((call) => call.token === "secret-token"));
    for (const call of seen) {
      const parsed = JSON.parse(call.body) as { count: number; requestKey: string };
      assert.equal(parsed.count, 1);
      assert.ok(parsed.requestKey.startsWith("exclusive:dapital:"));
    }
  });

  it("recognizes seed persistence only when a job carries script_json AND contract_json", () => {
    assert.equal(responseShowsSeedPersistence({
      ok: true,
      created: true,
      jobs: [{ script_json: "{}", contract_json: "{}" }],
    }), true);
    // camelCase serializer variant is accepted too.
    assert.equal(responseShowsSeedPersistence({
      ok: true,
      created: true,
      jobs: [{ scriptJson: "{}", contractJson: "{}" }],
    }), true);
    // The current seed-ignoring worker: jobs without the seed columns.
    assert.equal(responseShowsSeedPersistence({ ok: true, created: true, jobs: [{ id: "job_1" }] }), false);
    assert.equal(responseShowsSeedPersistence({ ok: true, created: true, jobs: [] }), false);
    assert.equal(responseShowsSeedPersistence({ ok: true, created: true }), false);
    assert.equal(responseShowsSeedPersistence(null), false);
    // Script alone is not enough — the contract is the render admission ticket.
    assert.equal(responseShowsSeedPersistence({
      jobs: [{ script_json: "{}", contract_json: "" }],
    }), false);
  });

  it("aborts all remaining creates the moment a response lacks seed persistence", async () => {
    const creates = buildExclusiveMigrationCreates(
      "dapital",
      [
        row(),
        row({ number: 8, variantId: "xlsx-008-b" }),
        row({ number: 9, variantId: "xlsx-009-c" }),
      ],
      "2026-07-28",
    );
    let calls = 0;
    const result = await postExclusiveMigrationCreates(creates, {
      baseUrl: "http://127.0.0.1:8789",
      fetchImpl: (async () => {
        calls += 1;
        // A seed-ignoring worker: 200 created:true but no seed columns echoed.
        return new Response(JSON.stringify({ ok: true, created: true, jobs: [{ id: "job_1" }] }), { status: 200 });
      }) as typeof fetch,
    });
    // Only the first row was ever POSTed — a seedless job set means every
    // further create would double paid authoring spend.
    assert.equal(calls, 1);
    assert.deepEqual(result.created, []);
    assert.deepEqual(result.alreadyExisted, []);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0]!.variantId, "xlsx-007-g01-cost-anxiety");
    assert.match(result.failed[0]!.detail, /did not echo seed persistence/);
    assert.match(result.failed[0]!.detail, /Aborting the 2 remaining creates: xlsx-008-b, xlsx-009-c/);
  });

  it("keeps the UTC day key stable regardless of local timezone", () => {
    assert.equal(utcDayKey(new Date("2026-07-28T23:59:59.000Z")), "2026-07-28");
    assert.equal(utcDayKey(new Date("2026-07-29T00:00:01.000Z")), "2026-07-29");
  });
});
