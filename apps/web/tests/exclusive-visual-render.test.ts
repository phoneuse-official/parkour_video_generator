import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import {
  applyBeatTimelineToFrameProps,
  compileBeatTimelineFromSegments,
} from "../lib/beatTimeline";
import { loadBrandPlaybook } from "../lib/brandPlaybook";
import type { ExclusiveVisualContract } from "../lib/exclusiveVisualContract";
import type { FrameBroll, FrameSegment, MainCompositionInputProps } from "../lib/types";

const originalLibraryRoot = process.env.DAPITAL_BROLL_LIBRARY_ROOT;
const originalGeneratedDir = process.env.GENERATED_DIR;
let fixtureRoot = "";
let dapitalModule: typeof import("../lib/dapitalBeatBroll");
let playbookModule: typeof import("../lib/playbookBeatBroll");
let libraryModule: typeof import("../lib/dapitalBrollLibrary");
let contractModule: typeof import("../lib/exclusiveVisualContract");

type FixtureClip = {
  clipId: string;
  slot: "hook_graphic" | "proof_source" | "concept_visual" | "product_bridge" | "cta_card";
  summary: string;
  semanticTags?: string[];
  creatorHandle: string;
  rightsStatus: "stock_free_license" | "official_brand_content";
  group: string;
};

function clipYaml(clip: FixtureClip): string {
  const official = clip.rightsStatus === "official_brand_content";
  return [
    `- clip_id: ${clip.clipId}`,
    `  local_path: clips/${clip.clipId}.mp4`,
    `  creator_handle: ${clip.creatorHandle}`,
    `  summary: ${clip.summary}`,
    `  group: ${clip.group}`,
    "  rights:",
    `    rights_status: ${clip.rightsStatus}`,
    "    allowed_use:",
    "      - production",
    "  qa:",
    "    status: pass",
    "  slot_types:",
    `    - ${clip.slot}`,
    "  semantic_tags:",
    ...(official
      ? ["    - product_ui", "    - official_product", "    - cta"]
      : (clip.semanticTags ?? ["laptop", "screen", "meeting", "notes"])
          .map((tag) => `    - ${tag}`)),
    "  asset_intents:",
    ...(official
      ? ["    - product_ui", "    - screen_recording", "    - brand_asset", "    - cta_visual"]
      : ["    - scene_visual"]),
    "  meme_categories:",
    "  hook_use_cases:",
    ...(clip.slot === "hook_graphic" ? ["    - opening_reaction"] : []),
    `  hook_eligible: ${clip.slot === "hook_graphic" ? "true" : "false"}`,
    "  selection_priority: primary_hook",
    "  width: 1920",
    "  height: 1080",
    "  duration_sec: 8",
  ].join("\n");
}

async function writeManifest(relativePath: string, clips: FixtureClip[]): Promise<void> {
  const absolutePath = path.join(fixtureRoot, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await Promise.all(clips.map((clip, index) =>
    writeFile(path.join(fixtureRoot, "clips", `${clip.clipId}.mp4`), Buffer.alloc(64, index + 1)),
  ));
  await writeFile(absolutePath, `version: 1\nclips:\n${clips.map(clipYaml).join("\n")}\n`);
}

before(async () => {
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "parkourforge-contract-render-"));
  await mkdir(path.join(fixtureRoot, "clips"), { recursive: true });
  process.env.DAPITAL_BROLL_LIBRARY_ROOT = fixtureRoot;
  process.env.GENERATED_DIR = path.join(fixtureRoot, "generated");

  await writeManifest("manifests/dapital-user-provided-authority-speedclips-v01.yaml", [
    {
      clipId: "contract-dap-hook",
      slot: "hook_graphic",
      summary: "laptop froze while a crowded market post filled the screen",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
    {
      clipId: "decoy-dap-hook",
      slot: "hook_graphic",
      summary: "laptop froze while a crowded market post filled the screen",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
  ]);
  await writeManifest("manifests/dapital-real-market-context-v01.yaml", [
    ...[1, 2, 3].map((index): FixtureClip => ({
      clipId: `contract-dap-concept-${index}`,
      slot: "concept_visual",
      summary: "Dapital keeps market posts together laptop screen compare notes read original post",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    })),
    {
      clipId: "decoy-dap-concept",
      slot: "concept_visual",
      summary: "Dapital keeps market posts together laptop screen compare notes read original post",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
    {
      clipId: "contract-dap-history",
      slot: "concept_visual",
      summary: "history archive",
      semanticTags: ["history"],
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
  ]);
  await writeManifest("manifests/dapital-official-drive-assets-v01.yaml", [
    ...["contract-dap-product", "decoy-dap-product"].map((clipId): FixtureClip => ({
      clipId,
      slot: "product_bridge",
      summary: "Dapital keeps market posts together while I compare them",
      creatorHandle: "trydapital",
      rightsStatus: "official_brand_content",
      group: "official_drive_product_workflow",
    })),
    ...["contract-dap-cta", "decoy-dap-cta"].map((clipId): FixtureClip => ({
      clipId,
      slot: "cta_card",
      summary: "Comment ALPHA and I will send the review checklist",
      creatorHandle: "trydapital",
      rightsStatus: "official_brand_content",
      group: "official_drive_brand",
    })),
  ]);
  await writeManifest("manifests/cluely-stock-intake-v01.yaml", [
    ...["contract-cluely-hook", "decoy-cluely-hook"].map((clipId): FixtureClip => ({
      clipId,
      slot: "hook_graphic",
      summary: "nervous candidate stared at the laptop while a difficult interview question filled the silent meeting room",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    })),
    {
      clipId: "contract-cluely-concept",
      slot: "concept_visual",
      summary: "candidate organized interview notes beside laptop screen during quiet client meeting call",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
    {
      clipId: "decoy-cluely-concept",
      slot: "concept_visual",
      summary: "candidate organized interview notes beside laptop screen during quiet client meeting call",
      creatorHandle: "approvedstock",
      rightsStatus: "stock_free_license",
      group: "approved_content",
    },
  ]);
  await writeManifest("manifests/cluely-official-sections-v05.yaml", [
    {
      clipId: "generic-cluely-wordmark",
      slot: "concept_visual",
      summary: "floating glass wordmark over abstract brand math",
      creatorHandle: "trycluely",
      rightsStatus: "official_brand_content",
      group: "official_v5",
    },
    {
      clipId: "official-cluely-ai-backseat-decoy",
      slot: "concept_visual",
      summary: "AI took the wheel while gaming moved into the backseat",
      semanticTags: ["ai", "wheel", "gaming", "backseat"],
      creatorHandle: "trycluely",
      rightsStatus: "official_brand_content",
      group: "official_v5",
    },
    ...["contract-cluely-proof", "decoy-cluely-proof"].map((clipId): FixtureClip => ({
      clipId,
      slot: "proof_source",
      summary: "approved source page showing the original wording",
      creatorHandle: "trycluely",
      rightsStatus: "official_brand_content",
      group: "official_v5",
    })),
    ...["contract-cluely-product", "decoy-cluely-product"].map((clipId): FixtureClip => ({
      clipId,
      slot: "product_bridge",
      summary: "Cluely keeps relevant live context organized while I answer",
      creatorHandle: "trycluely",
      rightsStatus: "official_brand_content",
      group: "official_v5",
    })),
    ...["contract-cluely-cta", "decoy-cluely-cta"].map((clipId): FixtureClip => ({
      clipId,
      slot: "cta_card",
      summary: "Comment CLUELY and I will send the call checklist",
      creatorHandle: "trycluely",
      rightsStatus: "official_brand_content",
      group: "official_v5",
    })),
  ]);

  [dapitalModule, playbookModule, libraryModule, contractModule] = await Promise.all([
    import("../lib/dapitalBeatBroll"),
    import("../lib/playbookBeatBroll"),
    import("../lib/dapitalBrollLibrary"),
    import("../lib/exclusiveVisualContract"),
  ]);
});

after(async () => {
  if (originalLibraryRoot === undefined) delete process.env.DAPITAL_BROLL_LIBRARY_ROOT;
  else process.env.DAPITAL_BROLL_LIBRARY_ROOT = originalLibraryRoot;
  if (originalGeneratedDir === undefined) delete process.env.GENERATED_DIR;
  else process.env.GENERATED_DIR = originalGeneratedDir;
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

function segment(lineNumber: number, speaker: string, text: string, durationInFrames = 150): FrameSegment {
  const words = text.split(/\s+/).filter(Boolean);
  const step = Math.max(2, Math.floor(durationInFrames / words.length));
  return {
    id: `segment-${lineNumber}`,
    lineNumber,
    text,
    speaker,
    audioUrl: `/generated/audio/${lineNumber}.mp3`,
    durationInFrames,
    broll: null,
    brolls: [],
    words: words.map((word, index) => ({
      text: word,
      startFrame: index * step,
      endFrame: Math.min(durationInFrames, (index + 1) * step),
    })),
    captionGroups: [],
  };
}

function propsWithTimeline(
  companyId: NonNullable<MainCompositionInputProps["companyId"]>,
  rows: Array<{ speaker: string; text: string }>,
): MainCompositionInputProps {
  const timeline = compileBeatTimelineFromSegments(rows.map((row, index) => ({
    lineNumber: index + 1,
    speaker: row.speaker,
    text: row.text,
  })), { appendCta: false });
  return applyBeatTimelineToFrameProps({
    fps: 30,
    companyId,
    companyAssetFolder: companyId,
    background: null,
    segments: rows.map((row, index) => segment(index + 1, row.speaker, row.text)),
  }, timeline);
}

function contract(
  companyId: string,
  rows: Array<{
    text: string;
    expectation: "semantic" | "literal_source" | "official_product" | "cta";
    slot: "hook_graphic" | "proof_source" | "concept_visual" | "reaction_meme" | "product_bridge" | "cta_card";
    assetId?: string;
    allowAiConcept?: boolean;
    continuePreviousVisual?: boolean;
  }>,
): ExclusiveVisualContract {
  return {
    version: "golden-v1",
    companyId,
    referenceId: "render-fixture",
    scriptSha256: "fixture",
    approved: true,
    errors: [],
    lines: rows.map((row, index) => ({
      lineNumber: index + 1,
      spokenText: row.text,
      expectation: row.expectation,
      slot: row.slot,
      visualIntent: `${row.slot}: ${row.text}`,
      assetIds: row.assetId ? [row.assetId] : [],
      allowAiConcept: row.allowAiConcept ?? false,
      continuePreviousVisual: row.continuePreviousVisual,
    })),
  };
}

test("contract clip filter can only narrow an already-safe candidate list", () => {
  const candidates = [
    { clip: { clipId: "approved-a" }, score: 90 },
    { clip: { clipId: "approved-b" }, score: 80 },
  ];
  assert.deepEqual(
    libraryModule.restrictCandidatesToRequiredClipIds(candidates, ["approved-b", "forged-missing"]),
    [candidates[1]],
  );
  assert.deepEqual(libraryModule.restrictCandidatesToRequiredClipIds(candidates, []), []);
  assert.equal(libraryModule.restrictCandidatesToRequiredClipIds(candidates, undefined), candidates);
});

test("contract AI fallback allows semantic slots and denies strict visual slots", () => {
  const base: ExclusiveVisualContract["lines"][number] = {
    lineNumber: 1,
    spokenText: "I paused and pictured the moment clearly.",
    expectation: "semantic",
    slot: "concept_visual",
    visualIntent: "semantic fallback",
    assetIds: [],
    allowAiConcept: true,
  };
  for (const slot of ["hook_graphic", "concept_visual", "reaction_meme"] as const) {
    assert.equal(
      contractModule.exclusiveContractLineAllowsAiFallback({ ...base, slot }),
      true,
      slot,
    );
  }
  for (const slot of ["proof_source", "product_bridge", "cta_card"] as const) {
    assert.equal(
      contractModule.exclusiveContractLineAllowsAiFallback({ ...base, slot }),
      false,
      slot,
    );
  }
  assert.equal(
    contractModule.exclusiveContractLineAllowsAiFallback({ ...base, assetIds: ["approved-real-id"] }),
    false,
  );
});

test("Dapital renderer uses only the contract-approved clip id for each line", async () => {
  const rows = [
    { speaker: "Stewie", text: "My laptop froze while a crowded market post filled the screen." },
    { speaker: "Peter", text: "Dapital keeps market posts together while I compare them." },
    { speaker: "Stewie", text: "Comment ALPHA and I will send the review checklist." },
  ];
  const qualityContract = contract("dapital", [
    { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: "contract-dap-hook" },
    { ...rows[1], expectation: "official_product", slot: "product_bridge", assetId: "contract-dap-product" },
    { ...rows[2], expectation: "cta", slot: "cta_card", assetId: "contract-dap-cta" },
  ]);

  const rendered = await dapitalModule.applyDapitalGalleryBrollToFrameProps(
    propsWithTimeline("dapital", rows),
    qualityContract,
  );
  assert.deepEqual(
    rendered.segments.map((item) => item.broll?.libraryClipId),
    ["contract-dap-hook", "contract-dap-product", "contract-dap-cta"],
  );
  assert.equal(rendered.segments.flatMap((item) => item.brolls ?? []).some((item) => /decoy/.test(item.libraryClipId ?? "")), false);
});

test("Dapital contract asset bypasses the legacy two-keyword claim threshold", async () => {
  const rows = [
    { speaker: "Stewie", text: "I checked the history." },
  ];
  const qualityContract = contract("dapital", [
    { ...rows[0], expectation: "semantic", slot: "concept_visual", assetId: "contract-dap-history" },
  ]);

  const rendered = await dapitalModule.applyDapitalGalleryBrollToFrameProps(
    propsWithTimeline("dapital", rows),
    qualityContract,
  );
  assert.equal(rendered.segments[0].broll?.libraryClipId, "contract-dap-history");
});

test("Dapital renderer fails closed instead of choosing a decoy for a stale contract id", async () => {
  const rows = [
    { speaker: "Stewie", text: "My laptop froze while a crowded market post filled the screen." },
    { speaker: "Peter", text: "Dapital keeps market posts together while I compare them." },
    { speaker: "Stewie", text: "Comment ALPHA and I will send the review checklist." },
  ];
  const qualityContract = contract("dapital", [
    { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: "missing-contract-hook" },
    { ...rows[1], expectation: "official_product", slot: "product_bridge", assetId: "contract-dap-product" },
    { ...rows[2], expectation: "cta", slot: "cta_card", assetId: "contract-dap-cta" },
  ]);
  // Eligibility alone is not permission: a non-empty allow-list that is stale
  // must stay empty instead of silently buying an AI replacement.
  qualityContract.lines[0].allowAiConcept = true;
  assert.equal(contractModule.exclusiveContractLineAllowsAiFallback(qualityContract.lines[0]), false);
  const semanticConcept = {
    ...qualityContract.lines[0],
    slot: "concept_visual" as const,
  };
  assert.equal(contractModule.exclusiveContractLineAllowsAiFallback(semanticConcept), false);
  assert.equal(contractModule.exclusiveContractLineAllowsAiFallback({ ...semanticConcept, assetIds: [] }), true);

  const rendered = await dapitalModule.applyDapitalGalleryBrollToFrameProps(
    propsWithTimeline("dapital", rows),
    qualityContract,
  );
  assert.equal(rendered.segments[0].broll, null);
  assert.equal(
    rendered.segments[0].brolls?.some((item) => item.libraryClipId === "decoy-dap-hook") ?? false,
    false,
  );
  assert.equal(
    rendered.segments[0].brolls?.some((item) => item.source === "generated") ?? false,
    false,
  );
});

test("Cluely playbook renderer honors contract ids across legacy score and short-line gates", async () => {
  const rows = [
    { speaker: "Stewie", text: "A nervous candidate stared at the laptop while a difficult interview question filled the silent meeting room." },
    { speaker: "Peter", text: "Cluely keeps relevant live context organized while I answer." },
    { speaker: "Stewie", text: "Comment CLUELY and I will send the call checklist." },
  ];
  const qualityContract = contract("cluely", [
    { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: "contract-cluely-hook" },
    { ...rows[1], expectation: "official_product", slot: "product_bridge", assetId: "contract-cluely-product" },
    { ...rows[2], expectation: "cta", slot: "cta_card", assetId: "contract-cluely-cta" },
  ]);

  const playbook = loadBrandPlaybook("cluely");
  assert.ok(playbook?.beatBroll);
  const originalStockMinScore = playbook.beatBroll.stockMinScore;
  playbook.beatBroll.stockMinScore = 10_000;
  const props = propsWithTimeline("cluely", rows);
  props.segments[0]!.durationInFrames = 30;
  let rendered: MainCompositionInputProps;
  try {
    rendered = await playbookModule.applyPlaybookBrollToFrameProps(props, qualityContract);
  } finally {
    playbook.beatBroll.stockMinScore = originalStockMinScore;
  }
  assert.deepEqual(
    rendered.segments.map((item) => item.broll?.libraryClipId),
    ["contract-cluely-hook", "contract-cluely-product", "contract-cluely-cta"],
  );
  assert.equal(rendered.segments.flatMap((item) => item.brolls ?? []).some((item) => /decoy/.test(item.libraryClipId ?? "")), false);
});

test("Cluely renders exact pre-reveal proof and fails closed for a stale proof id", async () => {
  const rows = [
    { speaker: "Stewie", text: "The approved source page showed the original wording." },
    { speaker: "Peter", text: "Cluely keeps relevant live context organized while I answer." },
    { speaker: "Stewie", text: "Comment CLUELY and I will send the call checklist." },
  ];
  const qualityContract = contract("cluely", [
    { ...rows[0], expectation: "literal_source", slot: "proof_source", assetId: "contract-cluely-proof" },
    { ...rows[1], expectation: "official_product", slot: "product_bridge", assetId: "contract-cluely-product" },
    { ...rows[2], expectation: "cta", slot: "cta_card", assetId: "contract-cluely-cta" },
  ]);

  const rendered = await playbookModule.applyPlaybookBrollToFrameProps(
    propsWithTimeline("cluely", rows),
    qualityContract,
  );
  assert.deepEqual(
    rendered.segments.map((item) => item.broll?.libraryClipId),
    ["contract-cluely-proof", "contract-cluely-product", "contract-cluely-cta"],
  );

  const stale = structuredClone(qualityContract);
  stale.lines[0]!.assetIds = ["missing-cluely-proof"];
  const staleRendered = await playbookModule.applyPlaybookBrollToFrameProps(
    propsWithTimeline("cluely", rows),
    stale,
  );
  assert.equal(staleRendered.segments[0].broll, null);
  assert.equal(
    staleRendered.segments[0].brolls?.some((item) => item.libraryClipId === "decoy-cluely-proof") ?? false,
    false,
  );
  assert.equal(
    staleRendered.segments[0].brolls?.some((item) => item.source === "generated") ?? false,
    false,
  );
});

test("both renderers reuse an explicitly required safe id only after normal dedupe", async () => {
  const cases = [
    {
      companyId: "dapital" as const,
      clipId: "contract-dap-hook",
      apply: dapitalModule.applyDapitalGalleryBrollToFrameProps,
    },
    {
      companyId: "cluely" as const,
      clipId: "contract-cluely-hook",
      apply: playbookModule.applyPlaybookBrollToFrameProps,
    },
  ];
  for (const item of cases) {
    const rows = [
      { speaker: "Stewie", text: "My laptop froze while the silent room watched the screen." },
      { speaker: "Peter", text: "The same laptop screen held the moment while I took a breath." },
    ];
    const qualityContract = contract(item.companyId, rows.map((row) => ({
      ...row,
      expectation: "semantic" as const,
      slot: "hook_graphic" as const,
      assetId: item.clipId,
    })));

    const rendered = await item.apply(propsWithTimeline(item.companyId, rows), qualityContract);
    assert.deepEqual(
      rendered.segments.map((segment) => segment.broll?.libraryClipId),
      [item.clipId, item.clipId],
      item.companyId,
    );
  }
});

test("Cluely contract AI prompt supports a restrained metaphor without adding product claims", () => {
  const scene = "That was the moment my confidence disappeared.";
  const prompt = playbookModule.exclusiveContractSemanticAiPrompt(scene);
  assert.match(prompt, new RegExp(scene.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(prompt, /real-world scene or one restrained, immediately readable visual metaphor/i);
  assert.doesNotMatch(prompt, /Cluely|products?|answers?|overlays?|record|listen|hidden|\bUI\b/i);
  assert.doesNotMatch(prompt, /Nearby context/i);
});

test("Cluely keeps edgy spoken copy but sends a moderation-safe visual prompt", () => {
  const prompt = playbookModule.exclusiveContractSemanticAiPrompt(
    "I blanked like a lobotomy patient, raw-dogged the answer, and sounded full of shit while my ex gave me in bed that look.",
  );
  assert.match(prompt, /person suddenly forgetting what to say/i);
  assert.match(prompt, /improvised without preparation/i);
  assert.match(prompt, /nonsense/i);
  assert.match(prompt, /awkward conversation/i);
  assert.doesNotMatch(prompt, /lobotomy|raw-dogg|\bshit\b|\bin bed\b/i);
});

test("every topic news line requires its event visual before any broad library", () => {
  const line: ExclusiveVisualContract["lines"][number] = {
    lineNumber: 1,
    spokenText: "AMD data center revenue reached $6.7 billion.",
    expectation: "semantic",
    slot: "hook_graphic",
    visualIntent: "AMD data center revenue",
    assetIds: [],
    allowAiConcept: true,
  };
  const topicContract: ExclusiveVisualContract = {
    version: "golden-v1",
    companyId: "cluely",
    referenceId: "G01",
    scriptSha256: "fixture",
    approved: true,
    errors: [],
    lines: [line],
    topicId: "cluely-2026-08-05-01",
  };
  assert.equal(playbookModule.topicNewsLineRequiresAiFirst(topicContract, line), true);
  assert.equal(playbookModule.topicNewsLineRequiresAiFirst(topicContract, {
    ...line,
    lineNumber: 2,
    slot: "concept_visual",
  }), true);
  assert.equal(playbookModule.topicNewsLineRequiresAiFirst(undefined, line), false);
  assert.equal(playbookModule.topicNewsLineRequiresAiFirst({
    version: "golden-v1",
    companyId: "cluely",
    referenceId: "G01",
    scriptSha256: "fixture",
    approved: true,
    errors: [],
    lines: [line],
  }, line), false);
});

test("an uncovered contract line reuses only a semantically related paid still", () => {
  const generated = (query: string, url: string): FrameBroll => ({
    url,
    startFrame: 0,
    endFrame: 80,
    source: "generated",
    mediaType: "image",
    query,
  });
  const priorSegments: FrameSegment[] = [
    { ...segment(1, "Peter", "A generic interview", 100), brolls: [generated("Peter generic interview laptop", "/generic.png")] },
    { ...segment(2, "Stewie", "An Xbox funeral", 100), brolls: [generated("Xbox controller funeral crowd crying", "/funeral.png")] },
    { ...segment(3, "Peter", "Gaming took a backseat", 100), brolls: [generated("gaming console taking a backseat", "/backseat.png")] },
    { ...segment(4, "Peter", "AMD capacity", 100), brolls: [generated("AMD data center AI capacity", "/amd.png")] },
  ];
  const funeral = playbookModule.priorGeneratedBrollForSemanticReuse({
    priorSegments,
    spokenText: "You would cry harder at that funeral.",
    startFrame: 0,
    endFrame: 70,
  });
  assert.equal(funeral?.url, "/funeral.png");
  assert.equal(funeral?.endFrame, 70);
  const amd = playbookModule.priorGeneratedBrollForSemanticReuse({
    priorSegments,
    spokenText: "AI capacity boom or gaming taking a backseat: which story matters more for AMD?",
    startFrame: 0,
    endFrame: 90,
  });
  assert.equal(amd?.url, "/amd.png");
  assert.equal(playbookModule.priorGeneratedBrollForSemanticReuse({
    priorSegments,
    spokenText: "A completely unrelated banana peel landed outside.",
    startFrame: 0,
    endFrame: 60,
  }), null);
  assert.equal(playbookModule.priorGeneratedBrollForSemanticReuse({
    priorSegments,
    spokenText: "Peter remembered an unrelated clown incident.",
    startFrame: 0,
    endFrame: 60,
  }), null);
});

test("Dapital contract AI prompt supports a restrained metaphor while staying source-free", () => {
  const scene = "That was the moment my confidence disappeared.";
  const prompt = dapitalModule.exclusiveDapitalContractSemanticAiPrompt(scene);
  assert.match(prompt, new RegExp(scene.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(prompt, /real-world scene or one restrained, immediately readable visual metaphor/i);
  assert.doesNotMatch(prompt, /Dapital|products?|answers?|overlays?|Nearby context|surrounding lines/i);
  assert.match(prompt, /brand-neutral and source-free/i);
  assert.match(prompt, /never to transcribe or quote/i);
  assert.match(prompt, /zero words, letters, numbers, subtitles, captions/i);
  assert.doesNotMatch(prompt, /Spoken line:\s*"/i);
});

test("contract AI prompts use the complete line after beat compilation splits it", () => {
  const spokenText = "I opened the laptop, pointed at the crowded screen, compared every note, and then read the original post again before making a final careful decision.";
  const timeline = compileBeatTimelineFromSegments([
    { lineNumber: 1, speaker: "Peter", text: spokenText },
  ], { appendCta: false });
  assert.ok(timeline.beats.length >= 2);
  const firstBeatText = timeline.beats[0]!.spokenText;
  assert.notEqual(firstBeatText, spokenText);
  assert.doesNotMatch(firstBeatText, /final careful decision/i);

  const contractLine: ExclusiveVisualContract["lines"][number] = {
    lineNumber: 1,
    spokenText,
    expectation: "semantic",
    slot: "concept_visual",
    visualIntent: `concept_visual: ${spokenText}`,
    assetIds: [],
    allowAiConcept: true,
  };
  const cases = [
    {
      label: "dapital",
      resolveText: dapitalModule.exclusiveDapitalContractAiSpokenText,
      prompt: dapitalModule.exclusiveDapitalContractSemanticAiPrompt,
    },
    {
      label: "cluely",
      resolveText: playbookModule.exclusiveContractAiSpokenText,
      prompt: playbookModule.exclusiveContractSemanticAiPrompt,
    },
  ];

  for (const item of cases) {
    const resolvedText = item.resolveText(contractLine, firstBeatText);
    assert.equal(resolvedText, spokenText, item.label);
    assert.match(item.prompt(resolvedText), /final careful decision/i, item.label);
    assert.equal(item.resolveText(undefined, firstBeatText), firstBeatText, item.label);
  }
});

test("controlled continuation lines stay on gameplay and never request gallery or AI", async () => {
  const cases = [
    {
      companyId: "dapital" as const,
      hookId: "contract-dap-hook",
      productId: "contract-dap-product",
      ctaId: "contract-dap-cta",
      apply: dapitalModule.applyDapitalGalleryBrollToFrameProps,
    },
    {
      companyId: "cluely" as const,
      hookId: "contract-cluely-hook",
      productId: "contract-cluely-product",
      ctaId: "contract-cluely-cta",
      apply: playbookModule.applyPlaybookBrollToFrameProps,
    },
  ];
  for (const item of cases) {
    const rows = [
      { speaker: "Stewie", text: "My laptop froze while a crowded post filled the screen." },
      { speaker: "Peter", text: "Exactly." },
      { speaker: "Stewie", text: `${item.companyId === "dapital" ? "Dapital" : "Cluely"} keeps relevant context organized while I answer.` },
      { speaker: "Peter", text: "Comment ALPHA and I will send the checklist." },
    ];
    const qualityContract = contract(item.companyId, [
      { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: item.hookId },
      { ...rows[1], expectation: "semantic", slot: "reaction_meme", continuePreviousVisual: true },
      { ...rows[2], expectation: "official_product", slot: "product_bridge", assetId: item.productId },
      { ...rows[3], expectation: "cta", slot: "cta_card", assetId: item.ctaId },
    ]);

    const rendered = await item.apply(propsWithTimeline(item.companyId, rows), qualityContract);
    assert.equal(rendered.segments[1].broll, null);
    assert.deepEqual(rendered.segments[1].brolls, []);
  }
});

test("adjacent AI-only semantic lines are consumed independently without hidden fallback", async () => {
  const cases = [
    {
      companyId: "dapital" as const,
      hookId: "contract-dap-hook",
      galleryId: "contract-dap-concept-1",
      productId: "contract-dap-product",
      ctaId: "contract-dap-cta",
      apply: dapitalModule.applyDapitalGalleryBrollToFrameProps,
    },
    {
      companyId: "cluely" as const,
      hookId: "contract-cluely-hook",
      galleryId: "contract-cluely-concept",
      productId: "contract-cluely-product",
      ctaId: "contract-cluely-cta",
      apply: playbookModule.applyPlaybookBrollToFrameProps,
    },
  ];

  for (const item of cases) {
    const brand = item.companyId === "dapital" ? "Dapital" : "Cluely";
    const rows = [
      { speaker: "Stewie", text: item.companyId === "dapital"
        ? "My laptop froze while a crowded market post filled the screen."
        : "A nervous candidate stared at the laptop while a difficult interview question filled the silent meeting room." },
      { speaker: "Peter", text: "I pictured ten tabs collapsing into one calm workspace." },
      { speaker: "Stewie", text: "I pictured the clutter fading while the next clear step came into focus." },
      { speaker: "Peter", text: "The candidate organized interview notes beside the laptop screen during the quiet client meeting call." },
      { speaker: "Stewie", text: `${brand} keeps the relevant context organized while I decide.` },
      { speaker: "Peter", text: `Comment ${item.companyId === "dapital" ? "ALPHA" : "CLUELY"} and I will send the checklist.` },
    ];
    const qualityContract = contract(item.companyId, [
      { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: item.hookId },
      { ...rows[1], expectation: "semantic", slot: "concept_visual", allowAiConcept: true },
      { ...rows[2], expectation: "semantic", slot: "concept_visual", allowAiConcept: true },
      { ...rows[3], expectation: "semantic", slot: "concept_visual", assetId: item.galleryId },
      { ...rows[4], expectation: "official_product", slot: "product_bridge", assetId: item.productId },
      { ...rows[5], expectation: "cta", slot: "cta_card", assetId: item.ctaId },
    ]);

    const rendered = await item.apply(propsWithTimeline(item.companyId, rows), qualityContract);
    // Test mode blocks paid generation. Both AI-only rows must therefore stay
    // empty instead of silently substituting a gallery/product/CTA clip. The
    // adjacent decisions are consumed line by line without a hidden global
    // one-AI or alternation rule.
    assert.equal(rendered.segments[1].broll, null);
    assert.equal(rendered.segments[2].broll, null);
    assert.equal(rendered.segments[3].broll?.libraryClipId, item.galleryId);
    assert.equal(rendered.segments[4].broll?.libraryClipId, item.productId);
    assert.equal(rendered.segments[5].broll?.libraryClipId, item.ctaId);
    assert.equal(
      rendered.segments.flatMap((segment) => segment.brolls ?? [])
        .some((broll) => /decoy/.test(broll.libraryClipId ?? "")),
      false,
    );
  }
});

test("Cluely speed fallback keeps an unrelated official wordmark off an AI concept line", async () => {
  const rows = [
    { speaker: "Stewie", text: "A nervous candidate stared at the laptop while a difficult interview question filled the silent meeting room." },
    { speaker: "Peter", text: "Cluely keeps relevant live context organized while I answer." },
    { speaker: "Stewie", text: "The grocery receipt vanished underneath the couch cushion." },
    { speaker: "Peter", text: "Comment CLUELY and I will send the call checklist." },
  ];
  const qualityContract = contract("cluely", [
    { ...rows[0], expectation: "semantic", slot: "hook_graphic", assetId: "contract-cluely-hook" },
    { ...rows[1], expectation: "official_product", slot: "product_bridge", assetId: "contract-cluely-product" },
    { ...rows[2], expectation: "semantic", slot: "concept_visual", allowAiConcept: true },
    { ...rows[3], expectation: "cta", slot: "cta_card", assetId: "contract-cluely-cta" },
  ]);
  const playbook = loadBrandPlaybook("cluely");
  assert.ok(playbook?.beatBroll);
  const originalSkipFinalGate = process.env.PARKOURFORGE_SKIP_FINAL_GATE;
  const originalOfficialMinScore = playbook.beatBroll.officialMinScore;
  process.env.PARKOURFORGE_SKIP_FINAL_GATE = "1";
  playbook.beatBroll.officialMinScore = 0;
  try {
    const rendered = await playbookModule.applyPlaybookBrollToFrameProps(
      propsWithTimeline("cluely", rows),
      qualityContract,
    );
    assert.equal(rendered.segments[2].broll, null);
    assert.equal(
      rendered.segments[2].brolls?.some((item) =>
        item.libraryClipId === "generic-cluely-wordmark"
      ) ?? false,
      false,
    );
  } finally {
    if (originalSkipFinalGate === undefined) {
      delete process.env.PARKOURFORGE_SKIP_FINAL_GATE;
    } else {
      process.env.PARKOURFORGE_SKIP_FINAL_GATE = originalSkipFinalGate;
    }
    playbook.beatBroll.officialMinScore = originalOfficialMinScore;
  }
});

test("topic speed fallback never substitutes a promotional clip for a failed news still", async () => {
  const rows = [
    { speaker: "Stewie", text: "AI took the wheel while gaming moved into the backseat." },
  ];
  const qualityContract = {
    ...contract("cluely", [{
      ...rows[0],
      expectation: "semantic",
      slot: "concept_visual",
      allowAiConcept: true,
    }]),
    topicId: "cluely-2026-08-05-01",
  } satisfies ExclusiveVisualContract;
  const originalSkipFinalGate = process.env.PARKOURFORGE_SKIP_FINAL_GATE;
  process.env.PARKOURFORGE_SKIP_FINAL_GATE = "1";
  try {
    const rendered = await playbookModule.applyPlaybookBrollToFrameProps(
      propsWithTimeline("cluely", rows),
      qualityContract,
    );
    assert.equal(rendered.segments[0].broll, null);
    assert.equal(rendered.segments[0].brolls?.length ?? 0, 0);
  } finally {
    if (originalSkipFinalGate === undefined) {
      delete process.env.PARKOURFORGE_SKIP_FINAL_GATE;
    } else {
      process.env.PARKOURFORGE_SKIP_FINAL_GATE = originalSkipFinalGate;
    }
  }
});

test("a multi-beat line consumes only distinct ids from its contract allow-list", async () => {
  const text = "Dapital keeps the market posts together while I open the laptop, point at the screen, compare my notes, and read the original post again before making a decision.";
  const timeline = compileBeatTimelineFromSegments([
    { lineNumber: 1, speaker: "Peter", text },
  ], { appendCta: false });
  assert.ok(timeline.beats.length >= 2);
  const base = applyBeatTimelineToFrameProps({
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: null,
    segments: [segment(1, "Peter", text, 360)],
  }, timeline);
  const allowed = ["contract-dap-concept-1", "contract-dap-concept-2", "contract-dap-concept-3"];
  const qualityContract: ExclusiveVisualContract = {
    version: "golden-v1",
    companyId: "dapital",
    referenceId: "multi-beat",
    scriptSha256: "fixture",
    approved: true,
    errors: [],
    lines: [{
      lineNumber: 1,
      spokenText: text,
      expectation: "semantic",
      slot: "concept_visual",
      visualIntent: `concept_visual: ${text}`,
      assetIds: allowed,
      allowAiConcept: false,
    }],
  };

  const rendered = await dapitalModule.applyDapitalGalleryBrollToFrameProps(base, qualityContract);
  const ids = rendered.segments[0].brolls?.map((item) => item.libraryClipId).filter(Boolean) ?? [];
  assert.equal(ids.length, timeline.beats.length);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => allowed.includes(id!)));
  assert.equal(ids.some((id) => /decoy/.test(id!)), false);
});
