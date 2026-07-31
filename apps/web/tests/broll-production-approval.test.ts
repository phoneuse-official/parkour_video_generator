import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const originalRoot = process.env.DAPITAL_BROLL_LIBRARY_ROOT;
const originalGenerated = process.env.GENERATED_DIR;
let root = "";
let library: typeof import("../lib/dapitalBrollLibrary");
let binding: typeof import("../lib/exclusiveCompositionBinding");

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "parkourforge-broll-approval-"));
  await mkdir(path.join(root, "manifests"), { recursive: true });
  await mkdir(path.join(root, "clips"), { recursive: true });
  for (const id of ["approved", "needs-review", "research", "research-status", "incomplete"]) {
    await writeFile(path.join(root, "clips", `${id}.mp4`), Buffer.alloc(64, 1));
  }
  await writeFile(path.join(root, "manifests", "dapital-stock-intake-v01.yaml"), `clips:
- clip_id: approved
  local_path: clips/approved.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  slot_types:
  - hook_graphic
  hook_eligible: true
  width: 1920
  height: 1080
  duration_sec: 4
- clip_id: needs-review
  local_path: clips/needs-review.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  slot_types:
  - concept_visual
  width: 1920
  height: 1080
  duration_sec: 4
  qa:
    status: needs_review
- clip_id: research
  local_path: clips/research.mp4
  creator_handle: example
  rights:
    rights_status: unknown_high_risk
    allowed_use:
      - research_reference
  slot_types:
  - concept_visual
  width: 1920
  height: 1080
  duration_sec: 4
  qa:
    status: pass
- clip_id: incomplete
  local_path: clips/incomplete.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  slot_types:
  - concept_visual
- clip_id: research-status
  local_path: clips/research-status.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  review_status: research_reference
  slot_types:
  - concept_visual
  width: 1920
  height: 1080
  duration_sec: 4
`, "utf8");
  process.env.DAPITAL_BROLL_LIBRARY_ROOT = root;
  process.env.GENERATED_DIR = path.join(root, "generated");
  [library, binding] = await Promise.all([
    import(`../lib/dapitalBrollLibrary.ts?approval-test=${Date.now()}`),
    import(`../lib/exclusiveCompositionBinding.ts?approval-test=${Date.now()}`),
  ]);
});

after(async () => {
  await rm(root, { recursive: true, force: true });
  if (originalRoot === undefined) delete process.env.DAPITAL_BROLL_LIBRARY_ROOT;
  else process.env.DAPITAL_BROLL_LIBRARY_ROOT = originalRoot;
  if (originalGenerated === undefined) delete process.env.GENERATED_DIR;
  else process.env.GENERATED_DIR = originalGenerated;
});

describe("production B-roll manifest approval", () => {
  it("admits explicit production metadata and rejects review, research, and incomplete clips", async () => {
    const clips = await library.listAllDapitalLibraryClips("dapital");

    assert.deepEqual(clips.map((clip) => clip.clipId), ["approved"]);
    assert.equal(clips[0]?.rightsStatus, "stock_free_license");
    assert.equal(clips[0]?.allowedUse, "production");
    assert.equal(clips[0]?.qaStatus, "pass");
    assert.equal(clips[0]?.approvalBasis, "production_metadata");
  });

  it("rejects a self-reported clip id when its URL or rights snapshot is forged", async () => {
    const resolved = await library.cacheDapitalLibraryClipUrl("approved", "dapital");
    assert.ok(resolved);
    const script = "Peter: hello";
    const qualityContract = {
      version: "golden-v1" as const,
      companyId: "dapital",
      referenceId: "authority-fixture",
      scriptSha256: createHash("sha256").update(script).digest("hex"),
      approved: true,
      errors: [],
      lines: [{
        lineNumber: 1,
        spokenText: "hello",
        expectation: "semantic" as const,
        slot: "hook_graphic" as const,
        visualIntent: "approved opening visual",
        assetIds: ["approved"],
        allowAiConcept: false,
      }],
    };
    const asset = {
      url: resolved.url,
      startFrame: 0,
      endFrame: 60,
      source: "manual" as const,
      mediaType: resolved.mediaType,
      libraryClipId: resolved.libraryClipId,
      sourceManifest: resolved.sourceManifest,
      rightsStatus: resolved.rightsStatus,
      allowedUse: resolved.allowedUse,
      qaStatus: resolved.qaStatus,
      approvalBasis: resolved.approvalBasis,
      sopSlotType: "hook_graphic" as const,
      librarySlotTypes: resolved.librarySlotTypes,
    };
    const props = {
      fps: 30 as const,
      companyId: "dapital" as const,
      companyAssetFolder: "dapital",
      background: null,
      segments: [{
        id: "l1",
        lineNumber: 1,
        text: "hello",
        speaker: "Peter",
        audioUrl: "/generated/audio/example.mp3",
        durationInFrames: 60,
        broll: asset,
        brolls: [asset],
        words: [],
        captionGroups: [],
      }],
    };
    const selection = { companyId: "dapital", script, qualityContract };
    const valid = await binding.buildVerifiedCompositionContractBindingAudit(props, selection);
    assert.equal(valid?.bindingValid, true, valid?.issues.join("; "));

    const forgedUrl = structuredClone(props);
    forgedUrl.segments[0].broll!.url = "/generated/broll/source-reference-video.mp4";
    forgedUrl.segments[0].brolls![0].url = "/generated/broll/source-reference-video.mp4";
    const urlAudit = await binding.buildVerifiedCompositionContractBindingAudit(forgedUrl, selection);
    assert.equal(urlAudit?.bindingValid, false);
    assert.match(urlAudit?.issues.join(" ") ?? "", /canonical served file/i);

    const forgedRights = structuredClone(props);
    forgedRights.segments[0].broll!.rightsStatus = "official_brand_content";
    forgedRights.segments[0].brolls![0].rightsStatus = "official_brand_content";
    const rightsAudit = await binding.buildVerifiedCompositionContractBindingAudit(forgedRights, selection);
    assert.equal(rightsAudit?.bindingValid, false);
    assert.match(rightsAudit?.issues.join(" ") ?? "", /rights or QA metadata/i);
  });

  it("quarantines every physical asset behind an ambiguous duplicate clip id", async () => {
    await writeFile(path.join(root, "clips", "approved-duplicate.mp4"), Buffer.alloc(64, 2));
    await writeFile(path.join(root, "clips", "unique-second.mp4"), Buffer.alloc(64, 3));
    await writeFile(
      path.join(root, "manifests", "dapital-real-market-context-v01.yaml"),
      `clips:
- clip_id: approved
  local_path: clips/approved-duplicate.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  slot_types:
  - concept_visual
  width: 1920
  height: 1080
  duration_sec: 4
- clip_id: unique-second
  local_path: clips/unique-second.mp4
  creator_handle: pexels:test
  rights_status: stock_free_license
  allowed_use: production
  slot_types:
  - concept_visual
  width: 1920
  height: 1080
  duration_sec: 4
`,
      "utf8",
    );
    library.clearBrandLibraryCachesForTests();
    const clips = await library.listAllDapitalLibraryClips("dapital");
    assert.deepEqual(clips.map((clip) => clip.clipId), ["unique-second"]);
  });

  it("sees a newly harvested topic-proof manifest without restarting the worker", async () => {
    library.clearBrandLibraryCachesForTests();
    const before = await library.listAllDapitalLibraryClips("dapital");
    assert.ok(!before.some((clip) => clip.clipId === "topicproof-dapital-live"));

    await mkdir(path.join(root, "topic-proof", "dapital", "2026-07-31"), { recursive: true });
    await writeFile(
      path.join(root, "topic-proof", "dapital", "2026-07-31", "topicproof-dapital-live.png"),
      Buffer.alloc(64, 4),
    );
    await writeFile(
      path.join(root, "manifests", "topic-proof-dapital.yaml"),
      `manifest: topic-proof-dapital
clips:
- clip_id: topicproof-dapital-live
  local_path: topic-proof/dapital/2026-07-31/topicproof-dapital-live.png
  source_url: https://example.com/report
  creator_handle: parkourforge_harvester
  summary: Source screenshot receipt for a live report
  group: topic_proof
  slot_types:
    - proof_source
  semantic_tags:
    - source_screenshot
  asset_intents:
    - source_screenshot
  width: 1440
  height: 2200
  qa:
    status: pass
  rights:
    rights_status: user_supplied_approved
    allowed_use:
      - production
`,
      "utf8",
    );

    const after = await library.listAllDapitalLibraryClips("dapital");
    assert.ok(after.some((clip) => clip.clipId === "topicproof-dapital-live"));
  });
});
