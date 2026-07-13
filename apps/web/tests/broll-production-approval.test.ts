import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const originalRoot = process.env.DAPITAL_BROLL_LIBRARY_ROOT;
const originalGenerated = process.env.GENERATED_DIR;
let root = "";
let library: typeof import("../lib/dapitalBrollLibrary");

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
  - concept_visual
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
  library = await import(`../lib/dapitalBrollLibrary.ts?approval-test=${Date.now()}`);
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
});
