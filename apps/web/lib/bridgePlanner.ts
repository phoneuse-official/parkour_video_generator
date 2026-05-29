import "server-only";

import crypto from "node:crypto";

import type { CompanyConfig } from "@/config/brand";
import { xaiStructuredOutput } from "@/lib/_node/xaiClient";
import { openaiStructuredOutput } from "@/lib/openai";
import type { SocialSourcePost } from "@/lib/types";
import type { BridgeDecision, BridgePlan } from "@/lib/discovery/types";

type PlanBridgeResponse = {
  sourcePain: string;
  productConnection: string;
  recommendedHook: string;
  payoffLine: string;
};

type JudgeBridgeResponse = {
  forcedRiskScore: number;
  judgeReasoning: string;
};

async function bridgeStructuredOutput<T>(options: {
  schemaName: string;
  schema: Record<string, unknown>;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  prompt: string;
}): Promise<T> {
  if (process.env.OPENAI_API_KEY) {
    try {
      return await openaiStructuredOutput<T>(options);
    } catch (error) {
      if (!process.env.XAI_API_KEY) {
        throw error;
      }
      console.warn(
        "[bridgePlanner] OpenAI structured output failed; falling back to xAI:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  if (!process.env.XAI_API_KEY) {
    return openaiStructuredOutput<T>(options);
  }
  return xaiStructuredOutput<T>({
    schemaName: options.schemaName,
    schema: options.schema,
    maxOutputTokens: options.maxOutputTokens,
    temperature: options.temperature,
    prompt: options.prompt,
  });
}

const planSchema = {
  type: "object",
  additionalProperties: false,
  required: ["sourcePain", "productConnection", "recommendedHook", "payoffLine"],
  properties: {
    sourcePain: { type: "string" },
    productConnection: { type: "string" },
    recommendedHook: { type: "string" },
    payoffLine: { type: "string" },
  },
} satisfies Record<string, unknown>;

const judgeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["forcedRiskScore", "judgeReasoning"],
  properties: {
    forcedRiskScore: { type: "number" },
    judgeReasoning: { type: "string" },
  },
} satisfies Record<string, unknown>;

function stableId(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, 16);
}

export function candidateIdForPost(post: SocialSourcePost): string {
  return stableId(`${post.sourcePlatform ?? "manual"}:${post.canonicalUrl ?? post.sourceUrl}:${post.postText}`);
}

function warningFor(plan: BridgePlan): string {
  return `This source may feel forced for ${plan.companyId}. ${plan.judgeReasoning}`;
}

function deterministicInterviewCoderReject(params: {
  post: SocialSourcePost;
  company: CompanyConfig;
  source: "manual" | "discovery";
  candidateId: string;
}): BridgeDecision | null {
  if (params.company.id !== "interviewcoder" || params.source !== "discovery") {
    return null;
  }

  const text = `${params.post.companyName ?? ""} ${params.post.postText}`.toLowerCase();
  const negativeInterviewCoderClaim =
    /\b(interviewcoder|interview coder)\b.{0,120}\b(detected|detectable|caught|flagged|banned|scam|fake|unsafe|exposed|do not use|don't use|doesn't work|does not work|got people caught)\b/.test(text) ||
    /\b(detected|detectable|caught|flagged|banned|scam|fake|unsafe|exposed|do not use|don't use|doesn't work|does not work|got people caught)\b.{0,120}\b(interviewcoder|interview coder)\b/.test(text);

  if (negativeInterviewCoderClaim) {
    const plan: BridgePlan = {
      id: stableId(`${params.candidateId}:${params.company.id}:negative-interviewcoder-review`),
      companyId: params.company.id,
      candidateId: params.candidateId,
      sourcePain: "The source makes a negative claim about InterviewCoder.",
      productConnection: "This requires human review or a verified rebuttal before production.",
      recommendedHook: "Do not auto-produce this source.",
      payoffLine: "",
      forcedRiskScore: 95,
      judgeReasoning:
        "Rejected before rewrite: source contains a negative InterviewCoder claim such as detected, caught, scam, fake, unsafe, or not working.",
    };
    return { kind: "rejected", reason: "forced-bridge", plan };
  }

  if (isInternalWorkplaceOnlySource(text)) {
    const plan: BridgePlan = {
      id: stableId(`${params.candidateId}:${params.company.id}:internal-workplace-only`),
      companyId: params.company.id,
      candidateId: params.candidateId,
      sourcePain:
        "The source is about internal workplace dynamics, team dependency, or job-security behavior after someone already has a job.",
      productConnection:
        "InterviewCoder helps with live coding interviews and interview pressure, not ongoing workplace politics, manager behavior, or knowledge hoarding.",
      recommendedHook: "Do not auto-produce this source for InterviewCoder.",
      payoffLine: "",
      forcedRiskScore: 92,
      judgeReasoning:
        "Rejected before rewrite: internal workplace or team-management drama is not a direct InterviewCoder pain unless the source also has a clear interview, job-search, hiring-market, layoff, salary, visa, or Big Tech news angle.",
    };
    return { kind: "rejected", reason: "forced-bridge", plan };
  }

  return null;
}

function isInternalWorkplaceOnlySource(text: string): boolean {
  const directInterviewOrHiring =
    /\b(coding interview|technical interview|interview|onsite|phone screen|recruiter screen|online assessment|oa\b|leetcode|hackerrank|codesignal|coderpad|system design|job search|job hunt|applications?|resume|recruiter|hiring|hiring manager|ghost job|ghosted|offer|visa|h1b|internship|new grad|entry level|layoff|laid off|salary|compensation|faang|big tech|linkedin|openai|anthropic|nvidia|google|meta|amazon|microsoft|apple|databricks|stripe|uber)\b/.test(text);
  if (directInterviewOrHiring) {
    return false;
  }

  const internalWorkplace =
    /\b(knowledge hoarding|hoard(?:ing)? knowledge|bus factor|tribal knowledge|silo(?:ed|s)?|job security|irreplaceable|team dependency|dependency on one person|manager|boss|coworker|colleague|workplace|office politics|performance review|standup|scrum|onboarding|sop|documentation|training|handoff|handover|off[- ]?clock|work[- ]?life balance|toxic workplace|promotion|promotion cycle|team lead|tech lead)\b/.test(text);

  return internalWorkplace;
}

function isInterviewCoderUpperFunnelSource(post: SocialSourcePost): boolean {
  const text = `${post.companyName ?? ""} ${post.postText}`.toLowerCase();
  if (isInternalWorkplaceOnlySource(text)) {
    return false;
  }
  return /\b(leetcode|technical interview|coding interview|interview|online assessment|oa\b|job search|job hunt|job market|applications?|resume|recruiter|hiring|hiring manager|ghost job|ghosted|offer|onsite|visa|h1b|internship|new grad|entry level|layoff|laid off|salary|compensation|faang|big tech|linkedin|openai|anthropic|nvidia|google|meta|amazon|microsoft|apple|databricks|stripe|uber|ai replacing|automation|tech hiring|hiring freeze)\b/.test(text);
}

export async function planBridge(params: {
  post: SocialSourcePost;
  company: CompanyConfig;
  source: "manual" | "discovery";
  candidateId?: string;
}): Promise<BridgeDecision> {
  const candidateId = params.candidateId ?? candidateIdForPost(params.post);
  const deterministicReject = deterministicInterviewCoderReject({
    ...params,
    candidateId,
  });
  if (deterministicReject) {
    return deterministicReject;
  }
  const postSummary = {
    sourcePlatform: params.post.sourcePlatform ?? "manual",
    authorName: params.post.authorName,
    companyName: params.post.companyName,
    postDate: params.post.postDate,
    reactionCount: params.post.reactionCount,
    commentCount: params.post.commentCount,
    shareCount: params.post.shareCount,
    text: params.post.postText,
  };

  const bridge = await bridgeStructuredOutput<PlanBridgeResponse>({
    schemaName: "bridge_plan",
    schema: planSchema,
    model: "gpt-4.1-mini",
    maxOutputTokens: 900,
    temperature: 0.3,
    prompt: [
      "Create a natural bridge plan from this source post to the product.",
      "The bridge must only use the actual pain, mistake, or tension in the source post.",
      "For broad tech, job-market, hiring-process, or hot-news sources, use an upper-funnel bridge: make the video about the source controversy first, then connect softly to the product as the next-step safety net. Do not claim the product solves the whole source problem.",
      "Do not bridge internal workplace-management problems like knowledge hoarding, team dependency, office politics, managers, standups, onboarding, SOPs, or job-security behavior unless the source also contains a clear interview, job-search, hiring-market, layoff, salary, visa, or Big Tech news angle.",
      `Company: ${params.company.name}`,
      `Product: ${params.company.productDescription}`,
      `Good bridge examples: ${params.company.productSolutionLines.join(" | ")}`,
      "Return concise strings. Do not invent facts not present in the source.",
      JSON.stringify(postSummary, null, 2),
    ].join("\n\n"),
  });

  const judge = await bridgeStructuredOutput<JudgeBridgeResponse>({
    schemaName: "bridge_judge",
    schema: judgeSchema,
    model: "gpt-4.1-mini",
    maxOutputTokens: 700,
    temperature: 0.1,
    prompt: [
      "Judge whether this bridge feels forced.",
      "Score 0-100 where 0 is perfectly natural and 100 is completely forced.",
      "High forcedness: the source is interesting but the product is unrelated.",
      "Low forcedness: the source is about the exact pain the product solves.",
      "Important: hot tech news, job-market news, layoffs, salaries, AI hiring shifts, visas, and broad software-engineer stories may be accepted as Tier A/B content even when the product connection is indirect. The product path can live quietly in the DM.",
      "For InterviewCoder, job-search chaos, ghost jobs, hiring-manager anxiety, applications, resumes, recruiters, visas, layoffs, salaries, Big Tech, AI hiring news, and software-engineer career pain are acceptable upper-funnel sources if the script does not pretend InterviewCoder solves those upstream problems.",
      "For InterviewCoder, internal workplace dynamics after someone already has the job are high forcedness: knowledge hoarding, team dependency, manager conflict, standups, onboarding, SOPs, office politics, and job-security behavior should be rejected unless the source is also clearly about interviews, job search, hiring, layoffs, salary, visas, or major tech news.",
      "Only reject InterviewCoder sources automatically when the source makes a negative claim about InterviewCoder itself, such as detected, caught, scam, fake, unsafe, or not working.",
      `Company: ${params.company.name}`,
      `Product: ${params.company.productDescription}`,
      "Source post:",
      JSON.stringify(postSummary, null, 2),
      "Proposed bridge plan:",
      JSON.stringify(bridge, null, 2),
    ].join("\n\n"),
  });

  const rawForcedRiskScore = Math.max(0, Math.min(100, judge.forcedRiskScore));
  const upperFunnelInterviewCoder =
    params.company.id === "interviewcoder" &&
    params.source === "discovery" &&
    isInterviewCoderUpperFunnelSource(params.post);
  const forcedRiskScore = upperFunnelInterviewCoder
    ? Math.min(rawForcedRiskScore, 55)
    : rawForcedRiskScore;
  const judgeReasoning =
    upperFunnelInterviewCoder && rawForcedRiskScore > forcedRiskScore
      ? `${judge.judgeReasoning} Accepted as upper-funnel InterviewCoder content: keep the video about the source controversy and make the product bridge soft/late.`
      : judge.judgeReasoning;

  const plan: BridgePlan = {
    id: stableId(`${candidateId}:${params.company.id}:${JSON.stringify(bridge)}:${judge.forcedRiskScore}`),
    companyId: params.company.id,
    candidateId,
    sourcePain: bridge.sourcePain,
    productConnection: bridge.productConnection,
    recommendedHook: bridge.recommendedHook,
    payoffLine: bridge.payoffLine,
    forcedRiskScore,
    judgeReasoning,
  };

  if (plan.forcedRiskScore >= 60 && params.source === "discovery") {
    return { kind: "rejected", reason: "forced-bridge", plan };
  }

  if (plan.forcedRiskScore >= 40) {
    return { kind: "accepted", plan, bridgeWarning: warningFor(plan) };
  }

  return { kind: "accepted", plan };
}
