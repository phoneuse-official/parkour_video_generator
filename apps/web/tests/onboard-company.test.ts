import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { validatePlaybook, type BrandPlaybook } from "../lib/brandPlaybook";
import {
  resolvePlaybookPath,
  runOnboardingChecklist,
} from "../scripts/onboard-company";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fixturePlaybook(): BrandPlaybook {
  return validatePlaybook(
    {
      companyId: "acme",
      displayName: "Acme",
      brandMentionPattern: "acme",
      playbackRates: { default: 1.12 },
      openingFrameFile: "acme-peter-stewie.png",
      bundleAssets: [["acme", "Logo.png"]],
      brandReferenceAsset: "/assets/brand-reference/acme/homepage.png",
      brollEngine: "playbook",
      beatBroll: {
        defaultSlot: "scene",
        ctaSlot: "cta",
        revealClipId: "acme_official_launch",
        stockMinScore: 140,
        maxGeneratedImages: 8,
        minSegmentFrames: 84,
        brollWorthyPattern: "acme|demo",
        sfxAssets: {},
        slots: [
          { name: "scene", durationFrames: 150, librarySlot: "concept_visual" },
          { name: "cta", keywords: "comment|drop", durationFrames: 180, librarySlot: "cta_card", isProductSlot: true },
        ],
      },
      library: {
        manifestsBySlot: {
          product_bridge: ["manifests/acme-official-v01.yaml"],
          cta_card: ["manifests/acme-official-v01.yaml"],
          concept_visual: ["manifests/acme-stock-intake-v01.yaml"],
        },
        officialHandles: ["tryacme"],
        clipIdPrefix: "acme",
      },
      hooks: { visualBrief: "brief", visualRules: "rules" },
    },
    "fixture.json",
  );
}

async function makeCompleteAssetDirs(): Promise<{ publicDir: string; libraryRoot: string }> {
  const publicDir = await makeTempDir("onboard-public-");
  const libraryRoot = await makeTempDir("onboard-library-");

  await mkdir(path.join(publicDir, "assets", "opening-frame"), { recursive: true });
  await writeFile(path.join(publicDir, "assets", "opening-frame", "acme-peter-stewie.png"), "png");
  await mkdir(path.join(publicDir, "assets", "brand-reference", "acme"), { recursive: true });
  await writeFile(path.join(publicDir, "assets", "brand-reference", "acme", "homepage.png"), "png");
  await mkdir(path.join(publicDir, "assets", "acme"), { recursive: true });
  await writeFile(path.join(publicDir, "assets", "acme", "Logo.png"), "png");

  await mkdir(path.join(libraryRoot, "manifests"), { recursive: true });
  await writeFile(
    path.join(libraryRoot, "manifests", "acme-official-v01.yaml"),
    [
      "- clip_id: acme_official_launch",
      "  local_path: clips/acme/launch.mp4",
      "  creator_handle: tryacme",
      "  slot_types:",
      "  - product_bridge",
      "  - cta_card",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(libraryRoot, "manifests", "acme-stock-intake-v01.yaml"),
    "- clip_id: acme_pexels_1\n  local_path: clips/acme/stock.mp4\n",
  );

  return { publicDir, libraryRoot };
}

describe("onboard-company checklist", () => {
  it("passes when every referenced asset exists", async () => {
    const { publicDir, libraryRoot } = await makeCompleteAssetDirs();
    const result = runOnboardingChecklist(fixturePlaybook(), { publicDir, libraryRoot });

    assert.equal(result.ok, true, JSON.stringify(result.checks, null, 2));
    const labels = result.checks.map((check) => check.label);
    assert.ok(labels.includes("opening frame"));
    assert.ok(labels.includes("brand reference asset"));
    assert.ok(labels.includes("bundle asset acme/Logo.png"));
    assert.ok(labels.includes("manifest manifests/acme-official-v01.yaml"));
    assert.ok(labels.includes("reveal clip acme_official_launch"));
  });

  it("fails with named checks when assets are missing", async () => {
    const { publicDir, libraryRoot } = await makeCompleteAssetDirs();
    await rm(path.join(publicDir, "assets", "opening-frame", "acme-peter-stewie.png"));
    await rm(path.join(libraryRoot, "manifests", "acme-official-v01.yaml"));

    const result = runOnboardingChecklist(fixturePlaybook(), { publicDir, libraryRoot });

    assert.equal(result.ok, false);
    const failed = new Map(result.checks.filter((check) => !check.ok).map((check) => [check.label, check]));
    assert.ok(failed.has("opening frame"));
    assert.ok(failed.has("manifest manifests/acme-official-v01.yaml"));
    // The reveal clip lived in the deleted manifest, so it must fail too.
    assert.ok(failed.has("reveal clip acme_official_launch"));
    // Assets that still exist keep passing.
    assert.ok(result.checks.some((check) => check.label === "bundle asset acme/Logo.png" && check.ok));
  });

  it("flags unknown library slot keys", async () => {
    const { publicDir, libraryRoot } = await makeCompleteAssetDirs();
    const playbook = fixturePlaybook();
    (playbook.library.manifestsBySlot as Record<string, string[]>).made_up_slot = [
      "manifests/acme-official-v01.yaml",
    ];

    const result = runOnboardingChecklist(playbook, { publicDir, libraryRoot });
    assert.equal(result.ok, false);
    assert.ok(
      result.checks.some((check) => check.label === 'library slot "made_up_slot"' && !check.ok),
    );
  });

  it("resolves bare company ids against the built-in playbooks dir", () => {
    const resolved = resolvePlaybookPath("cluely");
    assert.ok(resolved.endsWith(path.join("config", "playbooks", "cluely.json")));
    assert.throws(() => resolvePlaybookPath("no-such-company"), /No playbook found/);
  });
});
