import "server-only";

import type { CompanyConfig } from "@/config/brand";
import { openaiBrollStructuredOutput } from "@/lib/openai";
import type { PlannedBroll, PlannedSegment } from "@/lib/types";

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

type DirectorShot = {
  segmentId: string;
  assetIntent: DirectorAssetIntent;
  visualType: DirectorVisualType;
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
    visualReason:
      `B-roll director: ${compact(shot.reason, 180)} ` +
      `(target ${Math.max(0, Math.round(shot.targetStartSec * 10) / 10)}s, ` +
      `${Math.max(1, Math.round(shot.targetDurationSec * 10) / 10)}s).`,
    targetStartSec: Math.round(relativeStartSec * 10) / 10,
    targetDurationSec: Math.round(targetDurationSec * 10) / 10,
  };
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

function secondaryPlanAfterProof(segment: PlannedSegment, requiredPlan: PlannedBroll): PlannedBroll | null {
  const lower = segment.text.toLowerCase();
  const base = {
    decisionSource: "director" as const,
    targetDurationSec: 2.4,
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

export async function applyBrollDirector(params: {
  segments: PlannedSegment[];
  company: CompanyConfig;
}): Promise<PlannedSegment[]> {
  if (params.segments.length === 0 || process.env.BROLL_DIRECTOR_MODE === "off") {
    return params.segments;
  }

  const timeline = estimatedTimeline(params.segments);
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
        `Target automatic B-roll beats: ${targetAutoBeats}.`,
        `Return no more than ${targetAutoBeats} shots total. Keep every string short and concrete so the JSON does not bloat.`,
        `Company: ${params.company.name}`,
        `Company B-roll strategy: ${params.company.brollStrategy.join(" ")}`,
        "Return 1-2 shots per segment id. Short reaction lines usually need 1 shot. Long evidence/product lines may need 2 shots. The first segment must have a strong visual in the first second.",
        "Timeline:",
        JSON.stringify(
          timeline.map((item) => ({
            id: item.id,
            lineNumber: item.lineNumber,
            speaker: item.speaker,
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
    return params.segments.map((segment, index) => {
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
  } catch (error) {
    console.warn(
      "[brollDirector] Shotlist generation failed; using segment planner output:",
      error instanceof Error ? error.message : String(error),
    );
    return params.segments.map((segment, index) =>
      !segment.brollPlan && !segment.brollPlans?.length && !shouldPreserveExisting(segment)
        ? { ...segment, brollPlan: deterministicSegmentFallback(segment, index) }
        : segment,
    );
  }
}
