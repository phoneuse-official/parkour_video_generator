import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  clearPlaybookCacheForTests,
  isPlaybookCompany,
  listPlaybookCompanyIds,
  loadBrandPlaybook,
  validatePlaybook,
} from "../lib/brandPlaybook";
import {
  clearBrandLibraryCachesForTests,
  manifestsBySlotFor,
  officialBrandHandles,
} from "../lib/dapitalBrollLibrary";
import { openingFrameAssetParts } from "../lib/openingFrame";
import {
  clearPlaybookCompanyConfigCacheForTests,
  resolveCompanyConfig,
} from "../lib/playbookCompanyConfig";
import { brandForClipId } from "../lib/twelveLabsBrollSearch";

afterEach(() => {
  delete process.env.BRAND_PLAYBOOKS_DIR;
  clearPlaybookCacheForTests();
  clearBrandLibraryCachesForTests();
  clearPlaybookCompanyConfigCacheForTests();
});

function fixturePlaybook(companyId: string, overrides?: Record<string, unknown>): string {
  return JSON.stringify({
    companyId,
    displayName: companyId[0].toUpperCase() + companyId.slice(1),
    brandMentionPattern: companyId,
    playbackRates: { default: 1.12 },
    openingFrameFile: `${companyId}.png`,
    brollEngine: "legacy",
    library: { manifestsBySlot: {}, officialHandles: [`try${companyId}`] },
    hooks: { visualBrief: "brief", visualRules: "rules" },
    ...overrides,
  });
}

describe("brand playbooks", () => {
  it("ships valid built-in playbooks for dapital and cluely", () => {
    clearPlaybookCacheForTests();
    const ids = listPlaybookCompanyIds();
    assert.ok(ids.includes("dapital"), `built-ins: ${ids.join(",")}`);
    assert.ok(ids.includes("cluely"));

    const cluely = loadBrandPlaybook("cluely");
    assert.ok(cluely);
    assert.equal(cluely.brollEngine, "playbook");
    assert.ok(cluely.beatBroll && cluely.beatBroll.slots.length >= 5);
    // Reveal plays a tight product-toolbar SECTION, not the 145s cold open.
    assert.equal(cluely.beatBroll.revealClipId, "cluely_official_launch_ad__toolbar_live_insights_closeup");

    const dapital = loadBrandPlaybook("dapital");
    assert.ok(dapital);
    assert.equal(dapital.brollEngine, "legacy");
    assert.ok(dapital.library.manifestsBySlot.hook_graphic.length >= 5);
  });

  it("recognizes playbook companies for the beat pipeline", () => {
    clearPlaybookCacheForTests();
    assert.equal(isPlaybookCompany("cluely"), true);
    assert.equal(isPlaybookCompany("dapital"), true);
    assert.equal(isPlaybookCompany("nonexistent-brand"), false);
    assert.equal(isPlaybookCompany(undefined), false);
  });

  it("loads new companies from BRAND_PLAYBOOKS_DIR without code changes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "playbooks-"));
    await writeFile(
      path.join(dir, "acme.json"),
      JSON.stringify({
        companyId: "acme",
        displayName: "Acme",
        brandMentionPattern: "acme",
        playbackRates: { default: 1.12 },
        openingFrameFile: "acme.png",
        brollEngine: "playbook",
        beatBroll: {
          defaultSlot: "scene",
          ctaSlot: "cta",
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
        library: { manifestsBySlot: {}, officialHandles: ["tryacme"] },
        hooks: { visualBrief: "brief", visualRules: "rules" },
      }),
    );
    process.env.BRAND_PLAYBOOKS_DIR = dir;
    clearPlaybookCacheForTests();
    assert.equal(isPlaybookCompany("acme"), true);
    const acme = loadBrandPlaybook("acme");
    assert.equal(acme?.displayName, "Acme");
  });

  it("serves cluely's manifest map from its playbook with the invariants that matter", () => {
    clearPlaybookCacheForTests();
    const map = manifestsBySlotFor("cluely");
    // Product & CTA slots demand real brand footage — never stock.
    for (const slot of ["product_bridge", "cta_card"] as const) {
      assert.ok(map[slot].length > 0, `${slot} must have a manifest`);
      assert.ok(
        map[slot].every((m) => /official/.test(m)),
        `${slot} must be official-only, got ${map[slot].join(",")}`,
      );
      assert.ok(!map[slot].some((m) => /stock/.test(m)), `${slot} must not include stock`);
    }
    // The pre-trimmed section library feeds every official-serving slot so the
    // engine stops playing random offsets of long clips.
    const SECTIONS = "manifests/cluely-official-sections-v05.yaml";
    for (const slot of ["product_bridge", "cta_card", "concept_visual", "proof_source"] as const) {
      assert.ok(map[slot].includes(SECTIONS), `${slot} should include the section library`);
    }
    // Hooks stay AI-typography + memes (no official brand content in the hook).
    assert.ok(!map.hook_graphic.some((m) => /official/.test(m)));
  });

  it("keeps the legacy dapital map except for its registered topic-proof lane", () => {
    clearPlaybookCacheForTests();
    const dapital = manifestsBySlotFor("dapital");
    const fallback = manifestsBySlotFor("interviewcoder");
    assert.ok(dapital.proof_source.includes("manifests/topic-proof-dapital.yaml"));
    assert.deepEqual(
      { ...dapital, proof_source: dapital.proof_source.filter((manifest) => manifest !== "manifests/topic-proof-dapital.yaml") },
      fallback,
    );
    assert.ok(fallback.hook_graphic.length >= 5);
  });

  it("rejects playbooks referencing unknown library slots", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "playbooks-"));
    await writeFile(
      path.join(dir, "badslots.json"),
      fixturePlaybook("badslots", {
        library: {
          manifestsBySlot: { made_up_slot: ["manifests/x.yaml"] },
          officialHandles: [],
        },
      }),
    );
    process.env.BRAND_PLAYBOOKS_DIR = dir;
    clearPlaybookCacheForTests();
    // Rejection moved to LOAD time (validatePlaybook) so a typo fails during
    // onboarding, not mid-render; manifestsBySlotFor warns-and-ignores stale
    // keys rather than crashing a render.
    assert.throws(() => loadBrandPlaybook("badslots"), /unknown slot "made_up_slot"/);
  });

  it("unions official brand handles from playbooks and legacy literals", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "playbooks-"));
    await writeFile(
      path.join(dir, "acme.json"),
      fixturePlaybook("acme", {
        library: { manifestsBySlot: {}, officialHandles: ["TryAcme"] },
      }),
    );
    process.env.BRAND_PLAYBOOKS_DIR = dir;
    clearPlaybookCacheForTests();
    clearBrandLibraryCachesForTests();
    const handles = officialBrandHandles();
    for (const handle of ["tryacme", "trydapital", "trycluely", "cluely"]) {
      assert.ok(handles.has(handle), `missing handle ${handle}`);
    }
  });

  it("routes clip ids to brands by playbook prefix with the legacy fallback", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "playbooks-"));
    await writeFile(
      path.join(dir, "acme.json"),
      fixturePlaybook("acme", {
        library: { manifestsBySlot: {}, officialHandles: [], clipIdPrefix: "acme" },
      }),
    );
    process.env.BRAND_PLAYBOOKS_DIR = dir;
    clearPlaybookCacheForTests();
    assert.equal(brandForClipId("acme_pexels_123"), "acme");
    assert.equal(brandForClipId("cluely_official_launch_ad"), "cluely");
    assert.equal(brandForClipId("dapital_clip_02e11a"), "dapital");
    assert.equal(brandForClipId("unprefixed_clip"), "dapital");
  });

  it("prefers the playbook opening frame override over the legacy map", () => {
    assert.deepEqual(
      openingFrameAssetParts("acme", "acme-cover.png"),
      ["opening-frame", "acme-cover.png"],
    );
    assert.deepEqual(
      openingFrameAssetParts("dapital"),
      ["opening-frame", "dapital-peter-stewie-bull.png"],
    );
    assert.deepEqual(
      openingFrameAssetParts("brand-without-cover"),
      ["opening-frame", "peter-stewie-living-room.png"],
    );
  });

  it("synthesizes a playbook-derived CompanyConfig for unknown company ids", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "playbooks-"));
    await writeFile(
      path.join(dir, "acme.json"),
      fixturePlaybook("acme", { brandMentionPattern: "acme|acme\\.ai" }),
    );
    process.env.BRAND_PLAYBOOKS_DIR = dir;
    clearPlaybookCacheForTests();
    clearPlaybookCompanyConfigCacheForTests();

    const config = resolveCompanyConfig("acme");
    assert.ok(config);
    assert.equal(config.playbookDerived, true);
    assert.equal(config.name, "Acme");
    assert.equal(config.assetFolder, "acme");
    assert.deepEqual(config.mentionAliases, ["acme", "acme\\.ai"]);
    assert.ok(config.scriptGuardrails && config.scriptGuardrails.length > 0);
    // Required array fields must be valid (script prompt builders .join them).
    for (const field of [
      config.contentAngles,
      config.bridgeLines,
      config.productSolutionLines,
      config.upperFunnelHookStrategy,
      config.engagementStrategy,
      config.brollStrategy,
      config.integrationExample,
    ]) {
      assert.ok(Array.isArray(field));
    }
    assert.ok(config.discountCode.length > 0);
    assert.match(config.defaultScript, /^Stewie: /);

    // Hand-written configs always win; unknown ids without playbooks stay null.
    assert.equal(resolveCompanyConfig("dapital")?.playbookDerived, undefined);
    assert.equal(resolveCompanyConfig("no-such-brand"), null);
  });

  it("rejects malformed playbooks with actionable errors", () => {
    assert.throws(
      () => validatePlaybook({ companyId: "x" }, "test.json"),
      /missing required field/,
    );
    assert.throws(
      () =>
        validatePlaybook(
          {
            companyId: "x",
            displayName: "X",
            brandMentionPattern: "x",
            playbackRates: { default: 1.1 },
            openingFrameFile: "x.png",
            brollEngine: "playbook",
            library: { manifestsBySlot: {}, officialHandles: [] },
            hooks: { visualBrief: "b", visualRules: "r" },
          },
          "test.json",
        ),
      /requires a beatBroll section/,
    );
    assert.throws(
      () =>
        validatePlaybook(
          {
            companyId: "x",
            displayName: "X",
            brandMentionPattern: "x",
            playbackRates: { default: 1.1 },
            openingFrameFile: "x.png",
            brollEngine: "playbook",
            beatBroll: {
              defaultSlot: "missing",
              ctaSlot: "cta",
              stockMinScore: 1,
              maxGeneratedImages: 1,
              minSegmentFrames: 1,
              brollWorthyPattern: "x",
              sfxAssets: {},
              slots: [{ name: "cta", durationFrames: 100, librarySlot: "cta_card" }],
            },
            library: { manifestsBySlot: {}, officialHandles: [] },
            hooks: { visualBrief: "b", visualRules: "r" },
          },
          "test.json",
        ),
      /referenced but not defined/,
    );
  });
});
