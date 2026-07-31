import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { ExclusiveQueueJob } from "../lib/exclusiveJobTypes";
import type { ExclusiveScriptGenerationProvenance } from "../lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "../lib/exclusiveVisualContract";
import {
  DEFAULT_INTEGRATION_STYLE_WEIGHTS,
  INTEGRATION_STYLES,
  integrationStyleAllowsHardAd,
  integrationStyleWeightsEnvKey,
  isTopicCardsEnabled,
  normalizeIntegrationStyleWeights,
  parseIntegrationStyle,
  parseIntegrationStyleWeights,
  resolveIntegrationStyleHardAdId,
  resolveIntegrationStyleWeights,
  selectIntegrationStyle,
  type IntegrationStyle,
} from "../lib/integrationStyle";
import { extractIntegrationStyle, buildFeatureRow, type ForgeArtifactSourceRow } from "../lib/forgeFeatureSync";
import { buildExclusiveGenerateRequest } from "../lib/renderOneExclusiveVideo";
import {
  runExclusiveScriptPhase,
  stampIntegrationStyle,
  type ExclusiveScriptPhaseOutput,
} from "../lib/exclusiveWorkerScriptPhase";

const CONTRACT = { version: "golden-v1", approved: true } as unknown as ExclusiveVisualContract;
const PROVENANCE = {
  version: "exclusive-script-provenance-v1",
} as unknown as ExclusiveScriptGenerationProvenance;

describe("topic cards flag", () => {
  it("is off for unset, empty, and 0 (design L0)", () => {
    assert.equal(isTopicCardsEnabled({}), false);
    assert.equal(isTopicCardsEnabled({ PARKOURFORGE_TOPIC_CARDS: "" }), false);
    assert.equal(isTopicCardsEnabled({ PARKOURFORGE_TOPIC_CARDS: " 0 " }), false);
    assert.equal(isTopicCardsEnabled({ PARKOURFORGE_TOPIC_CARDS: "1" }), true);
  });
});

describe("integration style weights", () => {
  it("parses the documented env shape and zero-fills omitted styles", () => {
    assert.deepEqual(
      parseIntegrationStyleWeights("receipt:0.4,cameo:0.25,punchline:0.2,none:0.15"),
      { receipt: 0.4, cameo: 0.25, punchline: 0.2, none: 0.15 },
    );
    assert.deepEqual(
      parseIntegrationStyleWeights("receipt:1"),
      { receipt: 1, cameo: 0, punchline: 0, none: 0 },
    );
  });

  it("rejects unknown styles, negatives, duplicates, and all-zero mixes wholesale", () => {
    assert.equal(parseIntegrationStyleWeights("receipt:0.4,banner:0.6"), null);
    assert.equal(parseIntegrationStyleWeights("receipt:-1,none:2"), null);
    assert.equal(parseIntegrationStyleWeights("receipt:0.4,receipt:0.6"), null);
    assert.equal(parseIntegrationStyleWeights("receipt:0,none:0"), null);
    assert.equal(parseIntegrationStyleWeights("receipt:abc"), null);
    assert.equal(parseIntegrationStyleWeights(""), null);
  });

  it("resolves card weights over env over the default mix (design §5)", () => {
    const env = {
      [integrationStyleWeightsEnvKey("dapital")]: "receipt:1",
    };
    assert.deepEqual(
      resolveIntegrationStyleWeights({ companyId: "dapital" }),
      DEFAULT_INTEGRATION_STYLE_WEIGHTS,
    );
    assert.deepEqual(
      resolveIntegrationStyleWeights({ companyId: "dapital", env }),
      { receipt: 1, cameo: 0, punchline: 0, none: 0 },
    );
    assert.deepEqual(
      resolveIntegrationStyleWeights({
        companyId: "dapital",
        env,
        cardWeights: { receipt: 0.4, cameo: 0.25, punchline: 0.2, none: 0.15 },
      }),
      { receipt: 0.4, cameo: 0.25, punchline: 0.2, none: 0.15 },
    );
    // Invalid card weights fall back to env, not the default.
    assert.deepEqual(
      resolveIntegrationStyleWeights({
        companyId: "dapital",
        env,
        cardWeights: { receipt: "high" },
      }),
      { receipt: 1, cameo: 0, punchline: 0, none: 0 },
    );
    assert.equal(normalizeIntegrationStyleWeights({ receipt: 0, none: 0 }), null);
  });
});

describe("selectIntegrationStyle", () => {
  it("is deterministic for companyId + scriptNumber + UTC day", () => {
    const params = { companyId: "dapital", scriptNumber: 1041, utcDayKey: "2026-07-31" };
    const first = selectIntegrationStyle(params);
    assert.equal(selectIntegrationStyle(params), first);
    assert.ok((INTEGRATION_STYLES as readonly string[]).includes(first));
  });

  it("never draws a zero-weight style and honors a forced style", () => {
    for (let number = 1; number <= 50; number += 1) {
      assert.equal(
        selectIntegrationStyle({
          companyId: "cluely",
          scriptNumber: number,
          utcDayKey: "2026-07-31",
          weights: { receipt: 0, cameo: 0, punchline: 0, none: 1 },
        }),
        "none",
      );
    }
  });

  it("draws every positive-weight style over a day of script numbers", () => {
    const seen = new Set<IntegrationStyle>();
    for (let number = 1; number <= 400; number += 1) {
      seen.add(selectIntegrationStyle({
        companyId: "dapital",
        scriptNumber: number,
        utcDayKey: "2026-07-31",
      }));
    }
    assert.deepEqual([...seen].sort(), [...INTEGRATION_STYLES].sort());
  });

  it("degrades to none for an all-zero mix", () => {
    assert.equal(
      selectIntegrationStyle({
        companyId: "dapital",
        scriptNumber: 7,
        utcDayKey: "2026-07-31",
        weights: { receipt: 0, cameo: 0, punchline: 0, none: 0 },
      }),
      "none",
    );
  });
});

describe("hard-ad gate (design §5)", () => {
  const ADS = [
    { id: "ad_disabled", brand: "dapital", label: "Dapital promo", enabled: false },
    { id: "ad_paused", brand: "levels.fyi", label: "Levels ad", enabled: true },
    { id: "ad_other", brand: "cluely", label: "Cluely closer", enabled: true },
    { id: "ad_match", brand: "Dapital", label: "Dapital hard ad", enabled: true },
  ];

  it("only receipt|cameo|punchline may carry an ad", () => {
    assert.equal(integrationStyleAllowsHardAd("receipt"), true);
    assert.equal(integrationStyleAllowsHardAd("cameo"), true);
    assert.equal(integrationStyleAllowsHardAd("punchline"), true);
    assert.equal(integrationStyleAllowsHardAd("none"), false);
    assert.equal(integrationStyleAllowsHardAd(undefined), false);
    assert.equal(integrationStyleAllowsHardAd("banner"), false);
    assert.equal(parseIntegrationStyle("receipt"), "receipt");
    assert.equal(parseIntegrationStyle("RECEIPT"), null);
  });

  it("resolves the first active, non-paused, company-matched ad", () => {
    assert.equal(
      resolveIntegrationStyleHardAdId({
        companyId: "dapital",
        integrationStyle: "receipt",
        hardAds: ADS,
      }),
      "ad_match",
    );
    // style none / absent style / no list / no company match all skip the ad.
    assert.equal(
      resolveIntegrationStyleHardAdId({ companyId: "dapital", integrationStyle: "none", hardAds: ADS }),
      null,
    );
    assert.equal(
      resolveIntegrationStyleHardAdId({ companyId: "dapital", integrationStyle: undefined, hardAds: ADS }),
      null,
    );
    assert.equal(
      resolveIntegrationStyleHardAdId({ companyId: "dapital", integrationStyle: "receipt", hardAds: undefined }),
      null,
    );
    assert.equal(
      resolveIntegrationStyleHardAdId({
        companyId: "acme",
        integrationStyle: "punchline",
        hardAds: ADS,
      }),
      null,
    );
  });
});

describe("exclusive generate request hard-ad gate", () => {
  const baseParams = {
    companyId: "dapital",
    variantId: "xlsx-1041-g05-test",
    scriptMode: "soft_ad_short",
  } as const;
  const ADS = [{ id: "ad_match", brand: "dapital", label: "Dapital hard ad", enabled: true }];

  it("emits no hardAdId for legacy contracts or absent ad lists (flag-off byte-identical)", () => {
    const legacy = buildExclusiveGenerateRequest({
      ...baseParams,
      item: { number: 1041, angle: "G05", script: "Stewie: hi.", qualityContract: CONTRACT },
    });
    assert.equal("hardAdId" in legacy, false);
    const noList = buildExclusiveGenerateRequest({
      ...baseParams,
      item: {
        number: 1041,
        angle: "G05",
        script: "Stewie: hi.",
        qualityContract: { ...CONTRACT, integrationStyle: "receipt" },
      },
    });
    assert.equal("hardAdId" in noList, false);
  });

  it("style none skips the ad even with an active ad available", () => {
    const request = buildExclusiveGenerateRequest({
      ...baseParams,
      item: {
        number: 1041,
        angle: "G05",
        script: "Stewie: hi.",
        qualityContract: { ...CONTRACT, integrationStyle: "none" },
      },
      activeHardAds: ADS,
    });
    assert.equal("hardAdId" in request, false);
  });

  it("an ad-eligible style with an active brand ad carries hardAdId", () => {
    const request = buildExclusiveGenerateRequest({
      ...baseParams,
      item: {
        number: 1041,
        angle: "G05",
        script: "Stewie: hi.",
        qualityContract: { ...CONTRACT, integrationStyle: "punchline" },
      },
      activeHardAds: ADS,
    });
    assert.equal(request.hardAdId, "ad_match");
  });
});

describe("accept-time stamp (script/contract/job row persistence)", () => {
  const OUTPUT: ExclusiveScriptPhaseOutput = {
    script: { number: 1041, angle: "G05 — test", script: "Stewie: hi.", variantId: "xlsx-1041-g05-test" },
    contract: CONTRACT,
    provenance: PROVENANCE,
  };

  it("is a no-op when disabled or absent (flag off = byte-identical)", () => {
    const job = { companyId: "dapital", batchDayKey: "2026-07-31" };
    assert.equal(stampIntegrationStyle(OUTPUT, job, undefined), OUTPUT);
    assert.equal(stampIntegrationStyle(OUTPUT, job, { enabled: false }), OUTPUT);
    assert.equal("integrationStyle" in OUTPUT.contract, false);
  });

  it("preserves an authoring-time style and mirrors it across both surfaces", () => {
    const job = { companyId: "dapital", batchDayKey: "2026-07-31" };
    // The generator's card-weight-aware draw is the authority: the fallback
    // must never overwrite it, only mirror it onto the missing surface.
    const authored: ExclusiveScriptPhaseOutput = {
      ...OUTPUT,
      contract: { ...CONTRACT, integrationStyle: "punchline" },
    };
    const stamped = stampIntegrationStyle(authored, job, {
      enabled: true,
      weightsEnv: { [integrationStyleWeightsEnvKey("dapital")]: "cameo:1" },
    });
    assert.equal(stamped.contract.integrationStyle, "punchline");
    assert.equal(stamped.provenance.integrationStyle, "punchline");
    const alreadyMirrored = stampIntegrationStyle(stamped, job, { enabled: true });
    assert.equal(alreadyMirrored, stamped);
  });

  it("stamps the same deterministic style onto contract and provenance", () => {
    const job = { companyId: "dapital", batchDayKey: "2026-07-31" };
    const stamped = stampIntegrationStyle(OUTPUT, job, {
      enabled: true,
      weightsEnv: { [integrationStyleWeightsEnvKey("dapital")]: "cameo:1" },
    });
    assert.equal(stamped.contract.integrationStyle, "cameo");
    assert.equal(stamped.provenance.integrationStyle, "cameo");
    // The input output object is never mutated.
    assert.equal("integrationStyle" in OUTPUT.contract, false);
    assert.equal("integrationStyle" in OUTPUT.provenance, false);
  });

  it("runExclusiveScriptPhase persists the stamped contract to the receipt and job row", async () => {
    const root = path.join(
      tmpdir(),
      `integration-style-phase-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    const job: ExclusiveQueueJob = {
      id: "job-style-1",
      pipeline: "exclusive",
      status: "PROCESSING",
      phase: "Script authoring",
      progress: 5,
      companyId: "dapital",
      variantId: null,
      scriptNumber: null,
      script: null,
      contract: null,
      provenance: null,
      generatePostIntent: false,
      batchDayKey: "2026-07-31",
      workDir: "",
      errorMessage: "",
      createdAt: "2026-07-31T00:00:00.000Z",
      updatedAt: "2026-07-31T00:00:00.000Z",
    };
    const persisted: ExclusiveScriptPhaseOutput[] = [];
    const generateScripts = (async (params: {
      startNumber?: number;
      beforeLedgerAppend?: (accepted: ReadonlyArray<{
        number: number;
        angle: string;
        script: string;
        qualityContract: ExclusiveVisualContract;
        scriptProvenance: ExclusiveScriptGenerationProvenance;
      }>) => Promise<void>;
    }) => {
      const accepted = [{
        number: params.startNumber ?? 1,
        angle: "G01 — test angle",
        script: "Stewie: line one.",
        qualityContract: CONTRACT,
        scriptProvenance: PROVENANCE,
      }];
      await params.beforeLedgerAppend?.(accepted);
      return { accepted, rejected: [] };
    }) as never;
    const output = await runExclusiveScriptPhase({
      job,
      generationLockRoot: path.join(root, "locks"),
      scriptNumberStatePath: path.join(root, "script-numbers.json"),
      scriptReceiptsDir: path.join(root, "receipts"),
      scriptNumberFloor: 1,
      persistToJobRow: async (out) => {
        persisted.push(out);
      },
      integrationStyle: {
        enabled: true,
        weightsEnv: { [integrationStyleWeightsEnvKey("dapital")]: "receipt:1" },
      },
      deps: {
        ensureLedger: async () => undefined,
        provenanceIssues: () => [],
        generateScripts,
      },
    });
    assert.equal(output.contract.integrationStyle, "receipt");
    assert.equal(output.provenance.integrationStyle, "receipt");
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].contract.integrationStyle, "receipt");
    const receipt = JSON.parse(
      await readFile(path.join(root, "receipts", "job-style-1.json"), "utf8"),
    ) as { qualityContract: { integrationStyle?: string }; scriptProvenance: { integrationStyle?: string } };
    assert.equal(receipt.qualityContract.integrationStyle, "receipt");
    assert.equal(receipt.scriptProvenance.integrationStyle, "receipt");
  });
});

describe("forge feature export", () => {
  const artifact: ForgeArtifactSourceRow = {
    id: "artifact-1",
    variantId: "xlsx-1041-g05-test",
    companyId: "dapital",
    pipeline: "exclusive",
    batchId: "dapital:queue:2026-07-31",
    title: "dapital exclusive",
    filePath: "/renders/xlsx-1041-g05-test.mp4",
    durationSec: 31.2,
    qaStatus: "pass",
    gateScore: 92,
    metadata: null,
    sourceId: null,
    supersededBy: null,
    createdAt: "2026-07-31T01:00:00Z",
    updatedAt: "2026-07-31T01:00:00Z",
  };

  it("emits features.integration_style from the stamped contract_json", () => {
    const row = buildFeatureRow(artifact, {
      id: "job-style-1",
      pipeline: "exclusive",
      companyId: "dapital",
      scriptJson: { number: 1041, variantId: "xlsx-1041-g05-test" },
      contractJson: { version: "golden-v1", integrationStyle: "punchline" },
      selectedCharacterIds: null,
      remixSourceKey: null,
      batchDayKey: "2026-07-31",
    });
    assert.equal(row.features.integration_style, "punchline");
  });

  it("pre-flag rows export byte-identically (no integration_style key)", () => {
    const row = buildFeatureRow(artifact, {
      id: "job-legacy",
      pipeline: "exclusive",
      companyId: "dapital",
      scriptJson: { number: 1041, variantId: "xlsx-1041-g05-test" },
      contractJson: { version: "golden-v1" },
      selectedCharacterIds: null,
      remixSourceKey: null,
      batchDayKey: "2026-07-31",
    });
    assert.equal("integration_style" in row.features, false);
    assert.equal(extractIntegrationStyle(null, {}), null);
  });
});
