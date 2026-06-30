import "server-only";

import { CHARACTERS, listCharacterNames } from "@/config/characters";
import type { CompanyConfig } from "@/config/brand";
import { formatPlaybookBrollRulesForPrompt } from "@/lib/brandPlaybooks";
import { inferBrollSopSlotType, inferScriptMode } from "@/lib/sopCompliance";
import { openaiBrollStructuredOutput } from "./openai";
import { normalizeForMatch } from "./parseScript";
import type {
  HighlightSource,
  InputSegment,
  PlannedBroll,
  PlannedSegment,
  ScriptMode,
  SpeakerSource,
} from "./types";

type PlannerSegment = {
  id: string;
  speaker: string;
  highlightPhrases: string[];
  brollEnabled: boolean;
  brollVisualType:
    | "company_visual"
    | "person_visual"
    | "data_visual"
    | "source_receipt"
    | "reaction_meme"
    | "playbook_visual"
    | "proof"
    | "screenshot"
    | "reaction"
    | "chart"
    | "data_card"
    | "proof_card"
    | "playbook_card"
    | "generated"
    | "none";
  brollSearchQuery: string;
  brollReactionQuery: string;
  brollGenerationPrompt: string;
  brollAnchorPhrase: string;
  brollConfidence: number;
  brollReason: string;
};

type PlannerResponse = {
  segments: PlannerSegment[];
};

function buildFallbackPlan(
  segments: InputSegment[],
  scriptMode: ScriptMode,
): PlannedSegment[] {
  const speakerNames = listCharacterNames();
  return segments.map((segment, index) => {
    const fallbackSpeaker =
      segment.manualSpeaker ??
      speakerNames[index % Math.max(1, speakerNames.length)] ??
      "peter";
    const speakerSource: SpeakerSource = segment.manualSpeaker
      ? "manual"
      : "inferred";
    const highlightSource: HighlightSource =
      segment.manualHighlightPhrases.length > 0 ? "manual" : "none";

    return {
      id: segment.id,
      lineNumber: segment.lineNumber,
      rawLine: segment.rawLine,
      text: segment.text,
      scriptMode,
      speaker: fallbackSpeaker,
      speakerSource,
      manualBroll: segment.manualBroll,
      highlightPhrases: segment.manualHighlightPhrases,
      highlightSource,
      brollPlan: segment.manualBroll
        ? {
            decisionSource: "manual",
            visualType: "screenshot",
            searchQuery: "",
            reactionQuery: "",
            generationPrompt: "",
            anchorPhrase: null,
            confidence: 1,
            visualReason: "Manual B-roll override.",
          }
        : null,
    };
  });
}

function annotateSopSlotTypes(
  segments: PlannedSegment[],
  company?: CompanyConfig,
): PlannedSegment[] {
  if (!company) return segments;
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

function sanitizeSpeaker(candidate: string | undefined, fallback: string): string {
  if (!candidate) {
    return fallback;
  }

  const normalized = candidate.toLowerCase().trim();
  return CHARACTERS[normalized] ? normalized : fallback;
}

function sanitizeHighlightPhrases(phrases: string[], text: string): string[] {
  const seen = new Set<string>();
  const normalizedText = text
    .split(/\s+/)
    .map((token) => normalizeForMatch(token))
    .filter(Boolean);

  return phrases
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase.length > 0)
    .filter((phrase) => {
      const normalizedTokens = phrase
        .split(/\s+/)
        .map((token) => normalizeForMatch(token))
        .filter(Boolean);
      if (normalizedTokens.length === 0) {
        return false;
      }
      return normalizedTokens.some((token) => normalizedText.includes(token));
    })
    .filter((phrase) => {
      const key = phrase.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, 4);
}

function sanitizeAnchorPhrase(candidate: string, text: string): string | null {
  const phrase = candidate.trim();
  if (!phrase) {
    return null;
  }

  const phraseTokens = phrase
    .split(/\s+/)
    .map((token) => normalizeForMatch(token))
    .filter(Boolean);
  const textTokens = text
    .split(/\s+/)
    .map((token) => normalizeForMatch(token))
    .filter(Boolean);

  if (
    phraseTokens.length === 0 ||
    !phraseTokens.every((token) => textTokens.includes(token))
  ) {
    return null;
  }

  return phrase;
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, value));
}

function sanitizeVisualType(value: string | undefined): PlannedBroll["visualType"] {
  if (
    value === "company_visual" ||
    value === "person_visual" ||
    value === "data_visual" ||
    value === "source_receipt" ||
    value === "reaction_meme" ||
    value === "playbook_visual" ||
    value === "proof" ||
    value === "screenshot" ||
    value === "reaction" ||
    value === "chart" ||
    value === "data_card" ||
    value === "proof_card" ||
    value === "playbook_card" ||
    value === "generated" ||
    value === "none"
  ) {
    return value;
  }
  return "none";
}

function isRetentionCriticalSegment(segment: PlannedSegment, index: number): boolean {
  const text = segment.text.toLowerCase();
  return (
    index <= 2 ||
    /\b(wait|what|no way|nobody|secret|trap|mistake|red flag|scam|lie|ghosted|rejected|cooked|broken|unfair|doesn't add up|not normal|should be illegal)\b/i.test(text)
  );
}

function isProductBridgeSegment(segment: PlannedSegment): boolean {
  const text = segment.text.toLowerCase();
  return /\b(interviewcoder|interview coder|luel|kled|discount|code|dm you|comment\b|tool|system|assistant|live|real time|structure|marketplace|rights-cleared|training data|camera roll|payout|upload photos)\b/i.test(text);
}

function compactVisualText(value: string, maxLength = 180): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > maxLength
    ? `${compact.slice(0, maxLength - 3).trim()}...`
    : compact;
}

function hasDataSignal(text: string): boolean {
  return /\b\d+(?:\.\d+)?\s*(?:%|percent|k|m|million|billion|x|jobs|roles|offers|interviews|applications|candidates|people|employees|engineers|dollars|usd)?\b/i.test(text) ||
    /\b(salary|pay|tc|comp|bonus|offer|layoff|laid off|hiring|headcount|ranking|ranked|market|growth|drop|increase|decrease)\b/i.test(text);
}

function hasCompanySignal(text: string): boolean {
  return /\b(google|openai|microsoft|amazon|meta|apple|nvidia|anthropic|claude|gemini|xai|tesla|linkedin|reddit|github|leetcode|hacker ?rank|coderpad|atlassian|databricks|salesforce|oracle|bloomberg|netflix|stripe|coinbase|uber|airbnb|paypal|venmo|solana|interviewcoder|interview coder|cluely|luel|kled|makeugc|gpt images?|nano banana|seedance|kling|sora|veo|capcut|filmora|pinterest|instagram|tiktok)\b/i.test(text);
}

function hasScreenshotSignal(text: string): boolean {
  return /\b(github|repo|roadmap|certification|certificate|job board|posting|post|thread|linkedin|reddit|website|site|platform|app|tool|dashboard|terminal|leetcode|hacker ?rank|coderpad)\b/i.test(text);
}

function hasCodingWorkflowSignal(text: string): boolean {
  return /\b(live coding|coding round|code screen|technical round|two pointers?|algorithm|system design|whiteboard|leetcode|debug|terminal|ide|complexity|edge cases?|screen share|interviewer)\b/i.test(text);
}

function hasHowToWorkflowSignal(text: string): boolean {
  return /\b(step|workflow|start with|then|next|upload|paste|choose|select|generate|create|make|turn|animate|lock|add|export|polish|prompt stack|reference images?|screenshots?|hero image|product refs?|lip sync|handheld|grain|shake|timeline|caption overlays?)\b/i.test(text);
}

function workflowSearchQuery(text: string): string {
  if (/\b(makeugc)\b/i.test(text)) return "MakeUGC AI UGC workflow product interface";
  if (/\b(gpt images?|nano banana)\b/i.test(text)) return "GPT Images 2.0 AI image generation interface";
  if (/\b(seedance)\b/i.test(text)) return "Seedance 2.0 image to video AI interface";
  if (/\b(capcut|filmora)\b/i.test(text)) return "CapCut mobile video editor timeline captions effects";
  if (/\b(pinterest|instagram|tiktok|references?|screenshots?)\b/i.test(text)) return "UGC reference screenshots moodboard phone gallery";
  if (/\b(upload|product|phone|record|holding)\b/i.test(text)) return "creator filming product with phone UGC";
  return text.replace(/[{}]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function hasReactionSignal(text: string): boolean {
  return /\b(wait|what|no way|bro|secret|trap|mistake|red flag|scam|lie|ghosted|rejected|cooked|broken|unfair|panic|blank|freeze|choke|caught|undetectable|invisible|cheat|cheating|wild|insane|crazy|shocked|confused|smug|peter|stewie)\b/i.test(text);
}

function reactionQueryForText(text: string): string {
  if (/\b(money|salary|pay|offer|bonus|payout|discount)\b/i.test(text)) {
    return "money shock";
  }
  if (/\b(ghosted|waiting|no reply|recruiter)\b/i.test(text)) {
    return "waiting confusion";
  }
  if (/\b(cheat|cheating|undetectable|invisible|secret|caught)\b/i.test(text)) {
    return "secret reaction";
  }
  if (/\b(fail|failed|panic|blank|freeze|choke|leetcode|code|bug)\b/i.test(text)) {
    return "panic typing";
  }
  if (/\b(red flag|scam|lie|trap|unfair|rejected)\b/i.test(text)) {
    return "side eye";
  }
  return "shocked reaction";
}

function createHeuristicBrollPlan(
  segment: PlannedSegment,
  index: number,
): PlannedBroll | null {
  if (segment.brollPlan) {
    return segment.brollPlan;
  }

  const text = compactVisualText(segment.text);
  if (!text) {
    return null;
  }

  const anchorPhrase =
    sanitizeAnchorPhrase(segment.highlightPhrases[0] ?? "", segment.text) ??
    sanitizeAnchorPhrase(text.split(/\s+/).slice(0, 5).join(" "), segment.text);
  const searchQuery = text
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const reactionQuery = reactionQueryForText(text);

  if (isProductBridgeSegment(segment)) {
    return {
      decisionSource: "inferred",
      visualType: "reaction_meme",
      searchQuery: "",
      reactionQuery: "smart realization",
      generationPrompt: "Peter and Stewie react to a product-payoff moment where interview pressure suddenly becomes manageable. Peter has a sudden realization; Stewie looks confident and unimpressed, like he knew the trick already. No speech bubbles, captions, labels, logos, fake app UI, pricing, letters, or numbers.",
      anchorPhrase,
      confidence: 0.8,
      visualReason: "Heuristic fallback: product bridge needs a memorable reaction instead of a text card.",
    };
  }

  const concretePlan = createConcreteBrollPlan(segment, anchorPhrase, searchQuery, reactionQuery);
  if (concretePlan) {
    return concretePlan;
  }

  if (index <= 1 || hasReactionSignal(text)) {
    return {
      decisionSource: "inferred",
      visualType: "reaction_meme",
      searchQuery: "",
      reactionQuery,
      generationPrompt: "Peter and Stewie react to a shocking job-market or interview-pressure moment. Peter looks shocked, confused, or panicked; Stewie looks smug, skeptical, and sharply unimpressed. Keep it clean, expressive, and image-first. No speech bubbles, captions, labels, letters, numbers, signs, or UI text.",
      anchorPhrase,
      confidence: index <= 1 ? 0.92 : 0.82,
      visualReason: "Heuristic fallback: strong opening or reaction beat needs a visual.",
    };
  }

  return {
    decisionSource: "inferred",
    visualType: "generated",
    searchQuery: "",
    reactionQuery,
    generationPrompt: "A grounded comedic cutaway for a job-market or interview-pressure beat. Use an office, phone, laptop, waiting-room, or Peter and Stewie reaction scene. No speech bubbles, captions, labels, readable text, charts, logos, letters, numbers, or fake product UI.",
    anchorPhrase,
    confidence: 0.66,
    visualReason: "Heuristic fallback: minimum visual density guardrail.",
  };
}

function createConcreteBrollPlan(
  segment: PlannedSegment,
  anchorPhrase: string | null,
  searchQuery: string,
  reactionQuery: string,
): PlannedBroll | null {
  const text = compactVisualText(segment.text);
  if (!text || isProductBridgeSegment(segment)) {
    return null;
  }

  if (hasHowToWorkflowSignal(text)) {
    const query = workflowSearchQuery(text);
    const hasTool = hasCompanySignal(text) || /\b(makeugc|gpt images?|seedance|capcut|filmora|pinterest|instagram|tiktok)\b/i.test(text);
    return {
      decisionSource: "inferred",
      visualType: hasTool || hasScreenshotSignal(text) ? "screenshot" : "generated",
      searchQuery: query,
      reactionQuery: "tutorial focus",
      generationPrompt: hasTool
        ? ""
        : "A concrete how-to workflow cutaway: a creator using a phone, laptop, reference images, product sample, or video editing timeline. Picture-first, practical, and bright. No readable text, captions, labels, logos, letters, numbers, or fake app UI.",
      anchorPhrase,
      confidence: 0.84,
      visualReason: "Heuristic fallback: workflow step needs a matched tutorial visual, not a generic reaction.",
    };
  }

  if (hasCompanySignal(text)) {
    return {
      decisionSource: "inferred",
      visualType: "company_visual",
      searchQuery,
      reactionQuery,
      generationPrompt: "",
      anchorPhrase,
      confidence: 0.78,
      visualReason: "Heuristic fallback: named company or platform is a concrete visual anchor.",
    };
  }

  if (hasScreenshotSignal(text)) {
    return {
      decisionSource: "inferred",
      visualType: "screenshot",
      searchQuery,
      reactionQuery,
      generationPrompt: "",
      anchorPhrase,
      confidence: 0.76,
      visualReason: "Heuristic fallback: concrete website, app, repo, or tool line should use a real visual.",
    };
  }

  if (hasDataSignal(text)) {
    return {
      decisionSource: "inferred",
      visualType: "data_visual",
      searchQuery,
      reactionQuery,
      generationPrompt: "A grounded short-form visual metaphor for a data or job-market shock. Show people, phones, money pressure, office contrast, or blank abstract job-search screens. No charts, text cards, labels, letters, numbers, signs, or fake UI.",
      anchorPhrase,
      confidence: 0.74,
      visualReason: "Heuristic fallback: data or job-market line needs an image-first cutaway.",
    };
  }

  if (hasCodingWorkflowSignal(text)) {
    return {
      decisionSource: "inferred",
      visualType: "playbook_visual",
      searchQuery,
      reactionQuery: "panic typing",
      generationPrompt: "A grounded coding-interview cutaway about pressure and problem solving. Show a laptop, blank whiteboard, abstract object diagram, timer-like prop without numbers, or a candidate explaining under pressure. No readable text, fake product UI, charts, logos, letters, or numbers.",
      anchorPhrase,
      confidence: 0.77,
      visualReason: "Heuristic fallback: coding workflow should become an interview scene, not another reaction.",
    };
  }

  return null;
}

function segmentVisualPriority(segment: PlannedSegment, index: number): number {
  return (
    (index === 0 ? 10 : 0) +
    (index <= 2 ? 4 : 0) +
    (isRetentionCriticalSegment(segment, index) ? 3 : 0) +
    (isProductBridgeSegment(segment) ? 2.5 : 0) +
    (hasCompanySignal(segment.text) ? 2 : 0) +
    (hasDataSignal(segment.text) ? 1.8 : 0) +
    (hasScreenshotSignal(segment.text) ? 1.6 : 0) +
    (hasHowToWorkflowSignal(segment.text) ? 2.2 : 0) +
    (hasCodingWorkflowSignal(segment.text) ? 1.5 : 0) +
    (hasReactionSignal(segment.text) ? 1.4 : 0)
  );
}

function ensureMinimumBrollPlans(segments: PlannedSegment[]): PlannedSegment[] {
  if (segments.length === 0) {
    return segments;
  }

  const existingAutoCount = segments.filter(
    (segment) => segment.brollPlan && segment.brollPlan.decisionSource !== "manual",
  ).length;
  const manualCount = segments.filter((segment) => segment.brollPlan?.decisionSource === "manual").length;
  const minimumAutoCount =
    existingAutoCount > 0
      ? Math.min(segments.length - manualCount, Math.max(5, Math.ceil(segments.length * 0.7)))
      : Math.min(segments.length - manualCount, Math.max(5, Math.ceil(segments.length * 0.76)));

  const selected = new Set<number>();
  if (!segments[0]?.brollPlan || segments[0].brollPlan.decisionSource !== "manual") {
    selected.add(0);
  }

  const bucketCount = Math.max(1, minimumAutoCount);
  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = Math.floor((bucket * segments.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * segments.length) / bucketCount));
    const winner = segments
      .map((segment, index) => ({ segment, index }))
      .filter(({ segment, index }) =>
        index >= start &&
        index < end &&
        segment.brollPlan?.decisionSource !== "manual",
      )
      .sort((left, right) => segmentVisualPriority(right.segment, right.index) - segmentVisualPriority(left.segment, left.index))[0];
    if (winner) {
      selected.add(winner.index);
    }
  }

  for (const item of segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => segment.brollPlan?.decisionSource !== "manual")
    .sort((left, right) => segmentVisualPriority(right.segment, right.index) - segmentVisualPriority(left.segment, left.index))) {
    const autoCount = segments.filter((segment, index) =>
      index === item.index
        ? selected.has(index)
        : segment.brollPlan && segment.brollPlan.decisionSource !== "manual",
    ).length;
    if (autoCount >= minimumAutoCount) {
      break;
    }
    selected.add(item.index);
  }

  return segments.map((segment, index) => {
    if (!selected.has(index) || segment.brollPlan) {
      return segment;
    }
    return {
      ...segment,
      brollPlan: createHeuristicBrollPlan(segment, index),
    };
  });
}

function diversifyBrollPlans(segments: PlannedSegment[]): PlannedSegment[] {
  const autoPlans = segments.filter(
    (segment) => segment.brollPlan?.decisionSource === "inferred",
  );
  if (autoPlans.length < 3) {
    return segments;
  }

  const isReactionHeavy = (segment: PlannedSegment) =>
    segment.brollPlan?.visualType === "reaction_meme" ||
    segment.brollPlan?.visualType === "reaction" ||
    segment.brollPlan?.visualType === "generated";

  return segments.map((segment) => {
    if (
      segment.brollPlan?.decisionSource !== "inferred" ||
      !isReactionHeavy(segment) ||
      isProductBridgeSegment(segment)
    ) {
      return segment;
    }

    const text = compactVisualText(segment.text);
    const searchQuery = text
      .replace(/[{}]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    const anchorPhrase =
      segment.brollPlan.anchorPhrase ??
      sanitizeAnchorPhrase(segment.highlightPhrases[0] ?? "", segment.text) ??
      sanitizeAnchorPhrase(text.split(/\s+/).slice(0, 5).join(" "), segment.text);
    const concretePlan = createConcreteBrollPlan(
      segment,
      anchorPhrase,
      searchQuery,
      segment.brollPlan.reactionQuery || reactionQueryForText(text),
    );
    if (!concretePlan) {
      return segment;
    }

    return {
      ...segment,
      brollPlan: {
        ...concretePlan,
        confidence: Math.max(concretePlan.confidence, segment.brollPlan.confidence - 0.04),
        visualReason: `${concretePlan.visualReason} Diversity override from overused reaction B-roll.`,
      },
    };
  });
}

function applyBrollBudget(segments: PlannedSegment[]): PlannedSegment[] {
  const targetAutoBroll = Math.min(
    segments.length,
    Math.max(6, Math.ceil(segments.length * 0.78)),
  );
  const maxAutoBroll = Math.min(segments.length, Math.max(targetAutoBroll, Math.ceil(segments.length * 0.9)));
  const manualCount = segments.filter((segment) => segment.manualBroll).length;
  const targetInferredBroll = Math.max(0, targetAutoBroll - manualCount);
  const scored = segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => segment.brollPlan && segment.brollPlan.decisionSource !== "manual")
    .map((item) => {
      const priority: Record<PlannedBroll["visualType"], number> = {
        company_visual: 5.5,
        person_visual: 5.25,
        data_visual: 5.5,
        source_receipt: 2.2,
        reaction_meme: 4.75,
        playbook_visual: 3.2,
        proof: 5,
        screenshot: 5,
        chart: 4,
        data_card: 0,
        proof_card: 2,
        playbook_card: 0,
        reaction: 3,
        generated: 1,
        none: 0,
      };
      return {
        ...item,
        score:
          (item.segment.brollPlan?.confidence ?? 0) +
          (priority[item.segment.brollPlan?.visualType ?? "none"] ?? 0) +
          (isRetentionCriticalSegment(item.segment, item.index) ? 2.7 : 0) +
          (isProductBridgeSegment(item.segment) ? 1.6 : 0),
      };
    });

  const keep = new Set<number>();
  const bucketCount = Math.max(1, Math.min(targetInferredBroll, scored.length));
  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = Math.floor((bucket * segments.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * segments.length) / bucketCount));
    const winner = scored
      .filter((item) => item.index >= start && item.index < end && !keep.has(item.index))
      .sort((left, right) => right.score - left.score)[0];
    if (winner) {
      keep.add(winner.index);
    }
  }

  for (const item of [...scored].sort((left, right) => right.score - left.score)) {
    if (keep.size >= maxAutoBroll || keep.size >= targetInferredBroll) {
      break;
    }
    keep.add(item.index);
  }

  const openingWinner = scored
    .filter((item) => item.index <= 2)
    .sort((left, right) => right.score - left.score)[0];
  if (openingWinner && openingWinner.score >= 4.5) {
    keep.add(openingWinner.index);
  }

  const bridgeWinner = scored
    .filter((item) => isProductBridgeSegment(item.segment))
    .sort((left, right) => right.score - left.score)[0];
  if (bridgeWinner && bridgeWinner.score >= 4.5) {
    keep.add(bridgeWinner.index);
  }

  return segments.map((segment, index) =>
    segment.brollPlan?.decisionSource === "inferred" && !keep.has(index)
      ? { ...segment, brollPlan: null }
      : segment,
  );
}

export async function planSegments(
  segments: InputSegment[],
  company?: CompanyConfig,
  scriptModeOverride?: ScriptMode,
): Promise<PlannedSegment[]> {
  if (segments.length === 0) {
    return [];
  }

  const speakerNames = listCharacterNames();
  if (speakerNames.length === 0) {
    throw new Error("No characters are configured in config/characters.ts");
  }
  const scriptMode = scriptModeOverride ?? inferScriptMode(segments);

  const plannerPrompt = [
    "You are planning a short-form vertical video made from dialogue lines.",
    "Return exactly one plan object for each segment id.",
    "Available speakers must only come from the provided character list.",
    `Script mode: ${scriptMode}. Apply this mode's script and B-roll distribution rules from the brand playbook.`,
    "Rules:",
    "- If manualSpeaker is present, keep that speaker exactly.",
    "- If manualHighlightPhrases is non-empty, keep only those exact phrases and do not invent new ones.",
    "- If manualBroll is present, treat B-roll as enabled and focus on the best anchor phrase for timing.",
    "- B-roll should feel like imagination fuel, not a compliance board. Quality5 should be visually alive, but balanced: realistic tech workplace, news/editorial, or clean character-driven cartoon energy.",
    "- Never plan typography-only B-roll. No source receipt boards, data cards, chart cards, icon boards, checklist slides, or generic text panels. Captions already handle words; B-roll must be a picture, GIF, video, screenshot, or cinematic/generated scene.",
    "- Generated B-roll must be picture-only. Do not put any readable words, letters, numbers, subtitles, captions, labels, UI copy, chart labels, signs, speech bubbles, thought bubbles, logo text, or watermark text in the image.",
    "- brollGenerationPrompt must never quote or include the spoken dialogue. Describe only the physical scene/action/emotion. The caption layer will handle all words.",
    "- If the visual uses a laptop, phone, whiteboard, paper, job board, sign, chart, or screen, keep it blank or use abstract unreadable blocks/shapes. No readable characters.",
    "- Reference style: compact top-half cutaway like a phone camera roll, a person recording on a phone, a bank-account/payout moment, a punchy reaction GIF, or a generated Peter/Stewie reaction still. The B-roll should give the viewer an image to imagine, not another block of text to read.",
    "- Across a 55-70 second script, plan B-roll on most concrete dialogue lines. A 9-12 line script should usually have 7-10 meaningful B-roll beats, not a few long visuals stretched across unrelated lines.",
    "- Spread B-roll across the whole script. Do not put most visuals in the first third. The middle and final third also need visual beats.",
    "- B-roll timing must be tightly anchored: choose the exact phrase that the visual explains. If the next sentence changes topic, the B-roll should end instead of lingering.",
    "- Enable B-roll only for concrete visual anchors: real companies, real people, websites, GitHub repos, stats, salary numbers, headcount deltas, phone moments, payout moments, creator recording moments, or strong Peter reaction beats.",
    "- Viral proof/tutorial overlay mode: the strongest B-roll often looks like a real screenshot, app screen, task screen, payout screen, camera-roll example, real-world phone shot, or reaction still. The viewer should feel they are seeing the thing being explained.",
    "- High-fidelity workflow mode: when a line is a step, tool, prompt stack, reference collection, upload, generation, animation, or editor-polish beat, the B-roll must show that exact step. Do not replace workflow steps with generic shock/reaction GIFs.",
    "- For AI UGC workflow lines, prefer concrete visuals in this order: MakeUGC/tool page, reference screenshots/moodboard, GPT Images image generation, Seedance image-to-video, CapCut/Filmora editor timeline, before/after phone UGC, comment/DM resource.",
    "- If a workflow line names GPT Images, Seedance, CapCut, Filmora, MakeUGC, Pinterest, Instagram, or TikTok, use screenshot/company_visual with that tool name in the search query.",
    "- For how-to, resource, platform, tool, marketplace, payout, dataset, app, website, or step-by-step lines, prefer screenshot/company_visual/generated/reaction_meme over source_receipt/playbook_visual.",
    "- For phone/data marketplace stories, show concrete user-side visuals: camera roll grid, person recording audio or video, hands holding a phone, creator upload moment, payout/bank-account moment, or clean marketplace vibe. Avoid text-heavy receipts.",
    "- Do not use abstract generated charts. Numbers should become people, money, phones, job boards, scale contrast, or real screenshots.",
    "- Skip B-roll for abstract emotional phrases, vague punchlines, filler, transition words, and weak lines like 'Picture it, 2026' or 'It is 2026'. These must be none.",
    "- brollVisualType must be one of: company_visual, person_visual, data_visual, source_receipt, reaction_meme, playbook_visual, generated, none. Prefer generated/reaction_meme/company_visual/data_visual over source_receipt/playbook_visual unless a real screenshot is clearly necessary.",
    "- Use company_visual when the line names a real company. The search query must include the company plus the concrete context, e.g. 'Microsoft layoffs news', 'NVIDIA new grad salary posting', 'Atlassian AI layoffs', 'Luel AI training data marketplace'.",
    "- Use person_visual when the line names a real person. The search query must include the real person and company/topic, e.g. 'Sam Altman OpenAI interview'. If search fails, generated metaphor/caricature energy is acceptable; avoid photorealistic fake portraits.",
    "- Use data_visual for clean numeric contradictions, salary/ranking/headcount/pay deltas, or two-number comparisons. The visual should be image-first, not a chart/card. The search query should include the key number and subject. If the line's real emotion is confusion, loss, or disbelief, set brollReactionQuery to a GIF-native phrase like 'confused math', 'money vanish', or 'mind blown reaction' so the resolver can use a meme clip instead of a stiff generated scene.",
    "- Use source_receipt only when a real screenshot/source page is essential. Never use it for generic dialogue, weak sentences, or as fallback.",
    "- Use reaction_meme for shock/confusion/panic/diabolical/money/rejection lines. If the line explicitly needs Peter/Stewie, use a generated Peter/Stewie character reaction; otherwise a punchy GIF-style meme reaction is often better.",
    "- Use playbook_visual rarely. It must be a scene/metaphor like maze, hallway, waiting room, messy desk, or inbox chaos. Never a checklist/text slide.",
    "- Do not use proof_card, data_card, playbook_card, source receipt cards, or any card fallback. A card with words is worse than no B-roll.",
    "- Use generated prompts for grounded comedic metaphors: office chaos, phone camera roll, creator filming a task, bank account shock, hiring committee maze, job board confusion, resume pile, LeetCode arcade, recruiter ghost, money pressure, waiting room, etc.",
    "- Generated visuals should be either semi-realistic editorial or clean character-driven cartoon style. Avoid psychedelic hallucination, toxic gas, giant emoji mascots, huge smiley faces, hellscapes, gore, demonic imagery, nightmare faces, and red/orange dominated palettes.",
    "- Do not generate fake product UI, pricing pages, login pages, checkout screens, or offer graphics. InterviewCoder fake pricing remains forbidden.",
    "- highlightPhrases must be short phrases copied from the line text, not summaries.",
    "- brollAnchorPhrase must be a short phrase from the line text. Use an empty string if no specific anchor is appropriate.",
    "- brollSearchQuery should be concise and visual, suitable for an image search engine. It must name the company/person/data topic when present.",
    "- Prefer screenshot_app style search queries for concrete sites, repos, roadmaps, certifications, tool lists, and proof.",
    "- Prefer human/money/job-market/phone queries for growth, rankings, salary, market size, or percentages. Avoid chart/data-card queries.",
    "- Prefer reaction GIF language for generic panic, confusion, rejection, disbelief, unemployment, or punchlines. Prefer generated Peter/Stewie reaction prompts only when Peter/Stewie themselves are the visual subject.",
    "- brollReactionQuery is only a short fallback search phrase if generated B-roll fails; match the emotional tone of the line, not the literal content.",
    "- Good brollReactionQuery examples: 'mind blown reaction', 'counting money celebration', 'shocked face', 'confused math', 'mic drop'.",
    "- Bad brollReactionQuery examples: 'salary comparison chart', 'enterprise SaaS office', 'pay cut concept'.",
    "- brollReactionQuery should be 2-4 words maximum, focused on reaction, emotion, or meme language.",
    "- brollGenerationPrompt should be vivid when search/GIF might be weak. Make it funny, concrete, and visual, but not extreme, trippy, acid-colored, or text-based. Do not include quote marks or dialogue snippets.",
    "- Never generate product screenshots, pricing pages, login pages, app UI, checkout screens, website mocks, logos, or branded offer graphics.",
    "- For brand/product/pricing/website lines, leave brollGenerationPrompt empty. Use search/manual assets only.",
    "- Prefer alternating speakers across loose dialogue when it feels natural.",
    company
      ? `Active company: ${company.name}. Engagement strategy: ${company.engagementStrategy.join(" ")}`
      : "",
    company
      ? `Company B-roll strategy: ${company.brollStrategy.join(" ")}`
      : "",
    company ? formatPlaybookBrollRulesForPrompt(company) : "",
    company?.id === "luel"
      ? [
          "Luel-specific B-roll rules:",
          "- Prefer local/manual Luel assets for lines about Luel, rights-cleared datasets, verified contributors, multimodal data, enterprise procurement, creator uploads, or payouts.",
          "- Generated Luel visuals must look clean, editorial, and credible. No spammy money graphics, no neon doom, no psychedelic AI blobs, no fake website UI.",
          "- Best Luel visual anchors: phone camera roll, creator recording a dataset, hands holding a phone, microphone/voice recording, everyday walking/cooking footage, payout/bank-account moment, enterprise data buyer, and clean creator marketplace vibe.",
          "- Avoid Luel text boards, source receipt boards, chart cards, icon diagrams, fake product UI, and generic corporate slides. Prefer picture-first cutaways like the reference edit.",
        ].join("\n")
      : "",
    company?.id === "kled"
      ? [
          "Kled-specific B-roll rules:",
          "- Kled is a consumer side-hustle/camera-roll app. Visuals should feel phone-first, creator-side, and TikTok-native.",
          "- Best Kled visual anchors: phone camera roll grid, PayPal/Venmo/bank payout notification, hand holding phone, item bought with payout, upload progress, food photos, vacation photos, activity videos, street-interview setup, creator reaction.",
          "- If a line says 300 dollars, 1000 dollars, paid, payout, PayPal, Venmo, bank, or bought this for free, use payout proof or purchase proof visual treatment.",
          "- If a line says normal photos, camera roll, food, activities, vacations, or daily life, use camera-roll/photo-grid or real-life creator visuals.",
          "- Do not use text boards, source receipts, charts, enterprise diagrams, corporate data slides, doom visuals, or abstract AI pipeline visuals for Kled.",
          "- Generated Kled visuals should be semi-realistic creator/TikTok scenes or clean Family-Guy-adjacent cartoon scenes. No psychedelic money explosion, no toxic gas, no adult implication, no fake Kled UI.",
        ].join("\n")
      : "",
    "",
    "Characters:",
    JSON.stringify(
      Object.entries(CHARACTERS).map(([name, character]) => ({
        name,
        displayName: character.displayName,
        persona: character.persona,
        visualDescription: character.visualDescription,
      })),
      null,
      2,
    ),
    "",
    "Segments:",
    JSON.stringify(
      segments.map((segment) => ({
        id: segment.id,
        lineNumber: segment.lineNumber,
        text: segment.text,
        scriptMode,
        manualSpeaker: segment.manualSpeaker,
        manualBroll: segment.manualBroll,
        manualHighlightPhrases: segment.manualHighlightPhrases,
      })),
      null,
      2,
    ),
  ].join("\n");

  try {
    const plan = await openaiBrollStructuredOutput<PlannerResponse>({
      prompt: plannerPrompt,
      schemaName: "segment_plan",
      maxOutputTokens: 2200,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          segments: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string" },
                speaker: { type: "string", enum: speakerNames },
                highlightPhrases: {
                  type: "array",
                  items: { type: "string" },
                  maxItems: 2,
                },
                brollEnabled: { type: "boolean" },
                brollVisualType: {
                  type: "string",
                enum: [
                  "company_visual",
                  "person_visual",
                  "data_visual",
                  "source_receipt",
                  "reaction_meme",
                  "playbook_visual",
                  "generated",
                  "none",
                ],
                },
                brollSearchQuery: { type: "string" },
                brollReactionQuery: { type: "string" },
                brollGenerationPrompt: { type: "string" },
                brollAnchorPhrase: { type: "string" },
                brollConfidence: { type: "number" },
                brollReason: { type: "string" },
              },
              required: [
                "id",
                "speaker",
                "highlightPhrases",
                "brollEnabled",
                "brollVisualType",
                "brollSearchQuery",
                "brollReactionQuery",
                "brollGenerationPrompt",
                "brollAnchorPhrase",
                "brollConfidence",
                "brollReason",
              ],
            },
          },
        },
        required: ["segments"],
      },
    });

    const planById = new Map(plan.segments.map((segment) => [segment.id, segment]));

    const plannedSegments = segments.map((segment, index) => {
      const planned = planById.get(segment.id);
      const fallbackSpeaker =
        segment.manualSpeaker ??
        speakerNames[index % Math.max(1, speakerNames.length)] ??
        "peter";
      const speaker = sanitizeSpeaker(planned?.speaker, fallbackSpeaker);
      const speakerSource: SpeakerSource = segment.manualSpeaker
        ? "manual"
        : "inferred";

      const highlightPhrases =
        segment.manualHighlightPhrases.length > 0
          ? segment.manualHighlightPhrases
          : sanitizeHighlightPhrases(planned?.highlightPhrases ?? [], segment.text);
      const highlightSource: HighlightSource =
        segment.manualHighlightPhrases.length > 0
          ? "manual"
          : highlightPhrases.length > 0
            ? "inferred"
            : "none";

      let brollPlan: PlannedBroll | null = null;
      if (segment.manualBroll) {
        brollPlan = {
          decisionSource: "manual",
          visualType: "screenshot",
          searchQuery: "",
          reactionQuery: "",
          generationPrompt: "",
          anchorPhrase: sanitizeAnchorPhrase(
            planned?.brollAnchorPhrase ?? "",
            segment.text,
          ),
          confidence: 1,
          visualReason: "Manual B-roll override.",
        };
      } else if (
        planned?.brollEnabled &&
        sanitizeVisualType(planned.brollVisualType) !== "none" &&
        clampConfidence(planned.brollConfidence) >= 0.45
      ) {
        const visualType = sanitizeVisualType(planned.brollVisualType);
        brollPlan = {
          decisionSource: "inferred",
          visualType,
          searchQuery: planned.brollSearchQuery.trim(),
          reactionQuery: planned.brollReactionQuery.trim(),
          generationPrompt:
            visualType === "generated"
              ? planned.brollGenerationPrompt.trim()
              : "",
          anchorPhrase: sanitizeAnchorPhrase(planned.brollAnchorPhrase, segment.text),
          confidence: clampConfidence(planned.brollConfidence),
          visualReason: planned.brollReason.trim() || "Model-selected B-roll.",
        };
      }

      return {
        id: segment.id,
        lineNumber: segment.lineNumber,
        rawLine: segment.rawLine,
        text: segment.text,
        scriptMode,
        speaker,
        speakerSource,
        manualBroll: segment.manualBroll,
        highlightPhrases,
        highlightSource,
        brollPlan,
      };
    });
    return annotateSopSlotTypes(
      applyBrollBudget(diversifyBrollPlans(ensureMinimumBrollPlans(plannedSegments))),
      company,
    );
  } catch (error) {
    console.warn(
      "[planner] Falling back to heuristic planning:",
      error instanceof Error ? error.message : String(error),
    );
    return annotateSopSlotTypes(
      applyBrollBudget(diversifyBrollPlans(ensureMinimumBrollPlans(buildFallbackPlan(segments, scriptMode)))),
      company,
    );
  }
}
