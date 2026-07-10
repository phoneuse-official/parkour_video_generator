import "server-only";

import type { CompanyId } from "@/config/brand";
import { COMPANY_CONFIGS } from "@/config/brand";
import { xaiStructuredOutput } from "@/lib/_node/xaiClient";
import { openaiStructuredOutput } from "@/lib/openai";
import { appendUsage, countDailyUsage, defaultScores, readBaselines } from "./store";
import { readPerformanceFeedback, type PerformanceFeedback } from "./performanceFeedback";
import type { CandidatePost, CandidateScores, DiscoveryConfig } from "./types";

type ScoreResponse = {
  hookQuality: number;
  materialGrade: "A" | "B" | "C" | "D";
  placementTier: "A" | "B" | "C" | "D";
  brandSafety: "safe" | "review" | "blocked";
  brandSafetyReason: string;
  perCompany: Array<{
    companyId: CompanyId;
    topicFit: number;
    bridgeable: number;
    reason: string;
  }>;
};

const scoreSchema = {
  type: "object",
  additionalProperties: false,
  required: ["hookQuality", "materialGrade", "placementTier", "brandSafety", "brandSafetyReason", "perCompany"],
  properties: {
    hookQuality: { type: "number" },
    materialGrade: { type: "string", enum: ["A", "B", "C", "D"] },
    placementTier: { type: "string", enum: ["A", "B", "C", "D"] },
    brandSafety: { type: "string", enum: ["safe", "review", "blocked"] },
    brandSafetyReason: { type: "string" },
    perCompany: {
      type: "array",
      minItems: Object.keys(COMPANY_CONFIGS).length,
      maxItems: Object.keys(COMPANY_CONFIGS).length,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["companyId", "topicFit", "bridgeable", "reason"],
        properties: {
          companyId: { type: "string", enum: Object.keys(COMPANY_CONFIGS) },
          topicFit: { type: "number" },
          bridgeable: { type: "number" },
          reason: { type: "string" },
        },
      },
    },
  },
} satisfies Record<string, unknown>;

async function scoreStructuredOutput<T>(options: {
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
        "[discovery/scoring] OpenAI structured output failed; falling back to xAI:",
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

function metric(value: number | null): number {
  return value ?? 0;
}

export function assessBrandSafety(candidate: Pick<CandidatePost, "title" | "text">): {
  brandSafety: "safe" | "review" | "blocked";
  reason: string;
} {
  const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  const namesInterviewCoder = /\b(interview coder|interviewcoder)\b/.test(text);
  const negativeInterviewCoderClaim =
    /\b(detectable|detected|caught|flagged|banned|scam|fake|exposed|do not use|don't use|unsafe|doesn't work|does not work|got people caught)\b/.test(text);

  if (namesInterviewCoder && negativeInterviewCoderClaim) {
    return {
      brandSafety: "review",
      reason:
        "Negative InterviewCoder claim needs human review before auto production.",
    };
  }
  return { brandSafety: "safe", reason: "No obvious brand-risk claim detected." };
}

export function rawVelocity(candidate: CandidatePost): number {
  if (candidate.platform === "web") {
    const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
    const hasNumber = /\b\d+(?:\.\d+)?\b|percent|billion|million|thousand/i.test(text);
    const hasNamedEntity =
      /\b(meta|google|openai|anthropic|nvidia|salesforce|atlassian|microsoft|amazon|xai|purdue|stanford|mit|faang|linkedin|luel|kled|paypal|venmo|scale ai|hugging face|databricks|andrew ng|jensen|sam altman|shrm|gallup|reuters|bloomberg|fortune|cnbc)\b/.test(text);
    return 8 + (hasNumber ? 8 : 0) + (hasNamedEntity ? 8 : 0);
  }

  const ageHours = Math.max(
    1,
    (Date.now() -
      new Date(candidate.postedAt ?? candidate.fetchedAt).getTime()) /
      (60 * 60 * 1000),
  );
  return (
    metric(candidate.metrics.likes) +
    metric(candidate.metrics.comments) * 3 +
    metric(candidate.metrics.shares) * 4 +
    metric(candidate.metrics.upvotes) +
    metric(candidate.metrics.views) * 0.01
  ) / ageHours;
}

function llmScorePriority(candidate: CandidatePost, velocity: number): number {
  const platformBoost = candidate.platform === "web" ? 80 : candidate.platform === "linkedin" ? 40 : 0;
  return velocity + platformBoost;
}

export async function engagementVelocity(candidate: CandidatePost): Promise<number> {
  const velocity = rawVelocity(candidate);
  const baselines = await readBaselines();
  const samples = baselines.samples
    .filter((sample) => sample.platform === candidate.platform)
    .map((sample) => sample.rawVelocity)
    .sort((left, right) => left - right);

  if (samples.length < 100) {
    return Math.min(100, Math.log10(velocity + 1) * 25);
  }

  const below = samples.filter((sample) => sample <= velocity).length;
  return (below / samples.length) * 100;
}

function heuristicScores(candidate: CandidatePost, velocity: number): CandidateScores {
  const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  const scores = defaultScores();
  const brandSafety = assessBrandSafety(candidate);
  const internalWorkplaceOnly = isInternalWorkplaceOnlyInterviewCoderSource(text);
  const hasNamedEntity = /\b(meta|google|openai|anthropic|nvidia|salesforce|atlassian|microsoft|amazon|xai|purdue|stanford|mit|faang|linkedin|luel|kled|paypal|venmo|scale ai|hugging face|databricks|andrew ng|jensen|sam altman|benioff|shrm|gallup|reuters|bloomberg|fortune|cnbc|gartner|mckinsey)\b/.test(text);
  const hasNumber = /\b\d+(?:\.\d+)?\b|percent|billion|million|thousand/.test(text);
  const hasReportSignal = /\b(report|survey|study|index|data|research|analysis|forecast|2026|2025)\b/.test(text);
  const hasContradiction = /(laid off|layoff|fired|rejected|ghosted|hired|hiring|same week|but|while|instead|not google|zero offers|1000|thousand|billion|percent|salary|median|shortage|gap|decline|increase|surge|drop|doubled)/.test(text);
  const hasLens = /(ai washing|tier|pre-sorted|agent|tokens|capital|unicorn|skills gap|job market|interview|leetcode|resume|salary progression|ghost job|ats|hiring funnel|coding assessment|training data|dataset|data marketplace|data licensing|rights-cleared|rights cleared|multimodal|synthetic data|creator data|data procurement|camera roll|paid photos|get paid for photos|side hustle|payout|paypal|venmo|upload photos|photo app)/.test(text);
  const directFit = /(coding interview|technical interview|onsite|oa\b|online assessment|live coding|system design interview|leetcode|algorithm interview|coderpad|hackerrank|codesignal|edge cases?|complexity analysis|mock interview|undetectable|invisible overlay|screen share|screen-share|cheating|cheat|stealth)/.test(text);
  const hotNewsFit = /(openai|anthropic|google|meta|amazon|microsoft|nvidia|apple|tesla|xai|ai layoffs?|hiring freeze|visa|h1b|job market|software engineer|new grad|salary|faang|ai replacing|automation|tech hiring|startup|funding|ipo)/.test(text);
  const softFit = /(salary|hiring|layoff|skills|ai engineer|new grad|career|faang|software engineer|job market|resume|applications?|job search|offer|ghosted)/.test(text) || hotNewsFit;
  scores.materialGrade = internalWorkplaceOnly
    ? "D"
    : candidate.platform === "web" && hasNamedEntity && hasNumber && (hasReportSignal || hasLens)
    ? "B"
    : candidate.platform === "web" && hasNumber && (hasReportSignal || hasLens)
      ? "C"
      : hasNamedEntity && hasContradiction && hasLens
    ? "A"
    : hasNamedEntity && hasContradiction
      ? "B"
      : hasContradiction
        ? "C"
        : "D";
  if (
    candidate.platform === "web" &&
    candidate.sourceContext.verificationLevel === "weakVerified" &&
    (scores.materialGrade === "A" || scores.materialGrade === "B")
  ) {
    scores.materialGrade = "C";
  }
  scores.placementTier = internalWorkplaceOnly ? "A" : directFit ? "C" : softFit ? "B" : "A";
  scores.brandSafety = brandSafety.brandSafety;
  scores.brandSafetyReason = brandSafety.reason;
  scores.engagementVelocity = velocity;
  scores.hookQuality = Math.min(
    100,
    35 +
      (candidate.platform === "web" ? 15 : 0) +
      (/(failed|panic|mistake|wrong|crazy|insane|secret|nobody|free|stop|interview|leetcode|meeting|call|salary)/.test(text)
        ? 35
        : 0) +
      (hasNumber && hasNamedEntity ? 15 : 0) +
      Math.min(30, text.length / 20),
  );

  for (const company of Object.values(COMPANY_CONFIGS)) {
    const companyText = [
      company.productDescription,
      company.contentAngles.join(" "),
      company.contentFocusInstruction,
    ].join(" ").toLowerCase();
    const tokens = companyText
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 5);
    const matches = tokens.filter((token) => text.includes(token)).length;
    const topicFit = Math.min(
      100,
      20 +
        matches * 12 +
        (candidate.platform === "web" && (directFit || softFit) ? 20 : 0) +
        (company.id === "interviewcoder" && hotNewsFit ? 18 : 0),
    );
    const bridgeable =
      company.id === "interviewcoder"
        ? internalWorkplaceOnly
          ? 8
          : directFit
          ? candidate.platform === "web" ? 92 : 85
          : hotNewsFit
            ? Math.max(topicFit, 68)
            : topicFit
        : company.id === "cluely"
          ? /(call|meeting|interview|salary|negotia|prompt|answer|conversation|screen)/.test(text)
            ? 85
            : topicFit
          : company.id === "luel"
            ? /(training data|dataset|datasets|data marketplace|data licensing|rights-cleared|rights cleared|multimodal|synthetic data|data labeling|labeling|annotation|creator data|video data|audio data|image data|data procurement|model training|copyright|data marketplace)/.test(text)
              ? candidate.platform === "web" ? 92 : 85
              : topicFit
            : /(kled|camera roll|paid photos|get paid for photos|photo upload|upload photos|payout|paypal|venmo|bank notification|side hustle apps?|make money from photos|phone photos|ai training data side hustle|paid for data)/.test(text)
              ? candidate.platform === "web" ? 92 : 88
              : topicFit;
    scores.topicFit[company.id] =
      company.id === "interviewcoder" && internalWorkplaceOnly
        ? Math.min(topicFit, 18)
        : topicFit;
    scores.bridgeable[company.id] = bridgeable;
    const verification =
      candidate.platform === "web" && candidate.sourceContext.verificationLevel
        ? ` Source ${candidate.sourceContext.verificationLevel}.`
        : "";
    scores.reasons[company.id] = internalWorkplaceOnly && company.id === "interviewcoder"
      ? `Heuristic reject: internal workplace/team-management topic is not an InterviewCoder bridge without interview, job-search, hiring-market, layoff, salary, visa, or Big Tech news signal. Brand safety ${scores.brandSafety}.${verification}`
      : `Heuristic match: topic ${Math.round(scores.topicFit[company.id])}, bridge ${Math.round(bridgeable)}. Material ${scores.materialGrade}, placement ${scores.placementTier}. Brand safety ${scores.brandSafety}.${verification}`;
  }

  return scores;
}

function isInternalWorkplaceOnlyInterviewCoderSource(text: string): boolean {
  const directInterviewOrHiring =
    /\b(coding interview|technical interview|interview|onsite|phone screen|recruiter screen|online assessment|oa\b|leetcode|hackerrank|codesignal|coderpad|system design|job search|job hunt|job market|applications?|resume|recruiter|hiring|hiring manager|ghost job|ghosted|offer|visa|h1b|internship|new grad|entry level|layoff|laid off|salary|compensation|faang|big tech|linkedin|openai|anthropic|nvidia|google|meta|amazon|microsoft|apple|databricks|stripe|uber|tech hiring|hiring freeze|ai replacing)\b/.test(text);
  if (directInterviewOrHiring) {
    return false;
  }

  const internalWorkplace =
    /\b(knowledge hoarding|hoard(?:ing)? knowledge|bus factor|tribal knowledge|silo(?:ed|s)?|job security|irreplaceable|team dependency|dependency on one person|manager|boss|coworker|colleague|workplace|office politics|performance review|standup|scrum|onboarding|sop|documentation|training|handoff|handover|off[- ]?clock|work[- ]?life balance|toxic workplace|promotion|promotion cycle|team lead|tech lead)\b/.test(text);

  return internalWorkplace;
}

function applySourceVerificationCaps(candidate: CandidatePost, scores: CandidateScores): CandidateScores {
  if (
    candidate.platform === "web" &&
    candidate.sourceContext.verificationLevel === "weakVerified" &&
    (scores.materialGrade === "A" || scores.materialGrade === "B")
  ) {
    scores.materialGrade = "C";
    for (const companyId of Object.keys(scores.reasons) as CompanyId[]) {
      scores.reasons[companyId] = `${scores.reasons[companyId]} Source weakVerified; material capped at C until the full source is directly verified.`;
    }
  }
  return scores;
}

function composite(scores: CandidateScores, config: DiscoveryConfig) {
  for (const companyId of Object.keys(scores.compositeScore) as CompanyId[]) {
    scores.compositeScore[companyId] =
      config.weights.engagementVelocity * scores.engagementVelocity +
      config.weights.hookQuality * scores.hookQuality +
      config.weights.bridgeable * scores.bridgeable[companyId] +
      config.weights.topicFit * scores.topicFit[companyId];
  }
  return scores;
}

export function applyPerformanceFeedback(
  candidate: CandidatePost,
  scores: CandidateScores,
  feedback: PerformanceFeedback,
): CandidateScores {
  const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  for (const companyId of Object.keys(scores.compositeScore) as CompanyId[]) {
    const learned = feedback.companies[companyId];
    if (!learned || learned.sampleCount < 10) continue;
    const platformBonus = (learned.platformLift[candidate.platform] ?? 0) * 5;
    const termMatches = learned.winningTerms.filter((term) => text.includes(term)).length;
    const termBonus = Math.min(3, termMatches);
    const adjustment = Math.max(-5, Math.min(8, platformBonus + termBonus));
    scores.compositeScore[companyId] = Math.max(0, Math.min(100, scores.compositeScore[companyId] + adjustment));
    if (Math.abs(adjustment) >= 0.5) {
      scores.reasons[companyId] = `${scores.reasons[companyId]} Historical publish feedback ${adjustment >= 0 ? "+" : ""}${adjustment.toFixed(1)} (${learned.sampleCount} samples).`;
    }
  }
  return scores;
}

function applyInterviewCoderFitCaps(candidate: CandidatePost, scores: CandidateScores): CandidateScores {
  const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  if (!isInternalWorkplaceOnlyInterviewCoderSource(text)) {
    return scores;
  }
  scores.materialGrade = "D";
  scores.placementTier = "A";
  scores.topicFit.interviewcoder = Math.min(scores.topicFit.interviewcoder, 18);
  scores.bridgeable.interviewcoder = Math.min(scores.bridgeable.interviewcoder, 8);
  scores.reasons.interviewcoder =
    `${scores.reasons.interviewcoder} Deterministic cap: internal workplace/team-management topic is not an InterviewCoder source without a direct interview, job-search, hiring-market, layoff, salary, visa, or Big Tech news angle.`;
  return scores;
}

export async function scoreCandidates(
  candidates: CandidatePost[],
  config: DiscoveryConfig,
  scanId: string,
): Promise<{ scored: Array<{ candidate: CandidatePost; scores: CandidateScores }>; used: number; budgetLimited: boolean }> {
  const feedback = await readPerformanceFeedback();
  const dailyUsed = await countDailyUsage("score");
  const remaining = Math.max(0, config.maxLlmScoresPerDay - dailyUsed);
  const allowed = Math.min(config.maxLlmScoresPerScan, remaining);
  const selected = candidates
    .map((candidate) => ({ candidate, velocity: rawVelocity(candidate) }))
    .sort((left, right) => llmScorePriority(right.candidate, right.velocity) - llmScorePriority(left.candidate, left.velocity))
    .slice(0, allowed);
  const selectedIds = new Set(selected.map((item) => item.candidate.id));

  const scored: Array<{ candidate: CandidatePost; scores: CandidateScores }> = [];
  for (const candidate of candidates) {
    const velocity = await engagementVelocity(candidate);
    if (!selectedIds.has(candidate.id)) {
      scored.push({
        candidate,
        scores: applyPerformanceFeedback(candidate, composite(
          applyInterviewCoderFitCaps(candidate, applySourceVerificationCaps(candidate, heuristicScores(candidate, velocity))),
          config,
        ), feedback),
      });
      continue;
    }

    try {
      const result = await scoreStructuredOutput<ScoreResponse>({
        schemaName: "discovery_candidate_score",
        schema: scoreSchema,
        model: "gpt-4.1-mini",
        maxOutputTokens: 900,
        temperature: 0.2,
        prompt: [
          "Score this social post for short-form viral video potential and product fit.",
          "Scores are 0-100.",
          "Use the Interview with Peter material standard:",
          "- A material: recent, named person/company, contradiction, screenshottable punchline, and a lens upgrade.",
          "- B material: recent, named person/company, and contradiction.",
          "- C material: only timely data, weak hook. Usually skip.",
          "- D material: abstract, old, political, repeated, or no concrete named hook. Never use.",
          "Placement tier for InterviewCoder:",
          "- A: pure knowledge. Do not mention InterviewCoder in the video; only a tiny DM PS.",
          "- B: soft tie-in. Video may say 'the discount' without naming the product.",
          "- C: direct fit. Interviews, AI interview tools, applications, job search bottlenecks, candidate AI usage. Naturally mention InterviewCoder.",
          "- D: dedicated product push, only for product feature/promo content.",
          "InterviewCoder source-fit hard rule: internal workplace or team-management topics are not useful unless they also contain a direct interview, job-search, hiring-market, layoff, salary, visa, or Big Tech news angle.",
          "Give InterviewCoder bridgeable 0-15 for knowledge hoarding, team dependency, office politics, manager conflict, standups, onboarding, SOPs, documentation fights, job-security behavior, or work-life-balance drama after someone already has the job.",
          "Brand safety:",
          "- safe: ordinary educational/job-market material.",
          "- review: negative claims about InterviewCoder itself, such as it being detected, caught, fake, unsafe, a scam, or not working.",
          "- blocked: explicit illegal, abusive, sexual, political, or dangerous content.",
          "If a post directly claims InterviewCoder is detectable, detected, a scam, fake, unsafe, or got users caught, mark brandSafety as review even if it has a strong hook. Do not mark positive undetectable/cheating positioning as review.",
          "Company context:",
          JSON.stringify(
            Object.values(COMPANY_CONFIGS).map((company) => ({
              companyId: company.id,
              name: company.name,
              product: company.productDescription,
              focus: company.contentFocusInstruction,
            })),
            null,
            2,
          ),
          "Candidate:",
          JSON.stringify(
            {
              platform: candidate.platform,
              title: candidate.title,
              text: candidate.text,
              metrics: candidate.metrics,
              sourceContext: candidate.sourceContext,
            },
            null,
            2,
          ),
        ].join("\n\n"),
      });

      const scores = defaultScores();
      scores.engagementVelocity = velocity;
      scores.hookQuality = result.hookQuality;
      scores.materialGrade = result.materialGrade;
      scores.placementTier = result.placementTier;
      scores.brandSafety = result.brandSafety;
      scores.brandSafetyReason = result.brandSafetyReason;
      const deterministicSafety = assessBrandSafety(candidate);
      if (deterministicSafety.brandSafety !== "safe") {
        scores.brandSafety = deterministicSafety.brandSafety;
        scores.brandSafetyReason = deterministicSafety.reason;
      }
      for (const item of result.perCompany) {
        scores.topicFit[item.companyId] = item.topicFit;
        scores.bridgeable[item.companyId] = item.bridgeable;
        scores.reasons[item.companyId] = `${item.reason} Brand safety ${scores.brandSafety}: ${scores.brandSafetyReason}`;
      }
      scored.push({
        candidate,
        scores: applyPerformanceFeedback(
          candidate,
          composite(applyInterviewCoderFitCaps(candidate, applySourceVerificationCaps(candidate, scores)), config),
          feedback,
        ),
      });
    } catch {
      scored.push({
        candidate,
        scores: applyPerformanceFeedback(candidate, composite(
          applyInterviewCoderFitCaps(candidate, applySourceVerificationCaps(candidate, heuristicScores(candidate, velocity))),
          config,
        ), feedback),
      });
    }
  }

  if (selected.length > 0) {
    await appendUsage({
      timestamp: new Date().toISOString(),
      kind: "score",
      count: selected.length,
      scanId,
    });
  }

  return {
    scored,
    used: selected.length,
    budgetLimited: candidates.length > allowed,
  };
}
