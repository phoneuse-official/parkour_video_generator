import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { applyExclusiveBeatPipeline } from "../lib/beatRenderProps";
import {
  ExclusiveRenderPreflightError,
  isBrandedGoldenExclusiveScript,
  rebuildExclusiveRenderQualityContract,
  requiresExclusiveRenderQuality,
} from "../lib/exclusiveRenderQuality";
import type { MainCompositionInputProps } from "../lib/types";

const bareProps: MainCompositionInputProps = {
  fps: 30,
  companyId: "dapital",
  companyAssetFolder: "public/assets/dapital",
  background: null,
  segments: [],
};

describe("exclusive render entrypoint guard", () => {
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

  it("keeps server preflight ahead of planner, TTS, props repair, and render application", async () => {
    const webRoot = path.resolve(process.cwd());
    const segmentRoute = await readFile(path.join(webRoot, "app/api/generate/segment/route.ts"), "utf8");
    const autoProduce = await readFile(path.join(webRoot, "lib/autoProduceClient.ts"), "utf8");
    const generateRoute = await readFile(path.join(webRoot, "app/api/generate/route.ts"), "utf8");
    const dapitalRepair = await readFile(path.join(webRoot, "lib/dapitalRepair.ts"), "utf8");
    const cliBatch = await readFile(path.join(webRoot, "scripts/cli-render-batch.ts"), "utf8");
    const repairCli = await readFile(path.join(webRoot, "scripts/repair-dapital-render.ts"), "utf8");

    const segmentPreflight = segmentRoute.indexOf("qualityContract = await rebuildExclusiveRenderQualityContract");
    const segmentLock = segmentRoute.indexOf("acquireExclusiveGenerationLock", segmentPreflight);
    const segmentAuthoritySidecar = segmentRoute.indexOf("getGeneratedQualityContractPath(company.id, variantId)", segmentLock);
    const segmentPlanner = segmentRoute.indexOf("let planned = await planSegments(parsed, company, scriptMode)");
    const segmentTts = segmentRoute.indexOf("const speech = await synthesizeSpeechDetailed", segmentPlanner);
    assert.ok(segmentPreflight > 0 && segmentPreflight < segmentLock);
    assert.ok(segmentLock < segmentAuthoritySidecar && segmentAuthoritySidecar < segmentPlanner);
    assert.ok(segmentPlanner < segmentTts);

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
    const cliRender = cliBatch.indexOf("await renderMutedWithRetry", cliGeneratedSidecar);
    assert.ok(cliServerPreflight > 0 && cliServerPreflight < cliCachedAuthority);
    assert.ok(cliCachedAuthority < cliCachedDecision && cliCachedDecision < cliInvalidateOldAuthority);
    assert.ok(cliInvalidateOldAuthority < cliGenerate);
    assert.ok(cliGenerate < cliGeneratedSidecar && cliGeneratedSidecar < cliRender);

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

    const generatePreflight = generateRoute.indexOf("authoritativeQualityContract = await buildExclusiveVisualContract");
    const generateDigestPin = generateRoute.indexOf("body.authoritativeContractDigest !== authoritativeQualityContractAuthority.digest");
    const noSpendReturn = generateRoute.indexOf("if (body.preflightOnly === true)", generatePreflight);
    const generateLock = generateRoute.indexOf("acquireExclusiveGenerationLock", noSpendReturn);
    const generateStream = generateRoute.indexOf("const stream = new ReadableStream", generatePreflight);
    const authoritySidecar = generateRoute.indexOf("getGeneratedQualityContractPath(company.id, variantId)", generateStream);
    const generateTts = generateRoute.indexOf("const speech = await synthesizeSpeechDetailed", generateStream);
    assert.ok(generatePreflight > 0 && generatePreflight < generateDigestPin);
    assert.ok(generateDigestPin < noSpendReturn && noSpendReturn < generateLock);
    assert.ok(generateLock < generateStream && generateStream < authoritySidecar && authoritySidecar < generateTts);
    assert.match(generateRoute, /authoritativeQualityContract:\s*authoritativeQualityContractAuthority/);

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
