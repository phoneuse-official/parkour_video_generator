import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import type {
  ExclusiveVisualContract,
  ExclusiveVisualExpectation,
} from "../lib/exclusiveVisualContract";
import type { ExclusiveCurrentInventoryAssessmentOptions } from "../lib/exclusiveProductionInventory";
import type { ExclusiveScriptGenerationProvenance } from "../lib/exclusiveScriptProvenance";
import type { DapitalLibrarySlot } from "../lib/dapitalBrollLibrary";

let generatedDir = "";
let batchModule: typeof import("../lib/dapitalClientBatch");
let exclusiveVariantId: typeof import("../lib/exclusiveBatchWorkbook")["exclusiveVariantId"];
let artifactStore: typeof import("../lib/renderArtifactStore");
let classifyExclusiveVisualExpectation: typeof import("../lib/exclusiveVisualContract")["classifyExclusiveVisualExpectation"];
let exclusiveVisualContractDigest: typeof import("../lib/exclusiveVisualContract")["exclusiveVisualContractDigest"];
const TEST_CURRENT_AUTHORING_PLAN_VERSION = "semantic-gallery-first-v2" as const;
const TEST_LEGACY_AUTHORING_PLAN_VERSION = "dynamic-multi-ai-v1" as const;
const originalBatchEnvironment = {
  DAPITAL_SCRIPT_XLSX: process.env.DAPITAL_SCRIPT_XLSX,
  DAPITAL_RENDER_DIR: process.env.DAPITAL_RENDER_DIR,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  EXCLUSIVE_SCRIPT_GENERATION_MODEL: process.env.EXCLUSIVE_SCRIPT_GENERATION_MODEL,
  EXCLUSIVE_SCRIPT_REVIEW_MODEL: process.env.EXCLUSIVE_SCRIPT_REVIEW_MODEL,
  GENERATED_DIR: process.env.GENERATED_DIR,
  VPS_RENDER_SCHEDULER_STATE_PATH: process.env.VPS_RENDER_SCHEDULER_STATE_PATH,
};

before(async () => {
  generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-exclusive-batch-"));
  process.env.GENERATED_DIR = generatedDir;
  process.env.DAPITAL_SCRIPT_XLSX = path.join(generatedDir, "dapital-workbook.json");
  process.env.DAPITAL_RENDER_DIR = path.join(generatedDir, "renders");
  process.env.ANTHROPIC_BASE_URL = "https://vectorengine.ai/v1/messages";
  process.env.OPENAI_BASE_URL = "https://vectorengine.ai/v1";
  process.env.EXCLUSIVE_SCRIPT_GENERATION_MODEL = "claude-sonnet-5";
  process.env.EXCLUSIVE_SCRIPT_REVIEW_MODEL = "gpt-5.6-luna";
  process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(
    generatedDir,
    "history",
    "scheduler-test.json",
  );
  await mkdir(path.dirname(process.env.VPS_RENDER_SCHEDULER_STATE_PATH), { recursive: true });
  ({ classifyExclusiveVisualExpectation, exclusiveVisualContractDigest } = await import("../lib/exclusiveVisualContract"));
  batchModule = await import(`../lib/dapitalClientBatch.ts?exclusive-batch-test=${Date.now()}`);
  ({ exclusiveVariantId } = await import("../lib/exclusiveBatchWorkbook"));
  artifactStore = await import("../lib/renderArtifactStore");
});

after(async () => {
  await rm(generatedDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalBatchEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const VALID_DAPITAL_SCRIPT = `Stewie: My saved TOPIC note looks convincing until the original link disappears behind a crowded browser window.
Peter: I copied the bold sentence into my notebook while browser tabs hid behind the phone on my desk.
Stewie: That bright highlight preserved the wording but cropped the surrounding comments off my screen.
Peter: Yeah, I opened another tab because panic wanted more desk space beside my coffee.
Stewie: You rush the conclusion while the note, link, and comments sit in different windows.
Peter: Fair, careful reading felt inconvenient while the original paragraph waited underneath the screenshot.
Stewie: I stare at the cropped sentence while my notebook still leaves the question unanswered.
Peter: You finally reopen the original post and compare the wording with the saved note.
Stewie: Dapital helps me keep market posts together while I compare what they say.
Peter: Now I keep the link beside my note and mark what changed in the paragraph.
Stewie: Exactly, I compare the saved wording before trusting the loudest browser tab.
Peter: Comment ALPHA and I'll send you the best way to hop on.`;

const REJECTED_DAPITAL_SCRIPT = `Peter: The buy-hold-sell meme is a parade for whoever sells you the “!”.
Stewie: You just catch the green candle early and ride it today.
Peter: Your definition of early is watching the replay on fast-forward.
Stewie: Feeds always show the pump before the dump appears online.
Peter: The only thing you catch is someone else's bag on the “!”.
Stewie: So what, you just never trade because research feels boring.
Peter: Dapital brings scattered market conversations together so research context becomes easier to compare.
Stewie: That keeps my research honest instead of letting noise choose for me.
Peter: The viewer checks sources and decides what the surrounding conversation means.
Stewie: So I still verify the source before trusting the loudest market story.
Peter: A disciplined research workflow slows the jump from noise to conviction.
Stewie: Comment ALPHA and send me the signal checklist before loud posts distort research.`;

function scriptFor(topic: string): string {
  return VALID_DAPITAL_SCRIPT.replace("TOPIC", topic);
}

function scriptProvenanceFor(script: string): ExclusiveScriptGenerationProvenance {
  return {
    version: "exclusive-script-provenance-v1",
    scriptSha256: createHash("sha256").update(script).digest("hex"),
    writer: {
      provider: "anthropic-messages",
      model: "claude-sonnet-5",
      endpointOrigin: "https://vectorengine.ai",
      attempt: 1,
      completedAt: "2026-07-13T00:00:00.000Z",
    },
    reviewer: {
      provider: "openai-responses",
      model: "gpt-5.6-luna",
      endpointOrigin: "https://vectorengine.ai",
      attempt: 1,
      completedAt: "2026-07-13T00:00:01.000Z",
      pass: true,
    },
  };
}

const currentInventoryPassThrough: ExclusiveCurrentInventoryAssessmentOptions = {
  rebuildCurrentContract: async (params) => params.submittedContract as ExclusiveVisualContract,
};

function goldenReferenceForNumber(number: number): string {
  return `G${String(((number - 1) % 60) + 1).padStart(2, "0")}`;
}

function goldenAngle(number: number, title: string): string {
  return `${goldenReferenceForNumber(number)} — ${title}`;
}

const FIXTURE_CONCRETE_VISUAL = /\b(?:phone|screen|laptop|desk|room|call|meeting|interview|camera|headphones|post|headline|link|screenshot|chart|feed|timeline|group chat|message|notes?|tabs?|hand|face|eyes?|door|wall|map|office|calendar|microphone|keyboard|window|scroll|opens?|closes?|reads?|types?|stares?|points?|pauses?|sweats?|freezes?|scrolls?|clicks?|shows?|holds?|walks?|sits?|stands?)\b/i;
const FIXTURE_LEADING_REACTION = /^(?:bro|wait|nah|seriously|exactly|wild|cooked|panic|freeze|blank|sweat|no way|okay|fine|fair|bet|huh|that was useful)\b/i;
const FIXTURE_REACTION_QUESTION = /^(?:what|how|why|who|where|when)\b[^?]*\?\s*$/i;

function fixtureSlotForLine(params: {
  index: number;
  spokenText: string;
  expectation: ExclusiveVisualExpectation;
}): DapitalLibrarySlot {
  if (params.expectation === "cta") return "cta_card";
  if (params.expectation === "official_product") return "product_bridge";
  if (params.expectation === "literal_source") return "proof_source";
  if (params.index === 0) return "hook_graphic";
  if (
    !FIXTURE_CONCRETE_VISUAL.test(params.spokenText) &&
    (FIXTURE_LEADING_REACTION.test(params.spokenText) ||
      FIXTURE_REACTION_QUESTION.test(params.spokenText))
  ) {
    return "reaction_meme";
  }
  return "concept_visual";
}

function qualityContractFor(script: string, number = 1): ExclusiveVisualContract {
  const classifiedLines = script.split("\n").map((rawLine, index) => {
    const spokenText = rawLine.replace(/^(?:Peter|Stewie):\s*/i, "");
    const expectation = classifyExclusiveVisualExpectation({
      companyId: "dapital",
      text: spokenText,
      approvedCtaTokens: ["ALPHA", "FEED", "CREATOR", "PRIVATE", "TRADE"],
    });
    return {
      spokenText,
      expectation,
      slot: fixtureSlotForLine({ index, spokenText, expectation }),
    };
  });
  return {
    version: "golden-v1" as const,
    companyId: "dapital",
    referenceId: goldenReferenceForNumber(number),
    scriptSha256: createHash("sha256").update(script).digest("hex"),
    approved: true,
    errors: [],
    authoringPlanVersion: TEST_CURRENT_AUTHORING_PLAN_VERSION,
    lines: classifiedLines.map(({ spokenText, expectation, slot }, index) => {
      return {
        lineNumber: index + 1,
        spokenText,
        expectation,
        slot,
        visualIntent: `fixture: ${spokenText}`,
        ...(expectation === "official_product"
          ? { approvedFactId: "dapital.approved_live_product_truth" }
          : {}),
        ...(expectation === "literal_source"
          ? { sourceReceiptId: "fixture-source-receipt" }
          : {}),
        assetIds: [`fixture-asset-${index + 1}`],
        allowAiConcept: false,
      };
    }),
  };
}

function legacyQualityContractFor(script: string, number: number): ExclusiveVisualContract {
  return {
    ...qualityContractFor(script, number),
    authoringPlanVersion: TEST_LEGACY_AUTHORING_PLAN_VERSION,
    authoringAnchors: [
      {
        slot: "hook_graphic",
        clipId: "fixture-asset-1",
        scene: "saved note original link",
        matchTerms: ["saved", "note", "link"],
      },
      {
        slot: "concept_visual",
        clipId: "fixture-asset-2",
        scene: "notebook browser desk",
        matchTerms: ["notebook", "browser", "desk"],
      },
      {
        slot: "concept_visual",
        clipId: "fixture-asset-5",
        scene: "note link comments windows",
        matchTerms: ["note", "link", "comments", "windows"],
      },
    ],
  };
}

describe("exclusive client auto-resume selection", () => {
  it("keeps the contract digest stable across a JSON round-trip", () => {
    // The server digests its in-memory contract; the render CLI recomputes
    // over the JSON.parse(JSON.stringify(...)) copy from the HTTP response.
    // undefined-valued keys are dropped by JSON serialization, so they must
    // not contribute to the canonical digest either — a mismatch here fails
    // every exclusive contract preflight.
    const contract = {
      version: "golden-v1",
      companyId: "dapital",
      referenceId: "G01",
      scriptSha256: "a".repeat(64),
      approved: true,
      errors: [],
      authoringAnchors: undefined,
      lines: [{
        lineNumber: 1,
        spokenText: "line",
        expectation: "semantic",
        slot: "hook_graphic",
        visualIntent: "hook_graphic: line",
        assetIds: [],
        allowAiConcept: true,
        continuePreviousVisual: false,
        sourceReceipt: undefined,
      }],
    } as never;
    const roundTripped = JSON.parse(JSON.stringify(contract)) as never;
    assert.equal(
      exclusiveVisualContractDigest(contract),
      exclusiveVisualContractDigest(roundTripped),
    );
  });

  it("keeps Exclusive render concurrency server-authoritative at one", () => {
    const normalized = batchModule.normalizeClientBatchParams("dapital", {
      count: 3,
      renderConcurrency: 4,
    });
    assert.equal(normalized.limit, 3);
    assert.equal(normalized.renderConcurrency, 1);
    assert.equal(
      batchModule.durableExclusiveSchedulerRoot(
        "/opt/parkourforge-releases/22cf611c4c80e3ba2bad0edadd422daa71595e2d",
      ),
      "/opt/parkourforge-current",
      "durable run receipts must survive a release symlink switch",
    );
    assert.equal(
      batchModule.durableExclusiveSchedulerRoot("/srv/parkourforge-worktree"),
      "/srv/parkourforge-worktree",
    );
  });

  it("skips rendered work, reserves concurrent runs, and queues one idempotent supply run for a shortage", async () => {
    const {
      getClientBatchInventory,
      startClientBatchRun,
    } = batchModule;
    const outputDir = path.join(generatedDir, "renders");
    const workbookPath = path.join(generatedDir, "dapital-workbook.json");
    await mkdir(outputDir, { recursive: true });
    const topics = ["energy", "semiconductor", "currency", "shipping", "healthcare", "macro"];
    const rows = topics.map((topic, index) => ({
      number: index + 1,
      angle: goldenAngle(index + 1, `${topic} signal workflow`),
      script: scriptFor(topic),
      qualityContract: qualityContractFor(scriptFor(topic), index + 1),
      scriptProvenance: scriptProvenanceFor(scriptFor(topic)),
    })).concat({
      number: 7,
      angle: goldenAngle(7, "unsafe trading prediction"),
      script: REJECTED_DAPITAL_SCRIPT,
      qualityContract: qualityContractFor(REJECTED_DAPITAL_SCRIPT, 7),
      scriptProvenance: scriptProvenanceFor(REJECTED_DAPITAL_SCRIPT),
    });
    await writeFile(workbookPath, JSON.stringify({ scripts: rows }, null, 2));

    const alreadyRenderedVariant = exclusiveVariantId(rows[0]!.number, rows[0]!.angle);
    const readyVideoPath = path.join(outputDir, `dapital-${alreadyRenderedVariant}.mp4`);
    await writeFile(readyVideoPath, "existing-video");
    artifactStore.upsertRenderArtifact({
      id: "exclusive-ready-fixture-1",
      variantId: alreadyRenderedVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: alreadyRenderedVariant,
      title: "Ready fixture",
      filePath: readyVideoPath,
      qaStatus: "pass",
      gateScore: 92,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 0,
      metadata: {
        contractDigest: exclusiveVisualContractDigest(rows[0]!.qualityContract),
      },
    });
    const unscoredVariant = exclusiveVariantId(rows[1]!.number, rows[1]!.angle);
    await writeFile(path.join(outputDir, `dapital-${unscoredVariant}.mp4`), "unscored-video");

    const params = {
      clientId: "dapital",
      start: 60,
      limit: 2,
      renderConcurrency: 1,
      xlsxPath: workbookPath,
      coverImagePath: batchModule.defaultClientBatchParams("dapital").coverImagePath,
      outputDir,
      baseUrl: "http://127.0.0.1:3000",
    };
    const [first, second] = await Promise.all([
      startClientBatchRun(params, { inventoryAssessment: currentInventoryPassThrough }),
      startClientBatchRun(params, { inventoryAssessment: currentInventoryPassThrough }),
    ]);

    const firstIds = new Set(first.items?.map((item) => item.variantId) ?? []);
    const secondIds = new Set(second.items?.map((item) => item.variantId) ?? []);
    assert.equal(firstIds.size, 2);
    assert.equal(secondIds.size, 2);
    assert.equal([...firstIds].some((variantId) => secondIds.has(variantId)), false);
    assert.equal(firstIds.has(alreadyRenderedVariant), false);
    assert.equal(secondIds.has(alreadyRenderedVariant), false);
    assert.equal(firstIds.has(unscoredVariant) || secondIds.has(unscoredVariant), true,
      "a file on disk without authoritative readyToPost must remain eligible");
    assert.deepEqual(
      [...first.items ?? [], ...second.items ?? []].map((item) => item.number).sort((a, b) => a - b),
      [2, 3, 4, 5],
    );
    const reservedSelections = await Promise.all([first, second].map(async (run) =>
      JSON.parse(await readFile(run.paths.selectionPath!, "utf8")) as {
        scripts?: Array<{ number?: number; qualityContract?: ExclusiveVisualContract }>;
      }));
    for (const [index, run] of [first, second].entries()) {
      const persistedRun = JSON.parse(
        await readFile(path.join(run.paths.runDir!, "run.json"), "utf8"),
      ) as { items: Array<{ qualityContractDigest?: string }> };
      const selectionRows = reservedSelections[index]?.scripts ?? [];
      assert.deepEqual(
        persistedRun.items.map((item) => item.qualityContractDigest),
        selectionRows.map((row) => {
          assert.ok(row.qualityContract);
          return exclusiveVisualContractDigest(row.qualityContract);
        }),
        "fresh reservations must persist the exact selected visual contract digest",
      );
    }
    const selectedContract = reservedSelections
      .flatMap((selection) => selection.scripts ?? [])
      .find((row) => row.number === 2)?.qualityContract;
    assert.equal(selectedContract?.referenceId, "G02");

    const inventory = await getClientBatchInventory("dapital", params, currentInventoryPassThrough);
    assert.deepEqual(inventory, {
      total: 7,
      rendered: 1,
      reserved: 4,
      available: 1,
      invalid: 1,
    });

    const supplyRun = await startClientBatchRun(params, {
      requestKey: "supply-shortage-001",
      inventoryAssessment: currentInventoryPassThrough,
    });
    assert.equal(supplyRun.stage, "supplying-scripts");
    assert.equal(supplyRun.params.limit, 2, "requested render count must never be shortened");
    assert.equal(supplyRun.items?.length, 1);
    assert.equal(supplyRun.supply?.shortage, 1);
    assert.equal(supplyRun.supply?.completedCount, 0);
    assert.equal("schedulerTask" in supplyRun, false);
    assert.equal("preflightEvidence" in supplyRun, false);

    const internalManifestPath = path.join(supplyRun.paths.runDir!, "run.json");
    const originalManifestRaw = await readFile(internalManifestPath, "utf8");
    const originalSelectionRaw = await readFile(supplyRun.paths.selectionPath!, "utf8");
    const originalSupplyManifest = JSON.parse(originalManifestRaw) as {
      items: Array<{ qualityContractDigest?: string }>;
    };
    const originalSupplySelection = JSON.parse(originalSelectionRaw) as {
      scripts: Array<{ qualityContract?: ExclusiveVisualContract }>;
    };
    assert.ok(originalSupplySelection.scripts[0]?.qualityContract);
    assert.equal(
      originalSupplyManifest.items[0]?.qualityContractDigest,
      exclusiveVisualContractDigest(originalSupplySelection.scripts[0].qualityContract),
      "fresh supply reservations must persist the exact selected visual contract digest",
    );
    const missingSupplyDigestManifest = JSON.parse(originalManifestRaw) as {
      items: Array<{ qualityContractDigest?: string }>;
    };
    delete missingSupplyDigestManifest.items[0]?.qualityContractDigest;
    await writeFile(internalManifestPath, JSON.stringify(missingSupplyDigestManifest, null, 2));
    await assert.rejects(
      batchModule.runExclusiveBatchSupply(supplyRun.paths.runDir!),
      /no run-pinned visual quality contract digest/i,
      "the supply boundary must reject an unpinned reservation before provider work",
    );
    await writeFile(internalManifestPath, originalManifestRaw);
    type MutableProvenance = {
      scriptSha256: string;
      writer: { model: string; endpointOrigin: string };
      reviewer: { model: string; endpointOrigin: string };
    };
    const writePairedProvenanceMutation = async (
      mutate: (provenance: MutableProvenance) => void,
    ) => {
      const manifest = JSON.parse(originalManifestRaw) as {
        items: Array<{ scriptProvenance: MutableProvenance }>;
      };
      const selectionEvidence = JSON.parse(originalSelectionRaw) as {
        scripts: Array<{ scriptProvenance: MutableProvenance }>;
      };
      assert.ok(manifest.items[0]?.scriptProvenance);
      assert.ok(selectionEvidence.scripts[0]?.scriptProvenance);
      mutate(manifest.items[0].scriptProvenance);
      mutate(selectionEvidence.scripts[0].scriptProvenance);
      await writeFile(internalManifestPath, JSON.stringify(manifest, null, 2));
      await writeFile(supplyRun.paths.selectionPath!, JSON.stringify(selectionEvidence, null, 2));
    };

    const narrowedManifest = JSON.parse(originalManifestRaw) as {
      items: unknown[];
      supply: { availableAtStart: number; shortage: number };
    };
    const narrowedSelection = JSON.parse(originalSelectionRaw) as { scripts: unknown[] };
    narrowedManifest.items = [];
    narrowedManifest.supply.availableAtStart = 0;
    narrowedManifest.supply.shortage = 2;
    narrowedSelection.scripts = [];
    await writeFile(internalManifestPath, JSON.stringify(narrowedManifest, null, 2));
    await writeFile(supplyRun.paths.selectionPath!, JSON.stringify(narrowedSelection, null, 2));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", supplyRun.runId),
      /exact initial available inventory/i,
    );
    await writeFile(internalManifestPath, originalManifestRaw);
    await writeFile(supplyRun.paths.selectionPath!, originalSelectionRaw);

    await writePairedProvenanceMutation((provenance) => {
      provenance.scriptSha256 = "0".repeat(64);
    });
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", supplyRun.runId),
      /not bound to its run manifest evidence|valid model provenance receipt bound to this exact script/i,
    );
    await writeFile(internalManifestPath, originalManifestRaw);
    await writeFile(supplyRun.paths.selectionPath!, originalSelectionRaw);

    await writePairedProvenanceMutation((provenance) => {
      provenance.writer.model = "claude-legacy-unapproved";
      provenance.writer.endpointOrigin = "https://api.anthropic.com";
    });
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", supplyRun.runId),
      /current provider provenance.*does not match required/i,
    );
    await writeFile(internalManifestPath, originalManifestRaw);
    await writeFile(supplyRun.paths.selectionPath!, originalSelectionRaw);

    // A crash after the completed selection is durable but before run.json is
    // switched must leave the original supplying run readable and retryable.
    const renderingCandidatePath = path.join(supplyRun.paths.runDir!, "selection.rendering.json");
    await writeFile(renderingCandidatePath, originalSelectionRaw);
    const preSwitchRun = await batchModule.readClientBatchRun("dapital", supplyRun.runId);
    assert.equal(preSwitchRun.stage, "supplying-scripts");
    assert.equal(preSwitchRun.paths.selectionPath, supplyRun.paths.selectionPath);
    await rm(renderingCandidatePath);
    const batchSource = await readFile(
      path.resolve(import.meta.dirname, "../lib/dapitalClientBatch.ts"),
      "utf8",
    );
    const renderingSelectionPublish = batchSource.indexOf("await writeJsonAtomic(renderingSelectionPath");
    const renderingManifestSwitch = batchSource.indexOf(
      "await writeRunJson(runDir, run)",
      renderingSelectionPublish,
    );
    const renderingItemsRebuilt = batchSource.indexOf(
      "items: selected.map(batchItemFromRow)",
      renderingSelectionPublish,
    );
    assert.ok(renderingSelectionPublish >= 0 && renderingManifestSwitch > renderingSelectionPublish,
      "the immutable completed selection must be durable before run.json switches to it");
    assert.ok(
      renderingItemsRebuilt > renderingSelectionPublish &&
        renderingItemsRebuilt < renderingManifestSwitch,
      "the two-stage transition must pin final selection contracts before run.json switches to them",
    );

    const normalManifestPath = path.join(first.paths.runDir!, "run.json");
    const normalManifestRaw = await readFile(normalManifestPath, "utf8");
    const normalSelectionRaw = await readFile(first.paths.selectionPath!, "utf8");
    const normalManifest = JSON.parse(normalManifestRaw) as {
      items: Array<{ scriptProvenance: MutableProvenance }>;
    };
    const normalSelection = JSON.parse(normalSelectionRaw) as {
      scripts: Array<{ scriptProvenance: MutableProvenance }>;
    };
    assert.ok(normalManifest.items[0]?.scriptProvenance);
    assert.ok(normalSelection.scripts[0]?.scriptProvenance);
    normalManifest.items[0].scriptProvenance.writer.model = "claude-legacy-unapproved";
    normalSelection.scripts[0].scriptProvenance.writer.model = "claude-legacy-unapproved";
    await writeFile(normalManifestPath, JSON.stringify(normalManifest, null, 2));
    await writeFile(first.paths.selectionPath!, JSON.stringify(normalSelection, null, 2));
    await assert.rejects(
      batchModule.runExclusiveBatchRender(first.paths.runDir!),
      /current provider provenance.*does not match required/i,
      "the scheduler wrapper must reject stale provenance before entering the render CLI",
    );
    await writeFile(normalManifestPath, normalManifestRaw);
    await writeFile(first.paths.selectionPath!, normalSelectionRaw);

    const missingNormalDigestManifest = JSON.parse(normalManifestRaw) as {
      items: Array<{ qualityContractDigest?: string }>;
    };
    delete missingNormalDigestManifest.items[0]?.qualityContractDigest;
    await writeFile(normalManifestPath, JSON.stringify(missingNormalDigestManifest, null, 2));
    await assert.rejects(
      batchModule.runExclusiveBatchRender(first.paths.runDir!),
      /no run-pinned visual quality contract digest/i,
      "the render boundary must reject an unpinned reservation before entering the render CLI",
    );
    await writeFile(normalManifestPath, normalManifestRaw);

    const contractMutatedSelection = JSON.parse(normalSelectionRaw) as {
      scripts: Array<{ qualityContract: ExclusiveVisualContract }>;
    };
    assert.ok(contractMutatedSelection.scripts[0]?.qualityContract);
    contractMutatedSelection.scripts[0].qualityContract = {
      ...contractMutatedSelection.scripts[0].qualityContract,
      referenceId: `${contractMutatedSelection.scripts[0].qualityContract.referenceId}-replaced`,
    };
    await writeFile(
      first.paths.selectionPath!,
      JSON.stringify(contractMutatedSelection, null, 2),
    );
    await assert.rejects(
      batchModule.runExclusiveBatchRender(first.paths.runDir!),
      /not bound to its run manifest evidence/i,
      "a reservation must reject a replacement visual contract before entering the render CLI",
    );
    await writeFile(first.paths.selectionPath!, normalSelectionRaw);

    const idempotentRetry = await startClientBatchRun(params, {
      requestKey: "supply-shortage-001",
      inventoryAssessment: currentInventoryPassThrough,
    });
    assert.equal(idempotentRetry.runId, supplyRun.runId);
    await assert.rejects(
      startClientBatchRun(params, {
        requestKey: "supply-shortage-002",
        inventoryAssessment: currentInventoryPassThrough,
      }),
      /different idempotency key.*unpersisted key alias/i,
    );

    const inventoryAfterRejection = await getClientBatchInventory(
      "dapital",
      params,
      currentInventoryPassThrough,
    );
    assert.deepEqual(inventoryAfterRejection, {
      ...inventory,
      reserved: 5,
      available: 0,
    });
    const scheduler = JSON.parse(await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8")) as {
      tasks?: Array<{
        id?: string;
        command?: string;
        uniqueKey?: string;
        status?: string;
        resourceUnits?: number;
        priority?: number;
      }>;
    };
    assert.equal(scheduler.tasks?.length, 3);
    const supplyTask = scheduler.tasks?.find((task) => task.id === supplyRun.schedulerTaskId);
    assert.equal(supplyTask?.uniqueKey, "exclusive-supply:dapital");
    assert.equal(supplyTask?.status, "queued");
    assert.equal(supplyTask?.resourceUnits, 8, "an Exclusive supply+render task must reserve the whole VPS render budget");
    assert.equal(supplyTask?.priority, 90, "Dapital must win when both Exclusive clients are queued");
    assert.match(supplyTask?.command ?? "", /--run-supply=/);
    assert.doesNotMatch(supplyTask?.command ?? "", /scripts\/generate-scripts\.ts/);
    assert.match(
      supplyTask?.command ?? "",
      /Exclusive batch runner exited 0 without a non-empty regular result manifest/,
      "a zero-exit runner must not become completed without result evidence",
    );
    assert.match(supplyTask?.command ?? "", /\[ ! -f '[^']+\/results\.json' \]/);
    assert.match(supplyTask?.command ?? "", /\[ -L '[^']+\/results\.json' \]/);
    assert.match(supplyTask?.command ?? "", /\[ ! -s '[^']+\/results\.json' \]/);
    assert.ok(
      (supplyTask?.command ?? "").indexOf("completed-at.txt") <
        (supplyTask?.command ?? "").lastIndexOf("exit-code.txt"),
      "the exit receipt must be the final durable terminal receipt",
    );
    assert.match(supplyRun.logTail, /Supplying scripts/);
    const normalTasks = scheduler.tasks?.filter((task) => task.id !== supplyRun.schedulerTaskId) ?? [];
    assert.ok(normalTasks.every((task) => /--run-batch=/.test(task.command ?? "")),
      "normal batches must revalidate their durable run before entering the render CLI");
    assert.ok(normalTasks.every((task) => !/cli-render-batch\.ts/.test(task.command ?? "")),
      "the scheduler must never bypass the strict run-state execution boundary");

    const preflightLog = await readFile(supplyRun.paths.logPath, "utf8");
    const preflightWorkbook = await readFile(workbookPath, "utf8");
    const removeSupplySchedulerTask = async () => {
      const state = JSON.parse(
        await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"),
      ) as {
        version: 1;
        updatedAt: string;
        tasks: Array<{ id: string }>;
        events: Array<{ taskId?: string }>;
      };
      await writeFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, JSON.stringify({
        ...state,
        updatedAt: new Date().toISOString(),
        tasks: state.tasks.filter((task) => task.id !== supplyRun.schedulerTaskId),
        events: state.events.filter((event) => event.taskId !== supplyRun.schedulerTaskId),
      }, null, 2));
    };

    // Simulate a process crash after the versioned run manifest became
    // durable but before scheduler enqueue. The exact same request key may
    // restore only the same prebuilt task and must not touch the workbook.
    await removeSupplySchedulerTask();
    const reconciled = await startClientBatchRun(params, {
      requestKey: "supply-shortage-001",
      inventoryAssessment: currentInventoryPassThrough,
    });
    assert.equal(reconciled.runId, supplyRun.runId);
    const schedulerAfterReconcile = JSON.parse(
      await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"),
    ) as { tasks?: Array<{ id?: string }> };
    assert.equal(
      schedulerAfterReconcile.tasks?.filter((task) => task.id === supplyRun.schedulerTaskId).length,
      1,
    );
    assert.equal(await readFile(workbookPath, "utf8"), preflightWorkbook);
    await assert.rejects(readFile(path.join(supplyRun.paths.runDir, "script-supply")), /ENOENT/);

    // Any start/transaction/output ambiguity keeps the orphan fail-closed and
    // leaves both scheduler state and paid-source workbook untouched.
    await removeSupplySchedulerTask();
    await writeFile(supplyRun.paths.logPath, `${preflightLog}ambiguous-start-evidence\n`);
    await assert.rejects(
      startClientBatchRun(params, {
        requestKey: "supply-shortage-001",
        inventoryAssessment: currentInventoryPassThrough,
      }),
      /preflight evidence changed.*refusing scheduler resubmission/i,
    );
    const schedulerAfterAmbiguity = JSON.parse(
      await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"),
    ) as { tasks?: Array<{ id?: string }> };
    assert.equal(schedulerAfterAmbiguity.tasks?.some((task) => task.id === supplyRun.schedulerTaskId), false);
    assert.equal(await readFile(workbookPath, "utf8"), preflightWorkbook);

    // Restore the exact preflight bytes so the remainder of this fixture can
    // prove the terminal same-key response-loss behavior as before.
    await writeFile(supplyRun.paths.logPath, preflightLog);
    await startClientBatchRun(params, {
      requestKey: "supply-shortage-001",
      inventoryAssessment: currentInventoryPassThrough,
    });

    // Even after the original task is terminal, a response-loss retry with
    // its persisted key must resolve to the old run and never enqueue spend.
    await writeFile(supplyRun.paths.exitCodePath, "0\n");
    await writeFile(supplyRun.paths.completedAtPath, new Date().toISOString());
    const falseZeroExit = await batchModule.readClientBatchRun("dapital", supplyRun.runId);
    assert.equal(falseZeroExit.exitCode, 0);
    assert.equal(falseZeroExit.status, "failed",
      "exit 0 without a completed supply transition and exact ready outputs must fail closed");
    const completedRetry = await startClientBatchRun(params, {
      requestKey: "supply-shortage-001",
      inventoryAssessment: currentInventoryPassThrough,
    });
    assert.equal(completedRetry.runId, supplyRun.runId);
    assert.equal(completedRetry.status, "failed");
    const schedulerAfterCompletedRetry = JSON.parse(
      await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"),
    ) as { tasks?: unknown[] };
    assert.equal(schedulerAfterCompletedRetry.tasks?.length, 3);

    const runManifestPath = path.join(supplyRun.paths.runDir, "run.json");
    const validRunManifestRaw = await readFile(runManifestPath, "utf8");
    const validRunManifest = JSON.parse(validRunManifestRaw) as {
      items: Array<{
        qualityContractDigest?: string;
        scriptProvenance: { reviewer: Record<string, unknown> };
      }>;
      outputs: unknown[];
    };
    const schedulerBeforeCorruptionChecks = await readFile(
      process.env.VPS_RENDER_SCHEDULER_STATE_PATH!,
      "utf8",
    );
    const assertManifestRejectedWithoutSideEffects = async (
      value: unknown,
      pattern: RegExp,
    ) => {
      const corruptedRaw = JSON.stringify(value, null, 2);
      await writeFile(runManifestPath, corruptedRaw);
      await assert.rejects(
        batchModule.readClientBatchRun("dapital", supplyRun.runId),
        pattern,
      );
      assert.equal(await readFile(runManifestPath, "utf8"), corruptedRaw);
      assert.equal(
        await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"),
        schedulerBeforeCorruptionChecks,
      );
    };
    await assertManifestRejectedWithoutSideEffects({
      ...validRunManifest,
      items: validRunManifest.items.map((item, index) => index === 0
        ? {
            ...item,
            scriptProvenance: {
              ...item.scriptProvenance,
              reviewer: { ...item.scriptProvenance.reviewer, unexpected: "field" },
            },
          }
        : item),
    }, /openai-responses receipt contains unsupported field unexpected/i);
    await assertManifestRejectedWithoutSideEffects({
      ...validRunManifest,
      items: validRunManifest.items.map((item, index) => index === 0
        ? { ...item, qualityContractDigest: "NOT-A-DIGEST" }
        : item),
    }, /item 0 has an invalid visual quality contract digest/i);
    await assertManifestRejectedWithoutSideEffects({
      ...validRunManifest,
      outputs: [{
        number: supplyRun.items![0]!.number,
        contractDigest: "NOT-A-DIGEST",
        publishAuthority: { readyToPost: false, qaStatus: "unscored", gateScore: null },
      }],
    }, /output 0 contract digest is invalid/i);
    await writeFile(runManifestPath, validRunManifestRaw);

    const readyResults = [];
    for (const item of first.items ?? []) {
      const source = rows.find((row) => row.number === item.number);
      assert.ok(source);
      const contractDigest = exclusiveVisualContractDigest(source.qualityContract);
      const videoPath = path.join(outputDir, `dapital-${item.variantId}.mp4`);
      await writeFile(videoPath, `ready-${item.variantId}`);
      artifactStore.upsertRenderArtifact({
        id: `exclusive-ready-completion-${item.variantId}`,
        variantId: item.variantId,
        companyId: "dapital",
        pipeline: "exclusive",
        role: "render",
        groupId: first.runId,
        title: item.angle,
        filePath: videoPath,
        qaStatus: "pass",
        gateScore: 92,
        gateDecision: "pass",
        readyToPost: true,
        repairRound: 0,
        metadata: { contractDigest },
      });
      readyResults.push({
        number: item.number,
        variantId: item.variantId,
        status: "done",
        outputPath: videoPath,
        qaStatus: "pass",
        gateScore: 92,
        publishReady: true,
        contractDigest,
      });
    }
    await writeFile(first.paths.resultManifestPath!, JSON.stringify({ results: readyResults }));
    await writeFile(first.paths.completedAtPath, new Date().toISOString());
    await writeFile(first.paths.exitCodePath, "0\n");
    const evidenceComplete = await batchModule.readClientBatchRun("dapital", first.runId);
    assert.equal(evidenceComplete.status, "completed");
    assert.equal(evidenceComplete.outputs.length, first.params.limit);
    assert.ok(evidenceComplete.outputs.every((output) => output.publishAuthority.readyToPost));
  });

  it("keeps current client controls available when one historical run uses an old workbook", async () => {
    const batchRoot = path.join(generatedDir, "history", "exclusive-client-batches", "dapital");
    const entries = await readdir(batchRoot);
    let selectedRunId = "";
    for (const entry of entries) {
      try {
        await batchModule.readClientBatchRun("dapital", entry);
        selectedRunId = entry;
        break;
      } catch {
        // Pick the first currently readable receipt; malformed receipts are
        // covered separately and must continue to fail closed.
      }
    }
    assert.ok(selectedRunId, "the fixture should have at least one readable run receipt");

    const manifestPath = path.join(batchRoot, selectedRunId, "run.json");
    const exitCodePath = path.join(batchRoot, selectedRunId, "exit-code.txt");
    const completedAtPath = path.join(batchRoot, selectedRunId, "completed-at.txt");
    const original = await readFile(manifestPath, "utf8");
    const originalExitCode = await readFile(exitCodePath, "utf8").catch(() => null);
    const originalCompletedAt = await readFile(completedAtPath, "utf8").catch(() => null);
    const stale = JSON.parse(original) as { params: { xlsxPath: string } };
    stale.params.xlsxPath = path.join(generatedDir, "retired-dapital-workbook.json");
    await writeFile(manifestPath, JSON.stringify(stale, null, 2));
    await writeFile(exitCodePath, "1");
    await writeFile(completedAtPath, "2026-07-13T14:23:00Z\n");
    try {
      await assert.rejects(
        batchModule.readClientBatchRun("dapital", selectedRunId),
        /incompatible with the current server-owned client workbook/i,
      );
      const inventory = await batchModule.getClientBatchInventory("dapital");
      assert.equal(typeof inventory.available, "number");
      const runs = await batchModule.listClientBatchRuns("dapital");
      assert.equal(runs.some((run) => run.runId === selectedRunId), false);
    } finally {
      await writeFile(manifestPath, original);
      if (originalExitCode === null) {
        await rm(exitCodePath, { force: true });
      } else {
        await writeFile(exitCodePath, originalExitCode);
      }
      if (originalCompletedAt === null) {
        await rm(completedAtPath, { force: true });
      } else {
        await writeFile(completedAtPath, originalCompletedAt);
      }
    }
  });

  it("treats a validated ready repair as consuming its original workbook variant", async () => {
    const workbookPath = process.env.DAPITAL_SCRIPT_XLSX!;
    const outputDir = process.env.DAPITAL_RENDER_DIR!;
    const number = 501;
    const angle = goldenAngle(number, "ready repair inventory lineage");
    const script = scriptFor("ready repair inventory lineage");
    const qualityContract = qualityContractFor(script, number);
    const contractDigest = exclusiveVisualContractDigest(qualityContract);
    const baseVariant = exclusiveVariantId(number, angle);
    const repairVariant = `${baseVariant}-repair1`;
    const baseArtifactId = `exclusive:dapital:${baseVariant}`;
    const repairArtifactId = `exclusive:dapital:${repairVariant}`;
    const repairPath = path.join(outputDir, `dapital-${repairVariant}.mp4`);
    await mkdir(outputDir, { recursive: true });
    await writeFile(workbookPath, JSON.stringify({
      scripts: [{
        number,
        angle,
        script,
        qualityContract,
        scriptProvenance: scriptProvenanceFor(script),
      }],
    }));
    artifactStore.upsertRenderArtifact({
      id: baseArtifactId,
      variantId: baseVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: angle,
      filePath: path.join(outputDir, `dapital-${baseVariant}.quarantined.mp4`),
      qaStatus: "repair",
      gateScore: 72,
      gateDecision: "repair",
      readyToPost: false,
      repairRound: 0,
      metadata: { contractDigest },
    });
    await writeFile(repairPath, "validated-ready-repair");
    artifactStore.upsertRenderArtifact({
      id: repairArtifactId,
      variantId: repairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: baseArtifactId,
      groupId: "exclusive:dapital",
      title: angle,
      filePath: repairPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest },
    });
    artifactStore.markArtifactSuperseded(baseArtifactId, repairArtifactId);

    const inventory = await batchModule.getClientBatchInventory(
      "dapital",
      { count: 1 },
      currentInventoryPassThrough,
    );
    assert.deepEqual(inventory, {
      total: 1,
      rendered: 1,
      reserved: 0,
      available: 0,
      invalid: 0,
    });
  });

  it("plans bounded chunks and treats partial script output as a hard failure", () => {
    assert.deepEqual(batchModule.planExclusiveSupplyChunks(0), []);
    assert.deepEqual(batchModule.planExclusiveSupplyChunks(1), [1]);
    assert.deepEqual(batchModule.planExclusiveSupplyChunks(8), [3, 3, 2]);
    assert.deepEqual(batchModule.planExclusiveSupplyChunks(60), Array(20).fill(3));
    assert.ok(batchModule.validateExclusiveSupplyRows("dapital", [], 3)
      .some((issue) => /0\/3 required scripts/.test(issue)));
  });

  it("rejects missing, wrong-model, and non-Vector supply provenance before commit", () => {
    const script = scriptFor("new supply provenance gate");
    const baseRow = {
      number: 801,
      angle: goldenAngle(801, "new supply provenance gate"),
      script,
      qualityContract: qualityContractFor(script, 801),
      scriptProvenance: scriptProvenanceFor(script),
    };
    const validIssues = batchModule.validateExclusiveSupplyRows("dapital", [baseRow], 1);
    assert.ok(!validIssues.some((issue) => /provenance|model|endpoint origin/i.test(issue)), validIssues.join("; "));

    const wrongAngleIssues = batchModule.validateExclusiveSupplyRows("dapital", [{
      ...baseRow,
      angle: goldenAngle(802, "wrong reserved angle"),
    }], 1);
    assert.match(wrongAngleIssues.join(" "), /angle must begin with reserved reference G21/i);

    const wrongNumberIssues = batchModule.validateExclusiveSupplyRows("dapital", [{
      ...baseRow,
      number: 802,
    }], 1);
    assert.match(wrongNumberIssues.join(" "), /contract reference G21 does not match reserved reference G22/i);

    const missingIssues = batchModule.validateExclusiveSupplyRows(
      "dapital",
      [{ ...baseRow, scriptProvenance: undefined }],
      1,
    );
    assert.match(missingIssues.join(" "), /valid model provenance receipt/i);

    const wrongModelIssues = batchModule.validateExclusiveSupplyRows("dapital", [{
      ...baseRow,
      scriptProvenance: {
        ...baseRow.scriptProvenance,
        writer: { ...baseRow.scriptProvenance.writer, model: "claude-legacy-unapproved" },
      },
    }], 1);
    assert.match(wrongModelIssues.join(" "), /does not match required claude-sonnet-5/i);

    const nonVectorIssues = batchModule.validateExclusiveSupplyRows("dapital", [{
      ...baseRow,
      scriptProvenance: {
        ...baseRow.scriptProvenance,
        writer: { ...baseRow.scriptProvenance.writer, endpointOrigin: "https://api.anthropic.com" },
        reviewer: { ...baseRow.scriptProvenance.reviewer, endpointOrigin: "https://api.openai.com" },
      },
    }], 1);
    assert.match(nonVectorIssues.join(" "), /does not match required https:\/\/vectorengine\.ai/i);
  });

  it("accepts zero-AI gallery-first authority and rejects missing or legacy plan markers", async () => {
    const {
      assessCurrentExclusiveProductionInventory,
      exclusiveProductionInventoryRowIssues,
    } = await import("../lib/exclusiveProductionInventory");
    const script = scriptFor("explicit authority marker");
    const qualityContract = qualityContractFor(script, 1);
    const row = {
      number: 1,
      angle: goldenAngle(1, "explicit authority marker"),
      script,
      qualityContract,
      scriptProvenance: scriptProvenanceFor(script),
    };

    const currentIssues = exclusiveProductionInventoryRowIssues("dapital", row);
    assert.equal(qualityContract.lines.filter((line) => line.allowAiConcept).length, 0);
    assert.equal(qualityContract.authoringAnchors, undefined);
    assert.doesNotMatch(
      currentIssues.join(" "),
      /requires explicit semantic-gallery-first-v2|requires exactly 12 dialogue lines/i,
    );
    assert.match(
      exclusiveProductionInventoryRowIssues("dapital", {
        ...row,
        qualityContract: {
          ...qualityContract,
          authoringPlanVersion: undefined,
        },
      }).join(" "),
      /requires explicit semantic-gallery-first-v2 authoring authority/i,
    );

    assert.match(
      exclusiveProductionInventoryRowIssues("dapital", {
        ...row,
        qualityContract: legacyQualityContractFor(script, 1),
      }).join(" "),
      /requires explicit semantic-gallery-first-v2 authoring authority/i,
      "explicit dynamic-multi-ai-v1 history must not enter current production",
    );

    const elevenLineScript = script.split("\n").slice(0, -1).join("\n");
    assert.match(
      exclusiveProductionInventoryRowIssues("dapital", {
        ...row,
        script: elevenLineScript,
        qualityContract: qualityContractFor(elevenLineScript, 1),
        scriptProvenance: scriptProvenanceFor(elevenLineScript),
      }).join(" "),
      /requires exactly 12 dialogue lines/i,
    );

    const rebuiltWithoutMarker = await assessCurrentExclusiveProductionInventory(
      "dapital",
      [row],
      {
        rebuildCurrentContract: async (params) => ({
          ...(params.submittedContract as ExclusiveVisualContract),
          authoringPlanVersion: undefined,
        }),
      },
    );
    assert.equal(rebuiltWithoutMarker.producible, 0);
    assert.match(
      rebuiltWithoutMarker.rejected[0]?.issues.join(" ") ?? "",
      /exact same-reference semantic visual authority|semantic-gallery-first-v2 authoring authority|authoring plan/i,
    );
  });

  it("preserves current gallery-first authority, excludes explicit legacy-v1 rows, and auto-supplies the exact shortage", async () => {
    const batchRoot = path.join(generatedDir, "history", "exclusive-client-batches", "dapital");
    await rm(batchRoot, { recursive: true, force: true });
    await writeFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      tasks: [],
      events: [],
    }));

    const outputDir = process.env.DAPITAL_RENDER_DIR!;
    const workbookPath = process.env.DAPITAL_SCRIPT_XLSX!;
    await mkdir(outputDir, { recursive: true });
    const validScript = scriptFor("metals");
    const missingScript = scriptFor("agriculture");
    const malformedScript = scriptFor("insurance");
    const misboundScript = scriptFor("logistics");
    const currentAssetGapScript = scriptFor("current asset gap");
    const wrongModelScript = scriptFor("wrong model receipt");
    const nonVectorScript = scriptFor("non vector receipt");
    const legacyV1Script = scriptFor("explicit legacy v1 authority");
    const historicalContract = qualityContractFor(validScript, 101);
    const historicalRows = [
      {
        number: 101,
        angle: goldenAngle(101, "current gallery-first contract"),
        script: validScript,
        qualityContract: historicalContract,
        scriptProvenance: scriptProvenanceFor(validScript),
      },
      {
        number: 102,
        angle: goldenAngle(102, "legacy without contract"),
        script: missingScript,
        scriptProvenance: scriptProvenanceFor(missingScript),
      },
      {
        number: 103,
        angle: goldenAngle(103, "malformed contract"),
        script: malformedScript,
        qualityContract: { approved: true },
        scriptProvenance: scriptProvenanceFor(malformedScript),
      },
      {
        number: 104,
        angle: goldenAngle(104, "contract bound to another script"),
        script: misboundScript,
        qualityContract: qualityContractFor(validScript, 104),
        scriptProvenance: scriptProvenanceFor(misboundScript),
      },
      {
        number: 105,
        angle: goldenAngle(105, "structurally valid but unavailable current assets"),
        script: currentAssetGapScript,
        qualityContract: qualityContractFor(currentAssetGapScript, 105),
        scriptProvenance: scriptProvenanceFor(currentAssetGapScript),
      },
      {
        number: 106,
        angle: goldenAngle(106, "structurally valid but wrong writer receipt"),
        script: wrongModelScript,
        qualityContract: qualityContractFor(wrongModelScript, 106),
        scriptProvenance: {
          ...scriptProvenanceFor(wrongModelScript),
          writer: {
            ...scriptProvenanceFor(wrongModelScript).writer,
            model: "claude-legacy-unapproved",
          },
        },
      },
      {
        number: 107,
        angle: goldenAngle(107, "structurally valid but old non-Vector receipt"),
        script: nonVectorScript,
        qualityContract: qualityContractFor(nonVectorScript, 107),
        scriptProvenance: {
          ...scriptProvenanceFor(nonVectorScript),
          writer: {
            ...scriptProvenanceFor(nonVectorScript).writer,
            endpointOrigin: "https://api.anthropic.com",
          },
          reviewer: {
            ...scriptProvenanceFor(nonVectorScript).reviewer,
            endpointOrigin: "https://api.openai.com",
          },
        },
      },
      {
        number: 108,
        angle: goldenAngle(108, "explicit legacy-v1 contract"),
        script: legacyV1Script,
        qualityContract: legacyQualityContractFor(legacyV1Script, 108),
        scriptProvenance: scriptProvenanceFor(legacyV1Script),
      },
    ];
    await writeFile(workbookPath, JSON.stringify({ scripts: historicalRows }, null, 2));
    const originalWorkbook = await readFile(workbookPath, "utf8");
    const params = {
      clientId: "dapital",
      start: 1,
      limit: 5,
      renderConcurrency: 1,
      xlsxPath: workbookPath,
      coverImagePath: batchModule.defaultClientBatchParams("dapital").coverImagePath,
      outputDir,
      baseUrl: "http://127.0.0.1:3000",
    };
    let currentInventoryRebuilds = 0;
    const currentInventoryAssessment: ExclusiveCurrentInventoryAssessmentOptions = {
      rebuildCurrentContract: async (rebuildParams) => {
        currentInventoryRebuilds += 1;
        if (rebuildParams.script === currentAssetGapScript) {
          throw new Error("approved current asset inventory cannot form a contract");
        }
        const submitted = rebuildParams.submittedContract as ExclusiveVisualContract;
        assert.ok(submitted);
        assert.equal(submitted.authoringAnchors, undefined);
        return {
          ...submitted,
          lines: submitted.lines.map((line, index) => index === 0
            ? line
            : index === 3
              ? { ...line, assetIds: ["current-approved-asset-line-4"] }
            : line),
        };
      },
    };
    const { assessCurrentExclusiveProductionInventory } = await import(
      "../lib/exclusiveProductionInventory"
    );
    const { readExclusiveScriptWorkbook } = await import("../lib/exclusiveBatchWorkbook");
    const directAssessment = await assessCurrentExclusiveProductionInventory(
      "dapital",
      await readExclusiveScriptWorkbook(workbookPath),
      currentInventoryAssessment,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 105)?.issues.join(" ") ?? "",
      /current server asset inventory assessment failed: approved current asset inventory cannot form a contract/i,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 106)?.issues.join(" ") ?? "",
      /claude-legacy-unapproved does not match required claude-sonnet-5/i,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 107)?.issues.join(" ") ?? "",
      /endpoint origin https:\/\/api\.anthropic\.com does not match required https:\/\/vectorengine\.ai/i,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 102)?.issues.join(" ") ?? "",
      /visual quality contract.*required/i,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 104)?.issues.join(" ") ?? "",
      /does not match the script text/i,
    );
    assert.match(
      directAssessment.rejected.find((row) => row.number === 108)?.issues.join(" ") ?? "",
      /requires explicit semantic-gallery-first-v2 authoring authority/i,
    );
    assert.deepEqual(
      directAssessment.producibleRows.map((row) => row.number),
      [101],
      `only an exact script-bound current gallery-first authority is eligible: ${JSON.stringify(directAssessment.rejected)}`,
    );

    assert.deepEqual(await batchModule.getClientBatchInventory(
      "dapital",
      params,
      currentInventoryAssessment,
    ), {
      total: 8,
      rendered: 0,
      reserved: 0,
      available: 1,
      invalid: 7,
    });
    const run = await batchModule.startClientBatchRun(params, {
      requestKey: "contract-shortage-001",
      inventoryAssessment: currentInventoryAssessment,
    });
    assert.equal(run.stage, "supplying-scripts");
    assert.equal(run.items?.length, 1);
    assert.deepEqual(run.items?.map((item) => item.number), [101]);
    assert.equal(run.supply?.shortage, 4);
    assert.equal(await readFile(workbookPath, "utf8"), originalWorkbook,
      "queueing auto-supply must preserve every historical workbook row");

    const selection = JSON.parse(await readFile(run.paths.selectionPath!, "utf8")) as {
      scripts?: Array<{
        number: number;
        qualityContract?: ExclusiveVisualContract;
        scriptProvenance?: ExclusiveScriptGenerationProvenance;
      }>;
    };
    assert.deepEqual(selection.scripts?.map((row) => row.number), [101]);
    assert.ok(selection.scripts?.every((row) => row.qualityContract?.scriptSha256 ===
      createHash("sha256").update(historicalRows.find((source) => source.number === row.number)!.script).digest("hex")));
    const selectedContract = selection.scripts?.[0]?.qualityContract;
    assert.ok(selectedContract);
    assert.deepEqual(selectedContract.lines[3]?.assetIds, ["current-approved-asset-line-4"]);
    assert.equal(selectedContract.authoringAnchors, undefined);
    assert.equal(
      selectedContract.authoringPlanVersion,
      TEST_CURRENT_AUTHORING_PLAN_VERSION,
    );
    assert.notEqual(
      exclusiveVisualContractDigest(selectedContract),
      exclusiveVisualContractDigest(historicalContract),
      "the reserved selection must use current rebuilt authority, not the historical digest",
    );
    assert.deepEqual(
      selection.scripts?.[0]?.scriptProvenance,
      scriptProvenanceFor(validScript),
      "refreshing the contract must preserve the SHA-bound writer/reviewer receipt",
    );
    assert.deepEqual(
      run.items?.[0]?.scriptProvenance,
      scriptProvenanceFor(validScript),
      "the public run item must retain the exact provider-route receipt",
    );
    assert.equal(currentInventoryRebuilds, 6,
      "direct check, inventory preview, and reservation rebuild only provenance-valid current rows");

    const reservedItem = run.items?.[0];
    assert.ok(reservedItem);
    const readyVideoPath = path.join(run.params.outputDir, `dapital-${reservedItem.variantId}.mp4`);
    await mkdir(path.dirname(readyVideoPath), { recursive: true });
    await writeFile(readyVideoPath, "real-batch-output");
    const selectedDigest = exclusiveVisualContractDigest(selectedContract);
    const manifestResult = {
      number: reservedItem.number,
      variantId: reservedItem.variantId,
      status: "done",
      outputPath: readyVideoPath,
      qaStatus: "pass",
      gateScore: 91,
      publishReady: true,
    };
    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [manifestResult],
    }));
    const missingDigest = await batchModule.readClientBatchRun("dapital", run.runId);
    assert.equal(missingDigest.outputs[0]?.publishAuthority.readyToPost, false);
    assert.equal(missingDigest.outputs[0]?.videoPath, undefined);
    assert.match(missingDigest.outputs[0]?.error ?? "", /missing its authoritative contract digest/i);

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        contractDigest: "NOT-A-DIGEST",
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /contract digest is not a lowercase SHA-256 digest/i,
    );

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{ ...manifestResult, contractDigest: selectedDigest }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /has no authoritative ready artifact for its exact MP4/i,
    );
    const baseArtifactId = `exclusive:dapital:${reservedItem.variantId}`;
    artifactStore.upsertRenderArtifact({
      id: baseArtifactId,
      variantId: reservedItem.variantId,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: reservedItem.angle,
      filePath: readyVideoPath,
      qaStatus: "pass",
      gateScore: 91,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 0,
      metadata: { contractDigest: selectedDigest },
    });
    const refreshed = await batchModule.readClientBatchRun("dapital", run.runId);
    assert.deepEqual(refreshed.outputs[0]?.publishAuthority, {
      readyToPost: true,
      qaStatus: "pass",
      gateScore: 91,
    });
    assert.equal(refreshed.outputs[0]?.videoPath, readyVideoPath);
    assert.equal(refreshed.outputs[0]?.contractDigest, selectedDigest);

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        gateScore: 99,
        contractDigest: selectedDigest,
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /gate authority does not match its authoritative artifact/i,
    );

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        status: "failed",
        contractDigest: selectedDigest,
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /must have done or cached status/i,
    );

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{ ...manifestResult, contractDigest: "b".repeat(64) }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /contract digest does not match its authoritative artifact/i,
    );

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [
        { ...manifestResult, contractDigest: selectedDigest },
        {
          ...manifestResult,
          variantId: `${reservedItem.variantId}-repair2`,
          contractDigest: selectedDigest,
        },
      ],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /duplicate script number/i,
    );

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [
        { ...manifestResult, contractDigest: selectedDigest },
        {
          ...manifestResult,
          number: reservedItem.number + 10_000,
          contractDigest: selectedDigest,
        },
      ],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /duplicate variant/i,
    );

    const repairVariant = `${reservedItem.variantId}-repair1`;
    const repairVideoPath = path.join(run.params.outputDir, `dapital-${repairVariant}.mp4`);
    await writeFile(repairVideoPath, "real-repair-batch-output");
    const repairArtifactId = `exclusive:dapital:${repairVariant}`;
    artifactStore.upsertRenderArtifact({
      id: repairArtifactId,
      variantId: repairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: baseArtifactId,
      groupId: "exclusive:dapital",
      title: reservedItem.angle,
      filePath: repairVideoPath,
      qaStatus: "pass",
      gateScore: 91,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: selectedDigest },
    });
    artifactStore.markArtifactSuperseded(baseArtifactId, repairArtifactId);
    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        variantId: repairVariant,
        outputPath: repairVideoPath,
        contractDigest: selectedDigest,
      }],
    }));
    const repaired = await batchModule.readClientBatchRun("dapital", run.runId);
    assert.equal(repaired.outputs[0]?.variantId, repairVariant);
    assert.equal(repaired.outputs[0]?.videoPath, repairVideoPath);
    assert.equal(repaired.outputs[0]?.contractDigest, selectedDigest);

    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        variantId: "xlsx-999-stolen-publish",
        contractDigest: selectedDigest,
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /does not belong to reserved variant/i,
    );

    const outsideDir = path.join(generatedDir, "outside-batch-output");
    await mkdir(outsideDir, { recursive: true });
    const outsideOutputPath = path.join(outsideDir, path.basename(readyVideoPath));
    await writeFile(outsideOutputPath, "must-not-be-downloadable");
    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        outputPath: outsideOutputPath,
        contractDigest: selectedDigest,
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /outside the server-authoritative output directory/i,
    );

    const symlinkVariant = `${reservedItem.variantId}-repair9`;
    const symlinkOutputPath = path.join(run.params.outputDir, `dapital-${symlinkVariant}.mp4`);
    const symlinkTarget = path.join(generatedDir, "outside-symlink-target.mp4");
    await writeFile(symlinkTarget, "must-not-follow-symlink");
    await symlink(symlinkTarget, symlinkOutputPath);
    await writeFile(run.paths.resultManifestPath!, JSON.stringify({
      results: [{
        ...manifestResult,
        variantId: symlinkVariant,
        outputPath: symlinkOutputPath,
        contractDigest: selectedDigest,
      }],
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", run.runId),
      /must not be a symbolic link/i,
    );
  });

  it("rejects unversioned legacy run manifests instead of trusting their output paths", async () => {
    const batchRoot = path.join(generatedDir, "history", "exclusive-client-batches", "dapital");
    const runId = "dapital-20260713T010203-fallback";
    const runDir = path.join(batchRoot, runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "run.json"), JSON.stringify({
      runId,
      createdAt: "2026-07-13T01:02:03.000Z",
      status: "running",
      params: batchModule.defaultClientBatchParams("dapital"),
      paths: { runDir },
    }));
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", runId),
      /missing required field version/i,
    );
  });

  it("rejects a versioned manifest whose server-owned paths were redirected", async () => {
    const batchRoot = path.join(generatedDir, "history", "exclusive-client-batches", "dapital");
    const runId = "dapital-20260713T010204-samename";
    const runDir = path.join(batchRoot, runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "run.json"), JSON.stringify({
      version: 1,
      runId,
      createdAt: "2026-07-13T01:02:04.000Z",
      status: "queued",
      schedulerTaskId: `exclusive-${runId}`,
      stage: "rendering",
      params: {
        ...batchModule.defaultClientBatchParams("dapital"),
        start: 302,
        limit: 1,
        outputDir: path.join(generatedDir, "attacker-selected-output"),
      },
      inventoryAtStart: { total: 1, rendered: 0, reserved: 0, available: 1, invalid: 0 },
      items: [],
      paths: {
        runDir,
        logPath: path.join(runDir, "batch.log"),
        exitCodePath: path.join(runDir, "exit-code.txt"),
        completedAtPath: path.join(runDir, "completed-at.txt"),
        selectionPath: path.join(runDir, "selection.json"),
        resultManifestPath: path.join(runDir, "results.json"),
      },
      logTail: "",
      outputs: [],
      schedulerTask: {},
      preflightEvidence: {},
    }));
    const before = await readFile(path.join(runDir, "run.json"), "utf8");
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", runId),
      /output directory is not the current server-owned client output directory/i,
    );
    assert.equal(await readFile(path.join(runDir, "run.json"), "utf8"), before);
  });

  it("fails closed before creating a batch when durable scheduler state is corrupt", async () => {
    const batchRoot = path.join(generatedDir, "history", "exclusive-client-batches", "dapital");
    await rm(batchRoot, { recursive: true, force: true });
    const workbookPath = process.env.DAPITAL_SCRIPT_XLSX!;
    const script = scriptFor("scheduler corruption");
    await writeFile(workbookPath, JSON.stringify({
      scripts: [{
        number: 201,
        angle: goldenAngle(201, "scheduler corruption"),
        script,
        qualityContract: qualityContractFor(script, 201),
        scriptProvenance: scriptProvenanceFor(script),
      }],
    }, null, 2));
    const corruptState = "{not valid scheduler state";
    await writeFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, corruptState);

    await assert.rejects(
      batchModule.startClientBatchRun({
        clientId: "dapital",
        start: 201,
        limit: 1,
        renderConcurrency: 1,
        xlsxPath: workbookPath,
        coverImagePath: batchModule.defaultClientBatchParams("dapital").coverImagePath,
        outputDir: process.env.DAPITAL_RENDER_DIR!,
        baseUrl: "http://127.0.0.1:3000",
      }, {
        requestKey: "must-not-queue-on-corruption",
        inventoryAssessment: currentInventoryPassThrough,
      }),
      /scheduler state .* invalid JSON/i,
    );
    assert.equal(await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8"), corruptState);
    assert.match(await readFile(workbookPath, "utf8"), /scheduler corruption/);
  });

  it("makes the deployment inventory checker await the current-server assessment", async () => {
    const source = await readFile(
      path.resolve(import.meta.dirname, "../scripts/check-exclusive-production-inventory.ts"),
      "utf8",
    );
    assert.match(
      source,
      /await assessCurrentExclusiveProductionInventory\(companyId, rows\)/,
    );
    assert.doesNotMatch(source, /assessExclusiveProductionInventory\(companyId, rows\)/);
  });

  it("rejects path-like batch run ids before reading outside the batch root", async () => {
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", "../../outside"),
      /Invalid dapital batch run id/,
    );
    await assert.rejects(
      batchModule.readClientBatchRun("dapital", "dapital-cli-not-a-pid"),
      /Active dapital CLI batch .* was not found/,
    );
  });
});
