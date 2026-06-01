import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import type { CompanyConfig } from "@/config/brand";
import type { BridgePlan } from "@/lib/discovery/types";
import { claudeText } from "@/lib/_node/anthropicClient";
import { xaiText } from "@/lib/_node/xaiClient";
import { openaiText } from "@/lib/openai";
import {
  buildMinecraftParkourScriptGuidance,
  hasInventedPersonalStory,
  hasSpokenMinecraftFormatLeak,
  hasUnsupportedBareIdeaClaims,
} from "@/lib/minecraftParkourScriptGuidance";
import {
  extractSourceDna,
  scoreActionability,
  scoreSourceFidelity,
  sourceDnaCoverageIssues,
} from "@/lib/sourceDna";
import type {
  LinkedinPost,
  ScriptQualityV2Report,
  SourceQualityResult,
  ViralScriptVariant,
} from "@/lib/types";

export type ClaudeScriptExample = {
  id?: string;
  companyId?: string;
  sourceTopic?: string;
  sourcePost?: string;
  finalScript: string;
  whyItWorks?: string;
  includesBrand?: boolean;
};

export type ScriptQualityReport = {
  ok: boolean;
  score: number;
  hookScore: number;
  naturalnessScore: number;
  brandHardSellScore: number;
  sourceGroundingScore: number;
  notes: string;
  issues: string[];
  brandFit: "strong" | "soft" | "weak";
};

export type ScriptQualityV2Input = {
  post: LinkedinPost;
  company: CompanyConfig;
  variant: ViralScriptVariant;
  placementTier?: "A" | "B" | "C" | "D";
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
};

const EXAMPLES_PATH = path.join(
  process.cwd(),
  "docs",
  "references",
  "claude-script-examples.json",
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);
}

function overlapScore(left: string, right: string): number {
  const rightWords = new Set(words(right));
  return words(left).reduce((sum, token) => sum + (rightWords.has(token) ? 1 : 0), 0);
}

export async function loadClaudeScriptExamples(): Promise<ClaudeScriptExample[]> {
  try {
    const raw = await readFile(EXAMPLES_PATH, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    const examples = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { examples?: unknown }).examples)
        ? (parsed as { examples: unknown[] }).examples
        : [];
    return examples.filter((example): example is ClaudeScriptExample => {
      const item = example as Partial<ClaudeScriptExample>;
      return typeof item.finalScript === "string" && item.finalScript.trim().length > 0;
    });
  } catch {
    return [];
  }
}

export function selectClaudeStyleExamples(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  examples: ClaudeScriptExample[];
  limit?: number;
}): ClaudeScriptExample[] {
  const limit = params.limit ?? 3;
  const source = `${params.post.companyName ?? ""} ${params.post.postText}`;

  return [...params.examples]
    .map((example) => ({
      example,
      score:
        (example.companyId === params.company.id ? 4 : 0) +
        overlapScore(source, `${example.sourceTopic ?? ""} ${example.sourcePost ?? ""} ${example.finalScript}`),
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((item) => item.example);
}

export function hasHardSell(script: string, company: CompanyConfig): boolean {
  const lower = script.toLowerCase();
  const brand = company.name.toLowerCase();
  const brandMentions = lower.split(brand).length - 1;
  const discountToken = company.discountCode.toLowerCase();
  const tokenIsBrandKeyword = company.id === "luel" || discountToken === brand;
  const ctaMentions = discountToken && !tokenIsBrandKeyword ? lower.split(discountToken).length - 1 : 0;
  const firstTwoLines = script.split(/\r?\n/).slice(0, 2).join(" ").toLowerCase();
  const nonCtaLines = script.split(/\r?\n/).slice(0, -1).join(" ").toLowerCase();
  const maxBrandMentions = company.id === "luel" || company.id === "kled" ? 5 : 3;
  const spammyEarlyCta =
    company.id === "luel" || company.id === "kled"
      ? /\b(sponsored|discount|limited time|buy now|sign up now|get rich|easy money|passive income|guaranteed income)\b/.test(firstTwoLines)
      : /\b(sponsored|use code|discount|limited time|buy now|sign up now)\b/.test(firstTwoLines);

  return (
    brandMentions >= maxBrandMentions ||
    ctaMentions >= 2 ||
    firstTwoLines.includes(brand) ||
    /\b150000\b.*\b(interviewcoder|candidates|users)\b/.test(nonCtaLines) ||
    /\b(interviewcoder|interview coder)\b.{0,80}\b(guides|helps|features|users|detection|platform|tool)\b/.test(nonCtaLines) ||
    spammyEarlyCta
  );
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function countScriptWords(script: string): number {
  return script
    .split(/\r?\n/)
    .map((line) => line.replace(/^(Peter|Stewie):\s*/i, ""))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
}

function extractNumericTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\s*[KMB]\b|\b\d+(?:\.\d+)?\b/gi)) {
    const raw = match[0].replace(/,/g, "").replace(/\s+/g, "");
    const suffix = raw.match(/[KMB]$/i)?.[0].toLowerCase();
    const value = Number(raw.replace(/[KMB]$/i, ""));
    if (suffix && Number.isFinite(value)) {
      const multiplier = suffix === "k" ? 1000 : suffix === "m" ? 1_000_000 : 1_000_000_000;
      tokens.push(String(value * multiplier));
    } else {
      tokens.push(raw);
    }
  }
  return tokens;
}

function extractEntityTokens(text: string): string[] {
  const known =
    /\b(Andrew Ng|Jensen Huang|Sam Altman|Satya Nadella|Purdue|Stanford|MIT|Meta|Google|OpenAI|Anthropic|Nvidia|Microsoft|Amazon|Salesforce|Atlassian|xAI|FAANG|LinkedIn|Reddit|LeetCode|CoderPad|HackerRank|Bloomberg|Visa|Apple|Netflix|Tesla|Databricks|Stripe|Uber|Luel|Kled|PayPal|Venmo|Solana|Scale AI|Hugging Face|Getty|Shutterstock|Adobe)\b/g;
  const titleCase = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g;
  const banned = new Set([
    "a",
    "an",
    "and",
    "but",
    "can",
    "correct",
    "dude",
    "even",
    "exactly",
    "for",
    "from",
    "his",
    "in",
    "internal",
    "into",
    "like",
    "miss",
    "most",
    "many",
    "next",
    "not",
    "now",
    "only",
    "picture",
    "quite",
    "real",
    "school",
    "some",
    "sometimes",
    "still",
    "those",
    "thursday",
    "timing",
    "peter",
    "stewie",
    "interviewcoder",
    "interview coder",
    "comment",
    "the",
    "they",
    "that",
    "this",
    "there",
    "where",
    "what",
    "when",
    "why",
    "how",
    "one",
    "two",
    "three",
    "so",
    "started",
    "start",
    "it",
    "if",
    "no",
    "yes",
    "you",
    "your",
    "free download",
    "monthly pro",
    "lifetime pro",
  ]);
  const genericPhrase = /^(For Software Engineer|Peter Community College|Regular Guy State|Cheese Hut|White House|Next Still|Started Next|Most Years|Many Product|Dude Most|Picture Dude|React Yet|Opportunity Thursday|Does Recruiter|Internal You|Beyond Dude|Candidates English)$/i;
  const entities = [
    ...Array.from(text.matchAll(known)).map((match) => match[0]),
    ...Array.from(text.matchAll(titleCase)).map((match) => match[0]),
  ]
    .map((entity) => entity.trim())
    .filter((entity) => entity.length >= 3 && !genericPhrase.test(entity))
    .filter((entity) => {
      const words = entity.split(/\s+/);
      return words.every((word) => !banned.has(word.toLowerCase()));
    });

  return Array.from(new Set(entities));
}

function hookConcreteElementCount(hookLine: string): number {
  const body = hookLine
    .replace(/^Stewie:\s*/i, "")
    .replace(/\b(Peter|Stewie)\b,?/g, "");
  const hasNumber = Array.from(body.matchAll(/\b\d+(?:\.\d+)?\b/g)).some((match) => {
    const value = Number(match[0]);
    return !Number.isInteger(value) || value < 1900 || value > 2099;
  });
  const hasTimeAnchor =
    /\b(yesterday|today|this week|last week|this month|last month|this quarter|q[1-4]\s*20\d{2}|in \d+ months?)\b/i.test(body);
  const hasNamedEntity =
    /\b(Andrew Ng|Jensen|Sam Altman|Satya Nadella|Purdue|Stanford|MIT|Meta|Google|OpenAI|Anthropic|Nvidia|Microsoft|Amazon|Salesforce|Atlassian|xAI|FAANG|LinkedIn|Reddit|LeetCode|CoderPad|HackerRank|Luel|Scale AI|Hugging Face|Databricks)\b/.test(body) ||
    /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/.test(body);

  return [hasNumber, hasTimeAnchor, hasNamedEntity].filter(Boolean).length;
}

function hasViralHookConflict(hookLine: string): boolean {
  const body = hookLine
    .replace(/^Stewie:\s*/i, "")
    .replace(/\b(Peter|Stewie)\b,?/g, "");
  return /\b(nobody|no one|everyone|most people|they don't want you to know|secret|lie|scam|trap|mistake|red flag|brutal|cooked|ghosted|ghosting|rejected|ignored|deleted|punishes|punished|backfires|freezing|panic|burnout|burning out|stuck|lowball|set up to fail|gatekeeping|quiet part|the catch|doesn't add up|not normal|should be illegal|this is why|turns out|wild|insane|broken|ruined|zero warning|no warning)\b/i.test(body);
}

function hasStrongHookAnchor(hookLine: string): boolean {
  const concreteCount = hookConcreteElementCount(hookLine);
  return concreteCount >= 2 || (concreteCount >= 1 && hasViralHookConflict(hookLine));
}

function startsWithLazyTimeAnchor(hookLine: string): boolean {
  const body = hookLine.replace(/^Stewie:\s*/i, "").trim();
  return /^(today|this week|this month|in 202[0-9]|it is 202[0-9]|on [A-Z][a-z]+ \d{1,2}|picture it,?\s*202[0-9])\b/i.test(body);
}

function hookBody(hookLine: string): string {
  return hookLine.replace(/^Stewie:\s*/i, "").trim();
}

function startsWithSetupFiller(hookLine: string): boolean {
  return /^(?:Peter,\s*)?(?:picture this|picture it|imagine this|imagine|here'?s the thing|listen|okay,?\s+so)\b/i.test(
    hookBody(hookLine),
  );
}

function hookWordCount(hookLine: string): number {
  return hookBody(hookLine).split(/\s+/).filter(Boolean).length;
}

function hasNaturalInterviewCoderBridge(lines: string[]): boolean {
  const bridgeWindow = lines.slice(Math.max(0, lines.length - 5), Math.max(0, lines.length - 1)).join(" ");
  return /\b(live call|call hits|camera turns on|camera is on|coding screen|screen appears|interviewer|technical screen|technical round|coding round|questions start|asked questions|pressure|freeze|freezes|froze|blank|babble|ready|rehearsed|practice|drills?|feedback)\b/i.test(
    bridgeWindow,
  );
}

function ctaHasUsefulDeliverable(ctaLine: string): boolean {
  return /\b(checklist|breakdown|playbook|plan|guide|notes|data|report|template|resource|call|live-round|live round|coding-screen|coding screen|pressure|freeze|prep)\b/i.test(
    ctaLine,
  );
}

function ctaOnlyPromisesDiscount(ctaLine: string): boolean {
  return /\bHe'll DM you\b/i.test(ctaLine) &&
    /\b(discount|promo|coupon|interviewpeter20|cluelypeter20)\b/i.test(ctaLine) &&
    !ctaHasUsefulDeliverable(ctaLine);
}

function hasInterviewCoderPayoffBeforeCta(lines: string[]): boolean {
  const bridgeLines = lines.slice(Math.max(0, lines.length - 5), Math.max(0, lines.length - 1));
  const bridgeWindow = bridgeLines.join(" ");
  const hasPressureArrival =
    /\b(live call|call hits|camera turns on|camera is on|coding screen|screen appears|interviewer|technical screen|technical round|coding round|questions start|asked questions|pressure|freeze|freezes|froze|blank|babble)\b/i.test(
      bridgeWindow,
    );
  const hasProductAnswer = bridgeLines.some((line) =>
    /^Stewie:/i.test(line) &&
    /\b(interviewcoder|interview coder|tool|system|assistant|overlay|invisible|structure|approach|edge cases?|tradeoffs?|complexity|live support|real time|backup brain|catches?|keeps you|while you talk)\b/i.test(
      line,
    ),
  );
  return hasPressureArrival && hasProductAnswer;
}

function hasSecondLineCollision(lines: string[]): boolean {
  const secondLine = lines[1] ?? "";
  if (!/^Peter:/i.test(secondLine)) {
    return false;
  }
  return /\b(wait|what|bro|so|no way|hold on|you mean|are you telling me|i thought|that's|that is|why|how)\b/i.test(secondLine);
}

function scoreFirstThreeSeconds(params: {
  lines: string[];
  hookScore: number;
  company: CompanyConfig;
}): number {
  const firstTwoLines = params.lines.slice(0, 2).join(" ");
  if (!firstTwoLines.trim()) {
    return 0;
  }

  let score = Math.round(params.hookScore * 7);
  if (hasViralHookConflict(params.lines[0] ?? "")) score += 12;
  if (hasSecondLineCollision(params.lines)) score += 10;
  if (/\b(wait|what|bro|no way|you mean|are you telling me|that's insane|that is insane)\b/i.test(firstTwoLines)) score += 6;
  if (/\b(rejected|ghosted|freezing|panic|cooked|trap|lie|scam|mistake|broken|unfair|red flag)\b/i.test(firstTwoLines)) score += 8;
  if (startsWithLazyTimeAnchor(params.lines[0] ?? "")) score -= 12;
  if (startsWithSetupFiller(params.lines[0] ?? "")) score -= 16;
  if (hookWordCount(params.lines[0] ?? "") > 26) score -= 10;
  if (/\b(use code|discount|promo|sponsored|buy now|sign up|interviewpeter20|cluelypeter20)\b/i.test(firstTwoLines)) score -= 20;
  if (firstTwoLines.toLowerCase().includes(params.company.name.toLowerCase())) score -= 12;

  const wordCount = firstTwoLines
    .replace(/^(Peter|Stewie):/gim, "")
    .split(/\s+/)
    .filter(Boolean).length;
  if (wordCount >= 14 && wordCount <= 34) score += 6;
  if (wordCount > 44) score -= 10;

  return Math.max(0, Math.min(100, score));
}

function scoreSocialResponse(params: {
  lines: string[];
  caption?: string;
  ctaKeyword?: string;
  company: CompanyConfig;
}): number {
  const script = params.lines.join(" ");
  const firstHalf = params.lines.slice(0, Math.ceil(params.lines.length / 2)).join(" ");
  const tail = params.lines.slice(-3).join(" ");
  let score = 35;

  if (params.ctaKeyword && /^[A-Z]{3,8}$/.test(params.ctaKeyword)) score += 14;
  if (/\bHe'll DM you\b/i.test(tail)) score += 10;
  if (/\b(comment|dm|send|drop)\b/i.test(tail)) score += 4;
  if (/\b(save|bookmark|send this|share this|steal this|copy this|use this|free|repo|roadmap|template|checklist|certification|resource|playbook)\b/i.test(script)) score += 12;
  if (/\b(nobody|secret|trap|mistake|red flag|scam|lie|quiet part|doesn't add up|not normal|should be illegal|broken|unfair|ghosted|rejected|ignored|punishes|punished|backfires|cooked)\b/i.test(firstHalf)) score += 14;
  if (/\b(wait|what|no way|are you telling me|bro|hold on)\b/i.test(params.lines.slice(0, 3).join(" "))) score += 6;
  if (/\b(I|you|your|me|my)\b/i.test(script)) score += 5;
  if (params.caption && params.caption.match(/#[a-z0-9_]+/g)?.length === 10) score += 4;
  if (hasHardSell(script, params.company)) score -= 20;
  if (script.toLowerCase().split(params.company.name.toLowerCase()).length - 1 >= 3) score -= 10;
  if (/\b(use code|discount|promo|sponsored|buy now|sign up now)\b/i.test(firstHalf)) score -= 18;
  if (!params.ctaKeyword) score -= 10;

  return Math.max(0, Math.min(100, score));
}

function hasPeterAsThirdPersonHook(hookLine: string): boolean {
  const body = hookLine.replace(/^Stewie:\s*/i, "").trim();
  return /^Peter\s+(tried|went|did|got|had|was|told|said|asked|practiced|failed|froze|applied|interviewed)\b/i.test(body);
}

function topicContradictsInterviewCoder(sourceText: string): boolean {
  return /\b(authentic|authenticity|honest|honesty|be yourself|no ai|without ai|don't use ai|do not use ai)\b/i.test(sourceText);
}

function hasNegativeInterviewCoderClaim(text: string): boolean {
  const windows = Array.from(
    text.matchAll(/.{0,140}\b(?:interviewcoder|interview coder)\b.{0,140}/gi),
  ).map((match) => match[0]);
  return windows.some((window) => {
    if (/\b(caught|flagged|banned|scam|fake|unsafe|exposed|do not use|don't use|doesn't work|does not work|got people caught)\b/i.test(window)) {
      return true;
    }
    if (!/\b(detected|detectable)\b/i.test(window)) {
      return false;
    }
    return !/\b(undetectable|not detected|not detectable|never detected|never detectable|can't be detected|cannot be detected|screen-share hidden|hidden|stealth|invisible)\b/i.test(window);
  });
}

function hasShortPunchline(line: string): boolean {
  return line
    .replace(/^Stewie:\s*/i, "")
    .split(/[.!?]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .some((sentence) => {
      const words = sentence.split(/\s+/).filter(Boolean);
      if (words.length < 4 || words.length > 10) {
        return false;
      }
      if (/\b(not|never|doesn't|isn't|don't|but|because|test|game|truth|signal|structure|memory|pressure|system|script|loop|broken|joke|same|different|cheap|expensive|slow|fast|bar|filter|noise|excuse|fact|real|fake|honest|cruel|brutal|wild|gone|over|done|just|only|unemployment|freeze|rusty|fossilized|nightmare|overload|blanking)\b/i.test(sentence)) {
        return true;
      }
      if (/\b\w+\b.+\b(?:not|never|doesn't|isn't|don't)\b.+\b\w+\b\s+does\b/i.test(sentence)) {
        return true;
      }
      if (/^(?:the|this|that|no|every|all)\s+/i.test(sentence) && words.length <= 8) {
        return true;
      }
      return false;
    });
}

function hasTierCProductPreview(line: string, company: CompanyConfig): boolean {
  const body = line.replace(/^Stewie:\s*/i, "");
  if (company.id === "luel") {
    return (
      /\b(data|dataset|datasets|rights|licensed|license|curated|verified|contributors?|creators?|marketplace|procurement|scraping|copyright|training data|clean data|multimodal)\b/i.test(body) &&
      !/\b(luel|discount|data below)\b/i.test(body)
    );
  }
  if (company.id === "kled") {
    return (
      /\b(camera|photos?|videos?|files?|upload|uploads|payout|pay|paid|phone|camera roll|ai companies|training data|marketplace|paypal|venmo|bank)\b/i.test(body) &&
      !/\b(kled|discount|promo)\b/i.test(body)
    );
  }
  return (
    /\b(tool|system|structure|framework|assistant|background|recall|conversation|live|pressure|catch|catches|before they fall|handle the recall|handles the recall|while they handle)\b/i.test(body) &&
    !/\b(interviewcoder|interview coder|discount|interviewpeter20)\b/i.test(body)
  );
}

function dmPreservesCompanyPath(dmTemplate: string, company: CompanyConfig): boolean {
  const lower = dmTemplate.toLowerCase();
  if (company.id === "interviewcoder") {
    return /\b(interviewcoder|interview coder|interviewpeter20|https:\/\/interviewcoder\.co)\b/i.test(dmTemplate);
  }
  if (company.id === "luel") {
    return /\bluel\b/.test(lower) && /https:\/\/www\.luel\.ai\b/i.test(dmTemplate);
  }
  if (company.id === "kled") {
    return /\bkled\b/.test(lower) && /https:\/\/www\.kled\.ai\b/i.test(dmTemplate);
  }
  return (
    company.mentionAliases.some((alias) => lower.includes(alias.toLowerCase())) ||
    lower.includes(company.discountCode.toLowerCase()) ||
    Boolean(company.websiteUrl && lower.includes(company.websiteUrl.toLowerCase()))
  );
}

function sourceHasNumberContext(sourceText: string, value: string, contextWords: string[]): boolean {
  const normalizedValue = String(value ?? "").toLowerCase();
  const normalizeToken = (word: string) =>
    word
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, "")
      .replace(/^applications?$/, "app")
      .replace(/^apps?$/, "app");
  const normalizedSource = sourceText
    .toLowerCase()
    .replace(/\bapplications?\b/g, "app")
    .replace(/\bapps?\b/g, "app")
    .replace(/[^a-z0-9.]+/g, " ");
  const usefulContext = contextWords
    .map(normalizeToken)
    .filter((word) => word.length >= 4 && word !== normalizedValue);

  return usefulContext.length === 0 || usefulContext.some((word) => normalizedSource.includes(word));
}

function unverifiedNumberContextIssues(script: string, sourceText: string): string[] {
  const sourceNumbers = new Set(extractNumericTokens(sourceText));
  if (sourceNumbers.size === 0) {
    return [];
  }
  const allowedProductNumbers = new Set(["20", "299", "799", "150000"]);
  const tokens = script.split(/\s+/).filter(Boolean);
  const issues: string[] = [];
  tokens.forEach((token, index) => {
    const number = /\b\d+(?:\.\d+)?\b/.exec(token)?.[0];
    if (!number || !sourceNumbers.has(number) || allowedProductNumbers.has(number)) {
      return;
    }
    const context = tokens.slice(Math.max(0, index - 3), index + 4);
    if (!sourceHasNumberContext(sourceText, number, context)) {
      issues.push(`number "${number}" used in weakly verified context`);
    }
  });
  return issues;
}

function brokenCompoundWords(script: string): string[] {
  return Array.from(script.matchAll(/\b[a-zA-Z]+\.[a-zA-Z]{2,}\b/g))
    .map((match) => match[0])
    .filter((value) => !/\.(co|com|io|ai|net|org|gov|edu|js|ts|tsx|jsx|json|css|html|py)$/i.test(value));
}

function unexplainedJargonIssues(script: string): string[] {
  const jargonPattern = /\b(L[3-8]|IC[3-8]|PIP|URA|OE|HC|TC|SWE|DSA)\b/g;
  const matches = Array.from(new Set(Array.from(script.matchAll(jargonPattern)).map((match) => match[0])));
  if (matches.length === 0) {
    return [];
  }
  const lower = script.toLowerCase();
  return matches
    .filter((term) => {
      const termLower = term.toLowerCase();
      return !new RegExp(`\\b${termLower}\\b.{0,80}\\b(level|track|role|band|compensation|pay|senior|code|algorithm|headcount|performance|plan|total compensation)\\b`, "i").test(lower);
    })
    .map((term) => `industry jargon "${term}" needs a plain-language explanation before it is used heavily`);
}

function scriptPacingIssues(lines: string[], company: CompanyConfig): string[] {
  const issues: string[] = [];
  const peterLines = lines.filter((line) => /^Peter:/i.test(line));
  const stewieLines = lines.filter((line) => /^Stewie:/i.test(line));
  const peterRatio = lines.length > 0 ? peterLines.length / lines.length : 0;

  if (company.id === "luel" || company.id === "kled") {
    if (lines.length !== 7) {
      issues.push(`${company.name} script must use exactly 7 dialogue lines, found ${lines.length}`);
    }
    if (peterLines.length !== 3 || stewieLines.length !== 4) {
      issues.push(`${company.name} 7-slot script should have 4 Stewie lines and 3 Peter lines`);
    }
    if (stewieLines.some((line) => countWords(line.replace(/^Stewie:\s*/i, "")) > 60)) {
      issues.push(`a ${company.name} Stewie line is over 60 words; tighten it`);
    }
    return issues;
  }

  if (lines.length < 9 || lines.length > 12) {
    issues.push(`script should use 9-12 dialogue lines for the compact debate ladder, found ${lines.length}`);
  }
  if (peterRatio < 0.38) {
    issues.push("Peter interruption ratio is too low; the script feels like a Stewie lecture");
  }
  if (stewieLines.some((line) => countWords(line.replace(/^Stewie:\s*/i, "")) > 45)) {
    issues.push("a Stewie line is over 45 words; split it or cut setup");
  }
  if (stewieLines.some((line) => countWords(line.replace(/^Stewie:\s*/i, "")) > 38)) {
    issues.push("a Stewie line is too dense for viral pacing; keep one proof or mechanism beat per line");
  }
  if (peterLines.some((line) => countWords(line.replace(/^Peter:\s*/i, "")) > 24)) {
    issues.push("a Peter line is too long; Peter should be a quick audience interruption");
  }
  const overloadedLines = lines.filter((line) => {
    const body = line.replace(/^(Peter|Stewie):\s*/i, "");
    const clauseCount = (body.match(/[,;:]/g)?.length ?? 0) + (body.match(/\b(and|but|because|so then|then)\b/gi)?.length ?? 0);
    return countWords(body) > 28 && clauseCount >= 3;
  });
  if (overloadedLines.length > 0) {
    issues.push("one or more lines carry multiple beats; split into proof, reaction, mechanism, or consequence");
  }
  const hasPeterReframe = peterLines.some((line) =>
    /\b(wait,?\s+so|so basically|so the|so it's|so it is|so this|so you|so i|so they|so my|so if|you mean|are you telling me|that's not|that is not|that's just|that is just|same|different|soft layoff|the catch|doesn't add up|both at the same time)\b/i.test(
      line,
    ),
  );
  if (!hasPeterReframe) {
    issues.push("script needs a Peter reframing line that compresses the thesis in plain language");
  }

  return issues;
}

function deterministicIssues(
  variant: ViralScriptVariant,
  company: CompanyConfig,
  sourceText = "",
  placementTier?: "A" | "B" | "C" | "D",
  sourceQuality?: SourceQualityResult,
  usedKeywords: string[] = [],
): string[] {
  const issues: string[] = [];
  const script = variant.script;
  const lines = script.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const peterLines = lines.filter((line) => /^Peter:/i.test(line));
  const stewieLines = lines.filter((line) => /^Stewie:/i.test(line));
  const sourceNumbers = new Set(sourceText ? extractNumericTokens(sourceText) : []);
  const verifiedNumbers = new Set(sourceQuality?.hardFacts.numbers ?? []);
  const sourceEntities = new Set(extractEntityTokens(sourceText).map((entity) => entity.toLowerCase()));
  const verifiedEntities = new Set(
    (sourceQuality?.hardFacts.namedEntities ?? []).map((entity) => entity.toLowerCase()),
  );
  const officialProductNumbers = extractNumericTokens(
    [company.productDescription, ...(company.officialFacts ?? []), ...(company.clientAuthorizedClaims ?? [])].join(" "),
  );
  const officialProductEntities = extractEntityTokens(
    [company.productDescription, ...(company.officialFacts ?? []), ...(company.clientAuthorizedClaims ?? [])].join(" "),
  ).map((entity) => entity.toLowerCase());

  issues.push(...scriptPacingIssues(lines, company));
  if (lines[0] && !/^Stewie:/i.test(lines[0])) {
    issues.push("opening hook must be a Stewie line");
  }
  if (lines[1] && !/^Peter:/i.test(lines[1])) {
    issues.push("second line must be a Peter interruption");
  }
  if (lines.length > 1 && !/^Peter:/i.test(lines[lines.length - 2])) {
    issues.push("penultimate line should be Peter asking where to see it or what to do");
  }
  if (lines.length > 0 && !/^Stewie:/i.test(lines[lines.length - 1])) {
    issues.push("final CTA must be a Stewie line");
  }

  for (const line of peterLines) {
    const body = line.replace(/^Peter:\s*/i, "");
    if (countWords(body) < 5) {
      issues.push("every Peter reaction must be at least 5 words");
      break;
    }
    if (/\b(how quaint|indeed|precisely|pay attention|try not to embarrass yourself|spare me|riveting|fascinating, truly)\b/i.test(body)) {
      issues.push("Peter used Stewie-only language");
      break;
    }
    if (/\bbro\b/i.test(body) && /\bfreakin'?|dude\b/i.test(body)) {
      issues.push("Peter should not stack Bro with Dude or Freakin in the same line");
      break;
    }
    if (/\b(hopeless|depressing|pointless|futile|meaningful|meritocracy|systemic|structural|incentive|psychological|paradox|contradiction)\b/i.test(body)) {
      issues.push("Peter sounds too analytical or abstract");
      break;
    }
    if (/\bso\b.{0,80}\b(because|means|actually liked|proves|explains|the point is)\b/i.test(body)) {
      issues.push("Peter should not analyze cause and effect");
      break;
    }
    if (/\bsee right through me|like they know my soul|that says something about society\b/i.test(body)) {
      issues.push("Peter sounds too poetic");
      break;
    }
  }

  for (const line of stewieLines) {
    const body = line.replace(/^Stewie:\s*/i, "");
    if (/\bbro\b|\bdude\b|\bfreakin'?/i.test(body)) {
      issues.push("Stewie used Peter-only language");
      break;
    }
    if (/\b(this is not unique|don't worry|do not worry|many people feel this way|you are not alone|lots of people|everyone struggles|it happens to everyone)\b/i.test(body)) {
      issues.push("Stewie sounds reassuring instead of condescending");
      break;
    }
  }

  if (/https?:\/\/|\[[^\]]+\]\([^)]+\)|\[[^\]]+\]/i.test(script)) {
    issues.push("script must not contain URLs or markdown links");
  }
  if (/\bInterview\s+Coder\b|interviewcoder\.(it|com|ai|io|net)\b/i.test(script)) {
    issues.push("brand name or domain was corrupted");
  }
  if (/\bluel\.(it|com|co|io|net|org)\b/i.test(script)) {
    issues.push("Luel domain was corrupted");
  }
  if (/\b[a-z0-9-]+\.(com|ai|co|io|net|org)\b/i.test(script)) {
    issues.push("script must not contain raw domains");
  }
  if (/[—/@#$%&*]/.test(script)) {
    issues.push("script contains banned TTS symbols");
  }
  if (/\b\d{1,3},\d{3}\b/.test(script)) {
    issues.push("numbers must not contain commas");
  }
  if (/\$\d|\d+%/.test(script)) {
    issues.push("money and percentages must be spelled out");
  }
  if (/\b(screenshottable|punchline|slot\s*[1-7]|cta|tts|hook direction|brand fit|placement tier|source material standards)\b/i.test(script)) {
    issues.push("script leaked prompt/meta instructions into spoken dialogue");
  }
  const compounds = brokenCompoundWords(script);
  if (compounds.length > 0) {
    issues.push(`line contains broken compound word or missing space after period: ${compounds.join(", ")}`);
  }
  if (/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[-\s]+(?:one|two|three|four|five|six|seven|eight|nine))?\s+(?:hundred|thousand|million|billion|percent|hours|companies|applicants|candidates|jobs|interviews)\b/i.test(script)) {
    issues.push("use Arabic numerals for data, not fully spelled-out number phrases");
  }
  if (sourceText) {
    const allowedProductNumbers = new Set([
      "1",
      "2",
      "3",
      "4",
      "5",
      "2026",
      ...officialProductNumbers,
      ...(company.id === "interviewcoder" ? ["20", "299", "799", "150000"] : []),
    ]);
    const allowedSourceNumbers = new Set([...sourceNumbers, ...verifiedNumbers]);
    const inventedNumbers = extractNumericTokens(script).filter(
      (value) => !allowedSourceNumbers.has(value) && !allowedProductNumbers.has(value),
    );
    if (inventedNumbers.length > 0) {
      issues.push(
        `script introduces numbers not present in source material: ${Array.from(new Set(inventedNumbers)).join(", ")}`,
      );
    }
    issues.push(...unverifiedNumberContextIssues(script, sourceText));
    if (sourceQuality) {
      const allowedEntities = new Set([
        ...Array.from(sourceEntities),
        ...Array.from(verifiedEntities),
        ...officialProductEntities,
        company.name.toLowerCase(),
        ...company.mentionAliases.map((alias) => alias.toLowerCase()),
        "interviewcoder",
        "interview coder",
        "peter",
        "stewie",
      ]);
      const inventedEntities = extractEntityTokens(script).filter((entity) => {
        const lower = entity.toLowerCase();
        if (allowedEntities.has(lower)) return false;
        if (/^(Comment|Hey|Data|Action|Tool|Follow|Bro|Wait|Hold|Indeed|Precisely|Pay|Try|Use|Stop|Start)$/i.test(entity)) return false;
        return true;
      });
      if (inventedEntities.length > 0) {
        issues.push(
          `script introduces named entities not present in verified source facts: ${Array.from(new Set(inventedEntities)).join(", ")}`,
        );
      }
      if (
        sourceQuality.verificationLevel === "weakVerified" &&
        /\b(reports show|studies show|data shows|the average|most candidates|every candidate|quietly|secretly)\b/i.test(script)
      ) {
        issues.push("weak-verified sources may only use snippet facts, not expanded statistical claims");
      }
    }
  }
  if (
    sourceNumbers.size === 0 &&
    /\b(most candidates|average candidate|average software engineer|hundreds?|a hundred|thousands?|percent|rate|studies show|reports show|data shows)\b/i.test(script)
  ) {
    issues.push("source has no verified numbers, but script uses vague or pseudo-statistical claims");
  }
  if (hasHardSell(script, company)) {
    issues.push("product mention feels like a hard sell");
  }
  if (
    company.id === "interviewcoder" &&
    hasNegativeInterviewCoderClaim(`${script}\n${variant.caption ?? ""}\n${variant.dmTemplate ?? ""}`)
  ) {
    issues.push("InterviewCoder script must not repeat negative claims that InterviewCoder is detected, caught, unsafe, fake, or a scam");
  }
  if (
    company.id === "luel" &&
    /\b(guaranteed payout|guaranteed income|get rich|easy money|passive income|no work|secret cash|instant cash|scrape private data|bypass copyright)\b/i.test(script)
  ) {
    issues.push("Luel client script sounds spammy or legally unsafe");
  }
  if (
    company.id === "kled" &&
    /\b(guaranteed payout|guaranteed income|get rich|get rich quick|easy money|passive income|no work|secret cash|instant cash|adult photos|onlyfans|nsfw|stolen data|scrape private data|private data bypass)\b/i.test(script)
  ) {
    issues.push("Kled client script sounds spammy, adult-coded, or legally unsafe");
  }
  if (
    company.id !== "kled" &&
    /\b(300\s+dollars\s+in\s+2\s+minutes|1000\s+dollars\s+from\s+normal\s+camera-roll\s+photos|1000\s+dollars\s+from\s+normal\s+camera roll\s+photos)\b/i.test(script)
  ) {
    issues.push("Kled client-authorized payout claims cannot be used for other companies");
  }
  issues.push(...unexplainedJargonIssues(script));
  if (/\b(as brutal as your eating habits|eating habits|chicken fight|giant chicken|family guy)\b/i.test(script)) {
    issues.push("forced Family Guy garnish feels unnatural");
  }
  if (hasSpokenMinecraftFormatLeak(script, sourceText)) {
    issues.push("Minecraft parkour is the background, not the spoken topic; remove format-meta dialogue unless the source is actually about Minecraft");
  }
  if (hasInventedPersonalStory(script, sourceText)) {
    issues.push("short ideas must not become invented first-person storytime; use an InterviewPeter-style public episode angle instead");
  }
  if (hasUnsupportedBareIdeaClaims(script, sourceText)) {
    issues.push("short ideas must not become fake sourced news; keep unsupported claims generic and scenario-based");
  }

  const wordCount = countScriptWords(script);
  if (company.id === "luel" || company.id === "kled") {
    if (wordCount < 160) {
      issues.push(`${company.name} script too short (${wordCount} words). Expand source proof or product explanation.`);
    }
    if (wordCount > 250) {
      issues.push(`${company.name} script too long (${wordCount} words). Trim filler and keep one clear angle.`);
    }
  } else {
    if (wordCount < 115) {
      issues.push(
        `script too short (${wordCount} words). Add one concrete source beat or sharper product bridge.`,
      );
    }
    if (wordCount > 220) {
      issues.push(
        `script too long (${wordCount} words). Trim to the 45-65 second target by cutting filler, repeated evidence, or extra setup.`,
      );
    }
  }

  if (lines[0] && !hasStrongHookAnchor(lines[0])) {
    issues.push("hook must contain either two concrete elements or one concrete element plus a clear controversy/pain signal");
  }
  if (lines[0] && startsWithSetupFiller(lines[0])) {
    issues.push("opening hook starts with setup filler; start with the conflict itself");
  }
  if (lines[0] && hookWordCount(lines[0]) > 26) {
    issues.push("opening line is too long for the first 3 seconds; move details to line 3");
  }
  if (lines[0] && hasPeterAsThirdPersonHook(lines[0])) {
    issues.push("hook uses Peter as a third-person source example");
  }

  const middleStewieLines = lines
    .slice(3, Math.max(4, lines.length - 2))
    .filter((line) => /^Stewie:/i.test(line));
  const truthLine = middleStewieLines.join(" ").replace(/^Stewie:\s*/i, "");
  if (
    truthLine &&
    !/\b(not .+ test|pressure test|live pressure|panic treadmill|actual signal|cruelest|game now|entire game|truth|joke|trap|tax|lottery|filter|gate|gatekeeping|lowball|burnout|burning out|set up|nobody wins|system|bottleneck|playbook|signal|modern|unemployment|freeze|ghosted|bombs?|panic|screen-share|interviewer stares|crumbling|blanking|rusty|fossilized|nightmare|overload)\b/i.test(truthLine)
  ) {
    issues.push("middle third needs a memorable truth reveal or punchline");
  }
  if (!middleStewieLines.some((line) => hasShortPunchline(line))) {
    issues.push("middle third needs at least one short provocative punchline of 4-10 words");
  }
  if (company.id === "luel") {
    const slotFive = lines[4] ?? "";
    if (!/^Stewie:/i.test(slotFive) || !/\bluel\b/i.test(slotFive)) {
      issues.push("Luel Slot 5 must be a Stewie line that names Luel");
    }
    if (!/\b(marketplace|training data|video|audio|voice|image|contributors?|pay|paid|rights-cleared|licensed)\b/i.test(slotFive)) {
      issues.push("Luel Slot 5 must explain the data marketplace in concrete terms");
    }
  } else if (company.id === "kled") {
    const slotFive = lines[4] ?? "";
    if (!/^Stewie:/i.test(slotFive) || !/\bkled\b/i.test(slotFive)) {
      issues.push("Kled Slot 5 must be a Stewie line that names Kled");
    }
    if (!/\b(camera|photos?|videos?|files?|upload|payout|pay|paid|phone|camera roll|ai companies|training data|marketplace)\b/i.test(slotFive)) {
      issues.push("Kled Slot 5 must explain camera-roll uploads or paid AI training data in concrete terms");
    }
  } else if (placementTier === "C" && !middleStewieLines.some((line) => hasTierCProductPreview(line, company))) {
    issues.push("Tier C middle third must conceptually preview the product without naming it");
  }

  const ctaLine = lines[lines.length - 1] ?? "";
  const ctaKeyword = ctaLine.match(/\bComment\s+([A-Z0-9]+)\s+below\b/)?.[1];
  if (ctaLine && !ctaKeyword) {
    issues.push("CTA must use Comment KEYWORD below with a short all-caps keyword");
  }
  if (ctaKeyword && !/^[A-Z]{3,8}$/.test(ctaKeyword)) {
    issues.push("CTA keyword must be one easy-to-comment word, 3-8 letters, all caps");
  }
  if (ctaKeyword && usedKeywords.map((keyword) => keyword.toUpperCase()).includes(ctaKeyword)) {
    issues.push(`CTA keyword "${ctaKeyword}" has already been used in the series`);
  }
  if (ctaLine && !/\bHe'll DM you\b/.test(ctaLine)) {
    issues.push('CTA must use "He\'ll DM you"');
  }
  if (company.id === "interviewcoder" && ctaOnlyPromisesDiscount(ctaLine)) {
    issues.push("CTA cannot only promise the discount; pair it with a useful checklist, breakdown, or playbook");
  }
  if (company.id === "interviewcoder" && placementTier === "A" && /\b(interviewcoder|interview coder|discount)\b/i.test(ctaLine)) {
    issues.push("Tier A CTA must not mention InterviewCoder or discount in the video");
  }
  if (
    company.id === "interviewcoder" &&
    placementTier === "A" &&
    /\b(interviewcoder|interview coder|interviewpeter20|discount)\b/i.test(`${script}\n${variant.caption ?? ""}`)
  ) {
    issues.push("Tier A script and caption must not mention InterviewCoder or discount");
  }
  if (company.id === "interviewcoder" && placementTier === "B" && /\b(interviewcoder|interview coder)\b/i.test(ctaLine)) {
    issues.push("Tier B CTA may pair a useful resource with the discount but must not name InterviewCoder in the video");
  }
  if (
    company.id === "interviewcoder" &&
    placementTier !== "A" &&
    /\b(discount|interviewcoder|interview coder|interviewpeter20)\b/i.test(ctaLine) &&
    (!hasNaturalInterviewCoderBridge(lines) || !hasInterviewCoderPayoffBeforeCta(lines))
  ) {
    issues.push("product bridge feels abrupt; add a product-answer beat before the CTA, not just a bare discount");
  }
  if (company.id === "interviewcoder" && topicContradictsInterviewCoder(sourceText) && /\b(interviewcoder|interview coder|discount|interviewpeter20)\b/i.test(ctaLine)) {
    issues.push("topic conflicts with InterviewCoder value prop, so video CTA must stay pure knowledge");
  }
  if (company.id === "luel" && /\b(discount|promo|percent off|limited time|get rich|easy money|passive income)\b/i.test(ctaLine)) {
    issues.push("Luel CTA sounds promotional or spammy");
  }
  if (company.id === "kled" && /\b(discount|promo|percent off|limited time|get rich|get rich quick|easy money|passive income|guaranteed|adult|onlyfans|nsfw)\b/i.test(ctaLine)) {
    issues.push("Kled CTA sounds promotional, spammy, or adult-coded");
  }

  if (variant.caption) {
    const caption = variant.caption.trim();
    if (/[A-Z]{3,}/.test(caption.replace(/#[A-Za-z0-9_]+/g, ""))) {
      issues.push("caption must be lowercase except hashtags");
    }
    const hashtagCount = caption.match(/#[a-z0-9_]+/g)?.length ?? 0;
    if (hashtagCount !== 10) {
      issues.push("caption must include exactly 10 hashtags");
    }
    if (ctaKeyword && new RegExp(`\\b${ctaKeyword}\\b`, "i").test(caption)) {
      issues.push("caption must not include the CTA keyword");
    }
  } else {
    issues.push("variant must include a caption");
  }

  if (variant.dmTemplate) {
    const dmLines = variant.dmTemplate.split(/\r?\n/).filter((line) => line.trim()).length;
    if (dmLines > 15) {
      issues.push("DM template must stay around 15 lines max");
    }
    if (/interviewcoder\.(it|com|ai|io|net)\b|Interview\s+Coder\b/i.test(variant.dmTemplate)) {
      issues.push("DM template contains corrupted InterviewCoder brand or domain");
    }
    if (company.id === "interviewcoder" && /\b(9|12|15)\s*(dollars|per month|\/month|month)\b|\$(9|12|15)\b/i.test(variant.dmTemplate)) {
      issues.push("DM template contains fake InterviewCoder pricing");
    }
    if (
      company.id === "luel" &&
      /\b(guaranteed payout|guaranteed income|get rich|easy money|passive income|no work|secret cash|instant cash|scrape private data|bypass copyright|discount|promo|percent off)\b/i.test(
        variant.dmTemplate,
      )
    ) {
      issues.push("Luel DM template sounds spammy or legally unsafe");
    }
    if (
      company.id === "kled" &&
      /\b(guaranteed payout|guaranteed income|get rich|get rich quick|easy money|passive income|no work|secret cash|instant cash|adult photos|onlyfans|nsfw|stolen data|scrape private data|private data bypass|discount|promo|percent off)\b/i.test(
        variant.dmTemplate,
      )
    ) {
      issues.push("Kled DM template sounds spammy, adult-coded, or legally unsafe");
    }
    if (!dmPreservesCompanyPath(variant.dmTemplate, company)) {
      issues.push(`DM template must preserve the ${company.name} conversion path`);
    }
  } else {
    issues.push("variant must include a DM template");
  }

  issues.push(...sourceDnaCoverageIssues(script, extractSourceDna({ postText: sourceText, sourcePlatform: undefined })));

  return Array.from(new Set(issues));
}

function scoreCategory(issues: string[], patterns: RegExp[], perfect = 10): number {
  const hits = issues.filter((issue) => patterns.some((pattern) => pattern.test(issue))).length;
  return Math.max(1, perfect - hits * 3);
}

function scoreWordCount(script: string, company: CompanyConfig): number {
  const count = countScriptWords(script);
  if (company.id === "luel" || company.id === "kled") {
    if (count >= 180 && count <= 230) return 10;
    if (count >= 160 && count <= 250) return 8;
    if (count >= 140 && count < 160) return 5;
    return 3;
  }
  if (count >= 125 && count <= 185) return 10;
  if (count >= 115 && count <= 220) return 8;
  if ((count >= 105 && count < 115) || (count > 220 && count <= 240)) return 6;
  return 3;
}

function scorePacing(issues: string[]): number {
  return scoreCategory(issues, [/dialogue lines|interruption ratio|Stewie line|Peter reframing|lecture/i]);
}

function hardBlockingIssues(issues: string[]): string[] {
  return issues.filter((issue) =>
    /meta instructions|Minecraft parkour is the background|short ideas must not become|brand name or domain was corrupted|banned TTS symbols|numbers must not contain commas|money and percentages must be spelled out|introduces numbers not present|fake InterviewCoder pricing|corrupted InterviewCoder|negative claims that InterviewCoder|Tier A .*must not mention InterviewCoder|CTA keyword .*already been used|must use Comment KEYWORD|variant must include|caption must include exactly 10|source has no verified numbers, but script uses vague|weak-verified sources may only use snippet facts|workflow source|source workflow|missing key tool|drops key source numbers|actionable steps|explains why instead of how|Luel client script sounds spammy|Luel DM template sounds spammy|Luel CTA sounds promotional|Luel script must use exactly|Luel 7-slot|Luel script too|Luel Slot 5/i.test(issue),
  );
}

export function buildScriptQualityV2Report(input: ScriptQualityV2Input): ScriptQualityV2Report {
  const sourceDna = extractSourceDna(input.post);
  const issues = deterministicIssues(
    input.variant,
    input.company,
    input.post.postText,
    input.placementTier,
    input.sourceQuality,
    input.usedKeywords ?? [],
  );
  const lines = input.variant.script.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const ctaKeyword = lines[lines.length - 1]?.match(/\bComment\s+([A-Z0-9]+)\s+below\b/)?.[1] ?? input.variant.keyword;
  const concreteHookCount = lines[0] ? hookConcreteElementCount(lines[0]) : 0;
  const viralHookBonus = lines[0] && hasViralHookConflict(lines[0]) ? 2 : 0;
  const storySource =
    input.sourceQuality?.sourceType === "personal_story" ||
    input.sourceQuality?.sourceType === "evergreen_advice";
  const hookScore = lines[0]
    ? Math.min(10, concreteHookCount * (storySource ? 3 : 4) + viralHookBonus + (storySource ? 6 : 2))
    : 1;
  const firstThreeSecondsScore = scoreFirstThreeSeconds({
    lines,
    hookScore,
    company: input.company,
  });
  const socialResponseScore = scoreSocialResponse({
    lines,
    caption: input.variant.caption,
    ctaKeyword,
    company: input.company,
  });
  const sourceGroundingScore = scoreCategory(issues, [
    /numbers? not present|named entities not present|pseudo-statistical|weak-verified|invent/i,
  ]);
  const sourceFidelityScore = scoreSourceFidelity(input.variant.script, sourceDna);
  const actionabilityScore = scoreActionability(input.variant.script, sourceDna);
  const voiceScore = scoreCategory(issues, [
    /Peter|Stewie|reassuring|analytical|poetic|Family Guy|language/i,
  ]);
  const punchlineScore = scoreCategory(issues, [/middle third|punchline|truth reveal|Tier C middle/i]);
  const tierFitScore = scoreCategory(issues, [/Tier [ABC]|topic conflicts|hard sell|product mention/i]);
  const captionScore = scoreCategory(issues, [/caption/i]);
  const dmScore = scoreCategory(issues, [/DM template/i]);
  const keywordScore = ctaKeyword && /^[A-Z]{3,8}$/.test(ctaKeyword) && !issues.some((issue) => /keyword/i.test(issue)) ? 10 : 3;
  const wordScore = scoreWordCount(input.variant.script, input.company);
  const pacingScore = scorePacing(issues);
  const blockers = hardBlockingIssues(issues);
  const viralPotentialScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        hookScore * 1.5 +
          firstThreeSecondsScore * 0.18 +
          socialResponseScore * 0.16 +
          sourceGroundingScore * 1.35 +
          sourceFidelityScore * 1.4 +
          actionabilityScore * 1.2 +
          voiceScore +
          punchlineScore * 1.4 +
          pacingScore * 1.6 +
          wordScore * 0.9 +
          tierFitScore * 0.7,
      ),
    ),
  );
  const score = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        hookScore * 1.2 +
          firstThreeSecondsScore * 0.12 +
          socialResponseScore * 0.1 +
          sourceGroundingScore * 1.5 +
          sourceFidelityScore * 1.2 +
          actionabilityScore +
          voiceScore +
          punchlineScore * 1.2 +
          pacingScore +
          tierFitScore +
          captionScore * 0.7 +
          dmScore * 0.7 +
          keywordScore +
          wordScore * 0.7,
      ),
    ),
  );
  const readyToRender =
    blockers.length === 0 &&
    wordScore >= 3 &&
    keywordScore >= 10 &&
    captionScore >= 4 &&
    dmScore >= 4;

  return {
    ok: blockers.length === 0,
    score,
    readyToRender,
    hookScore,
    sourceGroundingScore,
    sourceFidelityScore,
    actionabilityScore,
    voiceScore,
    punchlineScore,
    tierFitScore,
    captionScore,
    dmScore,
    keywordScore,
    pacingScore,
    firstThreeSecondsScore,
    socialResponseScore,
    viralPotentialScore,
    viralCandidate: readyToRender && viralPotentialScore >= 68 && firstThreeSecondsScore >= 65 && socialResponseScore >= 55 && issues.length <= 7,
    issues,
    notes: readyToRender
      ? (issues.length > 0
          ? `Script can render with soft warnings: ${issues.slice(0, 3).join("; ")}.`
          : "Script passes deterministic ready-to-render checks.")
      : `Script needs repair before rendering: ${(blockers.length > 0 ? blockers : issues).slice(0, 3).join("; ") || "score below threshold"}.`,
  };
}

async function scriptQualityText(params: {
  prompt: string;
  system: string;
  maxTokens: number;
  temperature: number;
}): Promise<string> {
  if (process.env.OPENAI_API_KEY) {
    try {
      return await openaiText({
        prompt: params.prompt,
        system: params.system,
        maxOutputTokens: params.maxTokens,
        temperature: params.temperature,
      });
    } catch (error) {
      if (!process.env.ANTHROPIC_API_KEY && !process.env.XAI_API_KEY) {
        throw error;
      }
      console.warn(
        "[scriptQuality] OpenAI judge failed; falling back:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return claudeText(params);
  }
  if (process.env.XAI_API_KEY) {
    return xaiText(params);
  }

  return openaiText({
    prompt: params.prompt,
    system: params.system,
    maxOutputTokens: params.maxTokens,
    temperature: params.temperature,
  });
}

function heuristicReport(
  variant: ViralScriptVariant,
  company: CompanyConfig,
  sourceText: string,
  placementTier?: "A" | "B" | "C" | "D",
): ScriptQualityReport {
  const firstTwoLines = variant.script.split(/\r?\n/).slice(0, 2).join(" ");
  const hookSignals = /(wait|nobody|insane|crazy|wild|stop|bro|turns out|you are telling me|no way|what if|mistake|lie|free|secret)/i;
  const hookScore = hookSignals.test(firstTwoLines) ? 8 : 5;
  const hardSell = hasHardSell(variant.script, company);
  const hardIssues = deterministicIssues(variant, company, sourceText, placementTier);
  const brandHardSellScore = hardSell ? 7 : 2;
  const sourceGroundingScore = Math.min(10, 4 + overlapScore(sourceText, variant.script));
  const brandFit = hardSell ? "weak" : variant.script.toLowerCase().includes(company.name.toLowerCase()) ? "soft" : "weak";
  const score = Math.max(1, Math.round((hookScore + sourceGroundingScore + (10 - brandHardSellScore)) / 3) - hardIssues.length);
  const issues = [
    hookScore < 7 ? "opening hook is not sharp enough" : "",
    hardSell ? "brand mention feels too much like an ad" : "",
    sourceGroundingScore < 6 ? "script is not grounded enough in the source" : "",
    ...hardIssues,
  ].filter(Boolean);

  return {
    ok: score >= 7 && !hardSell && hardIssues.length === 0,
    score,
    hookScore,
    naturalnessScore: hardSell ? 4 : 8,
    brandHardSellScore,
    sourceGroundingScore,
    notes: "Heuristic fallback quality report.",
    issues,
    brandFit,
  };
}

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

function shouldUseModelQualityJudge(): boolean {
  if (process.env.ANTHROPIC_API_KEY) {
    return true;
  }
  if (process.env.XAI_API_KEY) {
    return /^(1|true|yes)$/i.test(process.env.XAI_SCRIPT_QUALITY_JUDGE ?? "");
  }
  return Boolean(process.env.OPENAI_API_KEY);
}

export async function evaluateScriptQuality(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  bridgePlan?: BridgePlan;
  variant: ViralScriptVariant;
  placementTier?: "A" | "B" | "C" | "D";
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
}): Promise<ScriptQualityReport> {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.XAI_API_KEY && !process.env.OPENAI_API_KEY) {
    return heuristicReport(params.variant, params.company, params.post.postText, params.placementTier);
  }
  if (!shouldUseModelQualityJudge()) {
    return heuristicReport(params.variant, params.company, params.post.postText, params.placementTier);
  }

  const prompt = [
    "Judge this short-form video script like a ruthless TikTok/Reels creative director.",
    buildMinecraftParkourScriptGuidance({
      companyName: params.company.name,
      sourceText: params.post.postText,
    }),
    "Return only JSON with this exact shape:",
    '{"ok": boolean, "score": number, "hookScore": number, "naturalnessScore": number, "brandHardSellScore": number, "sourceGroundingScore": number, "notes": string, "issues": string[], "brandFit": "strong" | "soft" | "weak"}',
    "Scoring rules:",
    "- score, hookScore, naturalnessScore, sourceGroundingScore: 1-10, higher is better.",
    "- brandHardSellScore: 1-10, higher means it feels more like an ad.",
    "- ok should be true only when score >= 8, hookScore >= 8, naturalnessScore >= 7, sourceGroundingScore >= 7, and brandHardSellScore <= 4.",
    "- It is acceptable for brandFit to be weak if the script itself is strong and the product bridge would feel forced.",
    "- Fail any script that leaks prompt/instruction words into dialogue, such as screenshottable, CTA, slot, hook direction, placement tier, or source material standards.",
    "- Fail any script that invents statistics, counts, percentages, timelines, or company claims not present in the source post or official product facts.",
    "- Fail scripts that invent a first-person story from a short idea. Bare ideas should become InterviewPeter-style public episode angles, not fake personal confessions.",
    "- Fail scripts that turn a bare idea into fake sourced news about major companies, AI surveillance, exact platform behavior, or hidden policies.",
    "- Data must stay as Arabic numerals in the script: 145 hours, 62 companies, 9 months. Do not spell them out as words.",
    "- Fail Peter lines that sound smart, analytical, poetic, or abstract. Peter may repeat a number, self-reference, or ask a naive question.",
    "- Fail forced Family Guy jokes. Default to no garnish unless it lands naturally.",
    "- Fail hooks without either two concrete elements, or one concrete element plus a clear controversy/pain signal. Do not require time anchors when the conflict itself is stronger.",
    "- For viral X/tutorial/workflow sources, fail scripts that summarize why something works without teaching how to do it.",
    "- For workflow sources, the script should preserve the source's named tools, key numbers, and step order. A bland thesis is not enough.",
    params.company.scriptGuardrails?.length
      ? `Client-specific guardrails for ${params.company.name}: ${params.company.scriptGuardrails.join(" ")}`
      : "",
    params.company.officialFacts?.length
      ? `Official ${params.company.name} facts: ${params.company.officialFacts.join(" ")}`
      : "",
    params.usedKeywords?.length ? `Used CTA keywords that cannot be reused: ${params.usedKeywords.join(", ")}` : "",
    params.sourceQuality
      ? `Verified hard facts only: ${JSON.stringify(params.sourceQuality.hardFacts, null, 2)}`
      : "",
    params.sourceQuality?.verificationLevel === "weakVerified"
      ? "This source is weakVerified. The script may only use facts visible in the source snippet/hard facts."
      : "",
    `Source DNA: ${JSON.stringify(extractSourceDna(params.post), null, 2)}`,
    params.placementTier ? `Placement tier to enforce: ${params.placementTier}` : "",
    `Company: ${params.company.name}`,
    `Product: ${params.company.productDescription}`,
    params.bridgePlan ? `Approved bridge plan: ${JSON.stringify(params.bridgePlan, null, 2)}` : "",
    "Source post:",
    params.post.postText,
    "Script:",
    params.variant.script,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const text = await scriptQualityText({
      prompt,
      system: "You are a strict short-form creative quality judge. You only return valid JSON.",
      maxTokens: 1000,
      temperature: 0.1,
    });
    const parsed = parseJsonObject<Partial<ScriptQualityReport>>(text);
    if (!parsed) {
      return heuristicReport(params.variant, params.company, params.post.postText, params.placementTier);
    }

    const report: ScriptQualityReport = {
      ok: parsed.ok === true,
      score: Number(parsed.score ?? 0),
      hookScore: Number(parsed.hookScore ?? 0),
      naturalnessScore: Number(parsed.naturalnessScore ?? 0),
      brandHardSellScore: Number(parsed.brandHardSellScore ?? 10),
      sourceGroundingScore: Number(parsed.sourceGroundingScore ?? 0),
      notes: typeof parsed.notes === "string" ? parsed.notes : "",
      issues: Array.isArray(parsed.issues)
        ? parsed.issues.filter((issue): issue is string => typeof issue === "string")
        : [],
      brandFit:
        parsed.brandFit === "strong" || parsed.brandFit === "soft" || parsed.brandFit === "weak"
          ? parsed.brandFit
          : "weak",
    };
    const hardIssues = deterministicIssues(
      params.variant,
      params.company,
      params.post.postText,
      params.placementTier,
      params.sourceQuality,
      params.usedKeywords ?? [],
    );
    if (hardIssues.length === 0) {
      return report;
    }
    const issues = Array.from(new Set([...report.issues, ...hardIssues]));
    return {
      ...report,
      ok: false,
      score: Math.max(1, report.score - hardIssues.length),
      brandHardSellScore: hasHardSell(params.variant.script, params.company)
        ? Math.max(report.brandHardSellScore, 8)
        : report.brandHardSellScore,
      issues,
      notes: [report.notes, `Deterministic checks failed: ${hardIssues.join(", ")}.`]
        .filter(Boolean)
        .join(" "),
    };
  } catch {
    return heuristicReport(params.variant, params.company, params.post.postText, params.placementTier);
  }
}
