import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { CompanyId } from "@/config/brand";
import { evaluateSopGatePolicy } from "@/lib/sopGatePolicy";
import { toFrameSegments } from "@/lib/toFrameSegments";
import type { GenerateResponse } from "@/lib/types";
import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

type SupportedBrandId = Extract<CompanyId, "interviewcoder" | "cluely" | "levelsfyi" | "dapital">;

type SeedScript = {
  id: string;
  brandId: SupportedBrandId;
  territory: string;
  script: string;
};

type BatchResult = {
  id: string;
  brand_id: SupportedBrandId;
  territory: string;
  variant_id: string;
  ok: boolean;
  response_path?: string;
  props_path?: string;
  error?: string;
  sop_status?: string;
  gate_action?: string;
  product_placement_pct?: number | null;
  cta_keyword?: string | null;
  issue_count?: number;
  issues?: unknown[];
  broll_slot_distribution?: Record<string, number>;
  broll_distribution_score?: number;
  broll_distribution_grade?: string;
  broll_distribution_weaknesses?: string[];
  broll_asset_qa_status?: string;
  broll_asset_qa_score?: number;
  broll_asset_qa_issues?: unknown[];
  elapsed_ms?: number;
  stage_timings_ms?: Record<string, number>;
  last_progress?: ProgressSnapshot | null;
  timeout_stage?: string | null;
  skipped?: boolean;
};

type ProgressSnapshot = {
  stage: string;
  progress: number | null;
  elapsed_ms: number;
};

type RunTelemetry = {
  startedAt: number;
  stageStartedAt: number;
  currentStage: string | null;
  stageTimingsMs: Record<string, number>;
  lastProgress: ProgressSnapshot | null;
};

const BRAND_IDS: SupportedBrandId[] = ["interviewcoder", "cluely", "levelsfyi", "dapital"];

const seeds: SeedScript[] = [
  {
    id: "ic_github_repo",
    brandId: "interviewcoder",
    territory: "github_interview_repo",
    script: [
      "Stewie: This GitHub repo can teach you the coding patterns recruiters keep testing.",
      "Peter: Wonderful. Free homework with stars on it.",
      "Stewie: It breaks problems into arrays, graphs, dynamic programming, and system design prep.",
      "Peter: So it gets me unstuck before I pay another course?",
      "Stewie: Yes, but reading the pattern is not the same as explaining it while someone watches.",
      "Peter: That is when my brain opens a blank Google Doc.",
      "Stewie: That is where InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk.",
      "Peter: Comment DSA and I will send the repo plus the live-round checklist.",
    ].join("\n"),
  },
  {
    id: "ic_live_freeze",
    brandId: "interviewcoder",
    territory: "leetcode_brain_freeze",
    script: [
      "Peter: You can solve the problem alone and still fail when the interviewer watches.",
      "Stewie: Correct. Practice mode does not include eye contact and judgment.",
      "Peter: My mouse starts moving like it has student loans.",
      "Stewie: Because the test is not just code. It is explaining the plan, edge cases, and complexity out loud.",
      "Peter: So knowing the answer still does not mean I can say it under pressure.",
      "Stewie: Exactly. The clock starts, the interviewer goes silent, and your structure disappears.",
      "Peter: So InterviewCoder is the backup layer for the part where my brain goes quiet?",
      "Stewie: Use code interviewpeter20 before your next live coding round.",
    ].join("\n"),
  },
  {
    id: "ic_system_design",
    brandId: "interviewcoder",
    territory: "system_design_pressure",
    script: [
      "Stewie: System design interviews are where simple words become expensive mistakes.",
      "Peter: Great. I say cache once and become unemployed.",
      "Stewie: The trap is explaining tradeoffs, bottlenecks, and failure modes while someone keeps pushing.",
      "Peter: So knowing the diagram is not enough?",
      "Stewie: No, because under pressure your answer can turn into architecture soup.",
      "Peter: That is the exact moment my confidence leaves the meeting.",
      "Stewie: InterviewCoder helps keep tradeoffs, edge cases, and complexity organized while you talk.",
      "Peter: Comment SYSTEM and I will send the system design checklist.",
    ].join("\n"),
  },
  {
    id: "ic_followups",
    brandId: "interviewcoder",
    territory: "follow_up_questions",
    script: [
      "Stewie: Follow-up questions are where a correct coding answer starts leaking confidence.",
      "Peter: So I pass the first part and then get emotionally audited?",
      "Stewie: Exactly. The interviewer changes one constraint and suddenly your plan needs tradeoffs.",
      "Peter: That is when I start explaining with hand gestures and fear.",
      "Stewie: The problem is not knowing nothing. It is adapting while the pressure is live.",
      "Peter: So the silence after the follow-up is the trap.",
      "Stewie: InterviewCoder helps keep edge cases, complexity, and tradeoffs organized while you answer.",
      "Peter: Comment INTERVIEW and I will send the follow-up checklist.",
    ].join("\n"),
  },
  {
    id: "ic_job_to_round",
    brandId: "interviewcoder",
    territory: "job_search_to_live_round",
    script: [
      "Peter: Everyone wants more job sites, but the interview is still where people disappear.",
      "Stewie: Correct. The application gets you in; the live round collects the tax.",
      "Peter: So a resource list is not the whole plan?",
      "Stewie: No. You can find the opening and still freeze when the technical screen starts.",
      "Peter: That is the worst possible time to become decorative.",
      "Stewie: Exactly. Pressure makes structure vanish.",
      "Peter: InterviewCoder helps keep the approach and edge cases moving while I talk.",
      "Stewie: Comment JOBS and I will send the job sites plus the live-round checklist.",
    ].join("\n"),
  },
  {
    id: "cluely_meeting_freeze",
    brandId: "cluely",
    territory: "meeting_brain_freeze",
    script: [
      "Peter: The worst meeting question is the one that starts with quick clarification.",
      "Stewie: Yes. That is corporate for defend your entire existence.",
      "Peter: You know the project, but your answer still comes out like soup.",
      "Stewie: Because live pressure deletes the structure right when everyone is waiting.",
      "Peter: So my brain buffers during the only sentence that matters?",
      "Stewie: Exactly. The call keeps moving and you need context fast.",
      "Peter: That is where Cluely helps me understand the conversation and respond in real time.",
      "Stewie: Comment MEETING and I will send the meeting response checklist.",
    ].join("\n"),
  },
  {
    id: "cluely_recruiter_call",
    brandId: "cluely",
    territory: "recruiter_screen_panic",
    script: [
      "Stewie: A recruiter screen can be easy until they ask why this company.",
      "Peter: That is when I start describing rent.",
      "Stewie: The question is simple, but pressure makes people ramble.",
      "Peter: So the call is not hard, my mouth is?",
      "Stewie: Exactly. You need a sharper answer while the conversation is live.",
      "Peter: And silence makes every second feel taxable.",
      "Stewie: Cluely helps with context and response prompts while the call happens.",
      "Peter: Comment INTERVIEW and I will send the recruiter call checklist.",
    ].join("\n"),
  },
  {
    id: "cluely_negotiation",
    brandId: "cluely",
    territory: "salary_negotiation_call",
    script: [
      "Peter: Salary negotiation gets scary when the recruiter asks what number you want.",
      "Stewie: Correct. Suddenly math becomes a personality test.",
      "Peter: You can know your range and still panic on the call.",
      "Stewie: Because live pressure makes people accept the first polite lowball.",
      "Peter: So preparation is not the same as answering cleanly under pressure?",
      "Stewie: Exactly. You need context while the conversation is happening.",
      "Peter: Cluely helps me respond with better prompts when the call gets tense.",
      "Stewie: Comment NEGOTIATE and I will send the negotiation response template.",
    ].join("\n"),
  },
  {
    id: "cluely_client_call",
    brandId: "cluely",
    territory: "client_call_pressure",
    script: [
      "Peter: Client calls are calm until someone asks for the timeline in front of everyone.",
      "Stewie: Precisely. Now your calendar has to testify.",
      "Peter: You know the work, but the live answer still gets messy.",
      "Stewie: Because pressure makes people over-explain instead of answering the actual question.",
      "Peter: So the danger is losing the thread while the call keeps moving?",
      "Stewie: Exactly. You need context before the silence gets expensive.",
      "Peter: Cluely helps me understand the call and respond without spiraling.",
      "Stewie: Comment CALL and I will send the live-call checklist.",
    ].join("\n"),
  },
  {
    id: "cluely_performance_review",
    brandId: "cluely",
    territory: "performance_review",
    script: [
      "Stewie: Performance reviews get dangerous when feedback turns into a live negotiation.",
      "Peter: Fantastic. My career is now a pop quiz.",
      "Stewie: You need examples, context, and a response that does not sound defensive.",
      "Peter: So knowing I did the work is not enough?",
      "Stewie: No, because pressure can make the answer come out scattered.",
      "Peter: That is when I accidentally apologize for being employed.",
      "Stewie: Cluely helps keep the conversation context visible while you respond.",
      "Peter: Comment MEETING and I will send the review response checklist.",
    ].join("\n"),
  },
  {
    id: "levels_salary_band",
    brandId: "levelsfyi",
    territory: "salary_band_reality",
    script: [
      "Stewie: The phrase competitive salary can hide a massive pay gap.",
      "Peter: Wonderful. Mystery meat, but for rent.",
      "Stewie: Salary data shows the same title can mean very different compensation by company and level.",
      "Peter: So the number matters before I answer the recruiter?",
      "Stewie: Yes, but knowing a range is not the same as using it when the offer pressure hits.",
      "Peter: That is when I say sounds good and ruin a fiscal year.",
      "Stewie: levels.fyi helps you compare compensation, levels, and offer context before you negotiate.",
      "Peter: Comment SALARY and I will send the salary comparison checklist.",
    ].join("\n"),
  },
  {
    id: "levels_offer_lowball",
    brandId: "levelsfyi",
    territory: "offer_lowball",
    script: [
      "Peter: A lowball offer rarely says hello, I am a lowball.",
      "Stewie: Correct. It arrives wearing business casual.",
      "Peter: The recruiter gives a number and suddenly you forget every comparison.",
      "Stewie: Because pressure makes people react before they check the market.",
      "Peter: So the danger is not knowing whether the offer is fair?",
      "Stewie: Exactly. You need context before the deadline starts bullying you.",
      "Peter: levels.fyi helps compare offer, level, and compensation data before I answer.",
      "Stewie: Comment OFFER and I will send the offer review checklist.",
    ].join("\n"),
  },
  {
    id: "levels_leveling",
    brandId: "levelsfyi",
    territory: "leveling_mismatch",
    script: [
      "Stewie: Same title does not mean same level across tech companies.",
      "Peter: Fantastic. Senior is apparently a horoscope.",
      "Stewie: A role title can map to different scope, expectations, and pay bands.",
      "Peter: So comparing titles without levels is fake confidence?",
      "Stewie: Yes, and pressure makes that mismatch harder to challenge during negotiation.",
      "Peter: That is how I accidentally negotiate against myself.",
      "Stewie: levels.fyi helps benchmark level and compensation context before the conversation.",
      "Peter: Comment LEVELS and I will send the leveling checklist.",
    ].join("\n"),
  },
  {
    id: "levels_equity_breakdown",
    brandId: "levelsfyi",
    territory: "equity_bonus_confusion",
    script: [
      "Peter: A big total comp number can still hide a weird offer.",
      "Stewie: Yes. Base, bonus, and equity all play different games.",
      "Peter: So one number does not tell me whether the offer is actually strong?",
      "Stewie: Correct, and pressure makes people skip the breakdown.",
      "Peter: That is how I accept a shiny number with suspicious furniture.",
      "Stewie: You need context before the recruiter deadline starts leaning on you.",
      "Peter: levels.fyi helps compare compensation components before I respond.",
      "Stewie: Comment SALARY and I will send the compensation breakdown checklist.",
    ].join("\n"),
  },
  {
    id: "levels_negotiation_range",
    brandId: "levelsfyi",
    territory: "recruiter_range",
    script: [
      "Stewie: When a recruiter asks for your range, the wrong answer can cap the whole offer.",
      "Peter: Great. One sentence and I donate equity.",
      "Stewie: The problem is people guess before checking market context.",
      "Peter: So confidence without data is just expensive improv?",
      "Stewie: Exactly, and pressure makes the first number feel safer than the right number.",
      "Peter: That is when my negotiation becomes a coupon.",
      "Stewie: levels.fyi helps benchmark company, level, and compensation before the call.",
      "Peter: Comment NEGOTIATE and I will send the negotiation prep template.",
    ].join("\n"),
  },
  {
    id: "dapital_english_twitter_late",
    brandId: "dapital",
    territory: "english_twitter_late",
    script: [
      "Stewie: English Twitter is usually late to the trade.",
      "Peter: Wait, so I am buying the top because I only speak timeline?",
      "Stewie: The move can start in Seoul, Tokyo, or a tiny token feed before your group chat wakes up.",
      "Peter: Bro, my trading strategy is reading a screenshot four hours late.",
      "Stewie: That is the language-arbitrage problem. The alpha is global, but most feeds reward local noise.",
      "Peter: So where do I see signal before the English victory lap?",
      "Stewie: Dapital is building a social-first trading feed where performance can rank the signal, not just the loudest account.",
      "Peter: Comment ALPHA and I will send the global-alpha watchlist.",
    ].join("\n"),
  },
  {
    id: "dapital_seoul_move",
    brandId: "dapital",
    territory: "seoul_caught_move",
    script: [
      "Peter: By the time the move hits my English feed, everyone is already celebrating.",
      "Stewie: Correct. You are not early. You are reading the afterparty.",
      "Peter: So the trader in Seoul might catch the move before my group chat learns the ticker?",
      "Stewie: Exactly. Market signal moves across languages before it becomes a meme in yours.",
      "Peter: That is brutal. I am late with subtitles.",
      "Stewie: The tension is that normal feeds reward who posts loudest, not who caught the move earliest.",
      "Peter: So the timeline treats volume as intelligence.",
      "Stewie: Dapital is built around that global trading feed idea, with performance helping rank the signal.",
      "Peter: Comment ALPHA and I will send the language-arbitrage watchlist.",
    ].join("\n"),
  },
  {
    id: "dapital_creator_fees",
    brandId: "dapital",
    territory: "creator_trade_fee_share",
    script: [
      "Stewie: Trading creators already post ideas for free. That is economically offensive.",
      "Peter: Wait, so they move volume and get paid in likes?",
      "Stewie: Precisely. The post creates attention, but the trading activity happens somewhere else.",
      "Peter: Bro, that is affiliate marketing with chart trauma.",
      "Stewie: The tension is that creators can influence trades while the money moves off-platform.",
      "Peter: So the trading idea and the monetization do not live in the same room.",
      "Stewie: Dapital lets creators share in trading fees generated by their posts when the activity happens through the feed.",
      "Peter: Comment CREATOR and I will send the creator trade-post checklist.",
    ].join("\n"),
  },
  {
    id: "dapital_private_market",
    brandId: "dapital",
    territory: "spacex_private_market",
    script: [
      "Peter: Private-market names like SpaceX get everyone curious before they understand the access problem.",
      "Stewie: Yes. Recognition is not the same as allocation.",
      "Peter: So I should not trust a random screenshot that says I own rocket equity?",
      "Stewie: Ideally you should trust evidence, not a JPEG with ambition.",
      "Peter: But those names still pull attention because normal people see them too late.",
      "Stewie: The tension is that private-market curiosity without proof turns into screenshot theater.",
      "Peter: So source first, flex later.",
      "Stewie: Dapital frames private-market curiosity inside a social-first brokerage feed, but proof still matters.",
      "Peter: Comment PRIVATE and I will send the private-market explainer checklist.",
    ].join("\n"),
  },
  {
    id: "dapital_performance_ranked_feed",
    brandId: "dapital",
    territory: "performance_ranked_feed",
    script: [
      "Stewie: The loudest trader on the feed is not automatically the best one.",
      "Peter: Wait, all caps is not a risk model?",
      "Stewie: Unfortunately no. Social feeds reward virality, not whether the trader was actually right.",
      "Peter: Bro, I have been following font size as financial analysis.",
      "Stewie: The tension is that engagement can make a bad call look like market intelligence.",
      "Peter: So the feed keeps treating yelling as alpha.",
      "Stewie: Dapital is building rankings around real trading performance instead of pure engagement.",
      "Peter: Comment FEED and I will send the social trading feed checklist.",
    ].join("\n"),
  },
];

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
}

function argValue(name: string, fallback?: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0) return process.argv[index + 1] ?? fallback;
  return fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseCsvArg(name: string): string[] {
  return (argValue(name, "") ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseBrand(): SupportedBrandId | "all" {
  const brand = argValue("brand", "all");
  if (brand === "all" || BRAND_IDS.includes(brand as SupportedBrandId)) {
    return brand as SupportedBrandId | "all";
  }
  throw new Error(`Invalid --brand ${brand}. Use one of ${BRAND_IDS.join(", ")} or all.`);
}

function truthy(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

function runId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").toLowerCase();
  return `real-${stamp}`;
}

function selectSeeds(brand: SupportedBrandId | "all", count: number, seedIds: string[]): SeedScript[] {
  const brands = brand === "all" ? BRAND_IDS : [brand];
  const selected = brands.flatMap((brandId) => seeds.filter((seed) => seed.brandId === brandId));
  if (seedIds.length > 0) {
    const wanted = new Set(seedIds);
    const matches = selected.filter((seed) => wanted.has(seed.id));
    const missing = seedIds.filter((seedId) => !matches.some((seed) => seed.id === seedId));
    if (missing.length > 0) {
      throw new Error(`Unknown --seed-id value(s): ${missing.join(", ")}`);
    }
    return matches;
  }
  return brands.flatMap((brandId) => seeds.filter((seed) => seed.brandId === brandId).slice(0, count));
}

function scopedVariantId(brandId: SupportedBrandId, variantId: string): string {
  return variantId.startsWith(`${brandId}-`) ? variantId : `${brandId}-${variantId}`;
}

function unscopedVariantId(brandId: SupportedBrandId, variantId: string): string {
  const prefix = `${brandId}-`;
  return variantId.startsWith(prefix) ? variantId.slice(prefix.length) : variantId;
}

function createTelemetry(): RunTelemetry {
  const now = Date.now();
  return {
    startedAt: now,
    stageStartedAt: now,
    currentStage: null,
    stageTimingsMs: {},
    lastProgress: null,
  };
}

function recordStageDuration(telemetry: RunTelemetry, now = Date.now()): void {
  if (!telemetry.currentStage) return;
  telemetry.stageTimingsMs[telemetry.currentStage] =
    (telemetry.stageTimingsMs[telemetry.currentStage] ?? 0) +
    Math.max(0, now - telemetry.stageStartedAt);
}

function updateTelemetry(telemetry: RunTelemetry, payload: unknown): ProgressSnapshot | null {
  const progress = payload as { stage?: string; progress?: number };
  const stage = progress.stage?.trim() || "progress";
  const now = Date.now();
  if (telemetry.currentStage !== stage) {
    recordStageDuration(telemetry, now);
    telemetry.currentStage = stage;
    telemetry.stageStartedAt = now;
  }
  const snapshot = {
    stage,
    progress: typeof progress.progress === "number" ? progress.progress : null,
    elapsed_ms: now - telemetry.startedAt,
  };
  telemetry.lastProgress = snapshot;
  return snapshot;
}

function finalizeTelemetry(telemetry: RunTelemetry, timedOut = false): {
  elapsed_ms: number;
  stage_timings_ms: Record<string, number>;
  last_progress: ProgressSnapshot | null;
  timeout_stage: string | null;
} {
  const now = Date.now();
  recordStageDuration(telemetry, now);
  return {
    elapsed_ms: now - telemetry.startedAt,
    stage_timings_ms: Object.fromEntries(
      Object.entries(telemetry.stageTimingsMs).map(([stage, ms]) => [stage, Math.round(ms)]),
    ),
    last_progress: telemetry.lastProgress,
    timeout_stage: timedOut ? telemetry.currentStage : null,
  };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readSseUntilDone<T>(
  baseUrl: string,
  body: unknown,
  timeoutMs: number,
  telemetry: RunTelemetry,
  onProgress: (snapshot: ProgressSnapshot) => void,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/generate`, {
      method: "POST",
      headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      let error = `HTTP ${response.status}`;
      try {
        error = (JSON.parse(text) as { error?: string }).error ?? error;
      } catch {
        if (text) error = text;
      }
      throw new Error(error);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE stream ended before done.");
      buffer += decoder.decode(value, { stream: true });

      let index: number;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        let event = "message";
        let dataLine = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event: ")) event = line.slice(7).trim();
          if (line.startsWith("data: ")) dataLine += line.slice(6);
        }
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine) as unknown;
        if (event === "progress") {
          const snapshot = updateTelemetry(telemetry, payload);
          if (snapshot) onProgress(snapshot);
        }
        if (event === "done") return payload as T;
        if (event === "error") {
          throw new Error((payload as { message?: string }).message ?? "Generate route failed.");
        }
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      const stage = telemetry.currentStage ? ` during ${telemetry.currentStage}` : "";
      throw new Error(`Timed out after ${timeoutMs}ms waiting for /api/generate SSE${stage}.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function slotDistribution(response: GenerateResponse): Record<string, number> {
  const slots = response.qualityReport?.sopCompliance?.broll.slots ?? [];
  return slots.reduce<Record<string, number>>((acc, slot) => {
    acc[slot.sopSlotType] = (acc[slot.sopSlotType] ?? 0) + 1;
    return acc;
  }, {});
}

async function resultFromArtifacts(params: {
  root: string;
  outputDir: string;
  seed: SeedScript;
  variantId: string;
  existing?: BatchResult;
}): Promise<BatchResult | null> {
  const resultBase = path.join(params.outputDir, `${params.seed.brandId}-${params.seed.id}`);
  const responsePath = `${resultBase}.response.json`;
  const propsPath = `${resultBase}.props.json`;
  if (!(await fileExists(responsePath))) {
    return null;
  }

  try {
    const response = JSON.parse(await readFile(responsePath, "utf8")) as GenerateResponse;
    if (!(await fileExists(propsPath))) {
      await writeFile(propsPath, JSON.stringify(toFrameSegments(response), null, 2));
    }
    const report = response.qualityReport?.sopCompliance;
    const gate = evaluateSopGatePolicy(report, params.seed.brandId);
    return {
      id: params.seed.id,
      brand_id: params.seed.brandId,
      territory: params.seed.territory,
      variant_id: params.existing?.variant_id ?? scopedVariantId(params.seed.brandId, params.variantId),
      ok: true,
      response_path: path.relative(params.root, responsePath),
      props_path: path.relative(params.root, propsPath),
      sop_status: report?.status,
      gate_action: gate?.action,
      product_placement_pct: report?.script.productPlacementPct,
      cta_keyword: report?.script.ctaKeyword,
      issue_count: report?.issues.length,
      issues: report?.issues ?? [],
      broll_slot_distribution: slotDistribution(response),
      broll_distribution_score: report?.broll?.distribution?.score,
      broll_distribution_grade: report?.broll?.distribution?.grade,
      broll_distribution_weaknesses: report?.broll?.distribution?.weaknesses,
      broll_asset_qa_status: response.qualityReport?.brollAssetQa?.status,
      broll_asset_qa_score: response.qualityReport?.brollAssetQa?.score,
      broll_asset_qa_issues: response.qualityReport?.brollAssetQa?.issues,
      elapsed_ms: params.existing?.elapsed_ms,
      stage_timings_ms: params.existing?.stage_timings_ms,
      last_progress: params.existing?.last_progress,
      timeout_stage: params.existing?.timeout_stage,
      skipped: true,
    };
  } catch {
    return null;
  }
}

function countBy(items: string[]): Record<string, number> {
  return items.reduce<Record<string, number>>((acc, item) => {
    acc[item] = (acc[item] ?? 0) + 1;
    return acc;
  }, {});
}

function markdownTable(rows: string[][]): string {
  if (!rows.length) return "";
  return [rows[0], rows[0].map(() => "---"), ...rows.slice(1)]
    .map((row) => `| ${row.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`)
    .join("\n");
}

async function loadFixtureSummary(root: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.join(root, "brand_playbooks/observation/sop-observation-summary.json"), "utf8"));
  } catch {
    return null;
  }
}

function reportMarkdown(params: {
  runId: string;
  baseUrl: string;
  enableBroll: boolean;
  results: BatchResult[];
  fixtureSummary: unknown;
}): string {
  const okResults = params.results.filter((result) => result.ok);
  const statusCounts = countBy(okResults.map((result) => result.sop_status ?? "missing"));
  const gateCounts = countBy(okResults.map((result) => result.gate_action ?? "missing"));
  const failed = params.results.filter((result) => !result.ok);
  const sampleRows = [
    ["Sample", "Brand", "OK", "SOP", "Gate", "B-roll Dist", "Asset QA", "Elapsed", "Last Stage", "Product %", "CTA", "Issues/Error"],
    ...params.results.map((result) => [
      result.id,
      result.brand_id,
      result.ok ? "yes" : "no",
      result.sop_status ?? "n/a",
      result.gate_action ?? "n/a",
      typeof result.broll_distribution_score === "number"
        ? `${result.broll_distribution_score} ${result.broll_distribution_grade ?? ""}`.trim()
        : "n/a",
      typeof result.broll_asset_qa_score === "number"
        ? `${result.broll_asset_qa_score} ${result.broll_asset_qa_status ?? ""}`.trim()
        : "n/a",
      typeof result.elapsed_ms === "number" ? `${Math.round(result.elapsed_ms / 1000)}s` : "n/a",
      result.last_progress?.stage ?? result.timeout_stage ?? "n/a",
      typeof result.product_placement_pct === "number" ? String(result.product_placement_pct) : "n/a",
      result.cta_keyword ?? "n/a",
      result.ok
        ? (result.issues ?? []).slice(0, 2).map((issue) => (issue as { message?: string }).message ?? "issue").join("; ") || "none"
        : result.error ?? "unknown",
    ]),
  ];
  const brandRows = [
    ["Brand", "Runs", "OK", "Pass", "Needs Review", "Fail", "Would Block"],
    ...BRAND_IDS.map((brandId) => {
      const brandResults = params.results.filter((result) => result.brand_id === brandId);
      const brandOk = brandResults.filter((result) => result.ok);
      return [
        brandId,
        String(brandResults.length),
        String(brandOk.length),
        String(brandOk.filter((result) => result.sop_status === "pass").length),
        String(brandOk.filter((result) => result.sop_status === "needs_review").length),
        String(brandOk.filter((result) => result.sop_status === "fail").length),
        String(brandOk.filter((result) => result.gate_action === "would_block").length),
      ];
    }),
  ];

  return [
    "# SOP Real Batch Report",
    "",
    `Run: \`${params.runId}\``,
    "",
    "## Scope",
    "",
    `- Base URL: \`${params.baseUrl}\``,
    `- Generate endpoint: \`POST /api/generate\``,
    `- B-roll enabled: \`${params.enableBroll}\``,
    `- Requested samples: ${params.results.length}`,
    `- Successful real generations: ${okResults.length}`,
    `- Failed generations: ${failed.length}`,
    `- Total observed elapsed time: ${Math.round(params.results.reduce((sum, result) => sum + (result.elapsed_ms ?? 0), 0) / 1000)}s`,
    "",
    "## Summary",
    "",
    `- SOP status counts: ${JSON.stringify(statusCounts)}`,
    `- Gate action counts: ${JSON.stringify(gateCounts)}`,
    "- Current SOP gate policy remains non-blocking; `would_block` is observation metadata.",
    "",
    markdownTable(brandRows),
    "",
    "## Sample Results",
    "",
    markdownTable(sampleRows),
    "",
    "## Fixture Comparison",
    "",
    params.fixtureSummary
      ? "Fixture summary was available and is stored alongside this report for comparison in `brand_playbooks/observation/sop-observation-summary.json`."
      : "Fixture summary was not found. Run `pnpm observe:sop` before comparing fixture and real batches.",
    "",
    "## Hard Gate Recommendation",
    "",
    okResults.length === 0
      ? "Do not enable hard gates yet. This run produced no successful real generations, so the result only validates runner/error capture."
      : "Keep hard gates disabled until at least one full 5-per-brand real batch has low false positives. If the next full run matches fixtures, start with `generated_proof` and `wrong_brand_cta` only.",
    "",
    "## Machine Summary",
    "",
    "```json",
    JSON.stringify(
      {
        run_id: params.runId,
        base_url: params.baseUrl,
        enable_broll: params.enableBroll,
        status_counts: statusCounts,
        gate_counts: gateCounts,
        results: params.results,
      },
      null,
      2,
    ),
    "```",
    "",
  ].join("\n");
}

function sortedResults(resultsByKey: Map<string, BatchResult>, requestedSeeds: SeedScript[]): BatchResult[] {
  const requestedKeys = new Set(requestedSeeds.map((seed) => `${seed.brandId}/${seed.id}`));
  return [...resultsByKey.entries()]
    .filter(([key]) => requestedKeys.has(key))
    .map(([, result]) => result)
    .sort((left, right) => {
      const leftIndex = seeds.findIndex((seed) => seed.brandId === left.brand_id && seed.id === left.id);
      const rightIndex = seeds.findIndex((seed) => seed.brandId === right.brand_id && seed.id === right.id);
      return leftIndex - rightIndex;
    });
}

function buildSummary(params: {
  id: string;
  baseUrl: string;
  enableBroll: boolean;
  planOnly: boolean;
  resume: boolean;
  retryFailures: boolean;
  seedIds: string[];
  count: number;
  results: BatchResult[];
  fixtureSummary: unknown;
}) {
  return {
    run_id: params.id,
    generated_at: new Date().toISOString(),
    base_url: params.baseUrl,
    enable_broll: params.enableBroll,
    plan_only: params.planOnly,
    resume: params.resume,
    retry_failures: params.retryFailures,
    seed_ids: params.seedIds,
    requested_count_per_brand: params.count,
    sample_count: params.results.length,
    success_count: params.results.filter((result) => result.ok).length,
    failure_count: params.results.filter((result) => !result.ok).length,
    results: params.results,
    fixture_summary_available: Boolean(params.fixtureSummary),
  };
}

async function writeSummaryArtifacts(params: {
  root: string;
  outputDir: string;
  id: string;
  baseUrl: string;
  enableBroll: boolean;
  planOnly: boolean;
  resume: boolean;
  retryFailures: boolean;
  seedIds: string[];
  count: number;
  results: BatchResult[];
  fixtureSummary: unknown;
}) {
  const summary = buildSummary(params);
  await writeFile(path.join(params.outputDir, "summary.json"), JSON.stringify(summary, null, 2));
  await writeFile(
    path.join(params.root, "brand_playbooks", "observation", "real-batch-summary.json"),
    JSON.stringify(summary, null, 2),
  );
  await writeFile(
    path.join(params.root, "docs", "sop-real-batch-report.md"),
    reportMarkdown({
      runId: params.id,
      baseUrl: params.baseUrl,
      enableBroll: params.enableBroll,
      results: params.results,
      fixtureSummary: params.fixtureSummary,
    }),
  );
  return summary;
}

async function main() {
  const brand = parseBrand();
  const count = Math.max(0, Math.min(5, Number(argValue("count", "5"))));
  const seedIds = parseCsvArg("seed-id");
  const baseUrl = argValue("base-url", process.env.SOP_BATCH_BASE_URL ?? "http://127.0.0.1:3000")!;
  const enableBroll = truthy(argValue("enable-broll"), true);
  const timeoutMs = Math.max(30_000, Number(argValue("timeout-ms", "180000")));
  const planOnly = hasFlag("plan-only");
  const resume = hasFlag("resume");
  const retryFailures = hasFlag("retry-failures");
  const id = argValue("run-id", runId())!;
  const root = repoRoot();
  const outputDir = path.join(root, "brand_playbooks", "observation", "real-batch", id);
  await mkdir(outputDir, { recursive: true });

  const previousSummaryPath = path.join(outputDir, "summary.json");
  const previousResults = new Map<string, BatchResult>();
  try {
    const previous = JSON.parse(await readFile(previousSummaryPath, "utf8")) as { results?: BatchResult[] };
    for (const result of previous.results ?? []) {
      previousResults.set(`${result.brand_id}/${result.id}`, result);
    }
  } catch {
  }

  const requestedSeeds = selectSeeds(brand, count, seedIds);
  for (const [index, seed] of requestedSeeds.entries()) {
    const resultKey = `${seed.brandId}/${seed.id}`;
    const existing = previousResults.get(resultKey);
    const variantId = existing?.variant_id
      ? unscopedVariantId(seed.brandId, existing.variant_id)
      : `sop-${id.replace(/^real-/, "")}-${seed.brandId}-${index + 1}`.replace(/[^a-z0-9-]/g, "-");
    const artifactResult = await resultFromArtifacts({
      root,
      outputDir,
      seed,
      variantId,
      existing,
    });
    if (artifactResult) {
      previousResults.set(resultKey, artifactResult);
    }
  }

  let selected = requestedSeeds;
  if (retryFailures) {
    const failedKeys = new Set(
      [...previousResults.values()]
        .filter((result) => !result.ok)
        .map((result) => `${result.brand_id}/${result.id}`),
    );
    if (failedKeys.size === 0 && previousResults.size > 0) {
      console.log("[sop-real-batch] --retry-failures found no previous failures.");
      selected = [];
    } else if (failedKeys.size > 0) {
      selected = selected.filter((seed) => failedKeys.has(`${seed.brandId}/${seed.id}`));
    }
  }

  const resultsByKey = new Map(previousResults);
  const fixtureSummary = await loadFixtureSummary(root);
  for (const [index, seed] of selected.entries()) {
    const resultKey = `${seed.brandId}/${seed.id}`;
    const resultBase = path.join(outputDir, `${seed.brandId}-${seed.id}`);
    const previousResult = previousResults.get(resultKey);
    const variantId = previousResult?.variant_id
      ? unscopedVariantId(seed.brandId, previousResult.variant_id)
      : `sop-${id.replace(/^real-/, "")}-${seed.brandId}-${index + 1}`.replace(/[^a-z0-9-]/g, "-");
    let telemetry: RunTelemetry | null = null;
    try {
      if (resume && !retryFailures && previousResult?.ok && previousResult.response_path && previousResult.props_path) {
        const responsePath = path.join(root, previousResult.response_path);
        const propsPath = path.join(root, previousResult.props_path);
        if (await fileExists(responsePath) && await fileExists(propsPath)) {
          console.log(`[sop-real-batch] skipping ${seed.brandId}/${seed.id}; existing successful response/props found.`);
          resultsByKey.set(resultKey, { ...previousResult, skipped: true });
          await writeSummaryArtifacts({
            root,
            outputDir,
            id,
            baseUrl,
            enableBroll,
            planOnly,
            resume,
            retryFailures,
            seedIds,
            count,
            results: sortedResults(resultsByKey, requestedSeeds),
            fixtureSummary,
          });
          continue;
        }
      }

      telemetry = createTelemetry();
      if (planOnly) {
        throw new Error("Plan-only mode: skipped real /api/generate call.");
      }
      console.log(`[sop-real-batch] generating ${seed.brandId}/${seed.id} as ${variantId}`);
      const response = await readSseUntilDone<GenerateResponse>(
        baseUrl,
        {
          companyId: seed.brandId,
          script: seed.script,
          variantId,
          enableBroll,
          sourceUrl: `manual://sop-real-batch/${seed.id}`,
          postText: seed.script,
          creativeMode: "standard",
          smoke: true,
          scope: "smoke",
        },
        timeoutMs,
        telemetry,
        (snapshot) => {
          if (typeof snapshot.progress === "number") {
            console.log(`  ${seed.id}: ${snapshot.stage} ${Math.round(snapshot.progress * 100)}%`);
          }
        },
      );
      const telemetryResult = finalizeTelemetry(telemetry);
      const report = response.qualityReport?.sopCompliance;
      const gate = evaluateSopGatePolicy(report, seed.brandId);
      const responsePath = `${resultBase}.response.json`;
      const propsPath = `${resultBase}.props.json`;
      await writeFile(responsePath, JSON.stringify(response, null, 2));
      await writeFile(propsPath, JSON.stringify(toFrameSegments(response), null, 2));
      resultsByKey.set(resultKey, {
        id: seed.id,
        brand_id: seed.brandId,
        territory: seed.territory,
        variant_id: scopedVariantId(seed.brandId, variantId),
        ok: true,
        response_path: path.relative(root, responsePath),
        props_path: path.relative(root, propsPath),
        sop_status: report?.status,
        gate_action: gate?.action,
        product_placement_pct: report?.script.productPlacementPct,
        cta_keyword: report?.script.ctaKeyword,
        issue_count: report?.issues.length,
        issues: report?.issues ?? [],
        broll_slot_distribution: slotDistribution(response),
        broll_distribution_score: report?.broll?.distribution?.score,
        broll_distribution_grade: report?.broll?.distribution?.grade,
        broll_distribution_weaknesses: report?.broll?.distribution?.weaknesses,
        broll_asset_qa_status: response.qualityReport?.brollAssetQa?.status,
        broll_asset_qa_score: response.qualityReport?.brollAssetQa?.score,
        broll_asset_qa_issues: response.qualityReport?.brollAssetQa?.issues,
        ...telemetryResult,
      });
      await writeSummaryArtifacts({
        root,
        outputDir,
        id,
        baseUrl,
        enableBroll,
        planOnly,
        resume,
        retryFailures,
        seedIds,
        count,
        results: sortedResults(resultsByKey, requestedSeeds),
        fixtureSummary,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const telemetryResult = telemetry ? finalizeTelemetry(telemetry, /Timed out/i.test(message)) : null;
      resultsByKey.set(resultKey, {
        id: seed.id,
        brand_id: seed.brandId,
        territory: seed.territory,
        variant_id: scopedVariantId(seed.brandId, variantId),
        ok: false,
        error: message,
        ...(telemetryResult ?? {}),
      });
      await writeSummaryArtifacts({
        root,
        outputDir,
        id,
        baseUrl,
        enableBroll,
        planOnly,
        resume,
        retryFailures,
        seedIds,
        count,
        results: sortedResults(resultsByKey, requestedSeeds),
        fixtureSummary,
      });
    }
  }

  const results = sortedResults(resultsByKey, requestedSeeds);
  const summary = await writeSummaryArtifacts({
    root,
    outputDir,
    id,
    baseUrl,
    enableBroll,
    planOnly,
    resume,
    retryFailures,
    seedIds,
    count,
    results,
    fixtureSummary,
  });

  console.log(`[sop-real-batch] wrote ${path.join(root, "docs", "sop-real-batch-report.md")}`);
  if (summary.failure_count > 0) {
    console.log(`[sop-real-batch] ${summary.failure_count}/${summary.sample_count} generations failed; see summary.json.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
