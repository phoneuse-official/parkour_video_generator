import "server-only";

import { companyIdErrorMessage } from "@/config/brand";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { planBridge } from "@/lib/bridgePlanner";
import {
  DiscoveryLockError,
  readQueue,
  withDiscoveryLock,
  writeQueueAtomic,
} from "@/lib/discovery/store";
import { appendHistoryEntry } from "@/lib/history";
import { gradeSourceQuality } from "@/lib/sourceQuality";
import {
  createIdeaExplicitlyDisablesAds,
  expandCreateIdeaToStudioScript,
  normalizeStudioDialogueScript,
} from "@/lib/studioIdeaFallback";
import { openaiStructuredOutput } from "@/lib/openai";
import { rewriteLinkedinPostToViralScripts } from "@/lib/viralRewrite";
import { isScriptMode } from "@/lib/types";
import type {
  ScriptMode,
  SocialSourcePost,
  ViralRewriteAcceptedResponse,
  ViralRewriteRejectedResponse,
  ViralRewriteResponse,
} from "@/lib/types";
import type { CompanyConfig, CompanyId } from "@/config/brand";

const QUEUE_PERSIST_LOCK_RETRIES = 3;
const QUEUE_PERSIST_RETRY_DELAY_MS = 350;
const SOCIAL_REWRITE_TIMEOUT_MS = Math.max(
  15_000,
  Number(process.env.SOCIAL_REWRITE_TIMEOUT_MS ?? 55_000) || 55_000,
);

export type SocialTransformRequest = {
  companyId: CompanyId;
  post: SocialSourcePost;
  candidateId?: string;
  source: "manual" | "discovery";
  mode?: "full" | "hooks-only";
  intensity?: "normal" | "aggressive";
  scriptMode?: ScriptMode;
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
  const company = resolveCompanyConfig(body.companyId);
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
    scriptMode: isScriptMode(body.scriptMode) ? body.scriptMode : undefined,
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

function isCreateIdeaPost(post: SocialSourcePost): boolean {
  const raw = post.raw as { sourceKind?: unknown } | null | undefined;
  const sourceKind = raw?.sourceKind;
  const sourceUrl = post.sourceUrl ?? "";
  return (
    sourceKind === "idea" ||
    (
      sourceKind === "discovery_candidate" &&
      /^manual:\/\/create\/discovery_candidate\//i.test(sourceUrl)
    ) ||
    /^manual:\/\/create\/idea\//i.test(sourceUrl)
  );
}

type CreateIdeaGenerator = (params: {
  idea: string;
  company: CompanyConfig;
  scriptMode: ScriptMode;
  noAd: boolean;
}) => Promise<string>;

async function generateCreateIdeaScript(params: {
  idea: string;
  company: CompanyConfig;
  scriptMode: ScriptMode;
  noAd: boolean;
}): Promise<string> {
  const response = await openaiStructuredOutput<{ script: string }>({
    schemaName: "studio_create_idea_script",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["script"],
      properties: { script: { type: "string", minLength: 120, maxLength: 1800 } },
    },
    model: process.env.OPENAI_STRUCTURED_MODEL?.trim() || "gpt-4.1-mini",
    maxOutputTokens: 900,
    temperature: 0.65,
    requestAttempts: 1,
    timeoutMs: 18_000,
    prompt: [
      "Turn the user's short idea into a concise, high-retention vertical-video dialogue.",
      "Return 6 to 9 newline-separated dialogue turns, alternating Stewie and Peter. Begin with Stewie.",
      "Each line must start exactly with 'Stewie:' or 'Peter:'. Make every turn advance the idea; never repeat or paste the full prompt.",
      `Mode: ${params.scriptMode}. Technical explainer means explain the actual mechanism; fix tutorial means ordered actions; tool/resource means demonstrate the resource.`,
      params.noAd
        ? "The user explicitly requested NO advertising. Do not mention a product, brand, discount, link, comment keyword, DM, CTA, sponsorship, or promotion. End with a useful takeaway."
        : `If a natural final product bridge is useful, mention ${params.company.name} only near the end and keep it brief.`,
      "Do not invent statistics, company policies, personal testimony, or unverifiable claims.",
      `Idea:\n${params.idea.slice(0, 3000)}`,
    ].join("\n\n"),
  });
  const normalized = normalizeStudioDialogueScript(response.script);
  if (!normalized) throw new Error("Create idea model returned fewer than six dialogue turns.");
  const lines = normalized.split("\n");
  if (lines.some((line, index) => !line.startsWith(index % 2 === 0 ? "Stewie:" : "Peter:"))) {
    throw new Error("Create idea model did not alternate Stewie and Peter.");
  }
  if (params.noAd && /\b(?:comment|dm|discount|coupon|promo|sponsor|try|download|sign up|link in bio|interviewcoder|cluely|dapital|levels\.fyi)\b/i.test(normalized)) {
    throw new Error("Create idea model violated the no-ad instruction.");
  }
  return normalized;
}

async function fastCreateIdeaRewrite(
  request: SocialTransformRequest,
  generator: CreateIdeaGenerator | null,
): Promise<ViralRewriteAcceptedResponse | null> {
  if (request.source !== "discovery" || !isCreateIdeaPost(request.post)) {
    return null;
  }
  const company = resolveCompanyConfig(request.companyId);
  if (!company) {
    throw new Error(companyIdErrorMessage());
  }
  const fallback = fallbackRewriteResponse({
    company,
    post: request.post,
    recommendedVariantId: "create-idea-fast",
    angle: "Fast Create idea rewrite",
    scriptMode: request.scriptMode,
  });
  if (!generator) return fallback;
  try {
    const scriptMode = request.scriptMode ?? "soft_ad_short";
    const script = await generator({
      idea: request.post.postText,
      company,
      scriptMode,
      noAd: createIdeaExplicitlyDisablesAds(request.post.postText),
    });
    return {
      ...fallback,
      variants: fallback.variants.map((variant) => ({
        ...variant,
        script,
        hook: script.split(/\r?\n/)[0]?.replace(/^Stewie:\s*/i, "") ?? variant.hook,
      })),
    };
  } catch (error) {
    console.warn(
      "[socialTransform] Create idea model failed; using deterministic fallback:",
      error instanceof Error ? error.message : String(error),
    );
    return fallback;
  }
}

function fallbackRewriteResponse(params: {
  company: CompanyConfig;
  post: SocialSourcePost;
  recommendedVariantId: string;
  angle: string;
  scriptMode?: ScriptMode;
}): ViralRewriteAcceptedResponse {
  const { company, post, recommendedVariantId, angle } = params;
  const scriptMode = params.scriptMode ?? "soft_ad_short";
  const noAd = createIdeaExplicitlyDisablesAds(post.postText);
  const script = expandCreateIdeaToStudioScript({
    idea: post.postText,
    companyId: company.id,
    companyName: company.name,
    ctaText: company.discountCtaText,
    scriptMode,
  });
  const titleSource = post.postText.replace(/\s+/g, " ").trim();
  const variants = [
    {
      id: recommendedVariantId,
      angle,
      title: `Fallback script: ${titleSource.slice(0, 64)}`,
      hook: script.split(/\r?\n/)[0]?.replace(/^Stewie:\s*/i, "") ?? post.postText,
      script,
      caption: post.postText,
      cta: noAd ? "" : company.discountCtaText,
      visualBeats: ["Topic hook", "Reaction beat", "Simple steps", noAd ? "Takeaway" : "CTA"],
      score: 88,
      readyToRender: true,
      viralPotentialScore: 82,
      firstThreeSecondsScore: 86,
      socialResponseScore: 78,
      viralCandidate: true,
    },
    {
      id: `${recommendedVariantId}-clean`,
      angle: "Clean full-script fallback",
      title: "Clean script",
      hook: script.split(/\r?\n/)[0]?.replace(/^Stewie:\s*/i, "") ?? post.postText,
      script,
      caption: post.postText,
      cta: noAd ? "" : company.discountCtaText,
      visualBeats: ["Clean cut", "Captions", noAd ? "Takeaway" : "CTA"],
      score: 84,
      readyToRender: true,
      viralPotentialScore: 78,
      firstThreeSecondsScore: 84,
      socialResponseScore: 74,
      viralCandidate: true,
    },
    {
      id: `${recommendedVariantId}-broll`,
      angle: "Directed B-roll fallback",
      title: "Directed B-roll script",
      hook: script.split(/\r?\n/)[0]?.replace(/^Stewie:\s*/i, "") ?? post.postText,
      script,
      caption: post.postText,
      cta: noAd ? "" : company.discountCtaText,
      visualBeats: ["Hook cutaway", "Speed meme", "Proof or concept visual", noAd ? "Takeaway" : "CTA"],
      score: 83,
      readyToRender: true,
      viralPotentialScore: 77,
      firstThreeSecondsScore: 84,
      socialResponseScore: 73,
      viralCandidate: true,
    },
  ];

  return {
    kind: "accepted",
    companyId: company.id,
    scriptMode,
    originalPost: post,
    recommendedVariantId,
    variants,
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeout: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export async function transformSocialPost(
  request: SocialTransformRequest,
  options: {
    appendHistoryOnAccepted?: boolean;
    createIdeaGenerator?: CreateIdeaGenerator | null;
  } = {},
): Promise<ViralRewriteResponse> {
  const company = resolveCompanyConfig(request.companyId);
  if (!company) {
    throw new Error(companyIdErrorMessage());
  }

  const fastRewrite = await fastCreateIdeaRewrite(
    request,
    options.createIdeaGenerator === undefined ? generateCreateIdeaScript : options.createIdeaGenerator,
  );
  if (fastRewrite) {
    if (options.appendHistoryOnAccepted) {
      await appendHistoryEntry(request.post, fastRewrite);
    }
    return fastRewrite;
  }

  const sourceQuality = await gradeSourceQuality(request.post);
  if (sourceQuality.grade === "REJECT" && !request.force) {
    const rejected: ViralRewriteRejectedResponse = {
      kind: "rejected",
      companyId: company.id,
      scriptMode: request.scriptMode ?? "soft_ad_short",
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
      scriptMode: request.scriptMode ?? "soft_ad_short",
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

  let response: ViralRewriteAcceptedResponse;
  try {
    const accepted = await withTimeout(
      rewriteLinkedinPostToViralScripts(
        company,
        request.post,
        request.mode ?? "full",
        request.intensity ?? "normal",
        bridgePlan,
        sourceQuality,
        request.scriptMode ?? "soft_ad_short",
      ),
      SOCIAL_REWRITE_TIMEOUT_MS,
      "Social rewrite",
    );
    response = {
      ...accepted,
      bridgePlan,
      bridgeWarning,
      sourceQuality,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn("[socialTransform] Rewrite failed; using Studio fallback:", detail);
    response = {
      ...fallbackRewriteResponse({
        company,
        post: request.post,
        recommendedVariantId: "rewrite-fallback",
        angle: "Rewrite fallback",
        scriptMode: request.scriptMode,
      }),
      bridgePlan,
      bridgeWarning: bridgeWarning
        ? `${bridgeWarning} Rewrite fallback used: ${detail}`
        : `Rewrite fallback used: ${detail}`,
      sourceQuality,
    };
  }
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
