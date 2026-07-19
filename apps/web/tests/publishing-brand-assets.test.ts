import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildPublishingAvatarReferencePrompt,
  getPublishingAvatarBrandTheme,
  listPublishingAvatarSceneLanes,
  selectPublishingAvatarScene,
  type PublishingAvatarBrandId,
} from "@/lib/publishingBrandAssets";

const VISIBLE_BRANDS: PublishingAvatarBrandId[] = [
  "interviewcoder",
  "cluely",
  "dapital",
];

const ALL_BRANDS = [
  ...VISIBLE_BRANDS,
  "levelsfyi",
  "kled",
  "luel",
] as const satisfies readonly PublishingAvatarBrandId[];

describe("publishing avatar brand scenes", () => {
  it("keeps complete, isolated scene libraries for each visible company", () => {
    for (const companyId of VISIBLE_BRANDS) {
      const theme = getPublishingAvatarBrandTheme(companyId);
      const lanes = listPublishingAvatarSceneLanes(companyId);
      assert.equal(theme.companyId, companyId);
      assert.ok(lanes.length >= 8, `${companyId} should have a useful scene rotation`);
      assert.equal(new Set(lanes.map((lane) => lane.key)).size, lanes.length);
      assert.ok(lanes.every((lane) => lane.compositions.length >= 2));
    }

    const cluelyKeys = listPublishingAvatarSceneLanes("cluely").map((lane) => lane.key);
    for (const required of ["interview", "date", "meeting", "sales-call", "negotiation"]) {
      assert.ok(cluelyKeys.includes(required), `Cluely is missing ${required}`);
    }
    assert.match(getPublishingAvatarBrandTheme("cluely").positioning, /cheat on everything/i);

    const dapitalKeys = listPublishingAvatarSceneLanes("dapital").map((lane) => lane.key);
    for (const required of ["market-research", "risk", "portfolio", "macro", "housing", "supply-chain", "export"]) {
      assert.ok(dapitalKeys.includes(required), `Dapital is missing ${required}`);
    }
    assert.match(getPublishingAvatarBrandTheme("dapital").forbiddenVisuals.join(" "), /guaranteed returns/i);
    assert.match(getPublishingAvatarBrandTheme("dapital").forbiddenVisuals.join(" "), /fake exact percentages/i);

    const interviewCoder = getPublishingAvatarBrandTheme("interviewcoder");
    assert.match(interviewCoder.positioning, /technical and coding interviews/i);
    assert.ok(interviewCoder.sceneLanes.some((lane) => lane.key === "live-coding"));
    assert.ok(interviewCoder.sceneLanes.some((lane) => lane.key === "system-design"));
  });

  it("provides brand-safe scene libraries for every paused company", () => {
    for (const companyId of ALL_BRANDS) {
      const theme = getPublishingAvatarBrandTheme(companyId);
      const lanes = listPublishingAvatarSceneLanes(companyId);
      assert.equal(theme.companyId, companyId);
      assert.ok(lanes.length >= 8, `${companyId} should have a useful scene rotation`);
      assert.equal(new Set(lanes.map((lane) => lane.key)).size, lanes.length);
      assert.ok(lanes.every((lane) => lane.compositions.length >= 2));
    }

    const levels = getPublishingAvatarBrandTheme("levelsfyi");
    assert.match(levels.positioning, /salary transparency/i);
    assert.ok(levels.sceneLanes.some((lane) => lane.key === "offer-comparison"));
    assert.ok(levels.sceneLanes.some((lane) => lane.key === "leveling"));
    assert.match(levels.forbiddenVisuals.join(" "), /invented salaries/i);
    assert.match(levels.forbiddenVisuals.join(" "), /guaranteed raises/i);

    const kled = getPublishingAvatarBrandTheme("kled");
    assert.match(kled.positioning, /consent-based/i);
    assert.ok(kled.sceneLanes.some((lane) => lane.key === "camera-roll"));
    assert.ok(kled.sceneLanes.some((lane) => lane.key === "consent-control"));
    assert.match(kled.forbiddenVisuals.join(" "), /guaranteed income/i);
    assert.match(kled.forbiddenVisuals.join(" "), /without consent/i);

    const luel = getPublishingAvatarBrandTheme("luel");
    assert.match(luel.positioning, /rights-cleared/i);
    assert.ok(luel.sceneLanes.some((lane) => lane.key === "rights-clearance"));
    assert.ok(luel.sceneLanes.some((lane) => lane.key === "quality-review"));
    assert.match(luel.forbiddenVisuals.join(" "), /web scraping/i);
    assert.match(luel.forbiddenVisuals.join(" "), /fabricated customer logos/i);
  });

  it("rotates deterministic visual signatures without repeats inside a batch", () => {
    const firstRun = Array.from({ length: 8 }, (_, batchOrdinal) =>
      selectPublishingAvatarScene({
        companyId: "cluely",
        seedKey: "bundle-request-42",
        batchOrdinal,
      }),
    );
    const repeatedRun = Array.from({ length: 8 }, (_, batchOrdinal) =>
      selectPublishingAvatarScene({
        companyId: "cluely",
        seedKey: "bundle-request-42",
        batchOrdinal,
      }),
    );

    assert.equal(new Set(firstRun.map((scene) => scene.visualSignature)).size, firstRun.length);
    assert.deepEqual(
      repeatedRun.map((scene) => scene.visualSignature),
      firstRun.map((scene) => scene.visualSignature),
    );
  });

  it("skips stored signatures and emits a fresh revision after exhausting the library", () => {
    const initial = selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: "account-7",
    });
    const next = selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: "account-7",
      usedVisualSignatures: [initial.visualSignature],
    });
    assert.notEqual(next.visualSignature, initial.visualSignature);

    const theme = getPublishingAvatarBrandTheme("dapital");
    const allBaseSignatures = theme.sceneLanes.flatMap((lane) =>
      lane.compositions.map((composition) =>
        `publishing-avatar-v1:dapital:${lane.key}:${composition.key}`,
      ),
    );
    const revised = selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: "account-7",
      usedVisualSignatures: allBaseSignatures,
    });
    assert.match(revised.visualSignature, /:revision-2$/);
    assert.ok(!allBaseSignatures.includes(revised.visualSignature));
  });

  it("builds a full-scene reference prompt with brand-specific hard rules", () => {
    const scene = selectPublishingAvatarScene({
      companyId: "cluely",
      seedKey: "cluely-profile",
    });
    const prompt = buildPublishingAvatarReferencePrompt({
      scene,
      reference: {
        id: "peter_cluely",
        kind: "peter",
        label: "Cluely Peter",
        brandName: "Cluely",
        description: "Peter wearing the approved blue Cluely shirt and white brand mark.",
      },
      optionalDirection: "让表情更自信，场景更有戏剧感",
    });

    assert.match(prompt, /full-scene reference-guided image edit/i);
    assert.match(prompt, /not a background replacement/i);
    assert.match(prompt, /only character identity/i);
    assert.match(prompt, /re-pose and re-render/i);
    assert.match(prompt, /do not paste/i);
    assert.match(prompt, /exactly one character/i);
    assert.match(prompt, /circular profile crop/i);
    assert.match(prompt, /central 72% safe area/i);
    assert.match(prompt, /cheat on everything/i);
    assert.match(prompt, /让表情更自信/);
    assert.doesNotMatch(prompt, /Dapital|InterviewCoder/);
  });

  it("rejects a character reference from another brand", () => {
    const scene = selectPublishingAvatarScene({
      companyId: "dapital",
      seedKey: "mismatched-reference",
    });
    assert.throws(
      () => buildPublishingAvatarReferencePrompt({
        scene,
        reference: {
          id: "peter_cluely",
          kind: "peter",
          label: "Cluely Peter",
          brandName: "Cluely",
          description: "Blue Cluely shirt Peter.",
        },
      }),
      /does not match Dapital/,
    );
  });

  it("selects deterministic reference-guided scenes for paused company workflows", () => {
    for (const companyId of ["levelsfyi", "kled", "luel"] as const) {
      const first = selectPublishingAvatarScene({
        companyId,
        seedKey: `${companyId}-workflow-reference`,
      });
      const repeated = selectPublishingAvatarScene({
        companyId,
        seedKey: `${companyId}-workflow-reference`,
      });
      assert.equal(first.companyId, companyId);
      assert.equal(first.visualSignature, repeated.visualSignature);
      assert.match(first.visualSignature, new RegExp(`^publishing-avatar-v1:${companyId}:`));
    }
  });
});
