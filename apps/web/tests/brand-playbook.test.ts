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

afterEach(() => {
  delete process.env.BRAND_PLAYBOOKS_DIR;
  clearPlaybookCacheForTests();
});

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
    assert.equal(cluely.beatBroll.revealClipId, "cluely_official_launch_ad");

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
