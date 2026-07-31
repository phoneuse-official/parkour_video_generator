import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { applyExclusiveBeatPipeline } from "../lib/beatRenderProps";
import { buildPersistedCompositionContractBindingAudit } from "../lib/exclusiveCompositionBinding";
import {
  ExclusiveRenderPreflightError,
  isBrandedGoldenExclusiveScript,
  rebuildExclusiveRenderQualityContract,
  resolveStoredExclusiveAuthoringAuthority,
  requiresExclusiveRenderQuality,
} from "../lib/exclusiveRenderQuality";
import {
  buildExclusiveVisualContract,
  createExclusiveVisualContractAuthority,
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  validateExclusiveVisualContractBinding,
} from "../lib/exclusiveVisualContract";
import type {
  DapitalLibraryCandidateSummary,
  DapitalLibrarySlot,
} from "../lib/dapitalBrollLibrary";
import type { MainCompositionInputProps, PlannedSegment } from "../lib/types";

const AUTHORITATIVE_DAPITAL_SCRIPT = `Stewie: My saved metals note looks convincing until the original link disappears behind a crowded browser window.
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

const EDITED_DAPITAL_SCRIPT = AUTHORITATIVE_DAPITAL_SCRIPT.replace(
  "Yeah, I opened another tab because panic wanted more desk space beside my coffee.",
  "Yeah, I opened one more tab because panic wanted extra desk space beside my coffee.",
);

const CONTENT_ONLY_DAPITAL_SCRIPT = AUTHORITATIVE_DAPITAL_SCRIPT
  .replace(
    "Stewie: Dapital helps me keep market posts together while I compare what they say.",
    "Stewie: The missing paragraph changes which version of the argument deserves trust.",
  )
  .replace(
    "Peter: Comment ALPHA and I'll send you the best way to hop on.",
    "Peter: Which side wins, the loud screenshot or the original paragraph?",
  );

async function currentCandidateLoader(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
}): Promise<DapitalLibraryCandidateSummary[]> {
  if (params.slot === "concept_visual" && [3, 8].includes(params.segment.lineNumber)) {
    return [];
  }
  const official = params.slot === "product_bridge" || params.slot === "cta_card";
  return [{
    clipId: `${params.slot}-${params.segment.lineNumber}`,
    slot: params.slot,
    mediaType: "video",
    score: 180,
    group: official ? "official_v1" : "approved_content",
    summary: params.segment.text,
    semanticTags: params.segment.text.toLowerCase().match(/[a-z0-9]+/g) ?? [],
    assetIntents: official ? ["official_product", "brand_asset"] : ["scene_visual"],
    memeCategories: [],
    hookUseCases: params.slot === "hook_graphic" ? ["opening_reaction"] : [],
    sourceManifest: "fixture.yaml",
    rightsStatus: official ? "official_brand_content" : "stock_free_license",
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis: "clip_qa",
    librarySlotTypes: [params.slot],
  }];
}

async function buildCurrentDapitalContract() {
  return buildExclusiveVisualContract({
    companyId: "dapital",
    referenceId: "G09",
    script: AUTHORITATIVE_DAPITAL_SCRIPT,
    approvedCtaTokens: ["ALPHA"],
    authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
    candidateLoader: currentCandidateLoader,
  });
}

function persistedPropsForContract(
  contract: Awaited<ReturnType<typeof buildCurrentDapitalContract>>,
): MainCompositionInputProps {
  const scriptLines = AUTHORITATIVE_DAPITAL_SCRIPT.split("\n");
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "public/assets/dapital",
    background: null,
    authoritativeQualityContract: createExclusiveVisualContractAuthority(contract),
    segments: contract.lines.map((line, index) => {
      const [speaker = "Peter"] = scriptLines[index]?.split(":", 1) ?? [];
      const broll = line.continuePreviousVisual
        ? null
        : line.assetIds[0]
          ? {
              url: `/assets/${line.assetIds[0]}.mp4`,
              startFrame: 0,
              endFrame: 60,
              source: "manual" as const,
              mediaType: "video" as const,
              libraryClipId: line.assetIds[0],
            }
          : {
              url: `/generated/${line.lineNumber}.png`,
              startFrame: 0,
              endFrame: 60,
              source: "generated" as const,
              mediaType: "image" as const,
            };
      return {
        id: `segment-${line.lineNumber}`,
        lineNumber: line.lineNumber,
        text: line.spokenText,
        speaker: speaker.toLowerCase(),
        audioUrl: `/generated/${line.lineNumber}.mp3`,
        durationInFrames: 90,
        broll,
        ...(broll ? { brolls: [broll] } : { brolls: [] }),
        words: [],
        captionGroups: [],
      };
    }),
  };
}

const bareProps: MainCompositionInputProps = {
  fps: 30,
  companyId: "dapital",
  companyAssetFolder: "public/assets/dapital",
  background: null,
  segments: [],
};

describe("exclusive render entrypoint guard", () => {
  it("binds persisted authority before render reuse and rejects speaker/hash tampering", async () => {
    const contract = await buildCurrentDapitalContract();
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    const props = persistedPropsForContract(contract);
    const audit = buildPersistedCompositionContractBindingAudit(props, "dapital");
    assert.equal(audit?.bindingValid, true, audit?.issues.join("\n"));

    const tampered = structuredClone(props);
    assert.ok(tampered.segments[0]);
    tampered.segments[0].speaker = tampered.segments[0].speaker === "stewie" ? "peter" : "stewie";
    const tamperedAudit = buildPersistedCompositionContractBindingAudit(tampered, "dapital");
    assert.equal(tamperedAudit?.bindingValid, false);
    assert.match(tamperedAudit?.issues.join(" ") ?? "", /does not match the script text/i);

    const torn = structuredClone(props);
    assert.ok(torn.authoritativeQualityContract);
    torn.authoritativeQualityContract.digest = "0".repeat(64);
    assert.throws(
      () => buildPersistedCompositionContractBindingAudit(torn, "dapital"),
      /malformed|invalid digest/i,
    );
  });

  it("rebuilds submitted current authority with the same reference, version, and digest", async () => {
    const submittedContract = await buildCurrentDapitalContract();
    assert.equal(submittedContract.approved, true, submittedContract.errors.join("\n"));
    const submittedAuthority = createExclusiveVisualContractAuthority(submittedContract);

    const rebuilt = await rebuildExclusiveRenderQualityContract({
      companyId: "dapital",
      script: AUTHORITATIVE_DAPITAL_SCRIPT,
      scriptMode: "soft_ad_short",
      enableBroll: true,
      submittedContract,
      candidateLoader: currentCandidateLoader,
    });

    assert.ok(rebuilt);
    assert.equal(rebuilt.referenceId, submittedContract.referenceId);
    assert.equal(
      rebuilt.authoringPlanVersion,
      EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
    );
    assert.equal("authoringAnchors" in rebuilt, false);
    assert.equal("authoringAnchors" in submittedContract, false);
    assert.equal(
      createExclusiveVisualContractAuthority(rebuilt).digest,
      submittedAuthority.digest,
    );
    assert.deepEqual(
      validateExclusiveVisualContractBinding(rebuilt, "dapital", AUTHORITATIVE_DAPITAL_SCRIPT),
      [],
    );
  });

  it("rebuilds a true zero-ad authority without re-inserting brand or CTA", async () => {
    const submittedContract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "G09",
      script: CONTENT_ONLY_DAPITAL_SCRIPT,
      approvedCtaTokens: ["ALPHA"],
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
      integrationStyle: "none",
      candidateLoader: currentCandidateLoader,
    });
    assert.equal(submittedContract.approved, true, submittedContract.errors.join("\n"));

    const rebuilt = await rebuildExclusiveRenderQualityContract({
      companyId: "dapital",
      script: CONTENT_ONLY_DAPITAL_SCRIPT,
      scriptMode: "soft_ad_short",
      enableBroll: true,
      submittedContract,
      candidateLoader: currentCandidateLoader,
    });

    assert.ok(rebuilt);
    assert.equal(rebuilt.integrationStyle, "none");
    assert.ok(rebuilt.lines.every((line) =>
      line.expectation !== "official_product" && line.expectation !== "cta"
    ));
    assert.doesNotMatch(CONTENT_ONLY_DAPITAL_SCRIPT, /\bDapital\b|Comment ALPHA/i);
  });

  it("rebuilds edited copy from digest authority while preserving reference and current version", async () => {
    const authoritativeContract = await buildCurrentDapitalContract();
    assert.equal(authoritativeContract.approved, true, authoritativeContract.errors.join("\n"));
    const authoringAuthority = createExclusiveVisualContractAuthority(authoritativeContract);

    const rebuilt = await rebuildExclusiveRenderQualityContract({
      companyId: "dapital",
      script: EDITED_DAPITAL_SCRIPT,
      scriptMode: "soft_ad_short",
      enableBroll: true,
      authoringAuthority,
      candidateLoader: currentCandidateLoader,
    });

    assert.ok(rebuilt);
    assert.notEqual(rebuilt.scriptSha256, authoritativeContract.scriptSha256);
    assert.equal(rebuilt.referenceId, authoritativeContract.referenceId);
    assert.equal(rebuilt.authoringPlanVersion, EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION);
    assert.equal("authoringAnchors" in rebuilt, false);
    assert.notEqual(
      createExclusiveVisualContractAuthority(rebuilt).digest,
      authoringAuthority.digest,
    );
    assert.deepEqual(
      validateExclusiveVisualContractBinding(rebuilt, "dapital", EDITED_DAPITAL_SCRIPT),
      [],
    );
  });

  it("rejects a deleted current plan marker and eleven-line current authority before inventory lookup", async () => {
    const submittedContract = await buildCurrentDapitalContract();
    assert.equal(submittedContract.approved, true, submittedContract.errors.join("\n"));
    let candidateLoads = 0;
    const candidateLoader = async () => {
      candidateLoads += 1;
      return [];
    };

    await assert.rejects(
      () => rebuildExclusiveRenderQualityContract({
        companyId: "dapital",
        script: AUTHORITATIVE_DAPITAL_SCRIPT,
        scriptMode: "soft_ad_short",
        enableBroll: true,
        submittedContract: {
          ...submittedContract,
          authoringPlanVersion: undefined,
        },
        candidateLoader,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED");
        assert.match(error.message, /semantic-gallery-first-v2 visual authority/i);
        return true;
      },
    );

    const elevenLineScript = AUTHORITATIVE_DAPITAL_SCRIPT
      .split("\n")
      .slice(0, -1)
      .join("\n");
    await assert.rejects(
      () => rebuildExclusiveRenderQualityContract({
        companyId: "dapital",
        script: elevenLineScript,
        scriptMode: "soft_ad_short",
        enableBroll: true,
        submittedContract: {
          ...submittedContract,
          scriptSha256: createHash("sha256").update(elevenLineScript).digest("hex"),
          lines: submittedContract.lines.slice(0, -1),
        },
        candidateLoader,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED");
        assert.match(error.issues.join(" "), /requires exactly 12 dialogue lines \(got 11\)/i);
        return true;
      },
    );
    assert.equal(candidateLoads, 0);
  });

  it("revalidates canonical line 9 and CTA line 12 against the rebuilt contract", async () => {
    const authoritativeContract = await buildCurrentDapitalContract();
    assert.equal(authoritativeContract.approved, true, authoritativeContract.errors.join("\n"));
    const authoringAuthority = createExclusiveVisualContractAuthority(authoritativeContract);
    const editedScripts = [
      AUTHORITATIVE_DAPITAL_SCRIPT.replace(
        "Dapital helps me keep market posts together while I compare what they say.",
        "I use Dapital to keep market posts together while checking what they say.",
      ),
      AUTHORITATIVE_DAPITAL_SCRIPT.replace(
        "Comment ALPHA and I'll send you the best way to hop on.",
        "Comment ALPHA and I'll send you a quick way to hop on.",
      ),
    ];
    let candidateLoads = 0;

    for (const [index, script] of editedScripts.entries()) {
      await assert.rejects(
        () => rebuildExclusiveRenderQualityContract({
          companyId: "dapital",
          script,
          scriptMode: "soft_ad_short",
          enableBroll: true,
          authoringAuthority,
          candidateLoader: async (params) => {
            candidateLoads += 1;
            return currentCandidateLoader(params);
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof ExclusiveRenderPreflightError);
          assert.equal(error.code, "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED");
          assert.match(
            error.issues.join(" "),
            index === 0 ? /canonical brand body/i : /canonical CTA body/i,
          );
          return true;
        },
      );
    }
    assert.equal(candidateLoads, 0, "canonical copy edits fail before inventory lookup");
  });

  it("rejects torn props/sidecar authorities before a stale script can select either one", async () => {
    const currentContract = await buildCurrentDapitalContract();
    const editedContract = await rebuildExclusiveRenderQualityContract({
      companyId: "dapital",
      script: EDITED_DAPITAL_SCRIPT,
      scriptMode: "soft_ad_short",
      enableBroll: true,
      authoringAuthority: createExclusiveVisualContractAuthority(currentContract),
      candidateLoader: currentCandidateLoader,
    });
    assert.ok(editedContract);
    const currentAuthority = createExclusiveVisualContractAuthority(currentContract);
    const editedAuthority = createExclusiveVisualContractAuthority(editedContract);
    assert.notEqual(currentAuthority.digest, editedAuthority.digest);

    assert.throws(
      () => resolveStoredExclusiveAuthoringAuthority({
        companyId: "dapital",
        // Even though the stale script binds one candidate, distinct persisted
        // digests are a torn state and cannot choose authority by caller text.
        script: AUTHORITATIVE_DAPITAL_SCRIPT,
        propsAuthority: editedAuthority,
        sidecarAuthority: currentAuthority,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_VISUAL_CONTRACT_INVALID");
        assert.match(error.message, /conflicting authorities.*before paid work/i);
        return true;
      },
    );
    assert.equal(
      resolveStoredExclusiveAuthoringAuthority({
        companyId: "dapital",
        script: EDITED_DAPITAL_SCRIPT,
        propsAuthority: editedAuthority,
        sidecarAuthority: structuredClone(editedAuthority),
      })?.digest,
      editedAuthority.digest,
    );
  });

  it("requires contracts for soft ads and branded technical requests, not historical non-ad explainers", () => {
    const nonBrandScript = "Stewie: My laptop has three tabs open while I look for one saved note.";
    assert.equal(requiresExclusiveRenderQuality({
      companyId: "dapital",
      script: nonBrandScript,
      scriptMode: "soft_ad_short",
    }), true);
    assert.equal(requiresExclusiveRenderQuality({
      companyId: "dapital",
      script: nonBrandScript,
      scriptMode: "technical_explainer",
    }), false);
    assert.equal(isBrandedGoldenExclusiveScript(
      "cluely",
      "Stewie: Comment CALL and I'll send you the checklist.",
    ), true);
    assert.equal(requiresExclusiveRenderQuality({
      companyId: "cluely",
      script: "Stewie: Cluely keeps relevant live context organized while I answer.",
      scriptMode: "technical_explainer",
    }), true);
    assert.equal(requiresExclusiveRenderQuality({
      companyId: "interviewcoder",
      script: "Stewie: InterviewCoder helps with practice.",
      scriptMode: "soft_ad_short",
    }), false);
  });

  it("blocks branded technical mode and disabled B-roll before consulting the asset loader", async () => {
    let candidateLoads = 0;
    const candidateLoader = async () => {
      candidateLoads += 1;
      return [];
    };
    await assert.rejects(
      () => rebuildExclusiveRenderQualityContract({
        companyId: "dapital",
        script: "Stewie: Dapital keeps market posts together while I compare them.",
        scriptMode: "technical_explainer",
        enableBroll: true,
        candidateLoader,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_SCRIPT_MODE_MISMATCH");
        return true;
      },
    );
    await assert.rejects(
      () => rebuildExclusiveRenderQualityContract({
        companyId: "cluely",
        script: "Stewie: My laptop has three notes open beside the meeting window.",
        scriptMode: "soft_ad_short",
        enableBroll: false,
        candidateLoader,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_BROLL_REQUIRED");
        return true;
      },
    );
    assert.equal(candidateLoads, 0);
  });

  it("classifies malformed contract rows as a 422 preflight error without touching inventory", async () => {
    let candidateLoads = 0;
    await assert.rejects(
      () => rebuildExclusiveRenderQualityContract({
        companyId: "dapital",
        script: "Stewie: My laptop froze while a crowded post filled the screen.",
        scriptMode: "soft_ad_short",
        enableBroll: true,
        submittedContract: {
          version: "golden-v1",
          companyId: "dapital",
          referenceId: "malformed",
          scriptSha256: "hash",
          approved: true,
          errors: [],
          lines: [null],
        },
        candidateLoader: async () => {
          candidateLoads += 1;
          return [];
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveRenderPreflightError);
        assert.equal(error.code, "EXCLUSIVE_VISUAL_CONTRACT_INVALID");
        return true;
      },
    );
    assert.equal(candidateLoads, 0);
  });

  it("skips rebuilding for a non-brand technical explainer", async () => {
    let candidateLoads = 0;
    const contract = await rebuildExclusiveRenderQualityContract({
      companyId: "dapital",
      script: "Stewie: My laptop has three tabs open while I look for one saved note.",
      scriptMode: "technical_explainer",
      enableBroll: false,
      candidateLoader: async () => {
        candidateLoads += 1;
        return [];
      },
    });
    assert.equal(contract, undefined);
    assert.equal(candidateLoads, 0);
  });

  it("refuses to apply branded Dapital render props without a server-owned contract", async () => {
    await assert.rejects(
      () => applyExclusiveBeatPipeline({
        companyId: "dapital",
        enableBroll: true,
        scriptMode: "soft_ad_short",
        script: "Stewie: Dapital keeps market posts together while I compare them.",
        segments: [{
          lineNumber: 1,
          speaker: "Stewie",
          text: "Dapital keeps market posts together while I compare them.",
        }],
        props: bareProps,
      }),
      /server-rebuilt exclusive visual contract is required/i,
    );

    const historicalProps: MainCompositionInputProps = { ...bareProps, companyId: "cluely" };
    assert.equal(await applyExclusiveBeatPipeline({
      companyId: "cluely",
      enableBroll: false,
      scriptMode: "technical_explainer",
      script: "Stewie: My laptop has three tabs open beside the meeting notes.",
      segments: [{
        lineNumber: 1,
        speaker: "Stewie",
        text: "My laptop has three tabs open beside the meeting notes.",
      }],
      props: historicalProps,
    }), historicalProps);
  });

  it("fails closed when the beat renderer cannot materialize a contract-owned visual", async () => {
    const script = "Stewie: My laptop froze while a crowded market post filled the screen.";
    const contract = await buildExclusiveVisualContract({
      companyId: "dapital",
      referenceId: "missing-ai-output",
      script,
      candidateLoader: async () => [],
    });
    assert.equal(contract.approved, true, contract.errors.join("\n"));
    assert.equal(contract.lines[0]?.allowAiConcept, true);
    assert.deepEqual(contract.lines[0]?.assetIds, []);

    await assert.rejects(
      () => applyExclusiveBeatPipeline({
        companyId: "dapital",
        enableBroll: true,
        scriptMode: "soft_ad_short",
        script,
        segments: [{
          lineNumber: 1,
          speaker: "stewie",
          text: contract.lines[0]!.spokenText,
        }],
        props: {
          ...bareProps,
          segments: [{
            id: "segment-1",
            lineNumber: 1,
            text: contract.lines[0]!.spokenText,
            speaker: "stewie",
            audioUrl: "/generated/line-1.mp3",
            durationInFrames: 120,
            broll: null,
            words: [],
            captionGroups: [],
          }],
        },
        qualityContract: contract,
      }),
      /output is not bound.*line 1/i,
    );
  });

  it("keeps server preflight ahead of planner, TTS, props repair, and render application", async () => {
    const webRoot = path.resolve(process.cwd());
    const segmentRoute = await readFile(path.join(webRoot, "app/api/generate/segment/route.ts"), "utf8");
    const autoProduce = await readFile(path.join(webRoot, "lib/autoProduceClient.ts"), "utf8");
    const generateRoute = await readFile(path.join(webRoot, "app/api/generate/route.ts"), "utf8");
    const dapitalRepair = await readFile(path.join(webRoot, "lib/dapitalRepair.ts"), "utf8");
    // The per-video pipeline moved to lib/renderOneExclusiveVideo.ts
    // (exclusive-queue rebuild §2.1); the CLI now delegates to it.
    const cliBatch = await readFile(path.join(webRoot, "lib/renderOneExclusiveVideo.ts"), "utf8");
    const repairCli = await readFile(path.join(webRoot, "scripts/repair-dapital-render.ts"), "utf8");
    const renderRoute = await readFile(path.join(webRoot, "app/api/render/localRoute.ts"), "utf8");
    const beatRenderProps = await readFile(path.join(webRoot, "lib/beatRenderProps.ts"), "utf8");

    const segmentAuthorityHelper = segmentRoute.indexOf("async function readExistingQualityAuthority");
    const segmentAuthorityHelperRead = segmentRoute.indexOf("readFile(authorityPath", segmentAuthorityHelper);
    const segmentPriorBinding = segmentRoute.indexOf("resolveStoredExclusiveAuthoringAuthority", segmentAuthorityHelperRead);
    const segmentLock = segmentRoute.indexOf("const generationLock = await acquireExclusiveGenerationLock");
    const segmentContext = segmentRoute.indexOf("await readExistingRenderContext(propsPath)", segmentLock);
    const segmentAuthorityRead = segmentRoute.indexOf("await readExistingQualityAuthority", segmentContext);
    const segmentPreflight = segmentRoute.indexOf("qualityContract = await rebuildExclusiveRenderQualityContract", segmentAuthorityRead);
    const segmentInheritedAuthority = segmentRoute.indexOf("authoringAuthority: exclusiveQualityRequired", segmentPreflight);
    const segmentPlanner = segmentRoute.indexOf("let planned = await planSegments(parsed, company, scriptMode)");
    const segmentTts = segmentRoute.indexOf("const speech = await synthesizeSpeechDetailed", segmentPlanner);
    const segmentPropsWrite = segmentRoute.indexOf("writeGeneratedJsonAtomically(propsPath, patchedProps)", segmentTts);
    const segmentAuthoritySidecar = segmentRoute.indexOf("getGeneratedQualityContractPath(company.id, variantId)", segmentPropsWrite);
    assert.ok(segmentAuthorityHelper > 0 && segmentAuthorityHelper < segmentAuthorityHelperRead);
    assert.ok(segmentAuthorityHelperRead < segmentPriorBinding && segmentPriorBinding < segmentLock);
    assert.ok(segmentLock > 0 && segmentLock < segmentContext);
    assert.ok(segmentContext < segmentAuthorityRead && segmentAuthorityRead < segmentPreflight);
    assert.ok(segmentPreflight < segmentInheritedAuthority && segmentInheritedAuthority < segmentPlanner);
    assert.ok(segmentPlanner < segmentTts && segmentTts < segmentPropsWrite);
    assert.ok(segmentPropsWrite < segmentAuthoritySidecar);

    const repairStart = autoProduce.indexOf("async function repairGeneratedPropsFromPayload");
    const repairPreflight = autoProduce.indexOf("await rebuildExclusiveRenderQualityContract", repairStart);
    const repairAuthority = autoProduce.indexOf("createExclusiveVisualContractAuthority(qualityContract)", repairPreflight);
    const repairScopedVariant = autoProduce.indexOf("getCompanyScopedVariantId(params.companyId, params.variantId)", repairAuthority);
    const repairLock = autoProduce.indexOf("generationLock = await acquireExclusiveGenerationLock({ scopedVariantId })", repairScopedVariant);
    const repairLockAcquired = autoProduce.indexOf("if (generationLock.acquired) break", repairLock);
    const repairPropsAuthority = autoProduce.indexOf("frameProps.authoritativeQualityContract = authority", repairLockAcquired);
    const repairAuthoritySidecar = autoProduce.indexOf("getGeneratedQualityContractPath(params.companyId, params.variantId)", repairPropsAuthority);
    const repairApply = autoProduce.indexOf("await applyExclusiveBeatPipeline", repairStart);
    const repairFinalAuthority = autoProduce.indexOf("props.authoritativeQualityContract = authority", repairApply);
    const repairPropsWrite = autoProduce.indexOf("writeGeneratedJsonAtomically(propsPath, props)", repairFinalAuthority);
    const repairLockRelease = autoProduce.indexOf("await generationLock.release()", repairPropsWrite);
    assert.ok(repairStart > 0 && repairStart < repairPreflight);
    assert.ok(repairPreflight < repairAuthority && repairAuthority < repairScopedVariant);
    assert.ok(repairScopedVariant < repairLock && repairLock < repairLockAcquired);
    assert.ok(repairLockAcquired < repairPropsAuthority);
    assert.ok(repairPropsAuthority < repairAuthoritySidecar && repairAuthoritySidecar < repairApply);
    assert.ok(repairApply < repairFinalAuthority && repairFinalAuthority < repairPropsWrite);
    assert.ok(repairPropsWrite < repairLockRelease);
    assert.match(autoProduce.slice(repairLock, repairPropsAuthority), /stopped before paid work/);

    const dapitalAuthorityPreflight = dapitalRepair.indexOf("await resolveDapitalRepairAuthority");
    const dapitalAuthorityPersist = dapitalRepair.indexOf("await params.persistValidatedAuthority");
    const dapitalPaidRepair = dapitalRepair.indexOf("await generateRepairBroll");
    assert.ok(dapitalAuthorityPreflight > 0 && dapitalAuthorityPreflight < dapitalAuthorityPersist);
    assert.ok(dapitalAuthorityPersist < dapitalPaidRepair);

    const cliServerPreflight = cliBatch.indexOf("await requestExclusiveContractPreflight");
    const cliCachedAuthority = cliBatch.indexOf("await requireExclusiveCachedAuthorityArtifacts", cliServerPreflight);
    const cliCachedDecision = cliBatch.indexOf("cachedAuthorityTrusted &&", cliCachedAuthority);
    const cliInvalidateOldAuthority = cliBatch.indexOf(
      "invalidateRenderArtifactAuthorityByFilePath(finalPath)",
      cliCachedDecision,
    );
    const cliGenerate = cliBatch.indexOf("await readSseUntilDone<GenerateResponse>", cliCachedDecision);
    const cliGeneratedSidecar = cliBatch.indexOf("await readExclusiveContractAuthoritySidecar", cliGenerate);
    const cliCompositionBinding = cliBatch.indexOf(
      "const preRenderContractBinding = await buildVerifiedCompositionContractBindingAudit",
      cliGeneratedSidecar,
    );
    const cliRender = cliBatch.indexOf("await renderMutedWithRetry", cliGeneratedSidecar);
    assert.ok(cliServerPreflight > 0 && cliServerPreflight < cliCachedAuthority);
    assert.ok(cliCachedAuthority < cliCachedDecision && cliCachedDecision < cliInvalidateOldAuthority);
    assert.ok(cliInvalidateOldAuthority < cliGenerate);
    assert.ok(cliGenerate < cliGeneratedSidecar && cliGeneratedSidecar < cliCompositionBinding);
    assert.ok(cliCompositionBinding < cliRender);

    const persistedRenderBinding = renderRoute.indexOf(
      "const persistedContractBinding = buildPersistedCompositionContractBindingAudit",
    );
    const cachedRenderReuse = renderRoute.indexOf("if (canReuseExistingRender", persistedRenderBinding);
    const contractSafeBrollDrop = renderRoute.indexOf(
      "if (!contractBound && blockingIssues.length === 0",
      cachedRenderReuse,
    );
    const brollDrop = renderRoute.indexOf("dropFailedBrollRefs", contractSafeBrollDrop);
    assert.ok(persistedRenderBinding > 0 && persistedRenderBinding < cachedRenderReuse);
    assert.ok(cachedRenderReuse < contractSafeBrollDrop && contractSafeBrollDrop < brollDrop);

    const repairAuthorityInvalidation = repairCli.indexOf(
      "invalidateRenderArtifactAuthorityByFilePath(repairRenderPath)",
    );
    const repairConcurrencyGuard = repairCli.indexOf(
      'parseExclusiveRenderConcurrency(argValue("concurrency"))',
    );
    const repairRoundDispatch = repairCli.indexOf("const result = await runRepairRound({", repairConcurrencyGuard);
    const repairFirstRender = repairCli.indexOf("await renderMutedWithRetry", repairAuthorityInvalidation);
    const repairPublishMux = repairCli.indexOf(
      "await muxFinalVideo(mutedVideoPath, wavPath, repairRenderPath)",
      repairFirstRender,
    );
    assert.ok(repairAuthorityInvalidation > 0 && repairAuthorityInvalidation < repairFirstRender);
    assert.ok(repairFirstRender < repairPublishMux);
    assert.ok(repairConcurrencyGuard > 0 && repairConcurrencyGuard < repairRoundDispatch);

    const generatePreflight = generateRoute.indexOf("authoritativeQualityContract = await rebuildExclusiveRenderQualityContract");
    const generateSubmittedAuthority = generateRoute.indexOf("submittedContract,", generatePreflight);
    const generateDigestPin = generateRoute.indexOf("body.authoritativeContractDigest !== authoritativeQualityContractAuthority.digest");
    const noSpendReturn = generateRoute.indexOf("if (body.preflightOnly === true)", generatePreflight);
    const generateLock = generateRoute.indexOf("acquireExclusiveGenerationLock", noSpendReturn);
    const generateStream = generateRoute.indexOf("const stream = new ReadableStream", generatePreflight);
    const authoritySidecar = generateRoute.indexOf("getGeneratedQualityContractPath(company.id, variantId)", generateStream);
    const generateTts = generateRoute.indexOf("let speech = await synthesizeSpeechDetailed", generateStream);
    assert.ok(generatePreflight > 0 && generatePreflight < generateSubmittedAuthority);
    assert.ok(generateSubmittedAuthority < generateDigestPin);
    assert.ok(generateDigestPin < noSpendReturn && noSpendReturn < generateLock);
    assert.ok(generateLock < generateStream && generateStream < authoritySidecar && authoritySidecar < generateTts);
    assert.match(generateRoute, /authoritativeQualityContract:\s*authoritativeQualityContractAuthority/);
    const finalBeatAssets = beatRenderProps.indexOf(
      "applyDapitalGalleryBrollToFrameProps(withBeats",
    );
    const finalAssetQa = beatRenderProps.indexOf(
      "brollAssetQa: buildBrollAssetQaReport",
      finalBeatAssets,
    );
    const finalBinding = beatRenderProps.indexOf(
      "const binding = buildCompositionContractBindingAudit",
      finalAssetQa,
    );
    assert.ok(finalBeatAssets > 0 && finalBeatAssets < finalAssetQa);
    assert.ok(finalAssetQa < finalBinding);
    assert.match(
      beatRenderProps.slice(finalAssetQa, finalBinding),
      /segments:\s*renderedProps\.segments/,
    );
    const generateBeatApply = generateRoute.indexOf(
      "renderProps = await applyExclusiveBeatPipeline",
    );
    const generateQaSync = generateRoute.indexOf(
      "response.qualityReport.brollAssetQa = renderProps.qualityReport.brollAssetQa",
      generateBeatApply,
    );
    const generatePropsWrite = generateRoute.indexOf(
      "await writeGeneratedJsonAtomically(variantPath, renderProps)",
      generateQaSync,
    );
    assert.ok(generateBeatApply > 0 && generateBeatApply < generateQaSync);
    assert.ok(generateQaSync < generatePropsWrite);

    for (const [label, source] of [
      ["generate", generateRoute],
      ["segment", segmentRoute],
      ["autoProduce", autoProduce],
    ] as const) {
      const calls = source.split("applyExclusiveBeatPipeline({").slice(1);
      assert.ok(calls.length > 0, `${label} must call applyExclusiveBeatPipeline`);
      assert.ok(calls.every((call) => call.slice(0, 700).includes("qualityContract")),
        `${label} has an applyExclusiveBeatPipeline call without a quality contract`);
    }
  });
});
