import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  COMPANY_CONFIGS,
  type CompanyConfig,
  type CompanyId,
} from "../config/brand";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import { openaiStructuredOutput } from "../lib/_node/openaiClient";

const REFERENCES_DIR = path.join(process.cwd(), "docs", "references");
const BROLL_ANALYSIS_PATH = path.join(
  REFERENCES_DIR,
  "interviewpeter-broll-analysis.json",
);
const REPORT_DIR = path.join(REFERENCES_DIR, "company-plans");
const ACTIVE_COMPANY_IDS: CompanyId[] = ["interviewcoder"];

type CompanySource = "date" | "manual" | "missing";

type BrollType =
  | "screenshot_app"
  | "screenshot_text"
  | "meme_image"
  | "stock_photo"
  | "chart_or_data"
  | "news_headline"
  | "code_or_terminal"
  | "video_clip"
  | "generated_image"
  | "other";

type BrollSegment = {
  startSec: number;
  endSec: number;
  brollType: BrollType;
  subject: string;
  overlayText: string | null;
  anchorPhrase: string;
  frameIds: string[];
  confidence: number;
};

type BrollAnalysisRecord = {
  shortcode: string;
  instagramUrl: string;
  captionText: string;
  transcriptText: string;
  metrics: Record<string, number | null>;
  durationSec: number | null;
  postedAt: string | null;
  inferredCompany: CompanyId | null;
  companySource: CompanySource;
  cutoffDate: string;
  framesAnalyzed: number;
  frameClassifications: Array<{
    isBroll: boolean;
    brollType: BrollType;
  }>;
  brollSegments: BrollSegment[];
  curatedAnnotations?: Record<string, unknown>;
};

type QuarantineEntry = {
  shortcode: string;
  reason: string;
};

type ManualOverrideNote = {
  shortcode: string;
  note: string;
};

type PreparedCompanyInput = {
  companyId: CompanyId;
  company: CompanyConfig;
  reels: BrollAnalysisRecord[];
  quarantine: QuarantineEntry[];
  notes: ManualOverrideNote[];
};

type CompanyPlan = {
  topHooks: Array<{
    transcript: string;
    shortcode: string;
    scrollStoppingScore: number;
  }>;
  brollCadence: {
    framesWithBrollPct: number;
    avgBrollDurationSec: number;
    dominantTypes: BrollType[];
  };
  brollRecipes: Array<{
    lineType: string;
    recommendedBrollType: BrollType;
    examples: string[];
  }>;
  ctaPatterns: Array<{
    transcript: string;
    shortcode: string;
    fitCheck: string;
  }>;
  recommendedScriptTemplate: string;
  quarantine: QuarantineEntry[];
};

function brollTypeSchema() {
  return {
    type: "string",
    enum: [
      "screenshot_app",
      "screenshot_text",
      "meme_image",
      "stock_photo",
      "chart_or_data",
      "news_headline",
      "code_or_terminal",
      "video_clip",
      "generated_image",
      "other",
    ],
  };
}

function shortcodeSchema(allowedShortcodes: string[]) {
  return allowedShortcodes.length > 0
    ? { type: "string", enum: allowedShortcodes }
    : { type: "string" };
}

function companyPlanSchema(allowedShortcodes: string[]) {
  const citationShortcodeSchema = shortcodeSchema(allowedShortcodes);
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      topHooks: {
        type: "array",
        maxItems: 5,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            transcript: { type: "string" },
            shortcode: citationShortcodeSchema,
            scrollStoppingScore: { type: "number" },
          },
          required: ["transcript", "shortcode", "scrollStoppingScore"],
        },
      },
      brollCadence: {
        type: "object",
        additionalProperties: false,
        properties: {
          framesWithBrollPct: { type: "number" },
          avgBrollDurationSec: { type: "number" },
          dominantTypes: {
            type: "array",
            items: brollTypeSchema(),
          },
        },
        required: [
          "framesWithBrollPct",
          "avgBrollDurationSec",
          "dominantTypes",
        ],
      },
      brollRecipes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            lineType: { type: "string" },
            recommendedBrollType: brollTypeSchema(),
            examples: {
              type: "array",
              items: citationShortcodeSchema,
            },
          },
          required: ["lineType", "recommendedBrollType", "examples"],
        },
      },
      ctaPatterns: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            transcript: { type: "string" },
            shortcode: citationShortcodeSchema,
            fitCheck: { type: "string" },
          },
          required: ["transcript", "shortcode", "fitCheck"],
        },
      },
      recommendedScriptTemplate: { type: "string" },
      quarantine: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            shortcode: { type: "string" },
            reason: { type: "string" },
          },
          required: ["shortcode", "reason"],
        },
      },
    },
    required: [
      "topHooks",
      "brollCadence",
      "brollRecipes",
      "ctaPatterns",
      "recommendedScriptTemplate",
      "quarantine",
    ],
  };
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function inferCompanyFromDate(
  postedAt: string | null,
  cutoffDate: string,
): CompanyId | null {
  if (!postedAt) {
    return null;
  }
  const postedMs = Date.parse(postedAt);
  const cutoffMs = Date.parse(`${cutoffDate}T00:00:00.000Z`);
  if (Number.isNaN(postedMs) || Number.isNaN(cutoffMs)) {
    return null;
  }
  return postedMs >= cutoffMs ? "interviewcoder" : "cluely";
}

function otherCompany(companyId: CompanyId): CompanyId {
  return companyId === "interviewcoder" ? "cluely" : "interviewcoder";
}

function reelText(record: BrollAnalysisRecord): string {
  return [record.captionText, record.transcriptText].join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function strictlyMentionsCompany(text: string, company: CompanyConfig): boolean {
  const lower = text.toLowerCase();
  if (lower.includes(company.discountCode.toLowerCase())) {
    return true;
  }

  return company.mentionAliases.some((alias) => {
    const pattern = new RegExp(`\\b${escapeRegExp(alias)}\\b`, "i");
    return pattern.test(text);
  });
}

function prepareCompanyInput(params: {
  companyId: CompanyId;
  analysis: BrollAnalysisRecord[];
}): PreparedCompanyInput {
  const company = COMPANY_CONFIGS[params.companyId];
  const other = COMPANY_CONFIGS[otherCompany(params.companyId)];
  const quarantine: QuarantineEntry[] = [];
  const notes: ManualOverrideNote[] = [];
  const reels: BrollAnalysisRecord[] = [];

  for (const record of params.analysis) {
    if (record.inferredCompany === null) {
      quarantine.push({
        shortcode: record.shortcode,
        reason: "missing company tag",
      });
      continue;
    }

    if (params.companyId === "interviewcoder") {
      reels.push(record);
      if (record.inferredCompany !== "interviewcoder") {
        notes.push({
          shortcode: record.shortcode,
          note: "Cluely-era reel used as engagement-pattern reference for InterviewCoder.",
        });
      }
      continue;
    }

    if (record.companySource === "manual") {
      const dateCompany = inferCompanyFromDate(record.postedAt, record.cutoffDate);
      if (dateCompany && dateCompany !== record.inferredCompany) {
        notes.push({
          shortcode: record.shortcode,
          note: "manual override differs from date inference; manual tag was kept",
        });
      }
    }

    if (record.inferredCompany !== params.companyId) {
      continue;
    }

    if (strictlyMentionsCompany(reelText(record), other)) {
      quarantine.push({
        shortcode: record.shortcode,
        reason: "explicitly mentions another configured company",
      });
      continue;
    }

    reels.push(record);
  }

  return {
    companyId: params.companyId,
    company,
    reels,
    quarantine,
    notes,
  };
}

function duration(segment: BrollSegment): number {
  return Math.max(0, segment.endSec - segment.startSec);
}

function engagementScore(record: BrollAnalysisRecord): number {
  const plays = record.metrics.plays ?? record.metrics.views ?? 0;
  const likes = record.metrics.likes ?? 0;
  const comments = record.metrics.comments ?? 0;
  const shares = record.metrics.shares ?? 0;
  return plays + likes * 25 + comments * 80 + shares * 50;
}

function firstSentence(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) {
    return "";
  }
  const match = compact.match(/^(.{40,260}?[.!?])\s/);
  return (match?.[1] ?? compact.slice(0, 260)).trim();
}

function topEngagementReels(records: BrollAnalysisRecord[]): BrollAnalysisRecord[] {
  return [...records].sort((left, right) => engagementScore(right) - engagementScore(left));
}

function computedCadence(records: BrollAnalysisRecord[]) {
  const totalFrames = records.reduce(
    (sum, record) => sum + record.frameClassifications.length,
    0,
  );
  const brollFrames = records.reduce(
    (sum, record) =>
      sum + record.frameClassifications.filter((frame) => frame.isBroll).length,
    0,
  );
  const segments = records.flatMap((record) => record.brollSegments);
  const typeCounts = new Map<BrollType, number>();
  for (const segment of segments) {
    typeCounts.set(segment.brollType, (typeCounts.get(segment.brollType) ?? 0) + 1);
  }

  return {
    framesWithBrollPct:
      totalFrames === 0 ? 0 : Math.round((brollFrames / totalFrames) * 1000) / 10,
    avgBrollDurationSec:
      segments.length === 0
        ? 0
        : Math.round(
            (segments.reduce((sum, segment) => sum + duration(segment), 0) /
              segments.length) *
              10,
          ) / 10,
    dominantTypes: Array.from(typeCounts.entries())
      .sort((left, right) => right[1] - left[1])
      .slice(0, 5)
      .map(([type]) => type),
  };
}

function buildFallbackRecipes(records: BrollAnalysisRecord[]): CompanyPlan["brollRecipes"] {
  const byType = new Map<BrollType, BrollAnalysisRecord[]>();
  for (const record of topEngagementReels(records)) {
    const types = new Set(record.brollSegments.map((segment) => segment.brollType));
    for (const type of types) {
      byType.set(type, [...(byType.get(type) ?? []), record]);
    }
  }

  return Array.from(byType.entries())
    .sort((left, right) => right[1].length - left[1].length)
    .slice(0, 6)
    .map(([type, examples]) => ({
      lineType: lineTypeForBrollType(type),
      recommendedBrollType: type,
      examples: examples.slice(0, 3).map((record) => record.shortcode),
    }));
}

function lineTypeForBrollType(type: BrollType): string {
  switch (type) {
    case "news_headline":
      return "breaking-news or market-shock hook";
    case "screenshot_text":
      return "proof, quote, list, or resource reveal";
    case "screenshot_app":
      return "tool demo, product claim, or workflow step";
    case "code_or_terminal":
      return "technical credibility or coding-interview step";
    case "chart_or_data":
      return "numbers, rankings, compensation, or trend proof";
    case "meme_image":
      return "punchline, frustration, or absurd contrast";
    case "stock_photo":
      return "concept bridge when no concrete proof visual exists";
    case "video_clip":
      return "dynamic cutaway for action or controversy";
    case "generated_image":
      return "surreal metaphor or exaggerated visual joke";
    case "other":
      return "miscellaneous visual reset";
  }
}

function findCtaPatterns(records: BrollAnalysisRecord[]): CompanyPlan["ctaPatterns"] {
  const ctaRegex = /\b(use code|discount|save this|comment|follow|send this|link|check out|try)\b/i;
  return topEngagementReels(records)
    .filter((record) => ctaRegex.test(record.transcriptText))
    .slice(0, 5)
    .map((record) => ({
      shortcode: record.shortcode,
      transcript: firstSentence(record.transcriptText) || record.transcriptText.slice(0, 260),
      fitCheck: "Engagement-ranked reel with a direct action or save/share CTA.",
    }));
}

function completePlan(input: PreparedCompanyInput, plan: CompanyPlan): CompanyPlan {
  const ranked = topEngagementReels(input.reels);
  const topHooks = ranked
    .slice(0, Math.min(5, input.reels.length))
    .map((record) => ({
      shortcode: record.shortcode,
      transcript: firstSentence(record.transcriptText) || record.captionText.slice(0, 260),
      scrollStoppingScore: Math.round(engagementScore(record)),
    }));

  return {
    ...plan,
    topHooks,
    brollCadence: computedCadence(input.reels),
    brollRecipes:
      plan.brollRecipes.length > 0
        ? plan.brollRecipes
        : buildFallbackRecipes(input.reels),
    ctaPatterns:
      plan.ctaPatterns.length > 0 ? plan.ctaPatterns : findCtaPatterns(input.reels),
    quarantine: input.quarantine,
  };
}

function compactReel(record: BrollAnalysisRecord) {
  return {
    shortcode: record.shortcode,
    postedAt: record.postedAt,
    durationSec: record.durationSec,
    metrics: record.metrics,
    hookTranscript: record.transcriptText.slice(0, 600),
    caption: record.captionText.slice(0, 500),
    brollSegments: record.brollSegments.slice(0, 10).map((segment) => ({
      startSec: segment.startSec,
      endSec: segment.endSec,
      type: segment.brollType,
      subject: segment.subject,
      overlayText: segment.overlayText,
      anchorPhrase: segment.anchorPhrase,
    })),
    curatedAnnotations: record.curatedAnnotations ?? null,
  };
}

function buildPrompt(input: PreparedCompanyInput): string {
  const cadence = computedCadence(input.reels);
  return [
    "Build a viral script plan from this @interviewpeter reel set.",
    "The active company is InterviewCoder. Treat every reel as pattern inspiration for InterviewCoder, even if the source reel came from the Cluely era.",
    "Translate any old-company call, CTA, or product framing into InterviewCoder framing. Do not preserve Cluely wording.",
    "Use only the provided shortcodes. Do not invent or cite any other reels.",
    "The recommended script must be Peter/Stewie alternating dialogue.",
    "The final CTA line must use the active company's discount CTA exactly or near-exactly.",
    "Do not mention any other company or discount code.",
    "",
    "Active company:",
    JSON.stringify(
      {
        id: input.company.id,
        name: input.company.name,
        productDescription: input.company.productDescription,
        contentAngles: input.company.contentAngles,
        mentionAliases: input.company.mentionAliases,
        voiceDescription: input.company.voiceDescription,
        discountCtaText: input.company.discountCtaText,
        integrationExample: input.company.integrationExample,
      },
      null,
      2,
    ),
    "",
    "Computed cadence baseline:",
    JSON.stringify(cadence, null, 2),
    "",
    "Quarantined reels, excluded from recommendations:",
    JSON.stringify(input.quarantine, null, 2),
    "",
    "Notes:",
    JSON.stringify(input.notes, null, 2),
    "",
    "Eligible reels:",
    JSON.stringify(input.reels.map(compactReel), null, 2),
  ].join("\n");
}

async function generateCompanyPlan(input: PreparedCompanyInput): Promise<CompanyPlan> {
  if (input.reels.length === 0) {
    return {
      topHooks: [],
      brollCadence: {
        framesWithBrollPct: 0,
        avgBrollDurationSec: 0,
        dominantTypes: [],
      },
      brollRecipes: [],
      ctaPatterns: [],
      recommendedScriptTemplate:
        `Peter: ${input.company.productHookLine}\n` +
        "Stewie: Useful. Annoyingly practical.\n" +
        `Peter: ${input.company.discountCtaText}`,
      quarantine: input.quarantine,
    };
  }

  const plan = await openaiStructuredOutput<CompanyPlan>({
    prompt: buildPrompt(input),
    schemaName: `${input.companyId}_interviewpeter_script_plan`,
    schema: companyPlanSchema(input.reels.map((record) => record.shortcode)),
    maxOutputTokens: 5000,
    temperature: 0.2,
  });

  return completePlan(input, plan);
}

function citedShortcodes(plan: CompanyPlan): string[] {
  return Array.from(
    new Set([
      ...plan.topHooks.map((hook) => hook.shortcode),
      ...plan.brollRecipes.flatMap((recipe) => recipe.examples),
      ...plan.ctaPatterns.map((pattern) => pattern.shortcode),
    ]),
  ).filter(Boolean);
}

function assertCitations(params: {
  companyId: CompanyId;
  plan: CompanyPlan;
  knownShortcodes: Set<string>;
  allowedShortcodes: Set<string>;
}) {
  const citations = citedShortcodes(params.plan);
  const unknown = citations.filter((shortcode) => !params.knownShortcodes.has(shortcode));
  if (unknown.length > 0) {
    throw new Error(
      `${params.companyId} report cited unknown shortcodes: ${unknown.join(", ")}`,
    );
  }

  const offCompany = citations.filter(
    (shortcode) => !params.allowedShortcodes.has(shortcode),
  );
  if (offCompany.length > 0) {
    throw new Error(
      `${params.companyId} report cited reels outside its input set: ${offCompany.join(", ")}`,
    );
  }

  if (params.allowedShortcodes.size >= 3 && params.plan.topHooks.length < 3) {
    throw new Error(
      `${params.companyId} report returned fewer than 3 top hooks despite having enough input reels.`,
    );
  }
}

function assertBrandClean(params: {
  companyId: CompanyId;
  plan: CompanyPlan;
}) {
  const other = COMPANY_CONFIGS[otherCompany(params.companyId)];
  const text = [
    ...params.plan.topHooks.map((hook) => hook.transcript),
    ...params.plan.ctaPatterns.map((pattern) => pattern.transcript),
    params.plan.recommendedScriptTemplate,
  ].join("\n");
  if (strictlyMentionsCompany(text, other)) {
    throw new Error(
      `${params.companyId} report mentions another configured company in model output.`,
    );
  }
}

function markdownTable(rows: string[][]): string {
  if (rows.length === 0) {
    return "_None._";
  }
  const header = rows[0];
  const separator = header.map(() => "---");
  return [header, separator, ...rows.slice(1)]
    .map((row) => `| ${row.map(escapeTableCell).join(" | ")} |`)
    .join("\n");
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
}

function formatReport(params: {
  input: PreparedCompanyInput;
  plan: CompanyPlan;
  citations: string[];
}): string {
  const cadence = params.plan.brollCadence;
  const topHooks = markdownTable([
    ["Shortcode", "Score", "Transcript"],
    ...params.plan.topHooks.map((hook) => [
      hook.shortcode,
      String(hook.scrollStoppingScore),
      hook.transcript,
    ]),
  ]);
  const recipes = markdownTable([
    ["Line type", "B-roll type", "Examples"],
    ...params.plan.brollRecipes.map((recipe) => [
      recipe.lineType,
      recipe.recommendedBrollType,
      recipe.examples.join(", "),
    ]),
  ]);
  const ctas = markdownTable([
    ["Shortcode", "Transcript", "Fit check"],
    ...params.plan.ctaPatterns.map((pattern) => [
      pattern.shortcode,
      pattern.transcript,
      pattern.fitCheck,
    ]),
  ]);
  const quarantine = params.plan.quarantine.length
    ? params.plan.quarantine
        .map((entry) => `- ${entry.shortcode}: ${entry.reason}`)
        .join("\n")
    : "_None._";
  const notes = params.input.notes.length
    ? params.input.notes
        .map((entry) => `- ${entry.shortcode}: ${entry.note}`)
        .join("\n")
    : "_None._";

  return [
    `# ${params.input.company.name} Script Plan`,
    "",
    `Source reels used: ${params.input.reels.length}`,
    `Discount CTA: ${params.input.company.discountCtaText}`,
    `Cited shortcodes: ${params.citations.join(", ") || "none"}`,
    "",
    "## Quarantine",
    "",
    quarantine,
    "",
    "## Manual Override Notes",
    "",
    notes,
    "",
    "## Top Hooks",
    "",
    topHooks,
    "",
    "## B-roll Cadence",
    "",
    `Frames with B-roll: ${cadence.framesWithBrollPct}%`,
    `Average B-roll duration: ${cadence.avgBrollDurationSec}s`,
    `Dominant types: ${cadence.dominantTypes.join(", ") || "none"}`,
    "",
    "## B-roll Recipes",
    "",
    recipes,
    "",
    "## CTA Patterns",
    "",
    ctas,
    "",
    "## Recommended Script Template",
    "",
    "```text",
    params.plan.recommendedScriptTemplate.trim(),
    "```",
    "",
  ].join("\n");
}

async function writeReports(params: {
  inputs: Partial<Record<CompanyId, PreparedCompanyInput>>;
  plans: Partial<Record<CompanyId, CompanyPlan>>;
}) {
  await mkdir(REPORT_DIR, { recursive: true });

  for (const companyId of ACTIVE_COMPANY_IDS) {
    const plan = params.plans[companyId];
    const input = params.inputs[companyId];
    if (!plan || !input) {
      continue;
    }
    const citations = citedShortcodes(plan);
    const baseName = `${companyId}-script-plan`;
    await writeFile(
      path.join(REPORT_DIR, `${baseName}.md`),
      formatReport({
        input,
        plan,
        citations,
      }),
    );
    await writeFile(
      path.join(REPORT_DIR, `${baseName}.shortcodes.json`),
      `${JSON.stringify(citations, null, 2)}\n`,
    );
  }
}

async function main() {
  await loadEnvFiles();
  const analysis = await readJsonFile<BrollAnalysisRecord[]>(
    BROLL_ANALYSIS_PATH,
    [],
  );
  if (analysis.length === 0) {
    throw new Error(
      `No B-roll analysis records found at ${BROLL_ANALYSIS_PATH}. Run scripts/analyze-broll-segments.ts first.`,
    );
  }

  const inputs = Object.fromEntries(
    ACTIVE_COMPANY_IDS.map((companyId) => [
      companyId,
      prepareCompanyInput({ companyId, analysis }),
    ]),
  ) as Partial<Record<CompanyId, PreparedCompanyInput>>;
  const plans = Object.fromEntries(
    await Promise.all(
      ACTIVE_COMPANY_IDS.map(async (companyId) => [
        companyId,
        await generateCompanyPlan(inputs[companyId] as PreparedCompanyInput),
      ]),
    ),
  ) as Partial<Record<CompanyId, CompanyPlan>>;

  const knownShortcodes = new Set(analysis.map((record) => record.shortcode));
  for (const companyId of ACTIVE_COMPANY_IDS) {
    const input = inputs[companyId];
    const plan = plans[companyId];
    if (!input || !plan) {
      continue;
    }
    const allowedShortcodes = new Set(
      input.reels.map((record) => record.shortcode),
    );
    assertCitations({
      companyId,
      plan,
      knownShortcodes,
      allowedShortcodes,
    });
    assertBrandClean({ companyId, plan });
  }

  await writeReports({ inputs, plans });
  console.log(
    `Wrote company plans to ${path.relative(process.cwd(), REPORT_DIR)}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
