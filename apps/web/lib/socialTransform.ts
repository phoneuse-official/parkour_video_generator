import "server-only";

import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import { planBridge } from "@/lib/bridgePlanner";
import {
  DiscoveryLockError,
  readQueue,
  withDiscoveryLock,
  writeQueueAtomic,
} from "@/lib/discovery/store";
import { appendHistoryEntry } from "@/lib/history";
import { gradeSourceQuality } from "@/lib/sourceQuality";
import { rewriteLinkedinPostToViralScripts } from "@/lib/viralRewrite";
import type {
  SocialSourcePost,
  ViralRewriteAcceptedResponse,
  ViralRewriteRejectedResponse,
  ViralRewriteResponse,
} from "@/lib/types";
import type { CompanyId } from "@/config/brand";

const QUEUE_PERSIST_LOCK_RETRIES = 3;
const QUEUE_PERSIST_RETRY_DELAY_MS = 350;

export type SocialTransformRequest = {
  companyId: CompanyId;
  post: SocialSourcePost;
  candidateId?: string;
  source: "manual" | "discovery";
  mode?: "full" | "hooks-only";
  intensity?: "normal" | "aggressive";
  force?: boolean;
  allowWeakBridge?: boolean;
};

export function validateSocialTransformRequest(value: unknown): SocialTransformRequest {
  const body = value as Partial<SocialTransformRequest>;
  if (!body.post || typeof body.post.postText !== "string" || body.post.postText.trim() === "") {
    throw new Error("`post.postText` must be a non-empty string.");
  }
  if (body.source !== "manual" && body.source !== "discovery") {
    throw new Error('`source` must be "manual" or "discovery".');
  }
  if (body.mode && body.mode !== "full" && body.mode !== "hooks-only") {
    throw new Error('`mode` must be "full" or "hooks-only".');
  }
  if (body.intensity && body.intensity !== "normal" && body.intensity !== "aggressive") {
    throw new Error('`intensity` must be "normal" or "aggressive".');
  }
  const company = getCompanyConfig(body.companyId);
  if (!company) {
    throw new Error(companyIdErrorMessage());
  }
  return {
    companyId: company.id,
    post: body.post,
    candidateId: typeof body.candidateId === "string" ? body.candidateId : undefined,
    source: body.source,
    mode: body.mode,
    intensity: body.intensity,
    force: body.force === true,
    allowWeakBridge: body.allowWeakBridge === true,
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function persistTransformResult(
  request: SocialTransformRequest,
  response: ViralRewriteAcceptedResponse | ViralRewriteRejectedResponse,
) {
  if (!request.candidateId) {
    return;
  }

  for (let attempt = 0; attempt <= QUEUE_PERSIST_LOCK_RETRIES; attempt++) {
    try {
      await withDiscoveryLock(async () => {
        const entries = await readQueue();
        const entry = entries.find((item) => item.candidate.id === request.candidateId);
        if (!entry) {
          return;
        }

        if (response.bridgePlan) {
          entry.bridgePlans = {
            ...(entry.bridgePlans ?? {}),
            [request.companyId]: response.bridgePlan,
          };
        }
        entry.updatedAt = new Date().toISOString();

        if (response.kind === "rejected") {
          entry.statusByCompany[request.companyId] = "bridge-rejected";
        } else {
          entry.generatedVariantIds = {
            ...(entry.generatedVariantIds ?? {}),
            [request.companyId]: response.variants.map((variant) => variant.id),
          };
          const current = entry.statusByCompany[request.companyId];
          if (current !== "rendered" && current !== "published") {
            entry.statusByCompany[request.companyId] = "generated";
          }
        }

        await writeQueueAtomic(entries);
      });
      return;
    } catch (error) {
      if (!(error instanceof DiscoveryLockError)) {
        throw error;
      }
      if (attempt < QUEUE_PERSIST_LOCK_RETRIES) {
        await sleep(QUEUE_PERSIST_RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      console.warn(
        `[socialTransform] Skipped queue persistence for ${request.candidateId}: discovery lock stayed busy.`,
      );
      return;
    }
  }
}

function lockAcceptedRewriteScripts(
  response: ViralRewriteAcceptedResponse,
): ViralRewriteAcceptedResponse {
  const base =
    response.variants.find((variant) => variant.id === response.recommendedVariantId) ??
    response.variants[0];
  if (!base) {
    return response;
  }

  return {
    ...response,
    variants: response.variants.map((variant, index) => ({
      ...base,
      id: variant.id,
      title:
        index === 0
          ? base.title
          : `${base.title || "Locked script"} - visual ${index + 1}`,
      angle:
        index === 0
          ? base.angle
          : `${base.angle || "Locked script"} visual ${index + 1}`,
    })),
  };
}

export async function transformSocialPost(
  request: SocialTransformRequest,
  options: { appendHistoryOnAccepted?: boolean } = {},
): Promise<ViralRewriteResponse> {
  const company = getCompanyConfig(request.companyId);
  if (!company) {
    throw new Error(companyIdErrorMessage());
  }

  const sourceQuality = await gradeSourceQuality(request.post);
  if (sourceQuality.grade === "REJECT" && !request.force) {
    const rejected: ViralRewriteRejectedResponse = {
      kind: "rejected",
      companyId: company.id,
      originalPost: request.post,
      reason: "source-quality",
      sourceQuality,
    };
    await persistTransformResult(request, rejected);
    return rejected;
  }

  const decision = await planBridge({
    post: request.post,
    company,
    source: request.source,
    candidateId: request.candidateId,
  });

  if (decision.kind === "rejected" && !request.allowWeakBridge && !request.force) {
    const rejected: ViralRewriteRejectedResponse = {
      kind: "rejected",
      companyId: company.id,
      originalPost: request.post,
      reason: "forced-bridge",
      bridgePlan: decision.plan,
      sourceQuality,
    };
    await persistTransformResult(request, rejected);
    return rejected;
  }

  const bridgePlan = decision.plan;
  const bridgeWarning =
    decision.kind === "rejected"
      ? request.force
        ? `Manual force accepted: ${decision.plan.judgeReasoning}`
        : `Weak bridge accepted for automation fallback: ${decision.plan.judgeReasoning}`
      : decision.bridgeWarning;

  const accepted = await rewriteLinkedinPostToViralScripts(
    company,
    request.post,
    request.mode ?? "full",
    request.intensity ?? "normal",
    bridgePlan,
    sourceQuality,
  );
  const response: ViralRewriteAcceptedResponse = {
    ...accepted,
    bridgePlan,
    bridgeWarning,
    sourceQuality,
  };
  const lockedResponse = lockAcceptedRewriteScripts(response);

  await persistTransformResult(request, lockedResponse);
  if (options.appendHistoryOnAccepted) {
    await appendHistoryEntry(request.post, lockedResponse);
  }

  return lockedResponse;
}

export function isDiscoveryLockError(error: unknown): error is DiscoveryLockError {
  return error instanceof DiscoveryLockError;
}
