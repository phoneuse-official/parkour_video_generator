import type { LinkedinPost } from "@/lib/types";

export type SourceDna = {
  isWorkflowLike: boolean;
  outcomePromise: string | null;
  mustKeepNumbers: string[];
  mustKeepToolGroups: string[][];
  workflowSteps: string[];
  commonMistakes: string[];
  ctaResource: string | null;
};

const TOOL_GROUPS = [
  ["MakeUGC"],
  ["GPT Images 2.0", "GPT Image 2.0", "GPT Images", "GPT Image"],
  ["Nano Banana Pro"],
  ["Seedance 2.0", "Seedance"],
  ["Kling 3", "Kling"],
  ["Sora 2", "Sora"],
  ["Veo 3.1", "Veo 3", "Veo"],
  ["CapCut", "Filmora"],
  ["Pinterest"],
  ["Instagram"],
  ["TikTok"],
  ["AI UGC Bible"],
];

const ACTION_VERB_PATTERN =
  /\b(start|collect|search|save|upload|paste|choose|select|generate|create|make|turn|animate|lock|add|export|drop|open|copy|use|set|hit|record|polish|tweak|double-check|remix|extend)\b/i;

function cleanLine(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s#>*-]+/, "")
    .trim();
}

function sentenceCandidates(text: string): string[] {
  const normalized = text
    .replace(/\r/g, "")
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9"'])/g)
    .map(cleanLine)
    .filter((line) => line.length >= 8);
  return Array.from(new Set(normalized));
}

function extractOutcomePromise(sentences: string[]): string | null {
  return (
    sentences.find((line) =>
      /\b(stop scrolling|stop paying|paying .*?(?:dollars|ugc|video)|you can now|in under \d+|for pennies|copy-paste|look \d+x better|about to look|create .*videos?)\b/i.test(
        line,
      ) && !/^stop scrolling\.?$/i.test(line),
    ) ??
    sentences.find((line) =>
      /\b(how to|workflow|guide|playbook|checklist)\b/i.test(line),
    ) ??
    null
  );
}

function normalizeNumber(raw: string): string {
  return raw.replace(/[$,]/g, "").replace(/\s+/g, "");
}

function extractMustKeepNumbers(text: string): string[] {
  const numbers: string[] = [];
  const addMatches = (pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) {
      for (const group of match.slice(1)) {
        if (group) {
          numbers.push(normalizeNumber(group));
        }
      }
    }
  };

  addMatches(/\$?\b(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:dollars?|usd|per|\/)?/gi);
  addMatches(/\b(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s+(?:screenshots?|images?|photos?|business days?|minutes?|seconds?|hours?|clips?|videos?|angles?|steps?|questions?)\b/gi);
  addMatches(/\b(?:under|in|within|next|first)\s+(\d+(?:\.\d+)?)\s*(?:minutes?|seconds?|hours?|days?)\b/gi);
  addMatches(/\b(\d+(?:\.\d+)?)\s*(?:dollars?|usd|minutes?|seconds?|hours?|days?|screenshots?|images?|photos?|clips?|videos?|angles?|steps?|x better)\b/gi);

  return Array.from(new Set(numbers))
    .filter((value) => value !== "2026" && value !== "2024")
    .slice(0, 8);
}

function extractToolGroups(text: string): string[][] {
  return TOOL_GROUPS.filter((group) =>
    group.some((tool) => new RegExp(`\\b${tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)),
  ).slice(0, 8);
}

function extractWorkflowSteps(sentences: string[]): string[] {
  const steps = sentences.filter((line) =>
    /^(?:step\s*\d+|start with|then\b|now\b|next\b|pro tip|open\b|upload\b|paste\b|choose\b|select\b|set\b|hit\b|export\b|add\b|drop\b|collect\b|search\b)/i.test(line) ||
    (ACTION_VERB_PATTERN.test(line) && /\b(prompt|image|video|reference|product|script|upload|generate|animate|polish|capcut|filmora|seedance|gpt|makeugc)\b/i.test(line)),
  );

  return Array.from(new Set(steps)).slice(0, 8);
}

function extractCommonMistakes(sentences: string[]): string[] {
  return sentences
    .filter((line) =>
      /\b(don't skip|never|mistake|dead giveaway|instant fake|robotic|waste|small mistakes|double-check|tweak|before you hit generate)\b/i.test(
        line,
      ),
    )
    .slice(0, 4);
}

function extractCtaResource(sentences: string[]): string | null {
  return (
    sentences.find((line) =>
      /\b(drop|comment|reply|save).{0,60}\b(guide|workflow|checklist|bible|template|prompts?|link)\b/i.test(line),
    ) ?? null
  );
}

export function extractSourceDna(post: Pick<LinkedinPost, "postText" | "sourcePlatform">): SourceDna {
  const text = post.postText;
  const sentences = sentenceCandidates(text);
  const workflowSteps = extractWorkflowSteps(sentences);
  const mustKeepToolGroups = extractToolGroups(text);
  const mustKeepNumbers = extractMustKeepNumbers(text);
  const outcomePromise = extractOutcomePromise(sentences);
  const isWorkflowLike =
    /\b(how to|workflow|step\s*\d+|copy-paste|complete guide|full guide|checklist|template|playbook|prompt stack)\b/i.test(text) ||
    workflowSteps.length >= 3 ||
    (post.sourcePlatform === "x" && mustKeepToolGroups.length >= 2);

  return {
    isWorkflowLike,
    outcomePromise,
    mustKeepNumbers,
    mustKeepToolGroups,
    workflowSteps,
    commonMistakes: extractCommonMistakes(sentences),
    ctaResource: extractCtaResource(sentences),
  };
}

export function formatSourceDnaForPrompt(dna: SourceDna): string {
  if (!dna.isWorkflowLike && !dna.outcomePromise && dna.mustKeepToolGroups.length === 0) {
    return "No high-fidelity workflow DNA detected.";
  }

  return JSON.stringify(
    {
      highFidelityWorkflow: dna.isWorkflowLike,
      outcomePromise: dna.outcomePromise,
      mustKeepNumbers: dna.mustKeepNumbers,
      mustKeepToolGroups: dna.mustKeepToolGroups,
      workflowSteps: dna.workflowSteps,
      commonMistakes: dna.commonMistakes,
      ctaResource: dna.ctaResource,
    },
    null,
    2,
  );
}

function coverageValue(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (value && typeof value === "object" && "value" in value) {
    const nested = (value as { value?: unknown }).value;
    if (typeof nested === "string" || typeof nested === "number") {
      return String(nested);
    }
  }
  return null;
}

function normalizeForCoverage(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/[$,]/g, "").replace(/\s+/g, " ");
}

function coversNumber(script: string, value: unknown): boolean {
  const normalizedValue = coverageValue(value);
  if (!normalizedValue) {
    return false;
  }
  const normalized = normalizeForCoverage(script);
  const escaped = normalizedValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(normalized);
}

function coversToolGroup(script: string, group: string[]): boolean {
  return group.some((tool) => {
    const escaped = tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(script);
  });
}

function isPrimaryWorkflowToolGroup(group: string[]): boolean {
  return group.some((tool) => /makeugc|gpt images?|gpt image|seedance|capcut|filmora/i.test(tool));
}

function requiredToolGroups(dna: SourceDna): string[][] {
  const primaryGroups = dna.mustKeepToolGroups.filter(isPrimaryWorkflowToolGroup);
  return primaryGroups.length > 0 ? primaryGroups : dna.mustKeepToolGroups.slice(0, 3);
}

export function countActionableStepSignals(script: string): number {
  const lines = script.split(/\r?\n/).map(cleanLine).filter(Boolean);
  return lines.filter((line) =>
    ACTION_VERB_PATTERN.test(line) ||
    /\b(first|second|third|step|workflow|prompt stack|reference|upload|generate|animate|polish|export)\b/i.test(line),
  ).length;
}

export function sourceDnaCoverageIssues(script: string, dna: SourceDna): string[] {
  if (!dna.isWorkflowLike) {
    return [];
  }

  const issues: string[] = [];
  const lines = script.split(/\r?\n/).map(cleanLine).filter(Boolean);
  const firstLine = lines[0] ?? "";
  const firstBody = firstLine.replace(/^Stewie:\s*/i, "");
  const coreToolGroups = requiredToolGroups(dna);
  const outcomeLike =
    /\b(stop|save|make|create|build|generate|copy|steal|use|without|under|minutes?|dollars?|workflow|playbook|checklist)\b/i.test(firstBody) ||
    dna.mustKeepNumbers.some((value) => coversNumber(firstBody, value)) ||
    coreToolGroups.some((group) => coversToolGroup(firstBody, group));
  if (!outcomeLike) {
    issues.push("workflow source must open with the source outcome promise, not a generic thesis");
  }

  const missingToolGroups = coreToolGroups.filter((group) => !coversToolGroup(script, group));
  for (const group of missingToolGroups.slice(0, 4)) {
    issues.push(`workflow source missing key tool: ${group.join(" or ")}`);
  }

  const coveredNumbers = dna.mustKeepNumbers.filter((value) => coversNumber(script, value));
  const requiredNumberCount = Math.min(3, dna.mustKeepNumbers.length);
  if (coveredNumbers.length < requiredNumberCount) {
    const missing = dna.mustKeepNumbers
      .filter((value) => !coveredNumbers.includes(value))
      .map((value) => coverageValue(value) ?? String(value))
      .slice(0, 4);
    issues.push(`workflow source drops key source numbers: ${missing.join(", ")}`);
  }

  const actionSignals = countActionableStepSignals(script);
  const requiredSteps = dna.workflowSteps.length >= 4 ? 4 : dna.workflowSteps.length >= 3 ? 3 : 0;
  if (requiredSteps > 0 && actionSignals < requiredSteps) {
    issues.push(`workflow source needs at least ${requiredSteps} actionable steps, found ${actionSignals}`);
  }

  const firstHalf = lines.slice(0, Math.ceil(lines.length / 2)).join(" ");
  if (
    actionSignals < 3 &&
    /\b(reason|why|trick|point|works|looks fake|looks real|because|the secret is)\b/i.test(firstHalf)
  ) {
    issues.push("script explains why instead of how; preserve the source workflow");
  }

  return issues;
}

export function scoreSourceFidelity(script: string, dna: SourceDna): number {
  if (!dna.isWorkflowLike) {
    return 10;
  }

  const coreToolGroups = requiredToolGroups(dna);
  const toolCoverage =
    coreToolGroups.length === 0
      ? 1
      : (coreToolGroups.length - coreToolGroups.filter((group) => !coversToolGroup(script, group)).length) /
        coreToolGroups.length;
  const numberCoverage =
    dna.mustKeepNumbers.length === 0
      ? 1
      : dna.mustKeepNumbers.filter((value) => coversNumber(script, value)).length / dna.mustKeepNumbers.length;
  const stepCoverage = Math.min(1, countActionableStepSignals(script) / Math.max(3, Math.min(5, dna.workflowSteps.length || 3)));

  return Math.max(1, Math.round((toolCoverage * 0.4 + numberCoverage * 0.25 + stepCoverage * 0.35) * 10));
}

export function scoreActionability(script: string, dna: SourceDna): number {
  const signals = countActionableStepSignals(script);
  const target = dna.isWorkflowLike ? 5 : 3;
  const resourceBonus = /\b(checklist|workflow|template|playbook|prompt stack|guide|copy|steal this|use this)\b/i.test(script)
    ? 2
    : 0;
  return Math.max(1, Math.min(10, Math.round((signals / target) * 8 + resourceBonus)));
}
