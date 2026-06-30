import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { textMentionsCompany } from "@/config/brand";
import type { CompanyConfig } from "@/config/brand";
import type { BridgePlan } from "@/lib/discovery/types";
import { claudeText } from "@/lib/_node/anthropicClient";
import { xaiStructuredOutput, xaiText } from "@/lib/_node/xaiClient";
import {
  buildScriptQualityV2Report,
  evaluateScriptQuality,
  hasHardSell,
  loadClaudeScriptExamples,
  selectClaudeStyleExamples,
  type ClaudeScriptExample,
  type ScriptQualityReport,
} from "@/lib/scriptQuality";
import { extractVariantKeyword, usedScriptKeywords } from "@/lib/keywordRegistry";
import { buildMinecraftParkourScriptGuidance } from "@/lib/minecraftParkourScriptGuidance";
import { formatActiveScriptModeForPrompt, formatPlaybookScriptRulesForPrompt } from "@/lib/brandPlaybooks";
import { extractSourceDna, formatSourceDnaForPrompt, type SourceDna } from "@/lib/sourceDna";
import { openaiStructuredOutput, openaiText } from "./openai";
import type {
  LinkedinPost,
  ScriptMode,
  SourceQualityResult,
  ViralRewriteAcceptedResponse,
  ViralScriptVariant,
} from "./types";

type RewriteVariant = {
  id: string;
  angle: string;
  title: string;
  hook: string;
  script: string;
  caption: string;
  dmTemplate?: string;
  cta: string;
  visualBeats: string[];
  score: number;
};

type RewriteModelResponse = {
  recommendedVariantId: string;
  variants: RewriteVariant[];
};

type HookEvaluation = {
  evaluations: Array<{
    id: string;
    scrollStoppingScore: number;
    curiosityGapScore: number;
    emotionalChargeScore: number;
    notes: string;
  }>;
};

type VariantQualityReport = {
  ok: boolean;
  score: number;
  issues: string[];
};

type NaturalnessEvaluation = {
  evaluations: Array<{
    id: string;
    naturalnessScore: number;
    reason: string;
  }>;
};

async function rewriteStructuredOutput<T>(options: {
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
        "[viralRewrite] OpenAI structured output failed; falling back to xAI:",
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

type ClaudeCreativePlan = {
  sourceSummary: string;
  emotionalAngle: string;
  hookDirection: string;
  keyword: string;
  dataPoints: string[];
  productBridge: string;
  viewerOutcome?: string;
  workflowSteps?: string[];
  commonMistake?: string;
  actionableAsset?: string;
  materialGrade?: "A" | "B" | "C" | "D";
  placementTier?: "A" | "B" | "C" | "D";
};

type ClaudeHookPlan = {
  hooks: Array<{
    id: string;
    hook: string;
    angle: string;
    keyword: string;
  }>;
};

type ClaudeDraftVariant = {
  id: string;
  title: string;
  angle: string;
  hook: string;
  script: unknown;
  caption: string;
  dmTemplate: string;
  visualBeats: string[];
};

type ClaudeDraftResponse = {
  variants: ClaudeDraftVariant[];
};

function splitScriptLines(script: string): string[] {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function expectedSpeakerForIndex(index: number): "Peter" | "Stewie" {
  return index % 2 === 0 ? "Stewie" : "Peter";
}

function formatSpeakerLine(speaker: "Peter" | "Stewie", body: string): string {
  const trimmed = body.trim().replace(/\s{2,}/g, " ");
  const normalizedBody = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  return `${speaker}: ${normalizedBody}`;
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function isBrandActionCtaLine(line: string, company: CompanyConfig): boolean {
  const lower = line.toLowerCase();
  const discountCode = company.discountCode.toLowerCase();
  return (
    (hasBrandMention(line, company) ||
      lower.includes(company.followHandle.toLowerCase()) ||
      lower.includes(discountCode)) &&
    /(follow|visit|learn|watch|more|comment|use|code|off|try|discount)/.test(lower)
  );
}

function isBrandPayoffLine(line: string, company: CompanyConfig): boolean {
  return (
    hasBrandMention(line, company) &&
    /(exactly|helps|saves|stops|gives|turns|keeps|real time|backup|structure|prompts|answers|tradeoffs|calls|interviews|meetings)/.test(
      line.toLowerCase(),
    )
  );
}

const MIN_DIALOGUE_LINES = 6;
const MAX_DIALOGUE_LINES = 12;
const MAX_WORDS_PER_LINE = 14;
const BRAINROT_HOOK_PATTERNS = [
  "Nobody will tell you this, but a hidden tool, platform, or shift just changed the game.",
  "Being unemployed or underprepared in 2026 is framed as avoidable because of a specific resource.",
  "This free GitHub repo, certification, roadmap, or cheat sheet feels like something viewers must save.",
  "Stop doing the obvious thing; reveal a better site, workflow, or tool list immediately.",
  "Use a comparison ladder: this one is bad, this one is good, this one is great.",
  "Peter says something wildly confident and slightly wrong; Stewie instantly calls it out.",
  "Open with disbelief, shock, or a contrarian claim in the first line.",
  "Make the first two lines feel like the viewer walked into an argument halfway through.",
  "Use a curiosity gap: hint at a painful mistake, high-stakes failure, or hidden truth.",
  "The hook should feel scroll-stopping, emotionally loaded, and impossible to ignore.",
];

const HOOK_TEMPLATES_PATH = path.join(
  process.cwd(),
  "docs",
  "references",
  "hook-templates.json",
);

const DIALOGUE_TEMPLATES_PATH = path.join(
  process.cwd(),
  "docs",
  "references",
  "dialogue-templates.json",
);

type HookTemplate = {
  id: string;
  pattern: string;
  lineCount: number;
  template: string[];
  notes: string[];
};

type DialogueTemplate = {
  id: string;
  pattern: string;
  lineCount: number;
  averageWordsPerLine: number;
  sequence: string[];
};

const rewriteSchema = {
  type: "object",
  additionalProperties: false,
  required: ["recommendedVariantId", "variants"],
  properties: {
    recommendedVariantId: { type: "string" },
    variants: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "angle",
          "title",
          "hook",
          "script",
          "caption",
          "cta",
          "visualBeats",
          "score",
        ],
        properties: {
          id: { type: "string" },
          angle: { type: "string" },
          title: { type: "string" },
          hook: { type: "string" },
          script: { type: "string" },
          caption: { type: "string" },
          cta: { type: "string" },
          visualBeats: {
            type: "array",
            minItems: 3,
            maxItems: 6,
            items: { type: "string" },
          },
          score: { type: "number" },
        },
      },
    },
  },
} satisfies Record<string, unknown>;

function sanitizeVariant(variant: RewriteVariant): ViralScriptVariant {
  const speakerBrokenLines = variant.script
    .replace(/\|\s*(Peter|Stewie):/gi, "\n$1:")
    .replace(/\s+(Peter|Stewie):/gi, (match, speaker, offset, full) => {
      const before = full.slice(Math.max(0, offset - 2), offset);
      return /[.!?]\s*$/.test(before) ? `\n${speaker}:` : match;
    })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const normalizedLines = speakerBrokenLines
    .map((line, index) => {
      if (/^(peter|stewie)\s*:/i.test(line)) {
        const [speaker, ...rest] = line.split(":");
        const normalizedSpeaker = speaker.toLowerCase().includes("stewie")
          ? "Stewie"
          : "Peter";
        return `${normalizedSpeaker}: ${rest.join(":").trim()}`;
      }

      const fallbackSpeaker = index % 2 === 0 ? "Peter" : "Stewie";
      return `${fallbackSpeaker}: ${line}`;
    });

  const splitLines = normalizedLines.flatMap((line) => {
    const speakerMatch = /^(Peter|Stewie):\s*(.*)$/i.exec(line);
    if (!speakerMatch) {
      return [line];
    }

    const speaker = speakerMatch[1] === "Stewie" ? "Stewie" : "Peter";
    const body = speakerMatch[2].trim();
    const parts = body
      .split(/(?<=[.!?])\s+|,\s+|\s+but\s+|\s+and\s+/)
      .map((part) => part.trim())
      .filter(Boolean);

    const chunks: string[] = [];
    let current = "";

    for (const part of parts) {
      const candidate = current ? `${current} ${part}` : part;
      const wordCount = candidate.split(/\s+/).filter(Boolean).length;

      if (wordCount > MAX_WORDS_PER_LINE && current) {
        chunks.push(current.trim());
        current = part;
      } else {
        current = candidate;
      }
    }

    if (current.trim()) {
      chunks.push(current.trim());
    }

    return chunks.map((chunk) => `${speaker}: ${chunk}`);
  });

  const speakerPreservedLines = splitLines.map((line, index) => {
    const currentMatch = /^(Peter|Stewie):\s*(.*)$/i.exec(line);
    if (!currentMatch) {
      return line;
    }

    const desiredSpeaker = expectedSpeakerForIndex(index);
    return `${desiredSpeaker}: ${currentMatch[2].trim()}`;
  });
  const nonEmptyLines = speakerPreservedLines.filter((line) => {
    const speakerMatch = /^(Peter|Stewie):\s*(.*)$/i.exec(line);
    if (!speakerMatch) {
      return false;
    }
    return speakerMatch[2].trim().length > 0;
  });

  const grammarCleanLines = nonEmptyLines.map((line) => {
    const speakerMatch = /^(Peter|Stewie):\s*(.*)$/i.exec(line);
    if (!speakerMatch) {
      return line;
    }

    const speaker = speakerMatch[1] === "Stewie" ? "Stewie" : "Peter";
    let body = speakerMatch[2].trim();
    body = body.replace(/[—–/@#$%&*]/g, ", ");
    body = body.replace(/\bi\b/g, "I");
    body = body.replace(/\s+([,.!?])/g, "$1");
    body = body.replace(/\s{2,}/g, " ");
    if (speaker === "Peter" && countWords(body) < 5) {
      body = `${body.replace(/[.!?]$/, "")}, wait, that's actually insane`;
    }
    if (body.length > 0) {
      body = body.charAt(0).toUpperCase() + body.slice(1);
    }
    if (!/[.!?]$/.test(body)) {
      body = `${body}.`;
    }
    return `${speaker}: ${body}`;
  });

  return {
    id: variant.id.trim(),
    angle: variant.angle.trim(),
    title: variant.title.trim(),
    hook: variant.hook.trim(),
    script: grammarCleanLines.join("\n"),
    caption: variant.caption.trim(),
    dmTemplate: variant.dmTemplate?.trim(),
    cta: variant.cta.trim(),
    visualBeats: variant.visualBeats.map((beat) => beat.trim()).filter(Boolean),
    score: variant.score,
  };
}

function hasBrandMention(text: string, company: CompanyConfig): boolean {
  return textMentionsCompany(text, company);
}

function sourceMentionsBrand(post: LinkedinPost, company: CompanyConfig): boolean {
  return [post.authorName, post.companyName, post.postText].some(
    (value) => typeof value === "string" && hasBrandMention(value, company),
  );
}

function selectCompanyLine(
  lines: string[],
  post: LinkedinPost,
  variant: ViralScriptVariant,
): string {
  const haystack = `${post.postText} ${variant.script}`.toLowerCase();
  const keywords = haystack
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);

  return (
    lines
      .map((line, index) => ({
        line,
        index,
        score: keywords.reduce(
          (sum, keyword) =>
            sum + (line.toLowerCase().includes(keyword) ? 1 : 0),
          0,
        ),
      }))
      .sort((left, right) => right.score - left.score || left.index - right.index)[0]
      ?.line ?? lines[0] ?? ""
  );
}

function stripTrailingActionCtaLines(
  lines: string[],
  company: CompanyConfig,
): string[] {
  const nextLines = [...lines];
  while (
    nextLines.length > 0 &&
    isBrandActionCtaLine(nextLines[nextLines.length - 1] ?? "", company)
  ) {
    nextLines.pop();
  }
  while (
    nextLines.length > 0 &&
    isBrandPayoffLine(nextLines[nextLines.length - 1] ?? "", company)
  ) {
    nextLines.pop();
  }
  return nextLines;
}

function stripEmbeddedActionCtaLines(
  lines: string[],
  company: CompanyConfig,
): string[] {
  return lines.filter((line) => {
    if (isBrandActionCtaLine(line, company)) {
      return false;
    }
    return !/\bComment\s+[A-Z]{3,8}\s+below\b/i.test(line) && !/\bHe'll DM you\b/i.test(line);
  });
}

function stripEarlyBrandPayoffLines(
  lines: string[],
  post: LinkedinPost,
  company: CompanyConfig,
): string[] {
  if (sourceMentionsBrand(post, company)) {
    return lines;
  }
  return lines.filter((line) => !hasBrandMention(line, company) && !isBrandPayoffLine(line, company));
}

function baseLinesForFixedStewieTail(lines: string[], maxLines: number): string[] {
  const trimmed = lines.slice(0, maxLines);
  if (trimmed.length > 0 && trimmed.length % 2 === 1) {
    trimmed.pop();
  }
  return trimmed;
}

function peterBridgeQuestion(company: CompanyConfig): string {
  if (company.id === "interviewcoder") {
    return "Wait, so how do I not freeze when the coding screen opens?";
  }
  if (company.id === "cluely") {
    return "Wait, so how do I not freeze when the call starts?";
  }
  if (company.id === "luel") {
    return "Wait, so where does the good data come from?";
  }
  return "Wait, so what am I supposed to do with that?";
}

function productPayoffLine(
  company: CompanyConfig,
  post: LinkedinPost,
  fallback: string,
): string {
  if (company.id !== "interviewcoder") {
    return fallback;
  }

  const text = post.postText.toLowerCase();
  if (/\b(applications?|apps?|ghosted|ghosting|no response|silence|internship|job search)\b/i.test(text)) {
    return "That's the trap: months of silence, then one live coding screen decides the story. InterviewCoder gives you invisible real-time backup while you talk.";
  }
  if (/\b(leetcode|online assessment|oa|coding round|technical interview|system design)\b/i.test(text)) {
    return "That's the trap: practice feels calm, then the live screen hits. InterviewCoder gives you invisible real-time backup while you talk.";
  }
  return "That's the trap: the hardest part is live, not in your notes. InterviewCoder gives you invisible real-time backup while you talk.";
}

function enforceBrandNarrative(
  post: LinkedinPost,
  variant: ViralScriptVariant,
  company: CompanyConfig,
  bridgePlan?: BridgePlan,
): ViralScriptVariant {
  const lines = splitScriptLines(variant.script);
  if (lines.length === 0) {
    return variant;
  }

  const nextLines = stripEarlyBrandPayoffLines(
    stripTrailingActionCtaLines(stripEmbeddedActionCtaLines(lines, company), company),
    post,
    company,
  );
  const finalCta = company.discountCtaText;
  const tailLineCount = 3;
  const maxBaseLines = MAX_DIALOGUE_LINES - tailLineCount;

  if (bridgePlan) {
    const rebuiltLines = baseLinesForFixedStewieTail(nextLines, maxBaseLines);
    rebuiltLines.push(formatSpeakerLine("Stewie", productPayoffLine(company, post, bridgePlan.payoffLine)));
    rebuiltLines.push(formatSpeakerLine("Peter", peterBridgeQuestion(company)));
    rebuiltLines.push(formatSpeakerLine("Stewie", finalCta));
    return {
      ...variant,
      script: rebuiltLines.join("\n"),
      cta: finalCta,
    };
  }

  const bridgeQuestion = selectCompanyLine(company.bridgeLines, post, variant);
  const bridgeAnswer = selectCompanyLine(company.productSolutionLines, post, variant);
  const rebuiltLines = baseLinesForFixedStewieTail(nextLines, maxBaseLines);

  rebuiltLines.push(formatSpeakerLine("Stewie", productPayoffLine(company, post, bridgeAnswer)));
  rebuiltLines.push(formatSpeakerLine("Peter", bridgeQuestion || peterBridgeQuestion(company)));
  rebuiltLines.push(formatSpeakerLine("Stewie", finalCta));

  return {
    ...variant,
    script: rebuiltLines.join("\n"),
    cta: company.discountCtaText,
  };
}

function countMatches(text: string, regex: RegExp): number {
  return text.match(regex)?.length ?? 0;
}

function validateVariant(variant: ViralScriptVariant): VariantQualityReport {
  const issues: string[] = [];
  const lines = variant.script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const peterLines = countMatches(variant.script, /^Peter:/gm);
  const stewieLines = countMatches(variant.script, /^Stewie:/gm);

  if (lines.length < MIN_DIALOGUE_LINES) {
    issues.push("too few lines");
  }

  if (lines.length > MAX_DIALOGUE_LINES) {
    issues.push("too many lines");
  }

  if (peterLines < 3) {
    issues.push("not enough Peter lines");
  }

  if (stewieLines < 3) {
    issues.push("not enough Stewie lines");
  }

  const tooLongLines = lines.filter((line) => {
    const body = line.replace(/^(Peter|Stewie):\s*/i, "");
    return countWords(body) > MAX_WORDS_PER_LINE;
  });
  if (tooLongLines.length > 0) {
    issues.push("lines too long");
  }

  let repeatedSpeakerRuns = 0;
  for (let index = 1; index < Math.min(lines.length, 8); index++) {
    const prevSpeaker = /^([^:]+):/.exec(lines[index - 1])?.[1];
    const currentSpeaker = /^([^:]+):/.exec(lines[index])?.[1];
    if (prevSpeaker && currentSpeaker && prevSpeaker === currentSpeaker) {
      repeatedSpeakerRuns += 1;
    }
  }
  if (repeatedSpeakerRuns >= 2) {
    issues.push("weak speaker alternation");
  }

  const firstTwoLines = lines.slice(0, 2).join(" ").toLowerCase();
  const hookSignals = [
    "nobody will tell you this",
    "nobody'll tell you this",
    "being unemployed",
    "breaking news",
    "what if i tell you",
    "for research",
    "this github repo",
    "free",
    "stop paying",
    "stop watching",
    "underrated",
    "stop",
    "peter",
    "wait",
    "no way",
    "what",
    "imagine",
    "turns out",
    "here's",
    "this is",
    "the wild part",
    "crazy",
    "insane",
    "nobody",
    "most people",
    "bro",
    "ain't no way",
    "you are telling me",
    "hold on",
    "so you're saying",
    "that's actually insane",
  ];
  if (!hookSignals.some((signal) => firstTwoLines.includes(signal))) {
    issues.push("weak opening hook");
  }

  const weakPhrases = [
    "in today's video",
    "let's talk about",
    "this post discusses",
    "it's important to note",
    "there are several reasons",
    "one of the key takeaways",
    "on linkedin",
    "on x",
    "on twitter",
    "on reddit",
    "on github",
    "this is about",
    "we should discuss",
  ];
  if (weakPhrases.some((phrase) => variant.script.toLowerCase().includes(phrase))) {
    issues.push("generic phrasing");
  }

  const emotionalSignals = [
    "wrong",
    "mistake",
    "crazy",
    "insane",
    "wild",
    "broken",
    "lie",
    "truth",
    "shock",
    "fumbled",
    "cheated",
    "underpaid",
  ];
  if (!emotionalSignals.some((signal) => variant.script.toLowerCase().includes(signal))) {
    issues.push("not emotionally charged enough");
  }

  const score = Math.max(1, 10 - issues.length * 2);
  return {
    ok: issues.length === 0,
    score,
    issues,
  };
}

function extractKeywords(text: string): string[] {
  const stopWords = new Set([
    "the",
    "and",
    "that",
    "with",
    "from",
    "this",
    "have",
    "your",
    "about",
    "they",
    "them",
    "their",
    "there",
    "what",
    "when",
    "where",
    "which",
    "would",
    "could",
    "should",
    "into",
    "because",
    "while",
    "just",
    "like",
    "really",
    "more",
    "than",
    "then",
    "also",
    "been",
    "were",
    "will",
    "said",
    "says",
  ]);

  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 5)
        .filter((token) => !stopWords.has(token)),
    ),
  ).slice(0, 12);
}

function validateRelevance(post: LinkedinPost, variant: ViralScriptVariant): string[] {
  const issues: string[] = [];
  const keywords = extractKeywords(post.postText);
  const scriptLower = variant.script.toLowerCase();
  const matches = keywords.filter((keyword) => scriptLower.includes(keyword));

  if (keywords.length >= 4 && matches.length < 2) {
    issues.push("not grounded enough in the original post");
  }

  const companyName = post.companyName?.toLowerCase().trim();
  if (companyName && post.postText.toLowerCase().includes(companyName) && !scriptLower.includes(companyName)) {
    issues.push("missing important company context");
  }

  return issues;
}

function validateBrandFit(
  post: LinkedinPost,
  variant: ViralScriptVariant,
  company: CompanyConfig,
): string[] {
  const issues: string[] = [];
  const lines = splitScriptLines(variant.script);
  const bodyLines = lines.slice(0, -1);
  const brandBodyLines = bodyLines.filter((line) => hasBrandMention(line, company));
  const lastLine = lines[lines.length - 1] ?? "";
  const openingLines = lines.slice(0, 2).join(" ");
  const bridgeWindow = lines.slice(-3, -1);
  const lowerScript = variant.script.toLowerCase();

  if (brandBodyLines.length === 0) {
    issues.push("brand is not woven into the body of the script");
  }

  if (hasBrandMention(lastLine, company) && brandBodyLines.length === 0) {
    issues.push("brand mention only appears in the final CTA");
  }

  if (
    brandBodyLines.length > 0 &&
    !brandBodyLines.some((line) =>
      (company.id === "luel"
        ? /(help|helps|source|sources|sourcing|curate|curated|rights|licensed|license|dataset|datasets|data|marketplace|contributors|creator|enterprise|verified|procurement|buy|earn)/
        : company.id === "kled"
          ? /(pay|paid|payout|upload|uploads|camera|photos?|videos?|files?|data|marketplace|ai companies|training|phone|paypal|venmo|bank|earn)/
        : /(use|using|helps|saves|stops|gives|keeps|answers|prompts|structures|real time|backup|tradeoffs|meetings|interviews|calls)/
      ).test(
        line.toLowerCase(),
      ),
    )
  ) {
    issues.push("brand mention does not feel like the payoff");
  }

  if (!sourceMentionsBrand(post, company) && hasBrandMention(openingLines, company)) {
    issues.push("brand appears too early in the opening hook");
  }

  if (
    !bridgeWindow.some((line) =>
      (company.id === "luel"
        ? /(data|dataset|datasets|rights|licensed|license|curated|marketplace|contributors|creator|enterprise|sourcing|procurement|scraping|copyright|model|training)/
        : company.id === "kled"
          ? /(camera|photos?|videos?|files?|upload|payout|paypal|venmo|bank|paid|data|ai companies|training|phone|side hustle|normal photos?)/
        : /(help|helps|save|saves|stop|stops|answer|answers|structure|prompts|real time|live|call|calls|interview|interviews|meeting|meetings|edge|tradeoff|complexity|freeze|freezing|backup|brain)/
      ).test(
        line.toLowerCase(),
      ),
    )
  ) {
    issues.push("missing the bridge from the outside hook to the product payoff");
  }

  if (!bridgeWindow.some((line) => hasBrandMention(line, company))) {
    issues.push(`missing the ${company.name} payoff before the CTA`);
  }

  if (!isBrandActionCtaLine(lastLine, company)) {
    issues.push("ending is missing a clean brand CTA");
  }

  if (!lastLine.toLowerCase().includes(company.discountCode.toLowerCase())) {
    issues.push("ending is missing the configured CTA token");
  }

  if (countWords(lastLine.replace(/^(Peter|Stewie):\s*/i, "")) > 10) {
    issues.push("final CTA is too long");
  }

  if (sourceMentionsBrand(post, company) && !hasBrandMention(lowerScript, company)) {
    issues.push(`script misses the obvious ${company.name} tie-in`);
  }

  return issues;
}

function buildValidationReport(
  post: LinkedinPost,
  variant: ViralScriptVariant,
  company: CompanyConfig,
): VariantQualityReport {
  const structural = validateVariant(variant);
  const issues = [
    ...structural.issues,
    ...validateRelevance(post, variant),
    ...validateBrandFit(post, variant, company),
  ];

  return {
    ok: issues.length === 0,
    score: Math.max(1, structural.score - (issues.length - structural.issues.length) * 2),
    issues,
  };
}

function buildLegacyReadyReport(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  variant: ViralScriptVariant;
  sourceQuality?: SourceQualityResult;
}): VariantQualityReport {
  const keyword = extractVariantKeyword(params.variant) ?? params.variant.keyword;
  const normalizedVariant = {
    ...params.variant,
    keyword: keyword ?? undefined,
    dmTemplate: params.variant.dmTemplate?.trim() || defaultDmTemplate(params.company),
    caption: sanitizeCaptionForCta({
      caption: params.variant.caption,
      fallbackText: params.variant.hook || params.variant.title,
      keyword: keyword ?? "FREEZE",
      company: params.company,
    }),
  };
  const structural = buildValidationReport(params.post, normalizedVariant, params.company);
  const v2 = buildScriptQualityV2Report({
    post: params.post,
    company: params.company,
    variant: normalizedVariant,
    sourceQuality: params.sourceQuality,
  });
  const issues = Array.from(new Set([...structural.issues, ...v2.issues]));
  return {
    ok:
      structural.ok &&
      v2.readyToRender &&
      (v2.firstThreeSecondsScore ?? 0) >= 65 &&
      (v2.socialResponseScore ?? 0) >= 55 &&
      (v2.viralPotentialScore ?? 0) >= 68,
    score: Math.min(structural.score * 10, v2.score),
    issues,
  };
}

function annotateLegacyVariant(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  variant: ViralScriptVariant;
  sourceQuality?: SourceQualityResult;
}): ViralScriptVariant {
  const keyword = extractVariantKeyword(params.variant) ?? params.variant.keyword;
  const normalizedVariant = {
    ...params.variant,
    keyword: keyword ?? undefined,
    dmTemplate: params.variant.dmTemplate?.trim() || defaultDmTemplate(params.company),
    caption: sanitizeCaptionForCta({
      caption: params.variant.caption,
      fallbackText: params.variant.hook || params.variant.title,
      keyword: keyword ?? "FREEZE",
      company: params.company,
    }),
  };
  const report = buildScriptQualityV2Report({
    post: params.post,
    company: params.company,
    variant: normalizedVariant,
    sourceQuality: params.sourceQuality,
  });
  const readyToRender =
    report.readyToRender &&
    (report.firstThreeSecondsScore ?? 0) >= 65 &&
    (report.socialResponseScore ?? 0) >= 55 &&
    (report.viralPotentialScore ?? 0) >= 68;
  return {
    ...normalizedVariant,
    keyword: keyword ?? undefined,
    scriptQualityReport: {
      ...report,
      readyToRender,
      viralCandidate: readyToRender && report.viralCandidate === true,
    },
    readyToRender,
    firstThreeSecondsScore: report.firstThreeSecondsScore,
    socialResponseScore: report.socialResponseScore,
    viralPotentialScore: report.viralPotentialScore,
    viralCandidate: readyToRender && report.viralCandidate === true,
    rejectReason: readyToRender
      ? undefined
      : report.issues.slice(0, 4).join("; ") || "script quality score below ready-to-render threshold",
  };
}

function legacyOpeningHookFromFacts(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  sourceQuality?: SourceQualityResult;
}): { stewie: string; peter: string } | null {
  if (params.company.id !== "interviewcoder") {
    return null;
  }
  const text = params.post.postText.toLowerCase();
  const entities = params.sourceQuality?.hardFacts.namedEntities ?? [];
  const numbers = params.sourceQuality?.hardFacts.numbers ?? [];
  const sourceText = params.post.postText;
  const companyAliases = [
    { label: "Amazon", regex: /\bamazon\b/i },
    { label: "Google", regex: /\bgoogle\b/i },
    { label: "Meta", regex: /\bmeta\b/i },
    { label: "Microsoft", regex: /\bmicrosoft\b/i },
    { label: "Apple", regex: /\bapple\b/i },
    { label: "OpenAI", regex: /\bopenai\b/i },
    { label: "Anthropic", regex: /\banthropic\b/i },
    { label: "Nvidia", regex: /\bnvidia\b/i },
    { label: "Capital One", regex: /\bcapital\s+one\b/i },
  ];
  const company =
    companyAliases.find((alias) =>
      alias.regex.test(sourceText) || entities.some((entity) => alias.regex.test(entity)),
    )?.label ?? null;
  const hasCodingAssessment =
    /\b(online assessment|oa|coding problem|coding problems|leetcode|technical interview|coding interview)\b/i.test(text);
  const applicationCount =
    sourceText.match(/\b(\d[\d,]*)\s+(?:applications?|apps?)\b/i)?.[1] ??
    sourceText.match(/\b(?:applications?|apps?)\D{0,16}(\d[\d,]*)\b/i)?.[1] ??
    null;
  const candidateLabel = /\bivy\b/i.test(sourceText)
    ? "An Ivy junior"
    : /\b(?:incoming\s+)?j(?:unior|r)\b/i.test(sourceText)
      ? "A junior"
      : /\bfreshman\b/i.test(sourceText)
        ? "A freshman"
        : "A candidate";

  if (!company && applicationCount && /\binternship|intern\b/i.test(sourceText)) {
    return {
      stewie: `${candidateLabel} sent ${applicationCount} applications and still has no internship. That's not hustle, that's a panic treadmill.`,
      peter: "So the spreadsheet is packed but the calendar is empty?",
    };
  }
  if (!company || numbers.length < 2 || !hasCodingAssessment) {
    return null;
  }

  const escapedNumbers = numbers.map((number) => ({
    raw: number,
    escaped: number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  }));
  const problemCount =
    escapedNumbers.find((number) => new RegExp(`\\b${number.escaped}\\s+coding`, "i").test(params.post.postText))?.raw ??
    numbers[0];
  const minutes = escapedNumbers.find((number) => new RegExp(`\\b${number.escaped}\\s+minutes?`, "i").test(params.post.postText))?.raw;
  const years = escapedNumbers.find((number) => new RegExp(`\\b${number.escaped}\\s+years?`, "i").test(params.post.postText))?.raw;
  if (minutes && years && /\bleetcode\b/i.test(params.post.postText)) {
    return {
      stewie: `${company} gives you ${problemCount} coding problems in ${minutes} minutes after ${years} years off LeetCode. That's not a warm-up.`,
      peter: "So the test is basically, remember everything by next week?",
    };
  }
  if (minutes) {
    return {
      stewie: `${company} gives you ${problemCount} coding problems in ${minutes} minutes. That's not an assessment, that's a pressure test.`,
      peter: "So the clock is the real interviewer now?",
    };
  }
  return {
    stewie: `${company} turns ${numbers.slice(0, 2).join(" and ")} into a coding pressure trap.`,
    peter: "So the whole thing is a panic test?",
  };
}

function strengthenLegacyOpening(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  variant: ViralScriptVariant;
  sourceQuality?: SourceQualityResult;
}): ViralScriptVariant {
  const hook = legacyOpeningHookFromFacts(params);
  if (!hook) {
    return params.variant;
  }
  const lines = splitScriptLines(params.variant.script);
  if (lines.length < 2) {
    return params.variant;
  }
  const nextLines = [...lines];
  nextLines[0] = formatSpeakerLine("Stewie", hook.stewie);
  nextLines[1] = formatSpeakerLine("Peter", hook.peter);
  return {
    ...params.variant,
    hook: hook.stewie,
    script: nextLines.join("\n"),
  };
}

function buildPrompt(
  post: LinkedinPost,
  company: CompanyConfig,
  bridgePlan?: BridgePlan,
  extraGuidance?: string,
  scriptMode: ScriptMode = "soft_ad_short",
): string {
  const luelShortMode = company.id === "luel";
  const kledShortMode = company.id === "kled";
  const shortClientMode = clientSevenSlotMode(company);
  const sourceDna = extractSourceDna(post);
  return [
    "You are turning a social post or technical source link into a short-form viral video script for a Minecraft parkour style video.",
    "This must feel like brainrot content for TikTok and Instagram Reels, but still grounded in the original source.",
    buildMinecraftParkourScriptGuidance({
      companyName: company.name,
      sourceText: post.postText,
    }),
    "The goal is to stop the scroll in the first 2 seconds.",
    "Do not open with a date, month, or timeline label unless the time itself is the controversy; lead with the conflict or pain.",
    "The script must stay relevant to the original source.",
    "Do not drift into generic career advice if the source post is specific.",
    "Preserve the original topic, main claim, and most important takeaway.",
    sourceDna.isWorkflowLike
      ? [
          "HIGH-FIDELITY X WORKFLOW MODE:",
          "Preserve the source's outcome promise, key numbers, named tools, and step order.",
          "The opening must be an outcome promise, not an abstract thesis.",
          "The middle must teach how to do the thing in executable steps.",
          "Do not turn the source into a generic 'why this works' video.",
          company.id === "interviewcoder"
            ? "For InterviewCoder, use a soft outro resource CTA instead of forcing interview advice into the body."
            : "",
        ].filter(Boolean).join("\n")
      : "",
    "If the post contains a concrete insight, mistake, opinion, or lesson, make that the center of the script.",
    "The script must always be a dialogue between exactly two characters: Peter and Stewie.",
    "Peter should sound excited, exaggerated, and slightly dumb but confident.",
    "Stewie should sound sharp, skeptical, sarcastic, and witty.",
    "Every single script line must begin with either 'Peter:' or 'Stewie:'.",
    shortClientMode
      ? `Each ${company.name} variant must contain exactly 7 total dialogue lines in the fixed ${company.name} 7-slot structure.`
      : "Each variant must contain 9 to 12 total lines.",
    "Peter must speak at least 3 lines.",
    "Stewie must speak at least 3 lines.",
    "The first 2 lines must contain a strong scroll-stopping hook.",
    "Alternate speakers naturally so it feels like a conversation, not a monologue.",
    shortClientMode
      ? `Keep each ${company.name} script 180 to 230 words, with 160 to 250 as the hard range.`
      : "Keep each script 130 to 190 spoken words, with 120 to 220 as the hard range. Make every line earn its seconds.",
    "The viewer should instantly feel surprise, curiosity, tension, or strong opinion.",
    "Make it eye-catching, high-conflict, and impossible to ignore.",
    company.contentFocusInstruction,
    `The company is ${company.name}, so the voice should feel ${company.voiceDescription}.`,
    company.productDescription,
    company.officialFacts?.length
      ? `Official ${company.name} facts: ${company.officialFacts.join(" ")}`
      : "",
    company.clientAuthorizedClaims?.length
      ? `Client-authorized ${company.name} ad claims: ${company.clientAuthorizedClaims.join(" ")}`
      : "",
    company.scriptGuardrails?.length
      ? `Client quality guardrails: ${company.scriptGuardrails.join(" ")}`
      : "",
    formatPlaybookScriptRulesForPrompt(company),
    formatActiveScriptModeForPrompt(company, scriptMode),
    company.upperFunnelHookStrategy.length
      ? `Upper-funnel soft-ad hook strategy: ${company.upperFunnelHookStrategy.join(" ")}`
      : "",
    company.scriptFormatExamples?.length
      ? `Client-approved ${company.name} script formats: ${company.scriptFormatExamples.join(" ")}`
      : "",
    clientAngleGuide(company),
    luelShortMode
      ? "For Luel, Slot 5 must name Luel and explain it as a marketplace where AI companies pay verified contributors for useful training data. Do not use discount language. Do not say 15 to 30 dollars per hour unless the source explicitly says it."
      : "",
    kledShortMode
      ? "For Kled, Slot 5 must name Kled and explain it as the phone-first app where normal camera-roll photos, videos, or files can become paid AI training data. Use payout reveal or camera-roll language, not enterprise data-procurement language."
      : "",
    sourceDna.isWorkflowLike && company.id === "interviewcoder"
      ? `${company.name} should not hijack an unrelated workflow. Keep it as a soft outro resource or DM conversion path.`
      : `${company.name} must be part of the story, not a random sponsor mention.`,
    `Core product hook: ${company.productHookLine}`,
    `Successful ${company.name}-friendly reels usually follow this structure:`,
    "1. Open on an outside hook from the post: a painful moment, surprising claim, useful tactic, or high-pressure scenario.",
    "2. The second line should be skepticism, confusion, or pushback.",
    "3. Use the middle to give 2 to 4 concrete details from the original post.",
    sourceDna.isWorkflowLike && company.id === "interviewcoder"
      ? "4. Then turn the source details into steps the viewer can copy."
      : `4. Then connect those details to the exact problem ${company.name} solves.`,
    sourceDna.isWorkflowLike && company.id === "interviewcoder"
      ? `5. Only use ${company.name} as a soft resource outro or DM path; do not force it into the main workflow.`
      : `5. Only after that should ${company.name} appear as the payoff or unlock.`,
    `6. End with exactly this short CTA: "${company.discountCtaText}"`,
    `Do not open with ${company.name} unless the original post is directly about ${company.name}.`,
    sourceDna.isWorkflowLike && company.id === "interviewcoder"
      ? `Do not mention ${company.name} before the last line unless the source itself is about interviews or coding.`
      : `Mention ${company.name} before the last line and make it the payoff for the exact problem raised by the post.`,
    `Strong bridge examples: ${company.bridgeLines.join(" | ")}`,
    `Strong solution examples: ${company.productSolutionLines.join(" | ")}`,
    "Do not bolt a generic CTA onto the end without teeing it up in the body of the script.",
    "Do not invent facts not grounded in the original post.",
    "If the source is only a short idea, keep the episode scenario-based. Do not turn it into fake news about major companies, AI tracking behavior, or exact platform policies.",
    shortClientMode
      ? "Optimize for a client-safe 60 to 80 second vertical video."
      : "Optimize for retention in a 55-70 second vertical video.",
    "Avoid long corporate phrasing, soft intros, and generic advice language.",
    "Do not write narration paragraphs. Write crisp back-and-forth dialogue.",
    "Brainrot hook patterns to emulate:",
    ...BRAINROT_HOOK_PATTERNS,
    `Strong ${company.name} content angles to choose from:`,
    ...company.contentAngles,
    `Engagement strategy learned from @interviewpeter ${company.name} reels:`,
    ...company.engagementStrategy,
    `B-roll strategy learned from @interviewpeter ${company.name} reels:`,
    ...company.brollStrategy,
    bridgePlan
      ? [
          "Approved bridge plan for this source:",
          `Required source pain: ${bridgePlan.sourcePain}`,
          `Required product connection: ${bridgePlan.productConnection}`,
          `Required opening direction: ${bridgePlan.recommendedHook}`,
          `Required payoff line before CTA: ${bridgePlan.payoffLine}`,
          "Do not use any generic company bridge line unless it matches this approved plan.",
        ].join("\n")
      : "",
    "Write lines that create obvious caption and overlay anchors: named tools, websites, repos, stats, lists, receipts, panic reactions, or tiny visual metaphors.",
    "The highest-engagement pattern is not calm product explanation. It is useful internet-native bait first, then product payoff.",
    "Source DNA that must survive the rewrite:",
    formatSourceDnaForPrompt(sourceDna),
    "Example of smart brand integration:",
    ...company.integrationExample,
    "Return exactly 3 variants:",
    "1. strongest viral hook",
    "2. strongest educational angle",
    "3. strongest contrarian or debate angle",
    extraGuidance ?? "",
    "Original post metadata:",
    JSON.stringify(
      {
        sourcePlatform: post.sourcePlatform ?? "manual",
        authorName: post.authorName,
        authorHeadline: post.authorHeadline,
        companyName: post.companyName,
        postDate: post.postDate,
        reactionCount: post.reactionCount,
        commentCount: post.commentCount,
        shareCount: post.shareCount,
        postText: post.postText,
      },
      null,
      2,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function loadHookTemplates(): Promise<HookTemplate[]> {
  try {
    const raw = await readFile(HOOK_TEMPLATES_PATH, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HookTemplate[]) : [];
  } catch {
    return [];
  }
}

async function loadDialogueTemplates(): Promise<DialogueTemplate[]> {
  try {
    const raw = await readFile(DIALOGUE_TEMPLATES_PATH, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as DialogueTemplate[]) : [];
  } catch {
    return [];
  }
}

async function evaluateHooks(
  variants: ViralScriptVariant[],
): Promise<Map<string, number>> {
  if (!shouldUseAuxiliaryRewriteJudge()) {
    return new Map();
  }

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["evaluations"],
    properties: {
      evaluations: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "id",
            "scrollStoppingScore",
            "curiosityGapScore",
            "emotionalChargeScore",
            "notes",
          ],
          properties: {
            id: { type: "string" },
            scrollStoppingScore: { type: "number" },
            curiosityGapScore: { type: "number" },
            emotionalChargeScore: { type: "number" },
            notes: { type: "string" },
          },
        },
      },
    },
  } satisfies Record<string, unknown>;

  const prompt = [
    "Evaluate these hooks for short-form TikTok/Reels retention.",
    "Score each from 1-10 on:",
    "- scrollStoppingScore",
    "- curiosityGapScore",
    "- emotionalChargeScore",
    "Hooks:",
    JSON.stringify(
      variants.map((variant) => ({
        id: variant.id,
        firstTwoLines: variant.script.split(/\r?\n/).slice(0, 2),
      })),
      null,
      2,
    ),
  ].join("\n\n");

  try {
    const result = await rewriteStructuredOutput<HookEvaluation>({
      prompt,
      schemaName: "hook_evaluation",
      schema,
      model: "gpt-4.1-mini",
      maxOutputTokens: 1200,
      temperature: 0.2,
    });

    return new Map(
      result.evaluations.map((item) => [
        item.id,
        (item.scrollStoppingScore + item.curiosityGapScore + item.emotionalChargeScore) / 3,
      ]),
    );
  } catch {
    return new Map();
  }
}

async function evaluateNaturalness(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  bridgePlan?: BridgePlan;
  variants: ViralScriptVariant[];
}): Promise<Map<string, { score: number; reason: string }>> {
  if (!shouldUseAuxiliaryRewriteJudge()) {
    return new Map();
  }

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["evaluations"],
    properties: {
      evaluations: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "naturalnessScore", "reason"],
          properties: {
            id: { type: "string" },
            naturalnessScore: { type: "number" },
            reason: { type: "string" },
          },
        },
      },
    },
  } satisfies Record<string, unknown>;

  try {
    const result = await rewriteStructuredOutput<NaturalnessEvaluation>({
      prompt: [
        "Score whether the product mention feels like the natural payoff to the source post.",
        "Score each variant from 1-5. 5 means the product is the obvious answer to the source pain. 1 means the product feels bolted on.",
        "For approved upper-funnel tech/job-market/news sources, do not require the product to solve the whole source problem. Score 4-5 when the video keeps the source controversy first and uses the product only as a soft, late next-step bridge.",
        "Punish only when the script overclaims, interrupts the story with product copy, or makes the source feel like an excuse for an ad.",
        `Company: ${params.company.name}`,
        `Product: ${params.company.productDescription}`,
        params.bridgePlan
          ? `Approved bridge plan: ${JSON.stringify(params.bridgePlan, null, 2)}`
          : "",
        "Source post:",
        params.post.postText,
        "Variants:",
        JSON.stringify(
          params.variants.map((variant) => ({
            id: variant.id,
            script: variant.script,
          })),
          null,
          2,
        ),
      ]
        .filter(Boolean)
        .join("\n\n"),
      schemaName: "naturalness_evaluation",
      schema,
      model: "gpt-4.1-mini",
      maxOutputTokens: 1200,
      temperature: 0.2,
    });

    return new Map(
      result.evaluations.map((item) => [
        item.id,
        {
          score: Math.max(1, Math.min(5, item.naturalnessScore)),
          reason: item.reason,
        },
      ]),
    );
  } catch {
    return new Map();
  }
}

function selectRelevantHookTemplates(
  post: LinkedinPost,
  templates: HookTemplate[],
): HookTemplate[] {
  const keywords = extractKeywords(post.postText);

  const scored = templates.map((template) => {
    const haystack = `${template.pattern} ${template.template.join(" ")}`.toLowerCase();
    const score = keywords.reduce(
      (sum, keyword) => sum + (haystack.includes(keyword) ? 1 : 0),
      0,
    );
    return { template, score };
  });

  const relevant = scored
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((item) => item.template);

  if (relevant.length > 0) {
    return relevant.slice(0, 8);
  }

  return templates.slice(0, 8);
}

type ScriptTextOptions = {
  prompt: string;
  system: string;
  maxTokens: number;
  temperature: number;
};

function hasInterviewScriptProvider(company: CompanyConfig): boolean {
  if (company.id !== "interviewcoder" && company.id !== "luel" && company.id !== "kled") {
    return false;
  }
  if (process.env.OPENAI_API_KEY) {
    return true;
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return true;
  }
  if (process.env.XAI_API_KEY) {
    return /^(1|true|yes)$/i.test(process.env.XAI_MULTI_STEP_SCRIPT ?? "");
  }
  return Boolean(process.env.OPENAI_API_KEY);
}

function shouldUseAuxiliaryRewriteJudge(): boolean {
  if (process.env.XAI_API_KEY && !/^(1|true|yes)$/i.test(process.env.XAI_AUXILIARY_SCRIPT_JUDGES ?? "")) {
    return false;
  }
  return true;
}

async function scriptText({
  prompt,
  system,
  maxTokens,
  temperature,
}: ScriptTextOptions): Promise<string> {
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      return await claudeText({
        prompt,
        system,
        maxTokens,
        temperature,
      });
    } catch (error) {
      if (!process.env.OPENAI_API_KEY && !process.env.XAI_API_KEY) {
        throw error;
      }
      console.warn(
        "[viralRewrite] Claude script text failed; falling back:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  if (process.env.OPENAI_API_KEY) {
    try {
      return await openaiText({
        prompt,
        system,
        maxOutputTokens: maxTokens,
        temperature,
      });
    } catch (error) {
      if (!process.env.ANTHROPIC_API_KEY && !process.env.XAI_API_KEY) {
        throw error;
      }
      console.warn(
        "[viralRewrite] OpenAI script text failed; falling back:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  if (process.env.XAI_API_KEY) {
    return xaiText({
      prompt,
      system,
      maxTokens,
      temperature,
    });
  }

  return openaiText({
    prompt,
    system,
    maxOutputTokens: maxTokens,
    temperature,
  });
}

function parseJsonFromText<T>(text: string): T | null {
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

function countScriptWords(script: string): number {
  return script
    .split(/\r?\n/)
    .map((line) => line.replace(/^(Peter|Stewie):\s*/i, ""))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
}

function stripBannedTtsSymbols(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\bInterview\s+Coder\b/g, "InterviewCoder")
    .replace(/\binterviewcoder\.(it|com|ai|io|net)\b/gi, "interviewcoder.co")
    .replace(/\bLuel\s+AI\b/g, "Luel")
    .replace(/\bluel\.(it|com|co|io|net|org)\b/gi, "luel.ai")
    .replace(/\bKled\s+AI\b/g, "Kled")
    .replace(/\bkled\.(it|com|co|io|net|org)\b/gi, "kled.ai")
    .replace(/[\[\]]/g, "")
    .replace(/—/g, ".")
    .replace(/–/g, ".")
    .replace(/\$/g, " dollars ")
    .replace(/%/g, " percent")
    .replace(/&/g, " and ")
    .replace(/@/g, " at ")
    .replace(/[/*#]/g, " ")
    .replace(/\b(\d{1,3}),(\d{3})\b/g, "$1$2")
    .replace(/\b['’](2[4-9]|3[0-5])\b/g, "20$1")
    .replace(/\b(\d+(?:\.\d+)?)\s*K\b/g, "$1 thousand")
    .replace(/\b(\d+(?:\.\d+)?)\s*M\b/g, "$1 million")
    .replace(/\b(\d+(?:\.\d+)?)\s*B\b/g, "$1 billion")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function stripMetaInstructionLanguage(text: string): string {
  return text
    .replace(/\bscreenshottable\b/gi, "easy to screenshot")
    .replace(/\bhook direction\b/gi, "opening angle")
    .replace(/\bsource material standards\b/gi, "source rules")
    .replace(/\bplacement tier\b/gi, "audience lane")
    .replace(/\bbrand fit\b/gi, "brand logic")
    .replace(/\bslot\s*[1-7]\b/gi, "part")
    .replace(/\bCTA\b/g, "comment line")
    .replace(/\bcta\b/g, "comment line")
    .replace(/\bTTS\b/g, "voice")
    .replace(/\btts\b/g, "voice")
    .replace(/\bhook\b/gi, "opening")
    .replace(/\bpunchline\b/gi, "point");
}

function normalizeClaudeScript(script: string): string {
  const signatureCounts = new Map<string, number>();
  const peterBroLimit = { count: 0 };
  const repairBrokenSentenceCompounds = (value: string) =>
    value.replace(/\b([a-zA-Z]+)\.([a-zA-Z]{2,})\b/g, (match, before: string, after: string) => {
      if (/\.(co|com|io|ai|net|org|gov|edu|js|ts|tsx|jsx|json|css|html|py)$/i.test(match)) {
        return match;
      }
      return `${before}. ${after.charAt(0).toUpperCase()}${after.slice(1)}`;
    });

  const lines = script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const match = /^(Peter|Stewie):\s*(.*)$/i.exec(line);
      const speaker = match
        ? match[1].toLowerCase() === "stewie"
          ? "Stewie"
          : "Peter"
        : index % 2 === 0
          ? "Stewie"
          : "Peter";
      let body = stripMetaInstructionLanguage(stripBannedTtsSymbols(match ? match[2] : line));

      if (speaker === "Peter") {
        body = body
          .replace(/\b(Pay attention, fat man|How quaint|Indeed|Precisely|Try not to embarrass yourself|Spare me|Riveting|Fascinating, truly)\b/gi, "")
          .replace(/\bfreakin'?/gi, "actually")
          .replace(/\s{2,}/g, " ")
          .trim();
        body = body.replace(/\bBro\b/gi, (value) => {
          peterBroLimit.count += 1;
          return peterBroLimit.count <= 2 ? value : "Dude";
        });
      } else {
        body = body
          .replace(/\bBro\b/gi, "")
          .replace(/\bDude\b/gi, "")
          .replace(/\bFreakin'?/gi, "")
          .replace(/\s{2,}/g, " ")
          .trim();
      }

      for (const phrase of [
        "Pay attention, fat man",
        "How quaint",
        "Indeed",
        "Precisely",
        "Try not to embarrass yourself",
      ]) {
        const regex = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
        body = body.replace(regex, (value) => {
          const count = signatureCounts.get(phrase) ?? 0;
          signatureCounts.set(phrase, count + 1);
          return count === 0 ? value : "";
        });
      }

      body = repairBrokenSentenceCompounds(body)
        .replace(/\s+([,.!?])/g, "$1")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (!/[.!?]$/.test(body)) {
        body = `${body}.`;
      }
      return `${speaker}: ${body}`;
    });

  return lines.join("\n");
}

function coerceClaudeScript(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const speaker = typeof record.speaker === "string" ? record.speaker : "";
          const text =
            typeof record.text === "string"
              ? record.text
              : typeof record.line === "string"
                ? record.line
                : typeof record.content === "string"
                  ? record.content
                  : "";
          return speaker && text ? `${speaker}: ${text}` : text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if (typeof record.content === "string") return record.content;
    if (typeof record.script === "string") return record.script;
  }
  return "";
}

function scriptRhythmSummary(script: string): string {
  return script
    .split(/\r?\n/)
    .map((line) => /^(Peter|Stewie):\s*(.*)$/i.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .slice(0, 19)
    .map((match, index) => {
      const speaker = match[1].toLowerCase() === "stewie" ? "Stewie" : "Peter";
      const wordCount = countWords(match[2]);
      return `${index + 1}. ${speaker} ${wordCount} words`;
    })
    .join("; ");
}

function buildClaudeStyleGuide(examples: ClaudeScriptExample[]): string {
  if (examples.length === 0) {
    return [
      "No user-approved Claude examples are loaded yet. Follow the production rules exactly.",
      "Fallback InterviewPeter rhythm to emulate:",
      "- Stewie opens with a sharp tech, job-market, AI, coding, resource, or platform claim.",
      "- Peter interrupts with the dumb audience question in plain language.",
      "- Stewie gives one concrete proof beat: named tool, site, company, role, interview moment, or visible mechanism.",
      "- Peter turns the claim into a selfish panic line.",
      "- Stewie reveals the practical move or pressure consequence.",
      "- Peter asks where to get the resource or how to survive the live round.",
      "- Stewie ends with a short comment CTA.",
      "Do not use fake first-person storytime for bare ideas. A bare idea becomes a public episode angle, not a confession.",
    ].join("\n");
  }

  return [
    "User-approved Claude style examples. Use rhythm and structure only. Exact facts, companies, numbers, dates, salaries, and claims from these examples are hidden on purpose and must not be copied:",
    ...examples.map((example, index) =>
      [
        `Example ${index + 1}: ${example.sourceTopic ?? example.id ?? "untitled"}`,
        example.whyItWorks ? `Why it works: ${example.whyItWorks}` : "",
        `Dialogue rhythm: ${scriptRhythmSummary(example.finalScript)}`,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n\n");
}

function officialProductFacts(company: CompanyConfig): string[] {
  if (company.officialFacts?.length) {
    return company.officialFacts;
  }
  if (company.id === "interviewcoder") {
    return [
      "150000+ candidates/users.",
      "Free download; AI features require subscription.",
      "Monthly Pro is 299 dollars per month.",
      "Lifetime Pro is 799 dollars one-time.",
      "Supports audio for real-time guidance.",
      "20+ undetectability features.",
      "Invisible overlay and click-through support.",
      "Hidden from screen share and recording workflows according to the official site.",
      "Helps candidates structure answers, reason through edge cases, and explain tradeoffs under pressure.",
    ];
  }
  return [company.productDescription];
}

function productPlacementRules(company: CompanyConfig): string[] {
  if (company.id === "kled") {
    return [
      "[KLED CLIENT PLACEMENT]",
      "This is client-grade Kled content. It should feel like a believable side-hustle reel, not a spammy money ad.",
      "Kled should appear as the app reveal after the hook: normal camera-roll photos, videos, or files can become paid AI training data when companies need that data.",
      "Allowed client-authorized hooks for Kled include 300 dollars in 2 minutes, 1000 dollars from normal camera-roll photos, and PayPal or bank payout reveal visuals.",
      "Do not invent extra earnings, fake user testimonials, guarantees, or timelines beyond the allowed Kled examples or verified source proof.",
      "Do not say get rich quick, guaranteed income, passive income, no work, secret cash, adult photos, OnlyFans, NSFW, stolen data, scraping, or private-data bypass.",
      "Preferred video pattern: payout or item proof first, Peter asks if the photos are weird, Stewie clarifies normal camera-roll photos, Kled is the app reveal, CTA offers the payout checklist.",
      `End with exactly this CTA when a Kled CTA is appropriate: "${company.discountCtaText}"`,
    ];
  }

  if (company.id === "luel") {
    return [
      "[LUEL CLIENT PLACEMENT]",
      "This is client-grade Luel content. Quality beats volume. Do not make spammy, scammy, exaggerated, or get-rich-quick claims.",
      "Luel should appear as the logical answer to a real AI data supply-chain problem: rights, licensing, verified contributors, multimodal data, enterprise procurement, or contributor monetization.",
      "Do not frame Luel as a scraping tool. Do not imply companies can bypass copyright or harvest private data.",
      "Do not invent dataset sizes, revenue, payouts, customer names, case studies, pricing, guarantees, or timelines.",
      "Do not use discount language for Luel unless the source explicitly contains a promotion.",
      "Preferred video pattern: AI labs need data. Random scraping is legally and qualitatively fragile. Creators and enterprises need a clean marketplace. Luel is that bridge.",
      `End with exactly this CTA when a Luel CTA is appropriate: "${company.discountCtaText}"`,
      "For pure industry-news sources, keep Luel as a soft payoff near the end. For source material directly about datasets or contributors, Luel may be named in the middle third.",
    ];
  }

  if (company.id === "interviewcoder") {
    return [
      "[INTERVIEWCODER PLACEMENT]",
      "Do not hard sell. Derive InterviewCoder from the logical chain.",
      "Use the account strategy: audience growth matters more than pushing the product in every video.",
      "In a 10-video block, only 3 to 4 videos should directly mention InterviewCoder. The other 6 to 7 should feel like pure knowledge with the product quietly in the DM.",
      "Placement tiers:",
      "Tier A pure knowledge: do not mention InterviewCoder in the video. CTA: Comment KEYWORD below. He'll DM you the full breakdown. Try not to embarrass yourself.",
      "Tier B soft tie-in: one light mention only. CTA must promise a useful resource first, then the discount. Example: Comment FREEZE below. He'll DM you the live-round checklist and the discount. Try not to embarrass yourself.",
      "Tier C direct fit: interviews, applications, AI interview tools, job search bottlenecks, candidate AI usage. Naturally mention the InterviewCoder discount.",
      "For Tier C, a middle-third Stewie line must conceptually preview the product without naming it. Mention a system, structure, tool, background recall, live support, or catching the candidate before they fall. Then the CTA may name the InterviewCoder discount, but never as the only payoff.",
      "Tier D dedicated push: only for feature launches, promos, or product milestones.",
      "If the topic promotes authenticity, honesty, no AI, or avoiding AI assistance, force Tier A no matter what.",
      "Undetectable, cheating, invisible overlay, stealth, and screen-share hidden are allowed product-positioning frames when they are positive or neutral. Only block negative claims about InterviewCoder itself.",
      "If the source is mostly industry philosophy, capital flows, salary rankings, layoffs mechanics, or broad AI trend analysis, use Tier A or B. The video can be pure hot-topic content with the InterviewCoder path in the DM.",
      'Allowed frames: "the InterviewCoder discount", "Lifetime access", "150000+ users", "undetectable", "invisible overlay", "screen-share hidden", "real-time structure", "edge-case support", "tradeoff guidance".',
      'Forbidden frames: "cheap AI tool", "20 dollars a month", "the cheapest one", "white-collar price", or negative claims that InterviewCoder is detected, caught, unsafe, fake, or a scam.',
      "If the product bridge feels forced, keep the script strong and make the brand fit soft instead of stuffing the CTA.",
    ];
  }

  return [
    "[PRODUCT PLACEMENT]",
    `Promote ${company.name} only when the source logic earns it.`,
    `${company.name} must be part of the story, not a random sponsor mention.`,
    `End with exactly this CTA when a product CTA is appropriate: "${company.discountCtaText}"`,
    "If the product bridge feels forced, keep the script strong and make the brand fit soft instead of stuffing the CTA.",
  ];
}

function luelAngleGuide(): string {
  return [
    "[LUEL ANGLE PRESETS]",
    "Use one of these short-script angles only when the source or official facts support the concrete claims. If a number is unsupported, remove that number instead of inventing it.",
    "Angle A CAPITAL FLOW: AI labs spend enormous money on training data while contributors record the data. Contrast capital flow versus ordinary contributors. Punchline: Same gold rush. Different shovels. Keyword SLICE.",
    "Angle B DATA EXHAUSTED: Public web data is getting exhausted or legally risky, and frontier models need human video, voice, audio, and daily-life data. Punchline: The internet ran out. Your camera roll did not. Keyword DATA.",
    "Angle C CAMERA ROLL GOLD: Ordinary phone videos, voice clips, walkthroughs, conversations, and daily-life footage can become training samples. Punchline: Your phone is sitting on a paycheck. Keyword ROLL.",
    "Angle D FEED YOUR REPLACEMENT: Dark irony for tech workers. AI may replace jobs, but labs still need humans to train models right now. Punchline: Take the money. Train your replacement. Keyword FEED.",
    "Angle E GOLD RUSH SLICE: AI infrastructure is a gold rush where regular people usually get nothing. Luel is a small slice for ordinary contributors with useful data. Punchline: Same gold rush. Different shovels. Keyword SLICE.",
    "Angle F MULTILINGUAL PREMIUM: Non-English and bilingual voice/audio/video data can be more valuable when the source supports it. Do not claim 2 to 3x earnings unless source says it. Punchline: Your second language is the new premium asset. Keyword TONGUE.",
    "Angle G SPECIALIZED NICHES: Specialized work footage, technical demonstrations, healthcare-style dialogue, robotics, industrial workflows, and domain data can be premium because generic data is cheaper. Punchline: Boring jobs are the new high-paying gigs. Keyword NICHE.",
    "Fallback angle for weak sources: Angle E without unsupported dollar amounts. Focus on rights-cleared data and contributor-powered marketplace.",
    "Luel keyword pool: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE. Pick a unique unused keyword from this pool when possible.",
  ].join("\n");
}

function kledAngleGuide(): string {
  return [
    "[KLED ANGLE PRESETS]",
    "Kled V1 is side-hustle and camera-roll content, not enterprise SaaS content. Use client-authorized payout hooks only for Kled.",
    "Angle A PAYOUT REVEAL: Start with a payout number first, then reveal it came from normal camera-roll uploads. Use PayPal, Venmo, or bank-notification visual language. Keyword PAYOUT.",
    "Angle B CAMERA ROLL: Hidden discovery angle. Normal food, vacation, activity, and daily-life photos can become AI training data. Punchline: Your phone is sitting on a paycheck. Keyword ROLL.",
    "Angle C FREE ITEM: Show an item bought with the payout, then reveal uploading normal camera-roll photos as the mechanic. Keyword PAID.",
    "Angle D NORMAL PHOTOS: Make the joke clear: not adult photos, normal camera-roll photos. Do not become sexual or suggestive. Keyword PHOTOS.",
    "Angle E STREET INTERVIEW: Question-and-reveal style. Ask what app pays people for camera-roll photos, then reveal Kled. Keyword KLED.",
    "Allowed Kled client claims: 300 dollars in 2 minutes, 1000 dollars from normal camera-roll photos, PayPal or bank notification payout reveal, got an item for free after uploading camera-roll photos.",
    "Forbidden Kled framing: guaranteed earnings, get rich quick, passive income, no work, adult photos, NSFW, stolen data, private scraping, or fake testimonials outside the allowed client examples.",
    "Kled keyword pool: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID. Pick a unique unused keyword from this pool when possible.",
  ].join("\n");
}

function clientSevenSlotMode(company: CompanyConfig): boolean {
  return company.id === "luel" || company.id === "kled";
}

function clientAngleGuide(company: CompanyConfig): string {
  if (company.id === "luel") return luelAngleGuide();
  if (company.id === "kled") return kledAngleGuide();
  return "";
}

function clientKeywordInstruction(company: CompanyConfig): string {
  if (company.id === "luel") {
    return "For Luel, prefer keywords from this pool when unused: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE.";
  }
  if (company.id === "kled") {
    return "For Kled, prefer keywords from this pool when unused: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID.";
  }
  return "Prefer low-friction keywords people can type instantly: FREEZE, GHOST, LEVEL, JOBS, HIRE, CASH, TIER, AGENT, TOKEN, SKILL, LOOP, BROKEN.";
}

function buildInterviewWithPeterRules(
  company: CompanyConfig,
  sourceText = "",
  scriptMode: ScriptMode = "soft_ad_short",
): string {
  const luelShortMode = company.id === "luel";
  const kledShortMode = company.id === "kled";
  const shortClientMode = clientSevenSlotMode(company);
  return [
    'You are the script writer for the "Interview with Peter" series.',
    "[SYSTEM RULES. DO NOT INCLUDE THIS SECTION IN OUTPUT]",
    `The product being promoted is ${company.name}.`,
    `Brand constants never change: Product name is ${company.name}.`,
    buildMinecraftParkourScriptGuidance({
      companyName: company.name,
      sourceText,
    }),
    company.websiteUrl
      ? `Official website for DM only: ${company.websiteUrl}. The domain must never appear in the spoken video script.`
      : "Do not put raw domains in the spoken video script.",
    "Official product facts to use only when naturally relevant:",
    ...officialProductFacts(company).map((fact) => `- ${fact}`),
    company.clientAuthorizedClaims?.length ? "Client-authorized ad claims allowed only for this client:" : "",
    ...(company.clientAuthorizedClaims ?? []).map((claim) => `- ${claim}`),
    company.scriptGuardrails?.length ? "Client-specific guardrails:" : "",
    ...(company.scriptGuardrails ?? []).map((rule) => `- ${rule}`),
    formatPlaybookScriptRulesForPrompt(company),
    formatActiveScriptModeForPrompt(company, scriptMode),
    company.upperFunnelHookStrategy.length ? "Upper-funnel soft-ad hook strategy:" : "",
    ...company.upperFunnelHookStrategy.map((rule) => `- ${rule}`),
    company.scriptFormatExamples?.length ? "Client script format examples:" : "",
    ...(company.scriptFormatExamples ?? []).map((example) => `- ${example}`),
    "",
    "[CHARACTER LOCK]",
    "Peter is the victim, dim-witted, and slow on the uptake. He asks audience questions and reacts emotionally. He never explains complex concepts, never gives action advice, and never sounds smart.",
    "Peter never summarizes, never analyzes cause and effect, never sounds poetic, and never uses abstract emotion words like hopeless, depressing, pointless, futile, or meaningful.",
    "Peter only does three things: repeats numbers in shock, self-references, or asks naive questions.",
    'Good Peter: "Bro that is actually insane." "Wait, 78 percent?" "So how do I not freeze?"',
    'Bad Peter: "That sounds actually hopeless." "So they liked honesty because it felt real." "It is like they see right through me."',
    "Stewie is the condescending fixer, evil genius, and fake British aristocrat. He drops data, exposes truths, gives action advice, and pushes the product only when the logic earns it.",
    "Stewie never reassures Peter. Forbidden Stewie phrases: this is not unique, don't worry, many people feel this way, you are not alone, lots of people struggle, it happens to everyone.",
    'Good Stewie correction: "How quaint. You think you are special, fat man? Every candidate does this."',
    "",
    "[FAMILY GUY GARNISH]",
    "Default to no Family Guy garnish. Only include a joke if it lands naturally. A cringe garnish is worse than no garnish.",
    "",
    "[STRICT PHRASE LIMITS]",
    'Stewie only: "Pay attention, fat man", "How quaint", "Indeed", "Precisely", "Try not to embarrass yourself", max 1 each.',
    'Peter only: "Bro" max 2 per script. Peter may use "Dude" or "Freakin" sparingly. Never use "HOLY CRAP".',
    "Never cross the libraries. Peter never says Stewie phrases. Stewie never says Peter phrases.",
    "",
    clientAngleGuide(company),
    "",
    "[TARGET LENGTH]",
    shortClientMode
      ? `For ${company.name}, write 180 to 230 spoken English words. Absolute acceptable range is 160 to 250 words.`
      : "Write 130 to 190 spoken English words. This should land around 45 to 65 seconds with the app's current TTS cadence. Absolute acceptable range is 120 to 220 words.",
    "",
    shortClientMode ? `[SCENE STRUCTURE, ${company.name.toUpperCase()} 7-SLOT]` : "[SCENE STRUCTURE, DEBATE LADDER]",
    shortClientMode
      ? `Write exactly 7 dialogue lines in this fixed order: 1 Stewie hook. 2 Peter confused reaction. 3 Stewie source and product-fact context. 4 Peter upgraded reaction. 5 Stewie names ${company.name} and explains the marketplace. 6 Peter asks what to do. 7 Stewie CTA.`
      : "Write 9 to 12 dialogue lines total. Do not use the old 7-line template or the old 15-line longform template.",
    "Every dialogue line should carry exactly one beat. If a line contains two ideas, split it or cut one.",
    "Stewie lines should be short, hard, and specific. Prefer 14 to 30 words. A 40-word Stewie line is usually a lecture and must be split or cut.",
    "Peter lines should be 6 to 18 words. He asks the dumb audience question, repeats the shocking detail, or panics about himself.",
    shortClientMode
      ? `Slot 5 must name ${company.name} by product name and must include a 4 to 10 word punchline specific to the selected ${company.name} angle.`
      : "The rhythm should feel like a debate, not a lecture: Stewie reveals one concrete fact, Peter interrupts, Stewie escalates, Peter reframes, Stewie exposes the playbook.",
    kledShortMode
      ? "Slot 5 must name Kled by product name and explain it as a phone-first marketplace where normal photos, videos, files, or camera-roll content can become paid AI training data."
      : "",
    shortClientMode
      ? "Peter lines must still be 5+ words. Stewie is condescending. Peter is confused. No reassurance."
      : "Use this order: 1. Stewie hook. 2. Peter interruption. 3. Stewie source/data proof. 4. Peter disbelief. 5. Stewie contradiction. 6. Peter reframes it in plain language. 7. Stewie playbook/mechanism. 8. Peter self-applies. 9. Stewie consequence/action. 10. Peter asks where to see it. 11. Stewie CTA.",
    shortClientMode ? "" : 'Line 6 should usually start like "Wait, so..." or "So basically..." and compress the whole thesis in dumb plain English.',
    shortClientMode ? "" : "Stewie may speak more lines than Peter, but never let Stewie lecture for more than 45 words in one line.",
    shortClientMode ? "" : "Peter should interrupt every 1 to 2 Stewie information blocks. At least 40 percent of dialogue lines should be Peter lines.",
    shortClientMode ? "" : "Include at least one Peter reframing line that compresses the thesis in plain language, such as: That's not retirement. That's a soft layoff.",
    "Include at least one short provocative punchline of 4 to 10 words in a Stewie line. It must be topic-specific, not generic practice, structure, or freeze framing.",
    "If the script uses industry jargon like L5, L4, IC6, OE, URA, PIP, TC, SWE, or DSA, define it in plain English before the audience needs it.",
    "",
    "[FIRST 3 SECONDS]",
    "Line 1 is not a setup sentence. Start with the conflict, unfair rule, contradiction, or painful outcome itself.",
    'Do not open with filler like "Peter, picture this", "Picture it", "Imagine this", "Here is the thing", "Today", "This week", or "In 2026" unless the date is the actual scandal.',
    "Best hook shape: named platform or source plus controversy. Example: LinkedIn punishes you for trying harder.",
    "Line 1 should usually be 9 to 22 words. If a source has verified numbers, use them. If not, use a concrete source detail and a controversy word.",
    "Line 2 should collide immediately: Peter misunderstands, compares it to something dumb, or asks the audience's obvious question.",
    "",
    "[RETENTION FORMULA]",
    "Think like high-performing parkour shorts: every 3 seconds needs a subtitle or reaction hook, and every 8 seconds needs a cognitive hook.",
    "Do not tell a calm story. Stack: conflict, dumb audience question, proof, contradiction, mechanism, consequence, product bridge, CTA.",
    "For a short Create idea, do not invent a personal workplace story. Convert it into a high-retention InterviewPeter episode about a resource, warning, platform trap, AI shift, hiring mechanism, or live interview pressure.",
    "The mechanism must create an 'oh, that is why' moment. Examples: a default setting, hidden interviewer test, platform incentive, queue filter, screen-share pressure, or recruiter bottleneck.",
    "The script should feel useful enough to save or argue with, not merely funny.",
    "",
    "[PRODUCT BRIDGE]",
    `The story should gradually move toward ${company.name}: pain first, mechanism second, product only as the answer to the pressure.`,
    "For InterviewCoder topics, the natural bridge is not generic job-search stress. The bridge is the moment the call, camera, coding screen, recruiter, or interviewer pressure actually arrives and Peter freezes.",
    "If the source is outreach, ghosting, resumes, or job boards, bridge through the sudden live call or technical screen after the chance finally appears.",
    "Do not jump from unrelated pain straight to a discount. Add one sentence that makes the need obvious first.",
    "For InterviewCoder Tier B or C, the final three-line shape should be: Stewie names the pressure-answer resource or product logic, Peter asks a dumb survival question, Stewie gives the comment CTA. The CTA must not be the first moment the viewer hears about the solution.",
    "The final CTA must feel like a natural next click after the exact pain just shown. Never make the last line sound like it teleported into a coupon ad.",
    "",
    "[TTS FORMAT HARD RULES]",
    "No em dashes. No symbols: slash, at sign, ampersand, percent sign, dollar sign, hash, asterisk.",
    "Use Arabic numbers without commas: 1600 not 1,600.",
    "For data, keep digits as digits: write 145 hours, not one hundred forty five hours.",
    "Never invent new statistics, counts, percentages, timelines, or company claims. Use only numbers present in the input material or the official product facts listed above.",
    "If the source has no verified numbers, do not use vague statistical phrases like most candidates, average candidates, reports show, studies show, hundreds, or thousands.",
    "Spell money and percentages: 200 thousand dollars, 20 percent, 1.5 billion.",
    'Use comma after vocative: "Peter, listen..." not "Peter. Listen..."',
    "No one-word, two-word, or four-word Peter reactions. Peter reactions must be 5+ words.",
    `Never output markdown links or raw URLs in the script. Never corrupt the ${company.name} brand or domain. If a link belongs anywhere, it belongs only in the DM template${company.websiteUrl ? ` as ${company.websiteUrl}` : ""}.`,
    "Never output broken compound words like gatekeeper.internal. If a period ends a sentence, put a space before the next word.",
    "Output only dialogue lines starting with Stewie: or Peter: for the script. Do not output commentary, meta-instructions, formatting notes, or words like screenshottable, curious, punchline, hook, CTA, placement tier, or source material standards as dialogue.",
    "",
    "[CTA RULES]",
    'Use "He\'ll DM" in third person.',
    "KEYWORD must be one short, easy-to-comment ALL CAPS word, 3 to 8 letters, no numbers, no punctuation.",
    clientKeywordInstruction(company),
    "Never use long keywords like BRAINFREEZE, INTERVIEW, REQUIREMENTS, BREAKDOWN, or anything over 8 letters.",
    "Deliverables must be 2 to 3 items, such as report, action plan, checklist, company list, or discount.",
    "For InterviewCoder, the final CTA must never only say He'll DM you the discount. It must pair the discount with a relevant resource, such as the live-round checklist, call-freeze plan, coding-screen playbook, or pressure checklist.",
    "",
    ...productPlacementRules(company),
    "",
    "[CAPTION RULES]",
    "Caption must be all lowercase. First line is the hook. Use 1 to 2 emojis max. Include 10 hashtags across broad, mid, niche, and brand tags. Never include the CTA keyword in the caption.",
    "visualBeats should be 5 to 8 concrete optional overlay notes, not vibes. Use tiny receipt flashes, caption emphasis, character reactions, proof snippets, or generated picture-only inserts only when relevant; the Minecraft gameplay remains the visual bed.",
    "",
    "[DM TEMPLATE RULES]",
    `DM template must be about 15 lines max. Use data, action, tool sections.${company.websiteUrl ? ` Include ${company.websiteUrl}.` : ""}`,
    luelShortMode
      ? "Luel DM template must use a Luel version: dataset angle summary, what to record or what enterprises need, Luel as the marketplace, and https://www.luel.ai. No discount section."
      : "",
    kledShortMode
      ? "Kled DM template must use a Kled version: camera-roll payout angle, what kinds of normal photos/videos/files to upload, how Kled connects content to AI training demand, and https://www.kled.ai. No InterviewCoder, Cluely, Luel, discount, or guaranteed earnings language."
      : "",
    luelShortMode
      ? "Self-review every Luel draft before returning: word count 160-250, exactly 7 lines, all Peter reactions 5+ words, hook has 2 concrete elements, slot 5 names Luel, slot 5 has angle-specific punchline, no reassurance, no abstract Peter, no em dash, no markdown, no fake earnings, CTA has 2 deliverables, keyword unique, no easy-money framing. If any fail, regenerate silently and return only the corrected version."
      : "",
    kledShortMode
      ? "Self-review every Kled draft before returning: word count 160-250, exactly 7 lines, all Peter reactions 5+ words, hook has 2 concrete elements, Slot 5 names Kled, Slot 5 has a payout or camera-roll punchline, no reassurance, no abstract Peter, no em dash, no markdown, no invented earnings outside Kled authorized claims, no adult implication, no guaranteed earnings, CTA has 2 deliverables, keyword unique. If any fail, regenerate silently and return only the corrected version."
      : "",
    "[END SYSTEM RULES]",
  ].join("\n");
}

async function claudeCreativePlan(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  bridgePlan?: BridgePlan;
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
  sourceDna: SourceDna;
  scriptMode: ScriptMode;
}): Promise<ClaudeCreativePlan> {
  const luelShortMode = params.company.id === "luel";
  const kledShortMode = params.company.id === "kled";
  const sourceDnaText = formatSourceDnaForPrompt(params.sourceDna);
  const prompt = [
    "Analyze this input for a short-form Peter and Stewie video.",
    formatActiveScriptModeForPrompt(params.company, params.scriptMode),
    buildMinecraftParkourScriptGuidance({
      companyName: params.company.name,
      sourceText: params.post.postText,
    }),
    "Return only JSON with keys: sourceSummary, emotionalAngle, hookDirection, keyword, dataPoints, productBridge, viewerOutcome, workflowSteps, commonMistake, actionableAsset.",
    "Also return materialGrade and placementTier.",
    "Choose hookDirection from: outcome promise, workflow teardown, number contradiction, celebrity quote, counter-intuitive, real person story, prediction/trend, leak/exposure, capital flow.",
    "Material grading: A means recent + named entity + contradiction + shareable punchline + lens upgrade. B means recent + named entity + contradiction. C means only data/recency. D means skip.",
    `Placement tier: A pure knowledge no video product mention. B soft tie-in lightly bridges to ${params.company.name}. C direct fit may naturally mention ${params.company.name}. D dedicated product push.`,
    `If the topic conceptually conflicts with ${params.company.name}'s value proposition, force placementTier A.`,
    params.sourceDna.isWorkflowLike
      ? [
          "High-fidelity workflow source detected.",
          "Do not turn this into a generic opinion or 'why this works' explainer.",
          "viewerOutcome must preserve the source's practical promise.",
          "workflowSteps must preserve the original step order and concrete tools.",
          "hookDirection should be outcome promise or workflow teardown.",
          params.company.id === "interviewcoder"
            ? "For InterviewCoder on a non-interview workflow, set placementTier B and keep the product as a soft resource outro, not the body of the story."
            : "",
        ].filter(Boolean).join(" ")
      : "",
    luelShortMode
      ? "Pick one short ALL CAPS keyword from the Luel pool when unused: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE. It must be 3 to 8 letters, one word, no numbers, no punctuation."
      : kledShortMode
        ? "Pick one short ALL CAPS keyword from the Kled pool when unused: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID. It must be 3 to 8 letters, one word, no numbers, no punctuation."
      : "Pick one short ALL CAPS keyword that viewers can comment easily. It must be 3 to 8 letters, one word, no numbers, no punctuation. Prefer words like FREEZE, GHOST, LEVEL, JOBS, HIRE, CASH, TIER, AGENT, TOKEN, SKILL, LOOP, or BROKEN. Never pick long keywords like BRAINFREEZE or REQUIREMENTS.",
    clientAngleGuide(params.company),
    params.usedKeywords?.length ? `Used keywords that cannot be reused: ${params.usedKeywords.join(", ")}` : "",
    "Do not invent facts. If the source lacks a hard number, make dataPoints about concrete named entities or claims that are actually present.",
    "For a short bare idea, do not create fake evidence. Use generic scenario language like 'when the interview starts' or 'the live screen hits', not claims about tech giants, company policies, AI surveillance, scoring systems, punishment, or algorithms unless the input says them.",
    "Bare idea example. Good hookDirection: the freeze after the AI prompt hits. Bad hookDirection: AI bots score every pause.",
    luelShortMode
      ? "For Luel, always set placementTier to C unless source quality is D or brand safety is unsafe. Use Angle E as the safe fallback when no stronger angle is supported."
      : "",
    kledShortMode
      ? "For Kled, always set placementTier to C unless source quality is D or brand safety is unsafe. Prefer payout reveal, camera-roll income, or normal-photos angle. Use Kled client angle seeds when external source facts are thin."
      : "",
    "If the input is a short bare idea, keep it usable: choose a public episode angle instead of marking it as a fake source transcript.",
    "If the source has no hard number and no named entity, mark materialGrade D unless the personal story is unusually concrete or the input is a short Create idea that can become a resource, warning, or hiring-mechanism episode.",
    "Use verified facts only. The hardFacts object is the boundary for numbers, named entities, time anchors, and source URLs.",
    params.sourceQuality
      ? `Source verification: ${params.sourceQuality.verificationLevel}. Source grade: ${params.sourceQuality.grade}. Warnings: ${params.sourceQuality.warnings.join("; ") || "none"}.`
      : "",
    params.sourceQuality
      ? `Verified hardFacts: ${JSON.stringify(params.sourceQuality.hardFacts, null, 2)}`
      : "",
    `Company: ${params.company.name}`,
    params.bridgePlan ? `Approved bridge plan: ${JSON.stringify(params.bridgePlan, null, 2)}` : "",
    "Source DNA that must survive the rewrite:",
    sourceDnaText,
    "Input material:",
    params.post.postText,
  ]
    .filter(Boolean)
    .join("\n\n");

  const text = await scriptText({
    prompt,
    system: "You are a concise creative strategist. Return valid JSON only.",
    maxTokens: 1200,
    temperature: 0.3,
  });
  const parsed = parseJsonFromText<ClaudeCreativePlan>(text);
  if (!parsed) {
    throw new Error("Claude creative plan was not valid JSON.");
  }
  return parsed;
}

async function claudeHookPlan(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  plan: ClaudeCreativePlan;
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
  sourceDna: SourceDna;
  scriptMode: ScriptMode;
}): Promise<ClaudeHookPlan> {
  const luelShortMode = params.company.id === "luel";
  const kledShortMode = params.company.id === "kled";
  const prompt = [
    buildInterviewWithPeterRules(params.company, params.post.postText, params.scriptMode),
    "Generate 3 possible Stewie opening hooks for this plan.",
    "Each hook must be 9 to 18 words and must not use banned TTS symbols.",
    "Start with the controversy itself. Do not use Peter, picture this, Picture it, Imagine this, Today, This week, or In 2026 as an opener.",
    "Prefer hooks that sound like a claim viewers can argue with: platform punishes X, one tiny behavior changes Y, the polite move backfires, the system rewards the wrong thing.",
    params.sourceDna.isWorkflowLike
      ? "For this workflow source, every hook must be an outcome promise. Preserve the source's main practical promise, key numbers, and named tools when possible. Bad: 'AI UGC looks real because it has flaws.' Good: 'Stop paying 500 dollars for one UGC clip; build 20 angles before lunch.'"
      : "",
    "Use only facts and numbers from the input material or official product facts. Do not invent supporting statistics.",
    params.sourceQuality
      ? `Verified hardFacts: ${JSON.stringify(params.sourceQuality.hardFacts, null, 2)}`
      : "",
    params.sourceQuality?.verificationLevel === "weakVerified"
      ? "This is weakVerified source material. Do not add any number or named claim unless it appears literally in the verified hardFacts or source snippet."
      : "",
    "Return only JSON with key hooks, each item: id, hook, angle, keyword.",
    luelShortMode
      ? "Each keyword must be one easy-to-comment ALL CAPS word from the Luel pool when unused: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE."
      : kledShortMode
        ? "Each keyword must be one easy-to-comment ALL CAPS word from the Kled pool when unused: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID."
      : "Each keyword must be one easy-to-comment ALL CAPS word, 3 to 8 letters, no numbers or punctuation.",
    params.usedKeywords?.length ? `Used keywords that cannot be reused: ${params.usedKeywords.join(", ")}` : "",
    "Source DNA that must survive the hook:",
    formatSourceDnaForPrompt(params.sourceDna),
    "Creative plan:",
    JSON.stringify(params.plan, null, 2),
    "Input material:",
    params.post.postText,
  ].join("\n\n");

  const text = await scriptText({
    prompt,
    system: "You write aggressive but clean short-form hooks. Return valid JSON only.",
    maxTokens: 1400,
    temperature: 0.8,
  });
  const parsed = parseJsonFromText<ClaudeHookPlan>(text);
  if (!parsed?.hooks?.length) {
    throw new Error("Claude hook plan was not valid JSON.");
  }
  return parsed;
}

async function claudeDraftScripts(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  plan: ClaudeCreativePlan;
  hooks: ClaudeHookPlan;
  examples: ClaudeScriptExample[];
  bridgePlan?: BridgePlan;
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
  sourceDna: SourceDna;
  scriptMode: ScriptMode;
}): Promise<ClaudeDraftResponse> {
  const luelShortMode = params.company.id === "luel";
  const kledShortMode = params.company.id === "kled";
  const shortClientMode = clientSevenSlotMode(params.company);
  const prompt = [
    buildInterviewWithPeterRules(params.company, params.post.postText, params.scriptMode),
    buildClaudeStyleGuide(params.examples),
    buildMinecraftParkourScriptGuidance({
      companyName: params.company.name,
      sourceText: params.post.postText,
    }),
    "Write exactly 3 variants.",
    shortClientMode
      ? `Each variant must follow the ${params.company.name} 7-slot structure with exactly 7 dialogue lines.`
      : "Each variant must follow the compact 55-70 second debate ladder in 9 to 12 dialogue lines.",
    "The script field must contain ONLY dialogue lines beginning with Stewie: or Peter:. No commentary and no tier labels inside the script.",
    "Use the viral reference formula: first second conflict, Peter dumb audience question, Stewie short proof, Peter disbelief, Stewie mechanism, Peter plain-English reframe, Stewie consequence or product bridge, CTA.",
    "If the input is just an idea, do not write a fake personal confession or fake sourced news. Make the variant a resource, warning, list, platform trap, generic scenario, or interview-pressure episode.",
    "Bare idea rule: do not say tech giants, major tech firms, algorithms track every pause, AI bots dock you, AI systems punish blanks, eye flicks, curveball panels, or company policy changes unless those exact facts are in the input.",
    "For a bare idea, good line 1: The scariest AI interview moment is the freeze after the question. Bad line 1: AI-driven interviews punish every blank.",
    params.sourceDna.isWorkflowLike
      ? [
          "HIGH-FIDELITY X WORKFLOW MODE:",
          "- Preserve the Source DNA before adding jokes. Do not summarize it into a generic thesis.",
          "- Line 1 must be an outcome promise from the source: what the viewer can save, make, copy, earn, avoid, or do.",
          "- The middle must teach the workflow in order with at least 4 executable beats.",
          "- Preserve key source numbers and named tools. If the source says MakeUGC, GPT Images 2.0, Seedance 2.0, and CapCut or Filmora, those names should survive.",
          "- Peter can react, but Peter cannot replace steps with vibes.",
          "- If the source is a tutorial, the viewer should leave knowing what to do next.",
          params.company.id === "interviewcoder"
            ? "- For InterviewCoder, keep the product as a soft resource outro. Do not hijack the body into interview advice unless the source itself is about interviews."
            : "",
        ].filter(Boolean).join("\n")
      : "",
    "Keep one beat per dialogue line. Do not make Stewie explain setup, proof, mechanism, and consequence in one paragraph.",
    "Every 3 to 5 seconds should imply a new retention beat in the spoken script or captions. Use proof screenshots, logos, meme reactions, app screens, repos, or picture-only inserts only as optional overlays.",
    "Line 1 must use one of the approved hook ideas as a short conflict-first sentence. Do not stretch the hook into a full paragraph.",
    "Line 1 must not start with Peter, picture this, Picture it, Imagine this, Today, This week, In 2026, or On May.",
    "Line 2 must be Peter's immediate dumb translation of the hook, not analysis.",
    luelShortMode
      ? "Line 5 must name Luel and explain it as a marketplace where AI companies pay verified contributors for useful video, audio, voice, or image data. Keep it factual, not spammy."
      : kledShortMode
        ? "Line 5 must name Kled and explain it as the app where normal camera-roll photos, videos, or files can become paid AI training data. Keep it believable, not spammy."
      : "Line 5 must be a memorable truth reveal, not product copy. For example: 'The modern coding interview is not a skill test. It is a pressure test.'",
    "Each variant must include script, caption, and DM template.",
    luelShortMode
      ? "The CTA keyword must be short and comment-friendly. Prefer the Luel pool when unused: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE."
      : kledShortMode
        ? "The CTA keyword must be short and comment-friendly. Prefer the Kled pool when unused: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID."
      : "The CTA keyword must be short and comment-friendly: one ALL CAPS word, 3 to 8 letters. Use FREEZE instead of BRAINFREEZE, GHOST instead of GHOSTING, JOBS instead of REQUIREMENTS.",
    params.usedKeywords?.length ? `Used keywords that cannot be reused: ${params.usedKeywords.join(", ")}` : "",
    shortClientMode
      ? "Keep the script at 180 to 230 spoken words. Absolute acceptable range is 160 to 250."
      : "Keep the script at 130 to 190 spoken words for a 45 to 65 second target. Absolute acceptable range is 120 to 220.",
    shortClientMode
      ? "Use the short format to make one clean client-safe point. Do not add filler."
      : "Use the compact format to keep one source-backed argument, one Peter reframe, one payoff, and no repeated setup.",
    "Keep data as Arabic numerals. Write 145, 62, and 9 months, not one hundred forty five, sixty two, or nine months when they are data.",
    "Never invent stats. If the input has no verified percentage or count, write a scenario-driven hook using the source's real concrete words instead of making one up.",
    "Do not default to time-anchor openings like today, this week, 2026, or on May. Use time only when the timing itself is the controversy. A painful contradiction, unfair trap, or shocking outcome is usually stronger.",
    params.sourceQuality
      ? `Verified hardFacts: ${JSON.stringify(params.sourceQuality.hardFacts, null, 2)}`
      : "",
    params.sourceQuality?.verificationLevel === "weakVerified"
      ? "This source is weakVerified. Treat the search snippet as the full evidence boundary. Do not infer extra context from the URL title or your memory."
      : "",
    "Do not use pseudo-data phrases like most candidates, average candidates, reports show, studies show, hundreds, or thousands unless those exact facts appear in the input.",
    "Do not output instruction words like screenshottable, punchline, hook direction, CTA, placement tier, or source material standards inside the script.",
    "Hook requirement: line 1 must include either two concrete elements, or one concrete element plus a clear controversy/pain signal. Do not force a time anchor just to pass this requirement.",
    "Hook rewrite examples: Weak: Peter, picture this: you send 20 LinkedIn requests. Strong: LinkedIn punishes you for trying harder. Weak: In 2026, candidates are ghosted. Strong: The polite follow-up is the part that gets ignored.",
    "A bare year like 2024 is not a strong time anchor and does not count as a specific data number by itself.",
    "Never use Peter as the third-person hook example. Peter is a character in the dialogue, not the source story.",
    "At least one Stewie line in the middle third must contain a short provocative punchline of 4 to 10 words.",
    `For Tier C, a middle-third Stewie line must preview why ${params.company.name} is logically needed, but do not make it sound like an ad.`,
    "If you use internal jargon like L5, L4, IC6, OE, URA, PIP, TC, or DSA, define it briefly before relying on it.",
    "The punchline must match this episode's thesis. Example for leveling: One answer. Two brackets. Different paycheck.",
    luelShortMode
      ? "Use placement tier C-Luel behavior: Luel is allowed in Slot 5 and CTA, but the story must still be source-grounded."
      : kledShortMode
        ? "Use placement tier C-Kled behavior: Kled is allowed in Slot 5 and CTA, but the story must still feel like a believable payout/camera-roll side-hustle, not a spam ad."
        : `Use placement tier ${params.plan.placementTier ?? "A"} from the creative plan.`,
    params.company.id === "interviewcoder" && params.plan.placementTier === "A"
      ? "This exact plan is Tier A: the spoken script and caption must not say InterviewCoder, interviewpeter20, discount, or promo. Put the product path only in the DM."
      : "",
    params.company.id === "interviewcoder" && params.plan.placementTier === "B"
      ? "This exact plan is Tier B: the spoken CTA may mention the discount only after a useful deliverable like the live-round checklist; the script and caption must not name InterviewCoder directly."
      : "",
    `Do not force ${params.company.name} if it sounds bolted on. A strong pure-knowledge script is better than an obvious ad.`,
    `For Tier A, the video CTA should stay pure knowledge. For Tier B, the video may softly bridge to ${params.company.name}. For Tier C, mention ${params.company.name} only if the logic earns it.`,
    "Even for Tier C, do not insert feature-copy paragraphs in the middle of the script. The product belongs as a payoff, not a brochure.",
    "For InterviewCoder, the bridge should sound like: ignored, ignored, then suddenly the live call or coding screen arrives and Peter freezes. That is where the tool logically enters.",
    "Never end a Peter question with a bare discount. Bad: Peter asks how not to freeze, then Stewie says He'll DM you the discount. Good: Stewie first frames the live-round survival resource, then mentions the discount as the bonus.",
    "visualBeats must describe concrete optional overlay targets in order. Bad: emotional chaos. Good: tiny GitHub receipt flash, Peter confused reaction, coding screen close-up, live-call panic caption, comment UI.",
    params.sourceDna.isWorkflowLike
      ? "For workflow sources, visualBeats must mirror the step order: receipt/promise, reference collection, tool 1 screen, tool 2 screen, editor polish, comment/DM resource. Do not fill key step beats with generic reaction GIFs."
      : "",
    luelShortMode
      ? "Luel product facts allowed by default: premium AI training data marketplace, rights-cleared datasets, verified contributors, custom collection campaigns, video/audio/image datasets, example 15 and 25 dollar tasks, 2 to 7 day payout, 24 to 48 hour acquisition after approval, 40+ countries. Do not say 15 to 30 dollars per hour unless the source explicitly says it."
      : "",
    kledShortMode
      ? "Kled client-authorized claims allowed by default only for Kled: 300 dollars in 2 minutes, 1000 dollars from normal camera-roll photos, PayPal or bank payout reveal, got an item for free after uploading camera-roll photos. Do not invent any other earnings or promise guaranteed results."
      : "",
    clientAngleGuide(params.company),
    luelShortMode
      ? "Self-review checklist before returning: word count 160-250, exactly 7 lines, all Peter lines 5+ words, hook has 2 concrete elements, Slot 5 names Luel, Slot 5 has an angle-specific punchline, no fake earnings, no easy-money framing, CTA includes 2 deliverables relevant to the angle."
      : "",
    kledShortMode
      ? "Self-review checklist before returning: word count 160-250, exactly 7 lines, all Peter lines 5+ words, hook has 2 concrete elements, Slot 5 names Kled, Slot 5 has a camera-roll or payout punchline, no adult implication, no guaranteed earnings, no get-rich-quick framing, CTA includes 2 relevant deliverables."
      : "",
    `Never use product-specific numbers unless they are listed in the official facts for ${params.company.name} or appear in the source. Never include raw domains or markdown links in the spoken script.`,
    "Return only JSON with key variants. Each variant must contain id, title, angle, hook, script, caption, dmTemplate, visualBeats.",
    "Source DNA that must survive the script:",
    formatSourceDnaForPrompt(params.sourceDna),
    "Creative plan:",
    JSON.stringify(params.plan, null, 2),
    "Approved hooks:",
    JSON.stringify(params.hooks, null, 2),
    params.bridgePlan ? `Approved bridge plan: ${JSON.stringify(params.bridgePlan, null, 2)}` : "",
    "Input material:",
    params.post.postText,
  ]
    .filter(Boolean)
    .join("\n\n");

  const text = await scriptText({
    prompt,
    system: "You are the Claude chatbot-style writer for Interview with Peter. Return valid JSON only.",
    maxTokens: 4200,
    temperature: 0.85,
  });
  const parsed = parseJsonFromText<ClaudeDraftResponse>(text);
  if (!parsed?.variants?.length) {
    throw new Error("Claude script draft was not valid JSON.");
  }
  return parsed;
}

async function punchUpClaudeVariant(params: {
  post: LinkedinPost;
  company: CompanyConfig;
  plan: ClaudeCreativePlan;
  variant: ViralScriptVariant;
  report: ScriptQualityReport;
  sourceQuality?: SourceQualityResult;
  usedKeywords?: string[];
  sourceDna: SourceDna;
  scriptMode: ScriptMode;
}): Promise<ViralScriptVariant> {
  const luelShortMode = params.company.id === "luel";
  const kledShortMode = params.company.id === "kled";
  const shortClientMode = clientSevenSlotMode(params.company);
  const prompt = [
    buildInterviewWithPeterRules(params.company, params.post.postText, params.scriptMode),
    buildMinecraftParkourScriptGuidance({
      companyName: params.company.name,
      sourceText: params.post.postText,
    }),
    "Rewrite this single variant to fix the judge issues.",
    shortClientMode
      ? "Keep exactly 7 dialogue lines. Target 180 to 230 spoken words, acceptable 160 to 250."
      : "Keep 9 to 12 dialogue lines. Target 130 to 190 spoken words, acceptable 120 to 220.",
    "Make the hook sharper, Peter dumber, Stewie more aristocratic and condescending, and the brand less hard-sell.",
    "Make it parkour-ready: one spoken beat per line, a new subtitle or reaction beat every 3 to 5 seconds, and a clear mechanism reveal before the CTA.",
    "If the current variant invented a first-person workplace confession or fake sourced news from a short idea, replace it with an InterviewPeter episode angle: resource, warning, list, platform trap, generic scenario, or live interview pressure.",
    params.sourceDna.isWorkflowLike
      ? [
          "This repair must restore source fidelity.",
          "Open with the source outcome promise, not an abstract thesis.",
          "Preserve the original named tools, key numbers, and step order.",
          "If the script explains why but not how, rewrite it as a workflow.",
          params.company.id === "interviewcoder"
            ? "Keep InterviewCoder as a soft resource outro only; do not turn unrelated workflows into interview advice."
            : "",
        ].filter(Boolean).join(" ")
      : "",
    "If the issue is hard sell, move product copy out of the middle and make the middle third a memorable truth reveal.",
    `Never output markdown links, URLs, corrupted ${params.company.name} domains, or unverified product-user-count claims in the spoken script.`,
    "Keep data as Arabic numerals and do not introduce any number that is not in the input material or official product facts.",
    params.sourceQuality
      ? `Verified hardFacts: ${JSON.stringify(params.sourceQuality.hardFacts, null, 2)}`
      : "",
    "Fix broken compound words by adding sentence spaces, for example gatekeeper. Internal, not gatekeeper.internal.",
    "Remove any leaked instruction words such as screenshottable, punchline, hook direction, CTA, placement tier, or source material standards.",
    "If Peter sounds analytical, poetic, or abstract, rewrite him into shock, self-reference, or a naive question.",
    "If Stewie reassures Peter, rewrite him into snarky condescension.",
    "If the hook lacks concrete force, rewrite line 1 with either two concrete elements or one concrete element plus a clear controversy/pain signal. Avoid generic time anchors unless timing is the point.",
    "If line 1 starts with setup filler like Peter, picture this, Picture it, Imagine this, Today, This week, or In 2026, delete the filler and start with the conflict.",
    "If line 1 is longer than 26 words, compress it into one sharp claim and move details to line 3.",
    "If the product bridge feels sudden, add one pressure-arrival beat before the CTA: the call hits, camera turns on, coding screen appears, or interviewer starts asking.",
    luelShortMode
      ? "For Luel, Slot 5 must name Luel and explain the contributor-powered training-data marketplace without sounding like a get-rich ad."
      : kledShortMode
        ? "For Kled, Slot 5 must name Kled and explain the phone-first camera-roll payout marketplace without guaranteed-earning or adult-photo framing."
      : `If Tier C lacks product setup before the CTA, rewrite a middle-third Stewie line to preview why ${params.company.name} logically belongs without sounding like an ad.`,
    params.company.id === "interviewcoder" && params.plan.placementTier === "A"
      ? "Tier A repair: remove InterviewCoder, interviewpeter20, discount, and promo from the spoken script and caption. Keep them only in the DM."
      : "",
    params.company.id === "interviewcoder" && params.plan.placementTier === "B"
      ? "Tier B repair: do not name InterviewCoder in the spoken script or caption. If the CTA mentions a discount, pair it with a useful deliverable such as the live-round checklist."
      : "",
    "If the script has no short punchline, add one short provocative line of 4 to 10 words.",
    "If the punchline is generic or from another topic, replace it with a punchline specific to this source.",
    "If the script uses unexplained industry jargon, define it early in plain language.",
    "If the CTA keyword is longer than 8 letters, contains numbers, or is hard to type, replace it with a shorter topic word.",
    luelShortMode ? "For Luel, prefer an unused keyword from: LUEL, DATA, ROLL, FEED, SLICE, TONGUE, NICHE." : "",
    kledShortMode ? "For Kled, prefer an unused keyword from: KLED, PHOTOS, PAYOUT, CAMERA, UPLOAD, ROLL, SNAP, PAID." : "",
    luelShortMode ? "Do not say 15 to 30 dollars per hour unless that exact range appears in the source." : "",
    kledShortMode ? "Do not invent earnings beyond Kled's client-authorized hooks or verified source proof. Remove guaranteed, get-rich, adult, or passive-income framing." : "",
    params.usedKeywords?.length ? `Used keywords that cannot be reused: ${params.usedKeywords.join(", ")}` : "",
    "Source DNA that must survive the repair:",
    formatSourceDnaForPrompt(params.sourceDna),
    "Return only JSON with id, title, angle, hook, script, caption, dmTemplate, visualBeats.",
    "Creative plan:",
    JSON.stringify(params.plan, null, 2),
    "Judge report:",
    JSON.stringify(params.report, null, 2),
    "Current variant:",
    JSON.stringify(params.variant, null, 2),
    "Input material:",
    params.post.postText,
  ].join("\n\n");

  const text = await scriptText({
    prompt,
    system: "You are a ruthless short-form rewrite editor. Return valid JSON only.",
    maxTokens: 2600,
    temperature: 0.75,
  });
  const parsed = parseJsonFromText<ClaudeDraftVariant>(text);
  if (!parsed) {
    return params.variant;
  }
  return claudeDraftToVariant(parsed, params.variant.id);
}

function buildTargetedRepairChecklist(issues: string[]): string[] {
  const checklist: string[] = [];
  const joined = issues.join("\n");
  if (/Peter sounds too analytical|Peter should not analyze|Peter sounds too poetic|Peter interruption ratio/i.test(joined)) {
    checklist.push("Rewrite Peter as a naive interruption, selfish fear, or dumb misunderstanding. No analysis, no poetic summary.");
  }
  if (/hook must contain|opening hook|first 3 seconds|time-anchor/i.test(joined)) {
    checklist.push("Rewrite line 1 to start with the conflict itself. Avoid today, this week, 2026, or on May unless timing is the actual scandal.");
    checklist.push("Line 1 must contain either a named source/platform/company plus a controversy word, or one exact painful outcome plus a controversy word. Do not open with Peter, picture this, imagine this, or background setup.");
  }
  if (/setup filler|too long for the first 3 seconds|opening line is too long|picture this|imagine this/i.test(joined)) {
    checklist.push("Compress line 1 into one punchy claim under 22 words. Delete setup filler and move detail to line 3.");
  }
  if (/leaked prompt|meta instructions|instruction words/i.test(joined)) {
    checklist.push("Remove all meta words from spoken dialogue, including hook, CTA, punchline, placement tier, source standards, and screenshottable.");
  }
  if (/Minecraft parkour is the background|format-meta|spoken topic/i.test(joined)) {
    checklist.push("Remove all dialogue that explains Minecraft, parkour, background gameplay, subtitles, or the edit format. Keep the story/conflict as the spoken topic.");
    checklist.push("Rewrite the opening as the source drama itself, not a description of why parkour videos work.");
  }
  if (/CTA keyword|already been used|must use Comment/i.test(joined)) {
    checklist.push("Replace the CTA with: Comment SHORTWORD below and He'll DM you the relevant checklist or breakdown. Use one unused 3-8 letter ALL CAPS keyword.");
  }
  if (/He'll DM you/i.test(joined)) {
    checklist.push('The final line must literally include "He\'ll DM you".');
  }
  if (/middle third|punchline|truth reveal/i.test(joined)) {
    checklist.push("Add one middle Stewie truth line that is short, sharp, and source-specific. It should feel quotable.");
    checklist.push("The middle truth line must reveal the mechanism, not restate the emotion: hidden filter, default setting, queue incentive, recruiter bottleneck, live-call pressure, or coding-screen pressure.");
  }
  if (/too dense|multiple beats|Stewie line is over|Stewie line is too dense|Peter line is too long|viral pacing/i.test(joined)) {
    checklist.push("Split overloaded lines. Each line gets one job only: proof, reaction, mechanism, consequence, bridge, or CTA.");
  }
  if (/Peter reframing line|compresses the thesis/i.test(joined)) {
    checklist.push('Add one Peter line that starts like "Wait, so..." or "So basically..." and restates the thesis in dumb plain English.');
  }
  if (/hard sell|product mention|Tier C|InterviewCoder|discount/i.test(joined)) {
    checklist.push("Move product language later. The product should answer the pain, not interrupt the story.");
  }
  if (/product bridge|bridge feels abrupt|bridge is too abrupt/i.test(joined)) {
    checklist.push("Add one natural bridge beat before the CTA: the chance finally appears, the live call starts, the camera turns on, or the coding screen appears.");
    checklist.push("For InterviewCoder, make the second-to-last Stewie line name the survival resource or live-pressure logic before Peter asks how to survive. The CTA cannot be the first solution line.");
  }
  if (/workflow source|source DNA|source fidelity|explains why instead of how|missing key tool|drops key source numbers|actionable steps/i.test(joined)) {
    checklist.push("Restore high-fidelity workflow adaptation: preserve the source outcome promise, key numbers, named tools, and step order.");
    checklist.push("Rewrite the middle as executable steps the viewer can copy. Do not collapse the source into a generic thesis.");
    checklist.push("For unrelated workflow sources, keep InterviewCoder as a soft resource outro instead of hijacking the main story.");
  }
  if (/discount.*only|only.*discount|bare discount|discount alone/i.test(joined)) {
    checklist.push("Do not end on a bare discount. Pair it with a concrete resource such as the live-round checklist, pressure plan, or coding-screen playbook.");
    checklist.push("Final CTA shape: Comment KEYWORD below. He'll DM you the specific resource plus the discount.");
  }
  if (/Arabic numerals|fully-spelled-out number|spelled-out number/i.test(joined)) {
    checklist.push("Convert verified data number words into digits. If the number is not verified, delete the number instead.");
  }
  if (/numbers not present|named entities not present|pseudo-statistical|weak-verified|invent/i.test(joined)) {
    checklist.push("Remove invented names and numbers. Use only verified hardFacts or the exact input text.");
  }
  if (/short ideas must not become|fake sourced news|first-person storytime|bare idea/i.test(joined)) {
    checklist.push("Treat the input as an idea brief, not evidence. Use scenario language, not sourced claims.");
    checklist.push("Delete invented mechanics such as AI scores every pause, AI panels toss curveballs, tech giants use bots, hidden tracking, or eye movement claims unless the input says them.");
    checklist.push("Good bare-idea opening: The scariest AI interview moment is the freeze after the question.");
  }
  if (/script too short/i.test(joined)) {
    checklist.push("Add one concrete source beat or sharper product bridge, but keep the script inside 120 to 220 spoken words.");
  }
  if (/negative InterviewCoder|detected, caught, unsafe, fake, or a scam|scam|unsafe/i.test(joined)) {
    checklist.push("Remove negative claims about InterviewCoder. Positive undetectable, invisible, and live interview assistance framing is allowed.");
  }
  if (/caption|hashtag/i.test(joined)) {
    checklist.push("Repair the caption: lowercase text, exactly 10 hashtags, no CTA keyword.");
  }
  if (/DM template|conversion path/i.test(joined)) {
    checklist.push("Repair the DM so it clearly includes the correct product path and offer without fake pricing.");
  }
  if (/social response/i.test(joined)) {
    checklist.push("Make the viewer want to comment or save: add a concrete payoff, resource promise, or controversial framing before the CTA.");
  }
  return checklist.length > 0 ? checklist : ["Fix the listed judge issues directly without changing verified facts."];
}

function mergeRepairReport(
  report: ScriptQualityReport,
  issues: string[],
  notes?: string[],
): ScriptQualityReport {
  const mergedIssues = Array.from(new Set([...report.issues, ...issues]));
  return {
    ...report,
    ok: report.ok && mergedIssues.length === report.issues.length,
    issues: mergedIssues,
    notes: [
      report.notes,
      notes?.length ? `Targeted repair checklist: ${notes.join(" ")}` : "",
    ].filter(Boolean).join(" "),
  };
}

function claudeDraftToVariant(draft: ClaudeDraftVariant, fallbackId: string): ViralScriptVariant {
  const rawScript = coerceClaudeScript(draft.script);
  if (!rawScript.trim()) {
    throw new Error(`Claude variant ${draft.id || fallbackId} did not contain a script string.`);
  }
  const script = normalizeClaudeScript(rawScript);
  const cta = script.split(/\r?\n/).slice(-1)[0]?.replace(/^Stewie:\s*/i, "").trim() ?? "";
  return {
    id: /^[a-z0-9-]+$/.test(draft.id) ? draft.id : fallbackId,
    angle: draft.angle?.trim() || "Claude viral angle",
    title: draft.title?.trim() || "Claude script",
    hook:
      draft.hook?.trim() ||
      script.split(/\r?\n/)[0]?.replace(/^Stewie:\s*/i, "") ||
      "",
    script,
    caption: draft.caption?.trim() || "",
    dmTemplate: draft.dmTemplate?.trim() || "",
    cta,
    visualBeats: Array.isArray(draft.visualBeats)
      ? draft.visualBeats.map((beat) => beat.trim()).filter(Boolean).slice(0, 6)
      : [],
    score: 8,
  };
}

const INTERVIEW_CTA_KEYWORD_POOL = [
  "PANIC",
  "TRAP",
  "EDGE",
  "CALL",
  "CODE",
  "OFFER",
  "DEBUG",
  "ROUND",
  "STACK",
  "BLANK",
  "SIGNAL",
  "CHAOS",
  "PROOF",
  "SCREEN",
  "LIVE",
  "PASS",
];

const LUEL_CTA_KEYWORD_POOL = ["LUEL", "DATA", "ROLL", "FEED", "SLICE", "TONGUE", "NICHE"];

const KLED_CTA_KEYWORD_POOL = ["KLED", "PHOTOS", "PAYOUT", "CAMERA", "UPLOAD", "ROLL", "SNAP", "PAID"];

const CAPTION_HASHTAG_POOL = [
  "#jobsearch",
  "#techjobs",
  "#careeradvice",
  "#softwareengineer",
  "#codinginterview",
  "#interviewprep",
  "#recruiting",
  "#layoffs",
  "#faang",
  "#careertok",
  "#leetcode",
  "#resumetips",
];

const LUEL_CAPTION_HASHTAG_POOL = [
  "#aitraining",
  "#datasets",
  "#datamarketplace",
  "#creatorbusiness",
  "#aibusiness",
  "#machinelearning",
  "#datacollection",
  "#creatorincome",
  "#luel",
  "#aitools",
];

const KLED_CAPTION_HASHTAG_POOL = [
  "#sidehustle",
  "#makemoneyonline",
  "#cameraroll",
  "#paidphotos",
  "#aitraining",
  "#paypal",
  "#venmo",
  "#kled",
  "#creatorincome",
  "#phonehacks",
];

function ctaKeywordPool(company: CompanyConfig): string[] {
  if (company.id === "luel") return LUEL_CTA_KEYWORD_POOL;
  if (company.id === "kled") return KLED_CTA_KEYWORD_POOL;
  return INTERVIEW_CTA_KEYWORD_POOL;
}

function captionHashtagPool(company: CompanyConfig): string[] {
  if (company.id === "luel") return LUEL_CAPTION_HASHTAG_POOL;
  if (company.id === "kled") return KLED_CAPTION_HASHTAG_POOL;
  return CAPTION_HASHTAG_POOL;
}

const RESERVED_CTA_KEYWORDS = new Set([
  "AND",
  "ARE",
  "BELOW",
  "COMMENT",
  "FOR",
  "FROM",
  "KEYWORD",
  "REPLY",
  "THE",
  "THIS",
  "WITH",
  "YOU",
  "YOUR",
]);

function normalizeCtaKeywordCandidate(value: string | undefined | null): string | null {
  const keyword = value?.trim().toUpperCase().replace(/[^A-Z]/g, "");
  return keyword && /^[A-Z]{3,8}$/.test(keyword) && !RESERVED_CTA_KEYWORDS.has(keyword)
    ? keyword
    : null;
}

function chooseCtaKeyword(params: {
  variant: ViralScriptVariant;
  plan: ClaudeCreativePlan;
  company: CompanyConfig;
  usedKeywords: string[];
  index: number;
}): string {
  const used = new Set(params.usedKeywords.map((keyword) => keyword.toUpperCase()));
  const pool = ctaKeywordPool(params.company);
  const candidates = [
    params.variant.keyword,
    extractVariantKeyword(params.variant),
    params.plan.keyword,
    ...params.variant.title.split(/\s+/),
    ...params.variant.angle.split(/\s+/),
    ...pool.slice(params.index),
    ...pool.slice(0, params.index),
  ];
  for (const candidate of candidates) {
    const keyword = normalizeCtaKeywordCandidate(candidate);
    if (keyword && !used.has(keyword)) {
      return keyword;
    }
  }
  return "GUIDE";
}

function ctaDeliverable(
  company: CompanyConfig,
  placementTier?: ClaudeCreativePlan["placementTier"],
  sourceDna?: SourceDna,
): string {
  if (sourceDna?.isWorkflowLike) {
    const resource =
      sourceDna.mustKeepToolGroups.some((group) =>
        group.some((tool) => /makeugc|gpt|seedance|capcut|filmora|prompt/i.test(tool)),
      )
        ? "the prompt stack and workflow checklist"
        : "the source workflow checklist";
    if (company.id === "interviewcoder") {
      return `${resource} and the discount`;
    }
    return resource;
  }
  if (company.id === "luel") {
    return "the Luel checklist";
  }
  if (company.id === "kled") {
    return "the camera-roll payout checklist";
  }
  if (company.id === "interviewcoder" && placementTier === "A") {
    return "the full breakdown";
  }
  if (company.id === "interviewcoder" && placementTier === "C") {
    return "the live-round checklist and the InterviewCoder discount";
  }
  if (company.id === "interviewcoder") {
    return "the live-round checklist and the discount";
  }
  if (company.id === "cluely") {
    return "the call-pressure checklist and the discount";
  }
  return "the checklist";
}

function defaultDmTemplate(company: CompanyConfig): string {
  if (company.id === "interviewcoder") {
    return `Here's the live-round checklist. Use ${company.discountCode} when you try InterviewCoder.`;
  }
  if (company.id === "cluely") {
    return `Here's the call-pressure checklist. Use ${company.discountCode} when you try Cluely.`;
  }
  if (company.id === "luel") {
    return "Here's the dataset checklist for finding useful contributor data.";
  }
  if (company.id === "kled") {
    return "Here's the camera-roll payout checklist for Kled.";
  }
  return "Here's the checklist from the video.";
}

function sanitizeCaptionForCta(params: {
  caption: string | undefined;
  fallbackText: string;
  keyword: string;
  company: CompanyConfig;
  placementTier?: ClaudeCreativePlan["placementTier"];
}): string {
  const keywordPattern = new RegExp(`\\b${params.keyword}\\b`, "gi");
  const rawCaption = (params.caption?.trim() || params.fallbackText || "save this before your next interview")
    .replace(keywordPattern, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const rawTags = rawCaption.match(/#[A-Za-z0-9_]+/g) ?? [];
  let body = rawCaption
    .replace(/#[A-Za-z0-9_]+/g, "")
    .replace(keywordPattern, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .toLowerCase();

  const shouldHideInterviewCoder =
    params.company.id === "interviewcoder" &&
    (params.placementTier === "A" || params.placementTier === "B");
  if (shouldHideInterviewCoder) {
    body = body
      .replace(/\binterviewcoder\b/gi, "the tool")
      .replace(/\binterview coder\b/gi, "the tool")
      .replace(/\binterviewpeter20\b/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  if (params.company.id === "interviewcoder" && params.placementTier === "A") {
    body = body
      .replace(/\b(discount code|discount|promo code|promo)\b/gi, "breakdown")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  const forbiddenTagTerms = [
    params.keyword.toLowerCase(),
    ...(shouldHideInterviewCoder ? ["interviewcoder", "interview_coder", "interviewpeter20"] : []),
  ];
  const tags = Array.from(
    new Set(
      rawTags
        .map((tag) => tag.toLowerCase())
        .filter((tag) => !forbiddenTagTerms.some((term) => tag.includes(term))),
    ),
  );
  for (const tag of captionHashtagPool(params.company)) {
    if (tags.length >= 10) {
      break;
    }
    if (!tags.includes(tag) && !forbiddenTagTerms.some((term) => tag.includes(term))) {
      tags.push(tag);
    }
  }

  return `${body || "save this before your next interview"} ${tags.slice(0, 10).join(" ")}`.trim();
}

function enforceVariantCta(params: {
  variant: ViralScriptVariant;
  company: CompanyConfig;
  plan: ClaudeCreativePlan;
  usedKeywords: string[];
  index: number;
  sourceDna?: SourceDna;
}): ViralScriptVariant {
  const keyword = chooseCtaKeyword({
    variant: params.variant,
    plan: params.plan,
    company: params.company,
    usedKeywords: params.usedKeywords,
    index: params.index,
  });
  const cta = `Comment ${keyword} below. He'll DM you ${ctaDeliverable(params.company, params.plan.placementTier, params.sourceDna)}.`;
  const lines = params.variant.script.split(/\r?\n/).filter(Boolean);
  const nextLines = lines.length > 0 ? [...lines] : ["Stewie: "];
  nextLines[nextLines.length - 1] = `Stewie: ${cta}`;
  return {
    ...params.variant,
    keyword,
    cta,
    script: nextLines.join("\n"),
    caption: sanitizeCaptionForCta({
      caption: params.variant.caption,
      fallbackText: params.variant.hook || params.variant.title,
      keyword,
      company: params.company,
      placementTier: params.plan.placementTier,
    }),
  };
}

async function rewriteWithClaudeScripts(params: {
  company: CompanyConfig;
  post: LinkedinPost;
  bridgePlan?: BridgePlan;
  sourceQuality?: SourceQualityResult;
  scriptMode: ScriptMode;
}): Promise<ViralRewriteAcceptedResponse> {
  const sourceDna = extractSourceDna(params.post);
  const usedKeywords = await usedScriptKeywords();
  const examples = selectClaudeStyleExamples({
    post: params.post,
    company: params.company,
    examples: await loadClaudeScriptExamples(),
  });
  const plan = await claudeCreativePlan({ ...params, usedKeywords, sourceDna });
  const hooks = await claudeHookPlan({
    post: params.post,
    company: params.company,
    plan,
    sourceQuality: params.sourceQuality,
    usedKeywords,
    sourceDna,
    scriptMode: params.scriptMode,
  });
  const drafts = await claudeDraftScripts({
    ...params,
    plan,
    hooks,
    examples,
    sourceQuality: params.sourceQuality,
    usedKeywords,
    sourceDna,
  });

  const variants: ViralScriptVariant[] = [];
  const reservedKeywords: string[] = [];
  for (let index = 0; index < drafts.variants.slice(0, 3).length; index++) {
    const activeUsedKeywords = [...usedKeywords, ...reservedKeywords];
    let variant = enforceVariantCta({
      variant: claudeDraftToVariant(drafts.variants[index], `claude-variant-${index + 1}`),
      company: params.company,
      plan,
      usedKeywords: activeUsedKeywords,
      index,
      sourceDna,
    });
    let report = await evaluateScriptQuality({
      post: params.post,
      company: params.company,
      bridgePlan: params.bridgePlan,
      variant,
      placementTier: plan.placementTier,
      sourceQuality: params.sourceQuality,
      usedKeywords: activeUsedKeywords,
    });

    let keyword = extractVariantKeyword(variant);
    let v2Preview = buildScriptQualityV2Report({
      post: params.post,
      company: params.company,
      variant: { ...variant, keyword: keyword ?? undefined, placementTier: plan.placementTier },
      placementTier: plan.placementTier,
      sourceQuality: params.sourceQuality,
      usedKeywords: activeUsedKeywords,
    });

    for (
      let attempt = 0;
      attempt < 3 && (
        !report.ok ||
        !v2Preview.readyToRender ||
        (v2Preview.firstThreeSecondsScore ?? 0) < 65 ||
        (v2Preview.socialResponseScore ?? 0) < 55
      );
      attempt++
    ) {
      const repairIssues = [
        ...report.issues,
        ...v2Preview.issues,
        (v2Preview.firstThreeSecondsScore ?? 100) < 65
          ? `first 3 seconds are weak (${v2Preview.firstThreeSecondsScore})`
          : "",
        (v2Preview.socialResponseScore ?? 100) < 55
          ? `social response is weak (${v2Preview.socialResponseScore})`
          : "",
      ].filter(Boolean);
      const repairChecklist = buildTargetedRepairChecklist(repairIssues);
      variant = await punchUpClaudeVariant({
        post: params.post,
        company: params.company,
        plan,
        variant,
        report: mergeRepairReport(report, repairIssues, repairChecklist),
        sourceQuality: params.sourceQuality,
        usedKeywords: activeUsedKeywords,
        sourceDna,
        scriptMode: params.scriptMode,
      });
      variant = enforceVariantCta({
        variant,
        company: params.company,
        plan,
        usedKeywords: activeUsedKeywords,
        index,
        sourceDna,
      });
      report = await evaluateScriptQuality({
        post: params.post,
        company: params.company,
        bridgePlan: params.bridgePlan,
        variant,
        placementTier: plan.placementTier,
        sourceQuality: params.sourceQuality,
        usedKeywords: activeUsedKeywords,
      });
      keyword = extractVariantKeyword(variant);
      v2Preview = buildScriptQualityV2Report({
        post: params.post,
        company: params.company,
        variant: { ...variant, keyword: keyword ?? undefined, placementTier: plan.placementTier },
        placementTier: plan.placementTier,
        sourceQuality: params.sourceQuality,
        usedKeywords: activeUsedKeywords,
      });
    }

    const wordCount = countScriptWords(variant.script);
    const hardSellPenalty = hasHardSell(variant.script, params.company) ? 2 : 0;
    keyword = extractVariantKeyword(variant);
    const v2Report = buildScriptQualityV2Report({
      post: params.post,
      company: params.company,
      variant: { ...variant, keyword: keyword ?? undefined, placementTier: plan.placementTier },
      placementTier: plan.placementTier,
      sourceQuality: params.sourceQuality,
      usedKeywords: activeUsedKeywords,
    });
    const mergedIssues = Array.from(new Set([...v2Report.issues, ...report.issues]));
    const readyToRender =
      v2Report.readyToRender &&
      report.brandHardSellScore <= 8;
    variants.push({
      ...variant,
      keyword: keyword ?? undefined,
      placementTier: plan.placementTier,
      scriptQualityReport: {
        ...v2Report,
        readyToRender,
        issues: mergedIssues,
        notes: [
          v2Report.notes,
          report.notes ? `Creative judge: ${report.notes}` : "",
          report.brandFit === "weak" ? "Brand fit is weak; script quality was prioritized over hard selling." : "",
        ]
          .filter(Boolean)
          .join(" "),
      },
      readyToRender,
      firstThreeSecondsScore: v2Report.firstThreeSecondsScore,
      socialResponseScore: v2Report.socialResponseScore,
      viralPotentialScore: v2Report.viralPotentialScore,
      viralCandidate:
        readyToRender &&
        (v2Report.viralPotentialScore ?? 0) >= 68 &&
        (v2Report.firstThreeSecondsScore ?? 0) >= 65 &&
        (v2Report.socialResponseScore ?? 0) >= 55,
      rejectReason: readyToRender
        ? undefined
        : mergedIssues.slice(0, 4).join("; ") || "script quality score below ready-to-render threshold",
      score: Math.max(1, Math.min(10, Math.round(v2Report.score / 10) - hardSellPenalty)),
      naturalnessScore: Math.max(1, Math.min(5, Math.round(report.naturalnessScore / 2))),
      naturalnessReason: [
        report.notes,
        report.brandFit === "weak" ? "Brand fit is weak; script quality was prioritized over hard selling." : "",
        `Word count: ${wordCount}.`,
        mergedIssues.length ? `Issues: ${mergedIssues.join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
    });
    if (keyword) {
      reservedKeywords.push(keyword);
    }
  }

  const ranked = [...variants].sort(
    (left, right) =>
      Number(right.readyToRender === true) - Number(left.readyToRender === true) ||
      Number(right.viralCandidate === true) - Number(left.viralCandidate === true) ||
      (left.scriptQualityReport?.issues.length ?? 0) - (right.scriptQualityReport?.issues.length ?? 0) ||
      (right.firstThreeSecondsScore ?? right.scriptQualityReport?.firstThreeSecondsScore ?? 0) -
        (left.firstThreeSecondsScore ?? left.scriptQualityReport?.firstThreeSecondsScore ?? 0) ||
      (right.socialResponseScore ?? right.scriptQualityReport?.socialResponseScore ?? 0) -
        (left.socialResponseScore ?? left.scriptQualityReport?.socialResponseScore ?? 0) ||
      (right.viralPotentialScore ?? 0) - (left.viralPotentialScore ?? 0) ||
      (right.scriptQualityReport?.score ?? 0) - (left.scriptQualityReport?.score ?? 0) ||
      right.score - left.score,
  );
  return {
    kind: "accepted",
    companyId: params.company.id,
    scriptMode: params.scriptMode,
    originalPost: params.post,
    recommendedVariantId: ranked[0]?.id ?? variants[0]?.id ?? "claude-variant-1",
    variants,
    bridgePlan: params.bridgePlan,
    sourceQuality: params.sourceQuality,
  };
}

export async function rewriteLinkedinPostToViralScripts(
  company: CompanyConfig,
  post: LinkedinPost,
  mode: "full" | "hooks-only" = "full",
  intensity: "normal" | "aggressive" = "normal",
  bridgePlan?: BridgePlan,
  sourceQuality?: SourceQualityResult,
  scriptMode: ScriptMode = "soft_ad_short",
): Promise<ViralRewriteAcceptedResponse> {
  if (mode === "full" && hasInterviewScriptProvider(company)) {
    try {
      return await rewriteWithClaudeScripts({ company, post, bridgePlan, sourceQuality, scriptMode });
    } catch (error) {
      console.warn(
        "[viralRewrite] Interview with Peter script pipeline failed, falling back to legacy pipeline:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  let retryGuidance = "";
  let sanitizedVariants: ViralScriptVariant[] = [];
  let recommendedVariantId = "";

  const modeGuidance =
    mode === "hooks-only"
      ? [
          "Focus especially on making the first two lines much stronger.",
          "Push harder on shock, disbelief, argument, and curiosity gap.",
          "Do not make the opening polite or explanatory.",
        ].join("\n")
      : "";

  const intensityGuidance =
    intensity === "aggressive"
      ? [
          "Make the hooks more aggressive, more confrontational, and more impossible to ignore.",
          "Prefer stronger disbelief, sharper conflict, and more emotionally charged wording.",
          "Make it feel native to highly competitive TikTok and Instagram attention markets.",
        ].join("\n")
      : "";

  const hookTemplates = await loadHookTemplates();
  const selectedHookTemplates = selectRelevantHookTemplates(post, hookTemplates);
  const dialogueTemplates = await loadDialogueTemplates();
  const hookTemplateGuidance =
    selectedHookTemplates.length > 0
      ? [
          "Use these reference hook patterns as structure inspiration only. Keep the content specific to the source.",
          ...selectedHookTemplates.map(
            (template) =>
              `${template.id} (${template.pattern}): ${template.template.join(" | ")}`,
          ),
        ].join("\n")
      : "";

  const dialogueTemplateGuidance =
    dialogueTemplates.length > 0
      ? [
          "Use these dialogue pacing references for rhythm only. Do not copy content.",
          ...dialogueTemplates.slice(0, 5).map(
            (template) =>
              `${template.id} (${template.pattern}, avg ${template.averageWordsPerLine} words/line): ${template.sequence.join(" | ")}`,
          ),
        ].join("\n")
      : "";

  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await rewriteStructuredOutput<RewriteModelResponse>({
      prompt: buildPrompt(
        post,
        company,
        bridgePlan,
        [
          hookTemplateGuidance,
          dialogueTemplateGuidance,
          modeGuidance,
          intensityGuidance,
          retryGuidance,
        ]
          .filter(Boolean)
          .join("\n\n"),
        scriptMode,
      ),
      schemaName: "viral_social_rewrite",
      schema: rewriteSchema,
      model: "gpt-4.1",
      maxOutputTokens: 2200,
      temperature: 0.8,
    });

    sanitizedVariants = result.variants
      .map(sanitizeVariant)
      .map((variant) => enforceBrandNarrative(post, variant, company, bridgePlan))
      .map((variant) => strengthenLegacyOpening({ post, variant, company, sourceQuality }))
      .map((variant) => {
        const structural = validateVariant(variant);
        const contextIssues = [
          ...validateRelevance(post, variant),
          ...validateBrandFit(post, variant, company),
        ];
        return {
          ...variant,
          score: Math.max(1, Math.max(variant.score, structural.score) - contextIssues.length * 2),
        };
      });
    recommendedVariantId = result.recommendedVariantId;
    const naturalness = await evaluateNaturalness({
      post,
      company,
      bridgePlan,
      variants: sanitizedVariants,
    });
    sanitizedVariants = sanitizedVariants.map((variant) => {
      const evaluation = naturalness.get(variant.id);
      return evaluation
        ? {
            ...variant,
            naturalnessScore: evaluation.score,
            naturalnessReason: evaluation.reason,
          }
        : variant;
    });

    const reports = sanitizedVariants.map((variant) => ({
      variant,
      report: buildLegacyReadyReport({ post, variant, company, sourceQuality }),
    }));

    const naturalEnough = sanitizedVariants.some(
      (variant) => (variant.naturalnessScore ?? 5) >= 4,
    );
    if (reports.every(({ report }) => report.ok) && naturalEnough) {
      break;
    }

    retryGuidance = [
      "Your previous output was not strong enough.",
      ...reports.map(
        ({ variant, report }) =>
          `Variant ${variant.id} issues: ${report.issues.join(", ") || "none"}. Naturalness: ${variant.naturalnessScore ?? "unknown"} (${variant.naturalnessReason ?? "not scored"}).`,
      ),
      "Rewrite all variants with a much stronger hook, sharper Peter/Stewie contrast, and tighter dialogue.",
      bridgePlan
        ? `Use the approved bridge without overclaiming: ${bridgePlan.productConnection}. For upper-funnel sources, keep the product soft and late instead of pretending it solves the whole source problem.`
        : "",
      "Make the opening feel more surprising, more aggressive, more emotionally charged, and more scroll-stopping.",
      "It should feel like brainrot social content, not polished corporate copy.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const hookScores = await evaluateHooks(sanitizedVariants);
  const rescoredVariants = sanitizedVariants.map((variant) =>
    annotateLegacyVariant({
      post,
      company,
      sourceQuality,
      variant: {
        ...variant,
        score: Math.max(variant.score, hookScores.get(variant.id) ?? variant.score),
      },
    }),
  );

  const rankedVariants = [...rescoredVariants].sort(
    (left, right) =>
      Number(right.readyToRender === true) - Number(left.readyToRender === true) ||
      Number(right.viralCandidate === true) - Number(left.viralCandidate === true) ||
      (left.scriptQualityReport?.issues.length ?? 0) - (right.scriptQualityReport?.issues.length ?? 0) ||
      (right.firstThreeSecondsScore ?? right.scriptQualityReport?.firstThreeSecondsScore ?? 0) -
        (left.firstThreeSecondsScore ?? left.scriptQualityReport?.firstThreeSecondsScore ?? 0) ||
      (right.socialResponseScore ?? right.scriptQualityReport?.socialResponseScore ?? 0) -
        (left.socialResponseScore ?? left.scriptQualityReport?.socialResponseScore ?? 0) ||
      (right.viralPotentialScore ?? 0) - (left.viralPotentialScore ?? 0) ||
      (right.scriptQualityReport?.score ?? 0) - (left.scriptQualityReport?.score ?? 0) ||
      right.score - left.score,
  );
  const bestVariant =
    rankedVariants.find((variant) => variant.id === recommendedVariantId && variant.readyToRender === true) ??
    rankedVariants[0];

  return {
    kind: "accepted",
    companyId: company.id,
    scriptMode,
    originalPost: post,
    recommendedVariantId: bestVariant?.id ?? recommendedVariantId,
    variants: rescoredVariants,
    bridgePlan,
  };
}
