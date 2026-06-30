import "server-only";

import type { CompanyConfig } from "@/config/brand";
import { claudeText } from "@/lib/_node/anthropicClient";
import { formatPlaybookBrollRulesForPrompt, getBrandPlaybook } from "@/lib/brandPlaybooks";
import {
  listDapitalLibraryCandidatesForSlot,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "@/lib/dapitalBrollLibrary";
import { openaiBrollStructuredOutput } from "@/lib/openai";
import { inferBrollSopSlotType, inferScriptMode } from "@/lib/sopCompliance";
import type { PlannedBroll, PlannedSegment, ScriptMode } from "@/lib/types";

type DirectorVisualType =
  | "company_visual"
  | "person_visual"
  | "data_visual"
  | "screenshot"
  | "reaction_meme"
  | "playbook_visual"
  | "generated"
  | "none";

type DirectorAssetIntent =
  | "search"
  | "gif"
  | "generated"
  | "company_asset"
  | "none";

type DirectorReuseReason = NonNullable<PlannedBroll["reuseReason"]>;

type DirectorShot = {
  segmentId: string;
  assetIntent: DirectorAssetIntent;
  visualType: DirectorVisualType;
  reuseReason: DirectorReuseReason;
  priority: number;
  targetStartSec: number;
  targetDurationSec: number;
  anchorPhrase: string;
  searchQuery: string;
  reactionQuery: string;
  generationPrompt: string;
  reason: string;
};

type DirectorResponse = {
  shots: DirectorShot[];
};

type DapitalLibraryPlanEntry = {
  key: string;
  lineNumber: number;
  planIndex: number;
  speaker: string;
  text: string;
  slotType: DapitalLibrarySlot;
  visualType: PlannedBroll["visualType"];
  targetStartSec?: number;
  targetDurationSec?: number;
  currentReason: string;
  candidates: DapitalLibraryCandidateSummary[];
};

type DapitalLibraryPlacement = {
  key?: string;
  lineNumber?: number;
  planIndex?: number;
  clipId?: string;
  targetDurationSec?: number;
  reason?: string;
};

type DapitalLibraryDirectorResponse = {
  placements?: DapitalLibraryPlacement[];
};

const directorSchema = {
  type: "object",
  additionalProperties: false,
  required: ["shots"],
  properties: {
    shots: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "segmentId",
          "assetIntent",
          "visualType",
          "reuseReason",
          "priority",
          "targetStartSec",
          "targetDurationSec",
          "anchorPhrase",
          "searchQuery",
          "reactionQuery",
          "generationPrompt",
          "reason",
        ],
        properties: {
          segmentId: { type: "string" },
          assetIntent: {
            type: "string",
            enum: ["search", "gif", "generated", "company_asset", "none"],
          },
          visualType: {
            type: "string",
            enum: [
              "company_visual",
              "person_visual",
              "data_visual",
              "screenshot",
              "reaction_meme",
              "playbook_visual",
              "generated",
              "none",
            ],
          },
          reuseReason: {
            type: "string",
            enum: [
              "none",
              "same_mechanism_new_step",
              "before_after_comparison",
              "source_reinforcement",
            ],
          },
          priority: { type: "number" },
          targetStartSec: { type: "number" },
          targetDurationSec: { type: "number" },
          anchorPhrase: { type: "string" },
          searchQuery: { type: "string" },
          reactionQuery: { type: "string" },
          generationPrompt: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
} satisfies Record<string, unknown>;

function parseJsonObject<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) {
    return null;
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

function estimateSegmentDurationSec(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1.8, Math.min(8.5, words / 2.65 + 0.45));
}

function estimatedTimeline(segments: PlannedSegment[]): Array<{
  id: string;
  speaker: string;
  lineNumber: number;
  startSec: number;
  endSec: number;
  text: string;
  existingPlan: PlannedBroll | null;
}> {
  let cursor = 0;
  return segments.map((segment) => {
    const duration = estimateSegmentDurationSec(segment.text);
    const item = {
      id: segment.id,
      speaker: segment.speaker,
      lineNumber: segment.lineNumber,
      startSec: Math.round(cursor * 10) / 10,
      endSec: Math.round((cursor + duration) * 10) / 10,
      text: segment.text,
      existingPlan: segment.brollPlan,
    };
    cursor += duration;
    return item;
  });
}

function sanitizeVisualType(value: DirectorVisualType): PlannedBroll["visualType"] {
  if (value === "screenshot") return "screenshot";
  return value;
}

function sanitizeReuseReason(value: string | undefined): DirectorReuseReason {
  if (
    value === "same_mechanism_new_step" ||
    value === "before_after_comparison" ||
    value === "source_reinforcement"
  ) {
    return value;
  }
  return "none";
}

function sanitizeAnchorPhrase(candidate: string, text: string): string | null {
  const phrase = candidate.replace(/\s+/g, " ").trim();
  if (!phrase) return null;

  const phraseTokens = phrase.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const textTokens = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  if (
    phraseTokens.length === 0 ||
    !phraseTokens.every((token) => textTokens.has(token))
  ) {
    return null;
  }
  return phrase;
}

function compact(value: string, maxLength: number): string {
  const normalized = value
    .replace(/["'`{}[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 3).trim()}...`
    : normalized;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampedLibraryDuration(value: unknown, fallback: number, candidate?: DapitalLibraryCandidateSummary): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const mediaCap =
    candidate?.mediaType === "image"
      ? 5.8
      : candidate?.durationSec && candidate.durationSec > 0
        ? Math.max(2.6, Math.min(6.4, candidate.durationSec * 1.6))
        : 5.8;
  return Math.round(clamp(parsed, 2.4, mediaCap) * 10) / 10;
}

function fallbackAnchor(text: string): string | null {
  const words = text
    .replace(/[{}]/g, "")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean)
    .slice(0, 5)
    .join(" ");
  return sanitizeAnchorPhrase(words, text);
}

function maxPlansForSegment(
  timing: { startSec: number; endSec: number },
  index: number,
): number {
  const durationSec = timing.endSec - timing.startSec;
  if (index === 0) {
    return durationSec >= 3.2 ? 2 : 1;
  }
  return durationSec >= 5.4 ? 2 : 1;
}

function shouldPreserveExisting(segment: PlannedSegment): boolean {
  return segment.brollPlan?.decisionSource === "manual" || Boolean(segment.manualBroll);
}

function shotToPlan(
  shot: DirectorShot,
  segment: PlannedSegment,
  segmentTiming: { startSec: number; endSec: number },
): PlannedBroll | null {
  if (shot.assetIntent === "none" || shot.visualType === "none" || shot.priority < 0.35) {
    return null;
  }

  const anchorPhrase =
    sanitizeAnchorPhrase(shot.anchorPhrase, segment.text) ?? fallbackAnchor(segment.text);
  const visualType = sanitizeVisualType(shot.visualType);
  const segmentDurationSec = Math.max(0.8, segmentTiming.endSec - segmentTiming.startSec);
  const relativeStartSec = clamp(
    shot.targetStartSec - segmentTiming.startSec,
    0,
    Math.max(0, segmentDurationSec - 0.75),
  );
  const targetDurationSec = clamp(shot.targetDurationSec || 2.2, 0.9, 3.6);
  const wantsGenerated =
    shot.assetIntent === "generated" ||
    (visualType !== "company_visual" &&
      visualType !== "person_visual" &&
      visualType !== "screenshot" &&
      visualType !== "source_receipt" &&
      shot.generationPrompt.trim() !== "");

  return {
    decisionSource: "director",
    visualType:
      shot.assetIntent === "gif"
        ? "reaction_meme"
        : wantsGenerated
          ? visualType === "none" ? "generated" : visualType
          : visualType,
    searchQuery: compact(shot.searchQuery, 140),
    reactionQuery: compact(shot.reactionQuery, 48),
    generationPrompt: wantsGenerated ? compact(shot.generationPrompt, 520) : "",
    anchorPhrase,
    confidence: Math.max(0.45, Math.min(0.98, shot.priority)),
    reuseReason: sanitizeReuseReason(shot.reuseReason),
    visualReason:
      `B-roll director: ${compact(shot.reason, 180)} ` +
      `(target ${Math.max(0, Math.round(shot.targetStartSec * 10) / 10)}s, ` +
      `${Math.max(1, Math.round(shot.targetDurationSec * 10) / 10)}s).`,
    targetStartSec: Math.round(relativeStartSec * 10) / 10,
    targetDurationSec: Math.round(targetDurationSec * 10) / 10,
  };
}

function annotatePlansWithSopSlotTypes(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  return segments.map((segment, lineIndex) => {
    const annotate = (plan: PlannedBroll): PlannedBroll => ({
      ...plan,
      sopSlotType: inferBrollSopSlotType({
        plan,
        segmentText: segment.text,
        lineIndex,
        totalLines: segments.length,
        company,
      }),
    });
    return {
      ...segment,
      brollPlan: segment.brollPlan ? annotate(segment.brollPlan) : segment.brollPlan,
      brollPlans: segment.brollPlans?.map(annotate),
    };
  });
}

function deterministicOpeningFallback(segment: PlannedSegment): PlannedBroll {
  const text = compact(segment.text, 140);
  return {
    decisionSource: "director",
    visualType: "reaction_meme",
    searchQuery: "",
    reactionQuery: "shocked reaction",
    generationPrompt:
      "Peter looks suddenly confused while holding a phone; Stewie looks smug and unimpressed beside him. Bright clean cartoon reaction still, compact top-half cutaway composition. No speech bubbles, captions, labels, readable text, letters, numbers, logos, or UI.",
    anchorPhrase: fallbackAnchor(segment.text),
    confidence: 0.86,
    reuseReason: "none",
    visualReason: `B-roll director fallback: opening line needs an immediate visual hook for ${text}.`,
  };
}

function deterministicSegmentFallback(segment: PlannedSegment, index: number): PlannedBroll {
  const text = compact(segment.text, 140);
  const source = segment.text.toLowerCase();
  const anchorPhrase = fallbackAnchor(segment.text);
  const base = {
    decisionSource: "director" as const,
    anchorPhrase,
    targetStartSec: 0,
    targetDurationSec: index === 0 ? 2.8 : 2.4,
    reuseReason: "none" as const,
  };

  if (index === 0) {
    return deterministicOpeningFallback(segment);
  }

  if (/\b(comment|dm|discount|interviewpeter20|promo|coupon|link below|he'll dm|he will dm)\b/i.test(source)) {
    return {
      ...base,
      visualType: "generated",
      searchQuery: "",
      reactionQuery: "typing comment notification",
      generationPrompt:
        "A close-up of a hand holding a blank phone while a blank notification bubble pops up; Peter points at it while Stewie looks smug nearby. Bright social-video composition, no readable text, no letters, no numbers, no logos, no captions, no speech bubbles.",
      confidence: 0.82,
      visualReason: `B-roll director fallback: CTA needs a comment/DM visual that sets up the action without fake text for ${text}.`,
    };
  }

  if (/\b(linkedin|connection request|recruiter dm|recruiter message|outreach|networking)\b/i.test(source)) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "LinkedIn recruiter connection request screenshot",
      reactionQuery: "confused phone reaction",
      generationPrompt: "",
      confidence: 0.8,
      visualReason: `B-roll director fallback: recruiter outreach line needs a concrete LinkedIn-style proof visual for ${text}.`,
    };
  }

  if (/\b(rejection|ats|application portal|job portal|thank you for your interest|other candidates|ghosted|follow up|following up|checking in|no response|next steps)\b/i.test(source)) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "job application rejection email recruiter follow up screenshot",
      reactionQuery: "facepalm job search",
      generationPrompt: "",
      confidence: 0.8,
      visualReason: `B-roll director fallback: job-search process line needs an email/portal proof visual for ${text}.`,
    };
  }

  if (/\b(leetcode|live coding|coding interview|code screen|algorithm|debug|terminal|ide|whiteboard|system design|screen share|interviewer)\b/i.test(source)) {
    return {
      ...base,
      visualType: "playbook_visual",
      searchQuery: "coding interview screen share leetcode whiteboard screenshot",
      reactionQuery: "coding interview panic",
      generationPrompt:
        "A coding interview panic scene: a candidate on a webcam call points at a completely blank laptop screen while an interviewer waits calmly; Peter looks overwhelmed and Stewie looks unimpressed. No readable text, no letters, no numbers, no code, no logos, no UI text, no speech bubbles.",
      confidence: 0.82,
      visualReason: `B-roll director fallback: coding/interview pressure needs a direct visual, not a generic reaction, for ${text}.`,
    };
  }

  if (/\b(offer|salary|compensation|bonus|stock|lowball|negotiat|pay)\b/i.test(source)) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "offer letter salary negotiation recruiter message screenshot",
      reactionQuery: "salary shock reaction",
      generationPrompt: "",
      confidence: 0.78,
      visualReason: `B-roll director fallback: compensation line needs an offer/recruiter receipt visual for ${text}.`,
    };
  }

  if (/\b(layoff|hiring freeze|job cuts|headcount|severance)\b/i.test(source)) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "tech layoff hiring freeze news screenshot",
      reactionQuery: "layoff shock reaction",
      generationPrompt: "",
      confidence: 0.78,
      visualReason: `B-roll director fallback: layoff/hiring-freeze line needs a news/proof visual for ${text}.`,
    };
  }

  if (/\b(shock|wait|what|huh|no way|panic|freeze|confused|facepalm|realize|realization|cooked|brutal|ridiculous|absurd|insane)\b/i.test(source)) {
    return {
      ...base,
      visualType: "reaction_meme",
      searchQuery: "",
      reactionQuery: "confused shocked realization",
      generationPrompt:
        "Peter looks confused and suddenly worried while Stewie gives him a smug side-eye. Clean bright character reaction still, fully framed bodies and faces, no readable text, no letters, no numbers, no captions, no speech bubbles, no logos.",
      confidence: 0.8,
      visualReason: `B-roll director fallback: reaction/punchline line needs an expressive meme beat for ${text}.`,
    };
  }

  return {
    ...base,
    visualType: "generated",
    searchQuery: text,
    reactionQuery: "job search realization",
    generationPrompt:
      `A literal, concrete visual cutaway for this job/coding-market line: ${text}. Show a clear human action or emotional contrast in an office, interview room, job-search desk, or blank-device scene. No readable text, no letters, no numbers, no logos, no UI text, no charts, no captions, no speech bubbles.`,
    confidence: 0.74,
    visualReason: `B-roll director fallback: every spoken beat needs a matched visual, so create a concrete picture-only cutaway for ${text}.`,
  };
}

function planMatches(plan: PlannedBroll, pattern: RegExp): boolean {
  return pattern.test(
    `${plan.visualType} ${plan.searchQuery} ${plan.reactionQuery} ${plan.generationPrompt} ${plan.visualReason}`,
  );
}

function firstPlanIsProof(plans: PlannedBroll[], pattern: RegExp): boolean {
  const first = plans[0];
  return Boolean(first && first.visualType === "screenshot" && planMatches(first, pattern));
}

function proofPatternForPlan(plan: PlannedBroll): RegExp | null {
  const text = `${plan.searchQuery} ${plan.visualReason}`;
  if (/\b(linkedin|connection request|recruiter dm|recruiter message|outreach)\b/i.test(text)) {
    return /\b(linkedin|connection request|recruiter dm|recruiter message|outreach)\b/i;
  }
  if (/\b(ats|application portal|job portal|rejection|other candidates)\b/i.test(text)) {
    return /\b(ats|application portal|job portal|rejection|other candidates)\b/i;
  }
  if (/\b(calendar invite|interview invite|google calendar|interview schedule)\b/i.test(text)) {
    return /\b(calendar invite|interview invite|google calendar|interview schedule)\b/i;
  }
  if (/\b(offer letter|salary negotiation|compensation|lowball|revised offer)\b/i.test(text)) {
    return /\b(offer letter|salary negotiation|compensation|lowball|revised offer)\b/i;
  }
  if (/\b(layoff|hiring freeze|job cuts|headcount|severance)\b/i.test(text)) {
    return /\b(layoff|hiring freeze|job cuts|headcount|severance)\b/i;
  }
  return null;
}

function requiredProofPlan(segment: PlannedSegment, plans: PlannedBroll[]): PlannedBroll | null {
  const text = segment.text.replace(/\s+/g, " ");
  const lower = text.toLowerCase();
  const base = {
    decisionSource: "director" as const,
    anchorPhrase: fallbackAnchor(segment.text),
    targetStartSec: 0,
    targetDurationSec: 2.4,
    reuseReason: "none" as const,
  };

  if (
    /\b(linkedin|connection request|recruiter dm|recruiter message|recruiter accepts|accepts your .*request|outreach|networking)\b/i.test(
      lower,
    ) &&
    !firstPlanIsProof(plans, /\b(linkedin|connection request|recruiter dm|recruiter message|outreach)\b/i)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "LinkedIn recruiter connection request screenshot",
      reactionQuery: "recruiter outreach surprise",
      generationPrompt: "",
      confidence: 0.9,
      visualReason: "B-roll director proof injection: the line starts from recruiter/LinkedIn outreach, so the first visual must show that proof before any coding-interview cutaway.",
    };
  }

  if (
    /\b(ats|application portal|job portal|rejection|thank you for your interest|other candidates|resume rejected)\b/i.test(
      lower,
    ) &&
    !firstPlanIsProof(plans, /\b(ats|application portal|job portal|rejection|other candidates)\b/i)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "ATS rejection job application portal screenshot",
      reactionQuery: "job rejection shock",
      generationPrompt: "",
      confidence: 0.88,
      visualReason: "B-roll director proof injection: application/rejection lines need the portal or email receipt first.",
    };
  }

  if (
    /\b(calendar invite|interview invite|google calendar|interview schedule|join with google meet)\b/i.test(lower) &&
    !firstPlanIsProof(plans, /\b(calendar invite|interview invite|google calendar|interview schedule)\b/i)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "calendar interview invite screenshot",
      reactionQuery: "interview invite surprise",
      generationPrompt: "",
      confidence: 0.86,
      visualReason: "B-roll director proof injection: interview-invite lines need the calendar receipt first.",
    };
  }

  if (
    /\b(offer letter|salary negotiation|compensation|lowball|bonus|stock options|revised offer)\b/i.test(lower) &&
    !firstPlanIsProof(plans, /\b(offer letter|salary negotiation|compensation|lowball|revised offer)\b/i)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "offer letter salary negotiation screenshot",
      reactionQuery: "salary shock",
      generationPrompt: "",
      confidence: 0.86,
      visualReason: "B-roll director proof injection: offer/compensation lines need the offer or recruiter receipt first.",
    };
  }

  if (
    /\b(layoff|hiring freeze|job cuts|headcount reduction|severance)\b/i.test(lower) &&
    !firstPlanIsProof(plans, /\b(layoff|hiring freeze|job cuts|headcount|severance)\b/i)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "tech layoff hiring freeze news screenshot",
      reactionQuery: "layoff shock",
      generationPrompt: "",
      confidence: 0.86,
      visualReason: "B-roll director proof injection: layoff/hiring-freeze lines need a news or company-update receipt first.",
    };
  }

  return null;
}

function levelsFyiProofSearchQuery(text: string): string {
  if (/\b(equity|stock|rsu|bonus|base|total comp|components?|breakdown)\b/i.test(text)) {
    return "Levels.fyi compensation breakdown base bonus equity screenshot";
  }
  if (/\b(level|leveling|senior|staff|scope|title)\b/i.test(text)) {
    return "Levels.fyi software engineer leveling compensation table screenshot";
  }
  if (/\b(offer|lowball|recruiter|deadline|range|number|negotiat)\b/i.test(text)) {
    return "Levels.fyi offer comparison salary negotiation screenshot";
  }
  if (/\b(salary|pay|competitive|compensation|market|band)\b/i.test(text)) {
    return "Levels.fyi salary range compensation by company level screenshot";
  }
  return "Levels.fyi compensation table salary by company and level screenshot";
}

function dapitalProofSearchQuery(text: string): string {
  if (/\b(private|spacex|neuralink|anduril|allocation)\b/i.test(text)) {
    return "Dapital homepage private market access SpaceX Neuralink Anduril screenshot";
  }
  if (/\b(creator|fee|revenue|earn|payout|kol)\b/i.test(text)) {
    return "Dapital creator trading fee revenue demo screenshot";
  }
  if (/\b(seoul|tokyo|shanghai|language|global|english|timeline|alpha)\b/i.test(text)) {
    return "Dapital homepage global alpha language arbitrage trading feed screenshot";
  }
  if (/\b(rank|performance|leaderboard|signal|viral|loud)\b/i.test(text)) {
    return "Dapital performance ranked trading feed homepage screenshot";
  }
  if (/\b(copy|perp|perpetual|50x|trade|feed)\b/i.test(text)) {
    return "Dapital copy trade feed perpetuals homepage screenshot";
  }
  return "Dapital official homepage social-first neobrokerage screenshot";
}

function genericProofSearchQuery(segment: PlannedSegment, company: CompanyConfig): string {
  if (company.id === "levelsfyi") {
    return levelsFyiProofSearchQuery(segment.text);
  }
  if (company.id === "dapital") {
    return dapitalProofSearchQuery(segment.text);
  }
  return `${company.name} official homepage product proof screenshot`;
}

function sourceFirstProofPlan(
  segment: PlannedSegment,
  plan: PlannedBroll | null,
  company: CompanyConfig,
): PlannedBroll {
  return {
    ...(plan ?? {
      searchQuery: "",
      reactionQuery: "",
      generationPrompt: "",
      anchorPhrase: null,
      confidence: 0.8,
      reuseReason: "none" as const,
      visualReason: "",
    }),
    decisionSource: "director",
    sopSlotType: "proof_source",
    visualType: "screenshot",
    searchQuery: genericProofSearchQuery(segment, company),
    reactionQuery: plan?.reactionQuery || "proof source check",
    generationPrompt: "",
    anchorPhrase: plan?.anchorPhrase ?? fallbackAnchor(segment.text),
    confidence: Math.max(plan?.confidence ?? 0.8, 0.9),
    visualReason:
      `B-roll director source-first repair: ${company.name} proof must use a real readable source screenshot, not a generated visual.`,
  };
}

function isProofVisualType(visualType: PlannedBroll["visualType"]): boolean {
  return visualType === "screenshot" ||
    visualType === "source_receipt" ||
    visualType === "proof" ||
    visualType === "chart" ||
    visualType === "data_card" ||
    visualType === "proof_card" ||
    visualType === "data_visual" ||
    visualType === "company_visual" ||
    visualType === "playbook_visual";
}

export function enforceSourceFirstProofPlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  const playbook = getBrandPlaybook(company);
  const generatedProofAllowed =
    playbook?.source_policy.generated_visual_can_satisfy_proof === true ||
    playbook?.visual_quality_rules.proof_visual_rules.generated_proof_allowed === true;
  if (generatedProofAllowed) {
    return segments;
  }

  const repairPlan = (
    segment: PlannedSegment,
    plan: PlannedBroll,
    lineIndex: number,
  ): PlannedBroll => {
    const sopSlotType = plan.sopSlotType ?? inferBrollSopSlotType({
      plan,
      segmentText: segment.text,
      lineIndex,
      totalLines: segments.length,
      company,
    });
    if (sopSlotType === "proof_source" && !isProofVisualType(plan.visualType)) {
      return sourceFirstProofPlan(segment, plan, company);
    }
    return plan;
  };

  return segments.map((segment, lineIndex) => ({
    ...segment,
    brollPlan: segment.brollPlan ? repairPlan(segment, segment.brollPlan, lineIndex) : segment.brollPlan,
    brollPlans: segment.brollPlans?.map((plan) => repairPlan(segment, plan, lineIndex)),
  }));
}

function isCtaLine(text: string): boolean {
  return /\b(comment|dm|send|checklist|template|download|link)\b/i.test(text) ||
    /\b(?:use|with|enter|promo|discount)\s+code\b/i.test(text);
}

function hasReactionOrPressureContext(text: string): boolean {
  return /\b(wait|bro|wonderful|great|so basically|that is when|insane|wild|what|dude|how quaint|precisely|freeze|blank|panic|live|call|interview|meeting|screen|timer|watched|silent|rambling|pressure|brutal|fantastic)\b/i.test(text);
}

function ctaCardPlan(segment: PlannedSegment, company: CompanyConfig): PlannedBroll {
  const isDapital = company.id === "dapital";
  return {
    decisionSource: "director",
    sopSlotType: "cta_card",
    visualType: "company_visual",
    searchQuery: isDapital
      ? "Dapital official CTA brand loop comment TRADE hop on trade button"
      : `${company.name} branded comment CTA card screenshot`,
    reactionQuery: "",
    generationPrompt: "",
    anchorPhrase: fallbackAnchor(segment.text),
    confidence: 0.9,
    reuseReason: "none",
    visualReason:
      isDapital
        ? "B-roll director CTA repair: final Dapital CTA must use an approved official CTA/product asset, never a reaction meme."
        : "B-roll director CTA repair: comment, DM, checklist, template, and code lines need a branded CTA/comment visual instead of a reaction meme.",
    targetStartSec: 0,
    targetDurationSec: isDapital ? 4.2 : 2.4,
  };
}

export function enforceRequiredCtaPlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  return segments.map((segment) => {
    if (!isCtaLine(segment.text) || segment.manualBroll) {
      return segment;
    }
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const safeCtaPlans = plans
      .filter((plan) => plan.visualType !== "reaction_meme" && plan.visualType !== "reaction")
      .map((plan) => ({
        ...plan,
        sopSlotType: "cta_card" as const,
        visualType: plan.generationPrompt.trim() ? "company_visual" as const : plan.visualType,
        generationPrompt: "",
        searchQuery: company.id === "dapital"
          ? "Dapital official CTA brand loop comment TRADE hop on trade button"
          : plan.searchQuery || `${company.name} branded comment CTA card screenshot`,
        visualReason:
          company.id === "dapital"
            ? "B-roll director CTA repair: final Dapital CTA uses an approved official CTA/product asset, never a reaction meme."
            : plan.visualReason || "B-roll director CTA repair: CTA line uses branded/comment visual.",
      }));
    const updatedPlans = safeCtaPlans.length > 0 ? safeCtaPlans : [ctaCardPlan(segment, company)];
    return {
      ...segment,
      brollPlan: updatedPlans[0],
      brollPlans: updatedPlans.slice(0, 1),
    };
  });
}

function shouldInjectMidProof(company: CompanyConfig, scriptMode: ScriptMode): boolean {
  return scriptMode === "soft_ad_short" && company.id === "cluely";
}

function isProofPlan(plan: PlannedBroll | null | undefined): boolean {
  return Boolean(plan && plan.sopSlotType === "proof_source" && isProofVisualType(plan.visualType));
}

export function enforceMidVideoProofPlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
  scriptMode: ScriptMode,
): PlannedSegment[] {
  if (!shouldInjectMidProof(company, scriptMode)) {
    return segments;
  }
  const hasProof = segments.some((segment) => {
    const plans = segment.brollPlans?.length ? segment.brollPlans : segment.brollPlan ? [segment.brollPlan] : [];
    return plans.some(isProofPlan);
  });
  if (hasProof) {
    return segments;
  }

  const firstProductIndex = segments.findIndex((segment) => segmentMentionsCompany(segment, company));
  const candidateIndex = segments.findIndex((segment, index) =>
    index > 0 &&
    (firstProductIndex < 0 || index < firstProductIndex) &&
    !segment.manualBroll &&
    !isCtaLine(segment.text) &&
    !hasReactionOrPressureContext(segment.text),
  );
  const proofIndex = candidateIndex >= 0 ? candidateIndex : Math.max(1, Math.min(segments.length - 2, 2));

  return segments.map((segment, index) => {
    if (index !== proofIndex || segment.manualBroll) {
      return segment;
    }
    const proofPlan = sourceFirstProofPlan(segment, null, company);
    return {
      ...segment,
      brollPlan: proofPlan,
      brollPlans: [proofPlan],
    };
  });
}

function conceptReplacementForMeme(segment: PlannedSegment): PlannedBroll {
  const text = compact(segment.text, 120);
  return {
    decisionSource: "director",
    sopSlotType: "concept_visual",
    visualType: "generated",
    searchQuery: text,
    reactionQuery: "",
    generationPrompt:
      `A concrete text-free visual metaphor for this line: ${text}. Show a clear human work/trading/interview/meeting situation with no readable words, letters, numbers, logos, captions, UI, signs, or charts.`,
    anchorPhrase: fallbackAnchor(segment.text),
    confidence: 0.78,
    reuseReason: "none",
    visualReason:
      "B-roll director meme-context repair: non-reaction lines should use concept/proof/product visuals, not reaction memes.",
    targetStartSec: 0,
    targetDurationSec: 2.4,
  };
}

export function enforceReactionMemeContextPlans(segments: PlannedSegment[]): PlannedSegment[] {
  return segments.map((segment) => {
    if (segment.manualBroll || hasReactionOrPressureContext(segment.text)) {
      return segment;
    }
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const repairedPlans = plans.map((plan) =>
      plan.sopSlotType === "reaction_meme" || plan.visualType === "reaction_meme" || plan.visualType === "reaction"
        ? conceptReplacementForMeme(segment)
        : plan,
    );
    return {
      ...segment,
      brollPlan: repairedPlans[0] ?? segment.brollPlan,
      brollPlans: repairedPlans.length > 0 ? repairedPlans : segment.brollPlans,
    };
  });
}

function brollReuseKey(plan: PlannedBroll): string {
  return [
    plan.visualType,
    plan.sopSlotType ?? "",
    plan.searchQuery.trim().toLowerCase(),
    plan.reactionQuery.trim().toLowerCase(),
    plan.generationPrompt.trim().toLowerCase(),
  ].join("|");
}

export function enforceReuseReasons(segments: PlannedSegment[]): PlannedSegment[] {
  const seen = new Set<string>();
  return segments.map((segment) => {
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const updatedPlans = plans.map((plan) => {
      if (plan.visualType === "none") {
        return plan;
      }
      const key = brollReuseKey(plan);
      const isRepeat = seen.has(key);
      seen.add(key);
      if (!isRepeat || (plan.reuseReason && plan.reuseReason !== "none")) {
        return plan;
      }
      return {
        ...plan,
        reuseReason: "source_reinforcement" as const,
        visualReason: `${plan.visualReason} B-roll director reuse repair: repeated visual intentionally reinforces the same source or mechanism.`,
      };
    });
    return {
      ...segment,
      brollPlan: updatedPlans[0] ?? segment.brollPlan,
      brollPlans: updatedPlans.length > 0 ? updatedPlans : segment.brollPlans,
    };
  });
}

function isDapitalClosingProductLeadIn(text: string): boolean {
  return /\b(see it,\s*talk it,\s*trade it|see it talk it trade it|all one spot|mid trading app|chart casino|prove themselves|performance context|app-hop|hop on|best way to hop on)\b/i.test(text);
}

function enforceDapitalClosingProductLeadInPlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  if (company.id !== "dapital") {
    return segments;
  }
  return segments.map((segment) => {
    if (segment.manualBroll || !isDapitalClosingProductLeadIn(segment.text)) {
      return segment;
    }
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const reactionPlans = plans.filter((plan) =>
      plan.sopSlotType === "reaction_meme" ||
      plan.visualType === "reaction_meme" ||
      plan.visualType === "reaction",
    );
    const productPlan = {
      ...requiredProductBridgePlan(segment, company),
      visualReason:
        "B-roll director closing repair: Dapital closing product lead-in should show approved product flow, not authority/proof footage.",
      targetStartSec: 0,
      targetDurationSec: 3.8,
    };
    const secondProductPlan = {
      ...secondDapitalProductBridgePlan(segment, company),
      visualReason:
        "B-roll director closing repair: long Dapital closing line needs a second approved product workflow beat so the CTA lead-in does not drop to empty background.",
      targetStartSec: 3.2,
      targetDurationSec: 3.6,
    };
    const updatedPlans = needsSecondDapitalProductBeat(segment)
      ? [productPlan, secondProductPlan]
      : [...reactionPlans.slice(0, 1), productPlan].slice(0, 2);
    return {
      ...segment,
      brollPlan: updatedPlans[0],
      brollPlans: updatedPlans,
    };
  });
}

export function enforceBrollQualityRepairs(
  segments: PlannedSegment[],
  company: CompanyConfig,
  scriptMode: ScriptMode,
): PlannedSegment[] {
  return enforceReuseReasons(
    enforceDapitalClosingProductLeadInPlans(
      enforceReactionMemeContextPlans(
        enforceRequiredCtaPlans(
          enforceDapitalHookDensityPlans(
            enforceRequiredProductBridgePlans(
              enforceMidVideoProofPlans(
                enforceSourceFirstProofPlans(segments, company),
                company,
                scriptMode,
              ),
              company,
            ),
            company,
          ),
          company,
        ),
      ),
      company,
    ),
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function segmentMentionsCompany(segment: PlannedSegment, company: CompanyConfig): boolean {
  const playbook = getBrandPlaybook(company);
  const aliases = [
    company.name,
    company.id,
    ...(playbook?.aliases ?? []),
  ]
    .map((alias) => alias.trim())
    .filter(Boolean);
  if (aliases.length === 0) return false;
  const pattern = new RegExp(`\\b(?:${aliases.map(escapeRegExp).join("|")})\\b`, "i");
  return pattern.test(segment.text);
}

function productBridgeSearchQuery(segment: PlannedSegment, company: CompanyConfig): string {
  if (company.id === "dapital") {
    return "Dapital homepage social-first trading feed product UI screenshot";
  }
  if (company.id === "levelsfyi") {
    return "Levels.fyi compensation comparison product page screenshot";
  }
  if (company.id === "cluely") {
    return "Cluely homepage live meeting assistant product screenshot";
  }
  if (company.id === "interviewcoder") {
    return "InterviewCoder homepage live coding interview product screenshot";
  }
  return `${company.name} homepage product screenshot`;
}

function requiredProductBridgePlan(segment: PlannedSegment, company: CompanyConfig): PlannedBroll {
  return {
    decisionSource: "director",
    sopSlotType: "product_bridge",
    visualType: "company_visual",
    searchQuery: productBridgeSearchQuery(segment, company),
    reactionQuery: "",
    generationPrompt: "",
    anchorPhrase: fallbackAnchor(segment.text),
    confidence: 0.92,
    reuseReason: "none",
    visualReason:
      `B-roll director product-bridge injection: ${company.name} mention needs approved brand, homepage, product UI, or screen-recording visual.`,
    targetStartSec: 0,
    targetDurationSec: 2.6,
  };
}

function needsSecondDapitalProductBeat(segment: PlannedSegment): boolean {
  const wordCount = segment.text.split(/\s+/).filter(Boolean).length;
  return wordCount >= 15 || segment.text.length >= 92;
}

function needsSecondDapitalHookBeat(segment: PlannedSegment): boolean {
  const wordCount = segment.text.split(/\s+/).filter(Boolean).length;
  return segment.lineNumber === 1 && (wordCount >= 12 || segment.text.length >= 78);
}

function secondDapitalProductBridgePlan(segment: PlannedSegment, company: CompanyConfig): PlannedBroll {
  return {
    ...requiredProductBridgePlan(segment, company),
    anchorPhrase:
      sanitizeAnchorPhrase("cleaner view", segment.text) ??
      sanitizeAnchorPhrase("easier to act on", segment.text) ??
      sanitizeAnchorPhrase("setup is easier", segment.text) ??
      fallbackAnchor(segment.text),
    reuseReason: "same_mechanism_new_step",
    visualReason:
      "B-roll director product density repair: long Dapital product bridge should show a second official workflow beat instead of leaving the back half visually empty.",
    targetStartSec: 3.1,
    targetDurationSec: 3.0,
  };
}

function secondDapitalHookPlan(segment: PlannedSegment): PlannedBroll {
  return {
    decisionSource: "director",
    sopSlotType: "hook_graphic",
    visualType: "data_visual",
    searchQuery: "retail trading signal speed across markets",
    reactionQuery: "",
    generationPrompt: "",
    anchorPhrase:
      sanitizeAnchorPhrase("across markets", segment.text) ??
      sanitizeAnchorPhrase("different speeds", segment.text) ??
      fallbackAnchor(segment.text),
    confidence: 0.88,
    reuseReason: "same_mechanism_new_step",
    visualReason:
      "B-roll director hook density repair: long Dapital hook should keep approved hook-library B-roll through the second half instead of dropping to empty background.",
    targetStartSec: 3.1,
    targetDurationSec: 2.8,
  };
}

function isProductBridgePlan(plan: PlannedBroll): boolean {
  return plan.sopSlotType === "product_bridge" ||
    plan.visualType === "company_visual" ||
    plan.visualType === "screenshot" ||
    plan.visualType === "playbook_visual" ||
    plan.visualType === "source_receipt";
}

function isUnsafeProductBridgePlan(plan: PlannedBroll): boolean {
  return plan.visualType === "generated" || plan.generationPrompt.trim().length > 0;
}

export function enforceRequiredProductBridgePlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  return segments.map((segment) => {
    if (!segmentMentionsCompany(segment, company) || segment.manualBroll) {
      return segment;
    }
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const safeProductPlans = plans.filter((plan) =>
      isProductBridgePlan(plan) && !isUnsafeProductBridgePlan(plan),
    );
    if (safeProductPlans.length > 0) {
      const updatedPlans = plans.map((plan) =>
        isProductBridgePlan(plan) && !isUnsafeProductBridgePlan(plan)
          ? { ...plan, sopSlotType: "product_bridge" as const }
          : plan,
      ).filter((plan) => !(isProductBridgePlan(plan) && isUnsafeProductBridgePlan(plan)));
      const productPlanCount = updatedPlans.filter(isProductBridgePlan).length;
      if (company.id === "dapital" && productPlanCount === 1 && needsSecondDapitalProductBeat(segment)) {
        updatedPlans.push(secondDapitalProductBridgePlan(segment, company));
      }
      return {
        ...segment,
        brollPlan: updatedPlans[0],
        brollPlans: updatedPlans,
      };
    }
    const productPlan = requiredProductBridgePlan(segment, company);
    return {
      ...segment,
      brollPlan: productPlan,
      brollPlans:
        company.id === "dapital" && needsSecondDapitalProductBeat(segment)
          ? [productPlan, secondDapitalProductBridgePlan(segment, company)]
          : [productPlan],
    };
  });
}

export function enforceDapitalHookDensityPlans(
  segments: PlannedSegment[],
  company: CompanyConfig,
): PlannedSegment[] {
  if (company.id !== "dapital") {
    return segments;
  }
  return segments.map((segment) => {
    if (segment.manualBroll || !needsSecondDapitalHookBeat(segment)) {
      return segment;
    }
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const hookPlanCount = plans.filter((plan) => plan.sopSlotType === "hook_graphic").length;
    if (hookPlanCount !== 1) {
      return segment;
    }
    const updatedPlans = [...plans, secondDapitalHookPlan(segment)];
    return {
      ...segment,
      brollPlan: updatedPlans[0],
      brollPlans: updatedPlans,
    };
  });
}

function secondaryPlanAfterProof(segment: PlannedSegment, requiredPlan: PlannedBroll): PlannedBroll | null {
  const lower = segment.text.toLowerCase();
  const base = {
    decisionSource: "director" as const,
    targetDurationSec: 2.4,
    reuseReason: "none" as const,
  };

  if (
    /\b(live coding call|live coding|coding call|screen share|screen sharing|technical interview|code screen|leetcode|algorithm problem)\b/i.test(
      lower,
    ) &&
    !/\b(live coding|coding call|screen share|leetcode|algorithm)\b/i.test(requiredPlan.searchQuery)
  ) {
    return {
      ...base,
      visualType: "screenshot",
      searchQuery: "coding interview screen share LeetCode screenshot",
      reactionQuery: "coding interview panic",
      generationPrompt: "",
      anchorPhrase:
        sanitizeAnchorPhrase("live coding call", segment.text) ??
        sanitizeAnchorPhrase("live coding", segment.text) ??
        sanitizeAnchorPhrase("algorithm problem", segment.text),
      confidence: 0.86,
      visualReason: "B-roll director secondary proof: after the outreach receipt, switch to the coding-call visual when the line reaches that beat.",
    };
  }

  return null;
}

function compoundProofPlans(segment: PlannedSegment): PlannedBroll[] | null {
  const lower = segment.text.toLowerCase();
  const base = {
    decisionSource: "director" as const,
    confidence: 0.9,
    reuseReason: "none" as const,
  };

  if (
    /\b(linkedin|connection request|recruiter dm|recruiter message|recruiter accepts|outreach)\b/i.test(lower) &&
    /\b(live coding call|live coding|coding call|screen share|screen sharing|technical interview|code screen|leetcode|algorithm problem)\b/i.test(lower)
  ) {
    return [
      {
        ...base,
        visualType: "screenshot",
        searchQuery: "LinkedIn recruiter connection request screenshot",
        reactionQuery: "recruiter outreach surprise",
        generationPrompt: "",
        anchorPhrase:
          sanitizeAnchorPhrase("recruiter accepts your LinkedIn request", segment.text) ??
          sanitizeAnchorPhrase("LinkedIn request", segment.text) ??
          fallbackAnchor(segment.text),
        targetStartSec: 0,
        targetDurationSec: 2.4,
        visualReason: "B-roll director compound proof: outreach-to-coding hooks need LinkedIn proof first.",
      },
      {
        ...base,
        visualType: "screenshot",
        searchQuery: "coding interview screen share LeetCode screenshot",
        reactionQuery: "coding interview panic",
        generationPrompt: "",
        anchorPhrase:
          sanitizeAnchorPhrase("live coding call", segment.text) ??
          sanitizeAnchorPhrase("screen share", segment.text) ??
          sanitizeAnchorPhrase("technical interview", segment.text),
        targetDurationSec: 2.4,
        visualReason: "B-roll director compound proof: switch to coding proof when the hook reaches live coding.",
      },
    ];
  }

  if (
    /\b(interviewer|camera|webcam|zoom|video call|meeting)\b/i.test(lower) &&
    /\b(algorithm problem|algorithm|leetcode|coding problem|code screen)\b/i.test(lower)
  ) {
    return [
      {
        ...base,
        visualType: "screenshot",
        searchQuery: "webcam-on Zoom interview call screenshot",
        reactionQuery: "interviewer watching pause",
        generationPrompt: "",
        anchorPhrase:
          sanitizeAnchorPhrase("interviewer watches every tiny pause", segment.text) ??
          sanitizeAnchorPhrase("interviewer watches", segment.text) ??
          fallbackAnchor(segment.text),
        targetStartSec: 0,
        targetDurationSec: 2.4,
        visualReason: "B-roll director compound proof: interviewer/camera beats need the video-call receipt first.",
      },
      {
        ...base,
        visualType: "screenshot",
        searchQuery: "LeetCode algorithm problem coding interview screenshot",
        reactionQuery: "coding interview panic",
        generationPrompt: "",
        anchorPhrase:
          sanitizeAnchorPhrase("algorithm problem", segment.text) ??
          sanitizeAnchorPhrase("algorithm problem sits there blinking", segment.text),
        targetDurationSec: 2.4,
        visualReason: "B-roll director compound proof: switch to the algorithm screen when the line reaches the problem.",
      },
    ];
  }

  return null;
}

function asDapitalLibrarySlot(value: PlannedBroll["sopSlotType"] | undefined): DapitalLibrarySlot | null {
  return value === "hook_graphic" ||
    value === "proof_source" ||
    value === "concept_visual" ||
    value === "reaction_meme" ||
    value === "product_bridge" ||
    value === "cta_card"
    ? value
    : null;
}

async function buildDapitalLibraryPlanEntries(
  segments: PlannedSegment[],
  company: CompanyConfig,
): Promise<DapitalLibraryPlanEntry[]> {
  const entries: DapitalLibraryPlanEntry[] = [];
  for (const [segmentIndex, segment] of segments.entries()) {
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    for (const [planIndex, plan] of plans.entries()) {
      const slotType = asDapitalLibrarySlot(plan.sopSlotType ?? inferBrollSopSlotType({
        plan,
        segmentText: segment.text,
        lineIndex: segmentIndex,
        totalLines: segments.length,
        company,
      }));
      if (!slotType) {
        continue;
      }
      const candidates = await listDapitalLibraryCandidatesForSlot({
        slot: slotType,
        segment: {
          ...segment,
          brollPlan: plan,
        },
        limit: slotType === "product_bridge" || slotType === "cta_card" ? 12 : 8,
      });
      if (candidates.length === 0) {
        continue;
      }
      entries.push({
        key: `${segment.lineNumber}:${planIndex}`,
        lineNumber: segment.lineNumber,
        planIndex,
        speaker: segment.speaker,
        text: segment.text,
        slotType,
        visualType: plan.visualType,
        targetStartSec: plan.targetStartSec,
        targetDurationSec: plan.targetDurationSec,
        currentReason: compact(plan.visualReason, 180),
        candidates,
      });
    }
  }
  return entries.slice(0, 28);
}

function candidateForPlacement(
  entry: DapitalLibraryPlanEntry,
  placement: DapitalLibraryPlacement,
): DapitalLibraryCandidateSummary | null {
  const clipId = typeof placement.clipId === "string" ? placement.clipId.trim() : "";
  if (!clipId) {
    return null;
  }
  return entry.candidates.find((candidate) => candidate.clipId === clipId) ?? null;
}

function applyDapitalLibraryPlacements(
  segments: PlannedSegment[],
  entries: DapitalLibraryPlanEntry[],
  response: DapitalLibraryDirectorResponse | null,
): PlannedSegment[] {
  if (!response?.placements?.length) {
    return segments;
  }
  const entryByKey = new Map(entries.map((entry) => [entry.key, entry]));
  const placementByKey = new Map<string, {
    placement: DapitalLibraryPlacement;
    candidate: DapitalLibraryCandidateSummary;
  }>();
  for (const placement of response.placements) {
    const key =
      typeof placement.key === "string" && placement.key.trim()
        ? placement.key.trim()
        : typeof placement.lineNumber === "number" && typeof placement.planIndex === "number"
          ? `${placement.lineNumber}:${placement.planIndex}`
          : "";
    const entry = entryByKey.get(key);
    if (!entry) {
      continue;
    }
    const candidate = candidateForPlacement(entry, placement);
    if (!candidate) {
      continue;
    }
    placementByKey.set(key, { placement, candidate });
  }
  if (placementByKey.size === 0) {
    return segments;
  }

  return segments.map((segment) => {
    const plans = segment.brollPlans?.length
      ? segment.brollPlans
      : segment.brollPlan
        ? [segment.brollPlan]
        : [];
    const updatedPlans = plans.map((plan, planIndex) => {
      const match = placementByKey.get(`${segment.lineNumber}:${planIndex}`);
      if (!match) {
        return plan;
      }
      const { placement, candidate } = match;
      const reason = typeof placement.reason === "string" && placement.reason.trim()
        ? compact(placement.reason, 160)
        : `selected reviewed ${candidate.slot} asset ${candidate.clipId}`;
      const fallbackDuration =
        plan.sopSlotType === "product_bridge"
          ? 4.6
          : plan.sopSlotType === "hook_graphic"
            ? 3.8
            : plan.targetDurationSec ?? 3.6;
      return {
        ...plan,
        searchQuery: `dapital_clip_id:${candidate.clipId} | ${plan.searchQuery || candidate.summary || candidate.group || candidate.slot}`,
        targetDurationSec: clampedLibraryDuration(placement.targetDurationSec, fallbackDuration, candidate),
        visualReason: `${plan.visualReason} Dapital library director: ${reason}.`,
      };
    });
    return {
      ...segment,
      brollPlan: updatedPlans[0] ?? segment.brollPlan,
      brollPlans: updatedPlans.length > 0 ? updatedPlans : segment.brollPlans,
    };
  });
}

async function applyDapitalLibraryDirector(params: {
  segments: PlannedSegment[];
  company: CompanyConfig;
  scriptMode: ScriptMode;
}): Promise<PlannedSegment[]> {
  if (params.company.id !== "dapital" || process.env.DAPITAL_BROLL_LIBRARY_DIRECTOR_MODE === "off") {
    return params.segments;
  }
  const provider = (process.env.DAPITAL_BROLL_LIBRARY_DIRECTOR_PROVIDER ?? "claude").trim().toLowerCase();
  if (provider !== "claude") {
    return params.segments;
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.VECTORENGINE_API_KEY) {
    return params.segments;
  }

  const entries = await buildDapitalLibraryPlanEntries(params.segments, params.company);
  if (entries.length === 0) {
    return params.segments;
  }

  try {
    const prompt = [
      "You are the Dapital B-roll continuity director for a Peter/Stewie Minecraft parkour short.",
      "The script, slot types, and candidate library are already approved. You may only choose from the listed clipIds.",
      "Do not invent assets. Do not request VGS cards, self-made cards, generated text cards, or external search.",
      "Prefer continuity over frantic switching. If one line has two product_bridge beats, choose workflow clips that feel like one app journey.",
      "Product bridge should prefer official Dapital screen recordings/workflow clips, not tiny static social screenshots.",
      "CTA should prefer official Dapital CTA/brand loop/trade-button/product-entry assets. Never choose reaction memes for CTA.",
      "Hook/reaction meme choices should match the emotion. Celebration/W clips are fine for wins, but not for risk, late entry, or language confusion.",
      "Proof/source should use real market context, authority clips, charts, or Dapital official proof, not generic memes.",
      "Return JSON only: {\"placements\":[{\"key\":\"line:planIndex\",\"clipId\":\"...\",\"targetDurationSec\":4.2,\"reason\":\"short reason\"}]}",
      "Skip a placement if none of the listed candidates fits. Never output a clipId that is not in that entry's candidates.",
      `Script mode: ${params.scriptMode}`,
      "Entries:",
      JSON.stringify(
        entries.map((entry) => ({
          key: entry.key,
          lineNumber: entry.lineNumber,
          planIndex: entry.planIndex,
          speaker: entry.speaker,
          text: entry.text,
          slotType: entry.slotType,
          visualType: entry.visualType,
          targetStartSec: entry.targetStartSec,
          targetDurationSec: entry.targetDurationSec,
          currentReason: entry.currentReason,
          candidates: entry.candidates.map((candidate) => ({
            clipId: candidate.clipId,
            mediaType: candidate.mediaType,
            durationSec: candidate.durationSec,
            score: candidate.score,
            group: candidate.group,
            summary: candidate.summary,
            semanticTags: candidate.semanticTags.slice(0, 8),
            assetIntents: candidate.assetIntents.slice(0, 6),
            memeCategories: candidate.memeCategories.slice(0, 6),
            hookUseCases: candidate.hookUseCases.slice(0, 6),
            selectionPriority: candidate.selectionPriority,
          })),
        })),
        null,
        2,
      ),
    ].join("\n\n");

    const text = await claudeText({
      prompt,
      system: "Return valid JSON only. Choose only provided Dapital clipIds.",
      maxTokens: Math.min(5000, Math.max(1800, entries.length * 180)),
      temperature: 0.2,
      timeoutMs: Number(process.env.DAPITAL_BROLL_LIBRARY_DIRECTOR_TIMEOUT_MS ?? 7000),
    });
    return applyDapitalLibraryPlacements(
      params.segments,
      entries,
      parseJsonObject<DapitalLibraryDirectorResponse>(text),
    );
  } catch (error) {
    console.warn(
      "[brollDirector] Dapital library director failed; keeping deterministic library scoring:",
      error instanceof Error ? error.message : String(error),
    );
    return params.segments;
  }
}

export async function applyBrollDirector(params: {
  segments: PlannedSegment[];
  company: CompanyConfig;
  scriptMode?: ScriptMode;
}): Promise<PlannedSegment[]> {
  if (params.segments.length === 0 || process.env.BROLL_DIRECTOR_MODE === "off") {
    return params.segments;
  }

  const timeline = estimatedTimeline(params.segments);
  const scriptMode =
    params.scriptMode ??
    params.segments.find((segment) => segment.scriptMode)?.scriptMode ??
    inferScriptMode(params.segments);
  const estimatedTotalDuration = timeline[timeline.length - 1]?.endSec ?? 0;
  const targetAutoBeats = Math.min(
    18,
    Math.max(params.segments.length, 7, Math.ceil(estimatedTotalDuration / 3.4)),
  );

  try {
    const response = await openaiBrollStructuredOutput<DirectorResponse>({
      schemaName: "broll_director_timeline",
      schema: directorSchema,
      model: process.env.OPENAI_BROLL_DIRECTOR_MODEL,
      maxOutputTokens: 3600,
      temperature: 0.25,
      prompt: [
        "You are a viral short-form B-roll director.",
        "You receive a finished Peter/Stewie dialogue script and must create a tight B-roll shotlist.",
        "Use the proven high-retention pattern from top @interviewpeter-style videos:",
        "- 0-3 seconds: immediate proof, meme, logo, screenshot, or shocked reaction. Never wait for background setup.",
        "- Use one strong top visual zone above the captions. Do not plan tiny corner cards or framed thumbnails. If the visual needs more height, it can extend behind the captions because captions render on top.",
        "- Strong visuals are camera-roll grids, phone recording moments, app/site screenshots, GitHub repos, tool logos, payout/bank moments, real news screenshots, reaction GIF language, and clean generated character reactions.",
        "- Real screenshots, real site captures, real memes, and real settings/app screens may contain their original text. Generated images must contain no text at all.",
        "- Meme beats matter. When the line is a reaction, disbelief, or punchline, prefer gif/reaction_meme over a generic generated office scene.",
        "- Cut mentally every 1-2 seconds in the hook and every 2-3 seconds later. Use a second shot only when the idea clearly changes mid-line.",
        "- B-roll must match the exact current line. If the line changes topic, choose a new visual instead of stretching the old one.",
        "- Every spoken segment should have at least one strong visual. Do not leave filler lines empty; use a simple reaction or concrete cutaway instead.",
        "- Prefer proof/screenshot/search assets for real companies, products, websites, repos, logos, payout UI, settings screens, and news.",
        "- Prefer gif/reaction_meme for Peter confusion, sudden realization, facepalm, panic, disbelief, and punchlines.",
        "- Use generated only when search/GIF/manual assets are unlikely: phone camera roll waterfall, creator recording data, blank bank-account shock, interview panic, Peter/Stewie reaction, job-search maze.",
        "- Generated image prompts must be picture-only and fully composed with safe margins. Never ask for cropped heads, cropped bodies, visible words, subtitles, labels, speech bubbles, UI text, signs, logos, letters, or numbers inside generated images.",
        "- Big typography like '4,000 PHOTOS' or '$0 MADE' belongs to captions/overlays, not generated B-roll.",
        "- For Peter/Stewie reaction visuals, say Peter and Stewie only. Do not mention any show name or character surname.",
        "- CTA lines should get comment/DM/notification-style visuals, but generated visuals must not contain readable text.",
        `Script mode: ${scriptMode}. Follow this mode's visual distribution and density rules from the brand playbook.`,
        `Target automatic B-roll beats: ${targetAutoBeats}.`,
        `Return no more than ${targetAutoBeats} shots total. Keep every string short and concrete so the JSON does not bloat.`,
        `Company: ${params.company.name}`,
        `Company B-roll strategy: ${params.company.brollStrategy.join(" ")}`,
        formatPlaybookBrollRulesForPrompt(params.company),
        "Return 1-2 shots per segment id. Short reaction lines usually need 1 shot. Long evidence/product lines may need 2 shots. The first segment must have a strong visual in the first second.",
        "Timeline:",
        JSON.stringify(
          timeline.map((item) => ({
            id: item.id,
            lineNumber: item.lineNumber,
            speaker: item.speaker,
            scriptMode,
            approxStartSec: item.startSec,
            approxEndSec: item.endSec,
            text: item.text,
            existingVisualType: item.existingPlan?.visualType ?? null,
            existingReason: item.existingPlan?.visualReason ?? null,
          })),
          null,
          2,
        ),
      ].join("\n\n"),
    });

    const timingById = new Map(timeline.map((item) => [item.id, item]));
    const shotsById = new Map<string, DirectorShot[]>();
    for (const shot of response.shots.slice(0, targetAutoBeats)) {
      const shots = shotsById.get(shot.segmentId) ?? [];
      shots.push(shot);
      shotsById.set(shot.segmentId, shots);
    }
    const plannedSegments = params.segments.map((segment, index) => {
      if (shouldPreserveExisting(segment)) {
        return segment;
      }
      const compoundPlans = compoundProofPlans(segment);
      if (compoundPlans) {
        return {
          ...segment,
          brollPlan: compoundPlans[0],
          brollPlans: compoundPlans,
        };
      }
      const segmentTiming = timingById.get(segment.id);
      const directedPlans = segmentTiming
        ? (shotsById.get(segment.id) ?? [])
            .sort((left, right) => {
              if (left.targetStartSec !== right.targetStartSec) {
                return left.targetStartSec - right.targetStartSec;
              }
              return right.priority - left.priority;
            })
            .slice(0, maxPlansForSegment(segmentTiming, index))
            .map((shot) => shotToPlan(shot, segment, segmentTiming))
            .filter((plan): plan is PlannedBroll => Boolean(plan))
            .sort((left, right) => (left.targetStartSec ?? 0) - (right.targetStartSec ?? 0))
        : [];
      const requiredPlan = requiredProofPlan(segment, directedPlans);
      const maxPlans = segmentTiming ? maxPlansForSegment(segmentTiming, index) : 1;
      const existingProofPlan = !requiredPlan && directedPlans[0] && proofPatternForPlan(directedPlans[0])
        ? directedPlans[0]
        : null;
      const proofPlan = requiredPlan ?? existingProofPlan;
      const requiredPattern = proofPlan ? proofPatternForPlan(proofPlan) : null;
      const followupPlans = requiredPlan && requiredPattern
        ? directedPlans.filter((plan) => !planMatches(plan, requiredPattern))
        : directedPlans;
      const alreadyHasSecondaryProof = directedPlans.some((plan) =>
        plan.visualType === "screenshot" &&
        planMatches(plan, /\b(live coding|coding call|screen share|leetcode|algorithm|coding interview)\b/i),
      );
      const secondaryPlan = proofPlan && !alreadyHasSecondaryProof
        ? secondaryPlanAfterProof(segment, proofPlan)
        : null;
      const effectiveMaxPlans = proofPlan && secondaryPlan ? Math.max(maxPlans, 2) : maxPlans;
      const directedWithRequired = requiredPlan
        ? [requiredPlan, ...(secondaryPlan ? [secondaryPlan] : []), ...followupPlans].slice(0, effectiveMaxPlans)
        : existingProofPlan && secondaryPlan
          ? [existingProofPlan, secondaryPlan, ...directedPlans.slice(1)].slice(0, effectiveMaxPlans)
          : directedPlans;
      const fallback =
        !segment.brollPlan && !segment.brollPlans?.length && directedWithRequired.length === 0
          ? deterministicSegmentFallback(segment, index)
          : null;
      const plans = directedWithRequired.length > 0 ? directedWithRequired : fallback ? [fallback] : [];
      return {
        ...segment,
        brollPlan: plans[0] ?? segment.brollPlan,
        brollPlans: plans.length > 0 ? plans : segment.brollPlans,
      };
    });
    const repaired = annotatePlansWithSopSlotTypes(
      enforceBrollQualityRepairs(plannedSegments, params.company, scriptMode),
      params.company,
    );
    return await applyDapitalLibraryDirector({
      segments: repaired,
      company: params.company,
      scriptMode,
    });
  } catch (error) {
    console.warn(
      "[brollDirector] Shotlist generation failed; using segment planner output:",
      error instanceof Error ? error.message : String(error),
    );
    const plannedSegments = params.segments.map((segment, index) =>
      !segment.brollPlan && !segment.brollPlans?.length && !shouldPreserveExisting(segment)
        ? { ...segment, brollPlan: deterministicSegmentFallback(segment, index) }
        : segment,
    );
    const repaired = annotatePlansWithSopSlotTypes(
      enforceBrollQualityRepairs(plannedSegments, params.company, scriptMode),
      params.company,
    );
    return await applyDapitalLibraryDirector({
      segments: repaired,
      company: params.company,
      scriptMode,
    });
  }
}
