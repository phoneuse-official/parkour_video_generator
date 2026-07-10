import { NextResponse } from "next/server";

import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import { fileExists, markDecision, withDiscoveryLock } from "@/lib/discovery/store";
import { getGeneratedRenderPath } from "@/lib/generatedPaths";
import { registerRenderedKeyword } from "@/lib/keywordRegistry";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { isSafeVariantId } from "@/lib/variant";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import type { QueueStatus, RenderedPublishMetadata } from "@/lib/discovery/types";
import type { NeuralViralityReport } from "@/lib/neuralViralityTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isDecision(value: unknown): value is Exclude<QueueStatus, "new" | "expired"> {
  return (
    value === "bridge-rejected" ||
    value === "generated" ||
    value === "rendered" ||
    value === "published" ||
    value === "rejected"
  );
}

function isNeuralViralityReport(value: unknown): value is NeuralViralityReport {
  if (!value || typeof value !== "object") {
    return false;
  }
  const report = value as Partial<NeuralViralityReport>;
  return (
    typeof report.id === "string" &&
    typeof report.generatedAt === "string" &&
    typeof report.ok === "boolean" &&
    typeof report.status === "string" &&
    typeof report.backend === "string" &&
    typeof report.modelId === "string" &&
    (typeof report.score === "number" || report.score === null) &&
    typeof report.threshold === "number" &&
    typeof report.viralBand === "string" &&
    (typeof report.viralCandidate === "boolean" || report.viralCandidate === null) &&
    typeof report.confidence === "number" &&
    typeof report.components === "object" &&
    report.components !== null &&
    typeof report.signals === "object" &&
    report.signals !== null &&
    Array.isArray(report.recommendations) &&
    Array.isArray(report.limitations)
  );
}

function isSopComplianceReport(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  const report = value as {
    status?: unknown;
    issues?: unknown;
    script?: unknown;
    broll?: unknown;
  };
  return (
    (report.status === "pass" || report.status === "needs_review" || report.status === "fail") &&
    Array.isArray(report.issues) &&
    typeof report.script === "object" &&
    report.script !== null &&
    typeof report.broll === "object" &&
    report.broll !== null
  );
}

function parseGrowthQa(value: unknown): RenderedPublishMetadata["growthQa"] | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const qa = value as {
    status?: unknown;
    readyToPost?: unknown;
    publishScore?: unknown;
    issues?: unknown;
    repairActions?: unknown;
  };
  if (
    qa.status !== "pass" &&
    qa.status !== "repair" &&
    qa.status !== "manual_review" &&
    qa.status !== "not_applicable"
  ) {
    return undefined;
  }
  const status = qa.status;
  return {
    status,
    readyToPost: qa.readyToPost === true,
    publishScore: typeof qa.publishScore === "number" && Number.isFinite(qa.publishScore)
      ? qa.publishScore
      : 0,
    issues: Array.isArray(qa.issues)
      ? qa.issues
          .filter((issue): issue is {
            type?: unknown;
            severity?: unknown;
            message?: unknown;
            startSec?: unknown;
            endSec?: unknown;
            lineNumber?: unknown;
            suggestedAction?: unknown;
          } => typeof issue === "object" && issue !== null)
          .map((issue) => ({
            type: typeof issue.type === "string" ? issue.type : "manual_review",
            severity: (
              issue.severity === "low" || issue.severity === "medium" || issue.severity === "high"
                ? issue.severity
                : "medium"
            ) as "low" | "medium" | "high",
            message: typeof issue.message === "string" ? issue.message.slice(0, 500) : "",
            startSec: typeof issue.startSec === "number" && Number.isFinite(issue.startSec) ? issue.startSec : undefined,
            endSec: typeof issue.endSec === "number" && Number.isFinite(issue.endSec) ? issue.endSec : undefined,
            lineNumber:
              typeof issue.lineNumber === "number" && Number.isFinite(issue.lineNumber)
                ? issue.lineNumber
                : undefined,
            suggestedAction: typeof issue.suggestedAction === "string" ? issue.suggestedAction : "manual_review",
          }))
      : [],
    repairActions: Array.isArray(qa.repairActions)
      ? qa.repairActions.filter((action): action is string => typeof action === "string").slice(0, 12)
      : [],
  };
}

async function patch(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: {
    candidateId?: unknown;
    companyId?: unknown;
    decision?: unknown;
    reason?: unknown;
    variantIds?: unknown;
    renderedVariantId?: unknown;
    renderedTitle?: unknown;
    renderedCaption?: unknown;
    renderedDmTemplate?: unknown;
    driveUploadStatus?: unknown;
    driveFileId?: unknown;
    driveWebViewLink?: unknown;
    driveFolderId?: unknown;
    driveUploadedAt?: unknown;
    driveUploadError?: unknown;
    publishScore?: unknown;
    readyToPost?: unknown;
    publishNotes?: unknown;
    growthQa?: unknown;
    renderFps?: unknown;
    renderWarnings?: unknown;
    posterUrl?: unknown;
    renderFrameQa?: unknown;
    neuralVirality?: unknown;
    keyword?: unknown;
    scriptScore?: unknown;
    scriptIssues?: unknown;
    firstThreeSecondsScore?: unknown;
    socialResponseScore?: unknown;
    viralPotentialScore?: unknown;
    viralCandidate?: unknown;
    visualBeats?: unknown;
    captionCoverage?: unknown;
    sopCompliance?: unknown;
    publishingQueuedStatus?: unknown;
    profileSlot?: unknown;
    backgroundId?: unknown;
    creativeFingerprint?: unknown;
    creativeDiversityScore?: unknown;
    duplicateRisk?: unknown;
    captionPreset?: unknown;
    characterPreset?: unknown;
    voiceVariation?: unknown;
    brollStyle?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (typeof body.candidateId !== "string" || body.candidateId.trim() === "") {
    return NextResponse.json({ error: "`candidateId` is required." }, { status: 400 });
  }
  const company = getCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json(
      { error: companyIdErrorMessage() },
      { status: 400 },
    );
  }
  if (!isDecision(body.decision)) {
    return NextResponse.json({ error: "Invalid `decision`." }, { status: 400 });
  }

  const variantIds = Array.isArray(body.variantIds)
    ? body.variantIds.filter((value): value is string => isSafeVariantId(value))
    : undefined;
  let renderedFilePath: string | undefined;
  let renderedVariantId: string | undefined;
  if (body.decision === "rendered") {
    if (!isSafeVariantId(body.renderedVariantId)) {
      return NextResponse.json(
        { error: "`renderedVariantId` must be a lowercase slug." },
        { status: 400 },
      );
    }
    renderedVariantId = body.renderedVariantId;
    renderedFilePath = getGeneratedRenderPath(company.id, renderedVariantId);
    if (!(await fileExists(renderedFilePath))) {
      return NextResponse.json(
        { error: "Rendered file does not exist for that variant." },
        { status: 404 },
      );
    }
  }

  try {
    await withDiscoveryLock(async () => {
      await markDecision({
        candidateId: body.candidateId as string,
        companyId: company.id,
        decision: body.decision as Exclude<QueueStatus, "new" | "expired">,
        reason: typeof body.reason === "string" ? body.reason : undefined,
        variantIds,
        renderedVariantId,
        renderedFilePath,
        renderedMetadata:
          renderedVariantId
            ? {
                title: typeof body.renderedTitle === "string" ? body.renderedTitle : undefined,
                caption: typeof body.renderedCaption === "string" ? body.renderedCaption : undefined,
                dmTemplate:
                  typeof body.renderedDmTemplate === "string"
                    ? body.renderedDmTemplate
                    : undefined,
                driveUploadStatus:
                  body.driveUploadStatus === "disabled" ||
                  body.driveUploadStatus === "uploaded" ||
                  body.driveUploadStatus === "failed"
                    ? body.driveUploadStatus
                    : undefined,
                driveFileId:
                  typeof body.driveFileId === "string" ? body.driveFileId : undefined,
                driveWebViewLink:
                  typeof body.driveWebViewLink === "string"
                    ? body.driveWebViewLink
                    : undefined,
                driveFolderId:
                  typeof body.driveFolderId === "string" ? body.driveFolderId : undefined,
                driveUploadedAt:
                  typeof body.driveUploadedAt === "string"
                    ? body.driveUploadedAt
                    : undefined,
                driveUploadError:
                  typeof body.driveUploadError === "string"
                    ? body.driveUploadError
                    : undefined,
                publishScore:
                  typeof body.publishScore === "number" ? body.publishScore : undefined,
                readyToPost:
                  typeof body.readyToPost === "boolean" ? body.readyToPost : undefined,
                publishNotes:
                  Array.isArray(body.publishNotes)
                    ? body.publishNotes.filter(
                        (note): note is string => typeof note === "string",
                      )
                    : undefined,
                growthQa: parseGrowthQa(body.growthQa),
                renderFps:
                  typeof body.renderFps === "number" || body.renderFps === null
                    ? body.renderFps
                    : undefined,
                renderWarnings:
                  Array.isArray(body.renderWarnings)
                    ? body.renderWarnings
                        .filter(
                          (warning): warning is { code: string; message: string } =>
                            typeof warning?.code === "string" &&
                            typeof warning?.message === "string",
                        )
                        .map((warning) => ({
                          code: warning.code,
                          message: warning.message,
                        }))
                    : undefined,
                posterUrl:
                  typeof body.posterUrl === "string" ? body.posterUrl : undefined,
                renderFrameQa:
                  typeof body.renderFrameQa === "object" &&
                  body.renderFrameQa !== null &&
                  typeof (body.renderFrameQa as { qaScore?: unknown }).qaScore === "number"
                    ? {
                        qaScore: (body.renderFrameQa as { qaScore: number }).qaScore,
                        bestCoverFrameId:
                          typeof (body.renderFrameQa as { bestCoverFrameId?: unknown }).bestCoverFrameId === "string"
                            ? (body.renderFrameQa as { bestCoverFrameId: string }).bestCoverFrameId
                            : undefined,
                        bestCoverTimestampSec:
                          typeof (body.renderFrameQa as { bestCoverTimestampSec?: unknown }).bestCoverTimestampSec === "number"
                            ? (body.renderFrameQa as { bestCoverTimestampSec: number }).bestCoverTimestampSec
                            : undefined,
                        issues:
                          Array.isArray((body.renderFrameQa as { issues?: unknown }).issues)
                            ? (body.renderFrameQa as { issues: unknown[] }).issues.filter(
                                (item): item is string => typeof item === "string",
                              )
                            : [],
                        notes:
                          typeof (body.renderFrameQa as { notes?: unknown }).notes === "string"
                            ? (body.renderFrameQa as { notes: string }).notes
                            : "",
                        sampledFrames:
                          Array.isArray((body.renderFrameQa as { sampledFrames?: unknown }).sampledFrames)
                            ? (body.renderFrameQa as { sampledFrames: unknown[] }).sampledFrames
                                .filter((frame): frame is { frameId: string; timestampSec: number; url?: string } => (
                                  typeof (frame as { frameId?: unknown }).frameId === "string" &&
                                  typeof (frame as { timestampSec?: unknown }).timestampSec === "number"
                                ))
                                .map((frame) => ({
                                  frameId: frame.frameId,
                                  timestampSec: frame.timestampSec,
                                  url: typeof frame.url === "string" ? frame.url : undefined,
                                }))
                            : undefined,
                      }
                    : undefined,
                neuralVirality: isNeuralViralityReport(body.neuralVirality)
                  ? body.neuralVirality
                  : undefined,
                keyword: typeof body.keyword === "string" ? body.keyword : undefined,
                scriptScore:
                  typeof body.scriptScore === "number" ? body.scriptScore : undefined,
                scriptIssues:
                  Array.isArray(body.scriptIssues)
                    ? body.scriptIssues.filter(
                        (issue): issue is string => typeof issue === "string",
                      )
                    : undefined,
                firstThreeSecondsScore:
                  typeof body.firstThreeSecondsScore === "number"
                    ? body.firstThreeSecondsScore
                    : undefined,
                socialResponseScore:
                  typeof body.socialResponseScore === "number"
                    ? body.socialResponseScore
                    : undefined,
                viralPotentialScore:
                  typeof body.viralPotentialScore === "number"
                    ? body.viralPotentialScore
                    : undefined,
                viralCandidate:
                  typeof body.viralCandidate === "boolean"
                    ? body.viralCandidate
                    : undefined,
                visualBeats:
                  typeof body.visualBeats === "object" &&
                  body.visualBeats !== null &&
                  typeof (body.visualBeats as { planned?: unknown }).planned === "number" &&
                  typeof (body.visualBeats as { resolved?: unknown }).resolved === "number" &&
                  typeof (body.visualBeats as { fallbackCards?: unknown }).fallbackCards === "number"
                    ? {
                        planned: (body.visualBeats as { planned: number }).planned,
                        resolved: (body.visualBeats as { resolved: number }).resolved,
                        fallbackCards: (body.visualBeats as { fallbackCards: number }).fallbackCards,
                        meaningfulVisualBeats:
                          typeof (body.visualBeats as { meaningfulVisualBeats?: unknown }).meaningfulVisualBeats === "number"
                            ? (body.visualBeats as { meaningfulVisualBeats: number }).meaningfulVisualBeats
                            : undefined,
                        genericCardCount:
                          typeof (body.visualBeats as { genericCardCount?: unknown }).genericCardCount === "number"
                            ? (body.visualBeats as { genericCardCount: number }).genericCardCount
                            : undefined,
                        entityVisualCount:
                          typeof (body.visualBeats as { entityVisualCount?: unknown }).entityVisualCount === "number"
                            ? (body.visualBeats as { entityVisualCount: number }).entityVisualCount
                            : undefined,
                        dataVisualCount:
                          typeof (body.visualBeats as { dataVisualCount?: unknown }).dataVisualCount === "number"
                            ? (body.visualBeats as { dataVisualCount: number }).dataVisualCount
                            : undefined,
                        reactionVisualCount:
                          typeof (body.visualBeats as { reactionVisualCount?: unknown }).reactionVisualCount === "number"
                            ? (body.visualBeats as { reactionVisualCount: number }).reactionVisualCount
                            : undefined,
                        brollQualityScore:
                          typeof (body.visualBeats as { brollQualityScore?: unknown }).brollQualityScore === "number"
                            ? (body.visualBeats as { brollQualityScore: number }).brollQualityScore
                            : undefined,
                        brollDistribution:
                          typeof (body.visualBeats as { brollDistribution?: unknown }).brollDistribution === "object" &&
                          (body.visualBeats as { brollDistribution?: unknown }).brollDistribution !== null
                            ? (body.visualBeats as {
                                brollDistribution: {
                                  totalDurationSec: number;
                                  beatStartsSec: number[];
                                  firstBeatSec?: number;
                                  lastBeatSec?: number;
                                  maxGapSeconds: number;
                                  frontLoaded: boolean;
                                };
                              }).brollDistribution
                            : undefined,
                        maxVisualGapSeconds:
                          typeof (body.visualBeats as { maxVisualGapSeconds?: unknown }).maxVisualGapSeconds === "number"
                            ? (body.visualBeats as { maxVisualGapSeconds: number }).maxVisualGapSeconds
                            : undefined,
                        brollStyleWarnings:
                          Array.isArray((body.visualBeats as { brollStyleWarnings?: unknown }).brollStyleWarnings)
                            ? (body.visualBeats as { brollStyleWarnings: unknown[] }).brollStyleWarnings.filter(
                                (item): item is string => typeof item === "string",
                              )
                            : undefined,
                        openingVisualScore:
                          typeof (body.visualBeats as { openingVisualScore?: unknown }).openingVisualScore === "number"
                            ? (body.visualBeats as { openingVisualScore: number }).openingVisualScore
                            : undefined,
                        openingVisualWarnings:
                          Array.isArray((body.visualBeats as { openingVisualWarnings?: unknown }).openingVisualWarnings)
                            ? (body.visualBeats as { openingVisualWarnings: unknown[] }).openingVisualWarnings.filter(
                                (item): item is string => typeof item === "string",
                              )
                            : undefined,
                        visualDiversityScore:
                          typeof (body.visualBeats as { visualDiversityScore?: unknown }).visualDiversityScore === "number"
                            ? (body.visualBeats as { visualDiversityScore: number }).visualDiversityScore
                            : undefined,
                        visualDiversityWarnings:
                          Array.isArray((body.visualBeats as { visualDiversityWarnings?: unknown }).visualDiversityWarnings)
                            ? (body.visualBeats as { visualDiversityWarnings: unknown[] }).visualDiversityWarnings.filter(
                                (item): item is string => typeof item === "string",
                              )
                            : undefined,
                      }
                    : undefined,
                captionCoverage:
                  typeof body.captionCoverage === "object" &&
                  body.captionCoverage !== null &&
                  typeof (body.captionCoverage as { coveragePercent?: unknown }).coveragePercent === "number" &&
                  typeof (body.captionCoverage as { gapFrames?: unknown }).gapFrames === "number" &&
                  typeof (body.captionCoverage as { emptyCaptionSegments?: unknown }).emptyCaptionSegments === "number"
                    ? {
                        coveragePercent: (body.captionCoverage as { coveragePercent: number }).coveragePercent,
                        gapFrames: (body.captionCoverage as { gapFrames: number }).gapFrames,
                        emptyCaptionSegments: (body.captionCoverage as { emptyCaptionSegments: number }).emptyCaptionSegments,
                      }
                    : undefined,
                sopCompliance:
                  isSopComplianceReport(body.sopCompliance)
                    ? body.sopCompliance
                    : undefined,
                publishingQueuedStatus:
                  body.publishingQueuedStatus === "requested" ||
                  body.publishingQueuedStatus === "failed" ||
                  body.publishingQueuedStatus === "not_applicable"
                    ? body.publishingQueuedStatus
                    : undefined,
                profileSlot:
                  typeof body.profileSlot === "number" && Number.isFinite(body.profileSlot)
                    ? body.profileSlot
                    : undefined,
                backgroundId:
                  typeof body.backgroundId === "string" || body.backgroundId === null
                    ? body.backgroundId
                    : undefined,
                creativeFingerprint:
                  typeof body.creativeFingerprint === "string"
                    ? body.creativeFingerprint
                    : undefined,
                creativeDiversityScore:
                  typeof body.creativeDiversityScore === "number" && Number.isFinite(body.creativeDiversityScore)
                    ? body.creativeDiversityScore
                    : undefined,
                duplicateRisk:
                  typeof body.duplicateRisk === "object" &&
                  body.duplicateRisk !== null &&
                  ((body.duplicateRisk as { level?: unknown }).level === "low" ||
                    (body.duplicateRisk as { level?: unknown }).level === "medium" ||
                    (body.duplicateRisk as { level?: unknown }).level === "high")
                    ? {
                        level: (body.duplicateRisk as { level: "low" | "medium" | "high" }).level,
                        reasons: Array.isArray((body.duplicateRisk as { reasons?: unknown }).reasons)
                          ? (body.duplicateRisk as { reasons: unknown[] }).reasons.filter(
                              (reason): reason is string => typeof reason === "string",
                            )
                          : [],
                      }
                    : undefined,
                captionPreset:
                  typeof body.captionPreset === "string" ? body.captionPreset : undefined,
                characterPreset:
                  typeof body.characterPreset === "string" ? body.characterPreset : undefined,
                voiceVariation:
                  typeof body.voiceVariation === "string" ? body.voiceVariation : undefined,
                brollStyle:
                  typeof body.brollStyle === "string" ? body.brollStyle : undefined,
              }
            : undefined,
      });
    });
    if (renderedVariantId) {
      await registerRenderedKeyword({
        keyword: typeof body.keyword === "string" ? body.keyword : undefined,
        companyId: company.id,
        variantId: renderedVariantId,
        candidateId: body.candidateId as string,
        readyToPost: body.readyToPost === true,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const PATCH = auditedOperatorRoute(patch);
