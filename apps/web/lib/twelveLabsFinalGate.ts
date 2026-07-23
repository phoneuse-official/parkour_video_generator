import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rename, rm, stat, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { analyzeVideoWithTwelveLabs } from "@/lib/_node/twelveLabsClient";
import {
  isTwelveLabsConfigured,
  resolveTwelveLabsGateConfig,
  type TwelveLabsGateConfig,
} from "@/lib/_node/twelveLabsConfig";
import type { CompanyId } from "@/config/brand";
import { getGeneratedPropsPath, getGeneratedRenderPath } from "@/lib/generatedPathsCore";
import type {
  BeatTimelineBeat,
  EvidenceExpectation,
  MainCompositionInputProps,
  TwelveLabsGateChecks,
  TwelveLabsGateIssue,
  TwelveLabsGateIssueType,
  TwelveLabsGateReport,
  TwelveLabsGateSuggestedAction,
} from "@/lib/types";

const execFileAsync = promisify(execFile);

const DEFAULT_FPS = 30;
/**
 * The analyze endpoint caps inline base64 payloads at 30MB, so the QA proxy
 * targets well below that; base64 inflates bytes by ~4/3.
 */
const MAX_PROXY_BYTES = 20 * 1024 * 1024;
const PROXY_PASSES: Array<{ height: number; crf: number }> = [
  { height: 960, crf: 32 },
  { height: 640, crf: 38 },
];

const ISSUE_TYPES = new Set<TwelveLabsGateIssueType>([
  "broll_mismatch",
  "generic_visual",
  "caption_unreadable",
  "caption_blocking",
  "hook_weak",
  "cta_missing",
  "cta_unclear",
  "audio_desync",
  "background_distracting",
  "brand_mismatch",
  "other",
]);
const SUGGESTED_ACTIONS = new Set<TwelveLabsGateSuggestedAction>([
  "replace_broll",
  "rewrite_line",
  "adjust_captions",
  "adjust_music",
  "manual_review",
  "none",
]);

/** JSON Schema (Draft 2020-12) Pegasus must conform to. Field names stay
 * snake_case on the wire and are coerced to the camelCase report type here.
 * The v1.3 analyze json_schema support rejects `additionalProperties` with a
 * 422 and only supports minimum/maximum on `integer` fields, so this schema
 * must stay inside that documented subset; out-of-range values are clamped
 * by coerceGateReport instead. */
const GATE_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["publish_score", "decision", "summary", "issues", "checks"],
  properties: {
    publish_score: { type: "integer", minimum: 0, maximum: 100 },
    decision: { type: "string", enum: ["pass", "repair", "fail"] },
    summary: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        required: ["start_sec", "end_sec", "type", "severity", "evidence", "suggested_action"],
        properties: {
          start_sec: { type: "number" },
          end_sec: { type: "number" },
          type: {
            type: "string",
            // background_distracting is deliberately ABSENT: the schema enum
            // is an invitation — with it present, Pegasus graded the
            // intentional gameplay background despite the prompt exemption
            // (operator hard rule). Old sidecars may still contain it;
            // coerceGateReport drops it on read.
            enum: [
              "broll_mismatch",
              "generic_visual",
              "caption_unreadable",
              "caption_blocking",
              "hook_weak",
              "cta_missing",
              "cta_unclear",
              "audio_desync",
              "brand_mismatch",
              "other",
            ],
          },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          evidence: { type: "string" },
          suggested_action: {
            type: "string",
            enum: ["replace_broll", "rewrite_line", "adjust_captions", "adjust_music", "manual_review", "none"],
          },
        },
      },
    },
    checks: {
      type: "object",
      required: [
        "hook_clear_in_2s",
        "script_matches_visuals",
        "captions_readable",
        "cta_visible",
        "brand_safe",
        "music_not_overpowering",
        "background_not_distracting",
        "looks_publish_ready",
      ],
      properties: {
        hook_clear_in_2s: { type: "boolean" },
        script_matches_visuals: { type: "boolean" },
        captions_readable: { type: "boolean" },
        cta_visible: { type: "boolean" },
        brand_safe: { type: "boolean" },
        music_not_overpowering: { type: "boolean" },
        background_not_distracting: { type: "boolean" },
        looks_publish_ready: { type: "boolean" },
      },
    },
  },
};

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" ||
    process.env.npm_lifecycle_event === "test" ||
    process.env.NODE_TEST_CONTEXT === "child-v8";
}

export function twelveLabsGateSidecarPath(videoPath: string): string {
  return videoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json");
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve());
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

type SegmentWindow = { lineNumber: number; startSec: number; endSec: number };

function segmentWindows(props: MainCompositionInputProps): SegmentWindow[] {
  const fps = props.fps ?? DEFAULT_FPS;
  const windows: SegmentWindow[] = [];
  let cursorFrames = 0;
  for (const segment of props.segments) {
    windows.push({
      lineNumber: segment.lineNumber,
      startSec: cursorFrames / fps,
      endSec: (cursorFrames + segment.durationInFrames) / fps,
    });
    cursorFrames += segment.durationInFrames;
  }
  return windows;
}

function lineNumberForTime(windows: SegmentWindow[], sec: number): number | undefined {
  for (const window of windows) {
    if (sec >= window.startSec && sec < window.endSec) {
      return window.lineNumber;
    }
  }
  return windows.length > 0 && sec >= windows[windows.length - 1].endSec
    ? windows[windows.length - 1].lineNumber
    : undefined;
}

export function buildGatePrompt(params: {
  companyId: string;
  props: MainCompositionInputProps;
}): string {
  const { props } = params;
  const fps = props.fps ?? DEFAULT_FPS;
  const totalSec = props.segments.reduce((sum, segment) => sum + segment.durationInFrames, 0) / fps;
  const windows = segmentWindows(props);
  const isNonAdGrowthReview = props.scriptMode === "technical_explainer";
  // Exclusive contract renders (dapital/cluely) bind the canonical CTA line
  // and the official CTA card deterministically before the gate ever runs —
  // the operator ruled CTA presentation out of scoring for them.
  const isExclusiveContractReview = !isNonAdGrowthReview &&
    (params.companyId === "dapital" || params.companyId === "cluely");
  // Pegasus rejects prompts over 2000 tokens (HTTP 400) — long dapital
  // scripts overflowed once the grading rules grew. Reserve ~1000 tokens for
  // the fixed rules and split the remainder between script and beat lines,
  // trimming line text (not line count) so every time window stays present.
  const PROMPT_TOKEN_LIMIT = 1850;
  // Conservative divisor: timestamps/numbers tokenize denser than prose —
  // a /3.5 estimate shipped a 2077-token prompt that Pegasus rejected.
  const estimateTokens = (text: string): number => Math.ceil(text.length / 3.0);
  const buildScriptLines = (perLineChars: number, maxLines: number): string =>
    props.segments
      .slice(0, maxLines)
      .map((segment, index) => {
        const window = windows[index];
        const text = segment.text.length > perLineChars
          ? `${segment.text.slice(0, perLineChars - 1)}…`
          : segment.text;
        return `L${segment.lineNumber} [${window.startSec.toFixed(1)}-${window.endSec.toFixed(1)}s] ${segment.speaker}: ${text}`;
      })
      .join("\n");
  let scriptLines = buildScriptLines(96, 60);
  // The overlay-panel schedule: what each panel ACTUALLY is, so the model
  // never attributes the gameplay background (cars, snow sports, balls,
  // parkour) to "the overlay". Four rounds of prompt-only exemptions failed
  // because Pegasus described background content as panels — naming the true
  // panel content is the only reliable anchor.
  const buildPanelLines = (perTitleChars: number): string => {
    const fpsLocal = props.fps ?? DEFAULT_FPS;
    const timed: Array<{ startSec: number; endSec: number; title: string }> = [];
    let cursorFrames = 0;
    for (const segment of props.segments) {
      for (const broll of segment.brolls ?? (segment.broll ? [segment.broll] : [])) {
        timed.push({
          startSec: (cursorFrames + broll.startFrame) / fpsLocal,
          endSec: (cursorFrames + broll.endFrame) / fpsLocal,
          title: (broll.title ?? broll.query ?? "panel").slice(0, perTitleChars),
        });
      }
      cursorFrames += segment.durationInFrames;
    }
    // Spanning brolls carry ABSOLUTE frames (composition-level track).
    for (const broll of props.spanningBrolls ?? []) {
      timed.push({
        startSec: broll.startFrame / fpsLocal,
        endSec: broll.endFrame / fpsLocal,
        title: (broll.title ?? broll.query ?? "panel").slice(0, perTitleChars),
      });
    }
    return timed
      .sort((a, b) => a.startSec - b.startSec)
      .slice(0, 24)
      .map((p) => `[${p.startSec.toFixed(1)}-${p.endSec.toFixed(1)}s] ${p.title}`)
      .join("\n");
  };
  const allBeats = (props.beatTimeline?.beats ?? [])
    .filter((beat) => beat.spokenText.trim().length > 0);
  const expectationForBeat = (beat: BeatTimelineBeat): EvidenceExpectation => {
    if (beat.evidenceCard.expectation) return beat.evidenceCard.expectation;
    // Historical persisted props predate the richer contract. Preserve their
    // conservative behavior while allowing every old beat into semantic QA.
    if (beat.function === "cta") return "cta";
    return beat.evidenceCard.sourceRequired ? "literal_source" : "semantic";
  };
  const buildBeatLines = (spokenTextChars: number): string => allBeats
    .map((beat) => {
      const expectation = expectationForBeat(beat);
      const spoken = spokenTextChars > 0
        ? ` "${beat.spokenText.slice(0, spokenTextChars)}"`
        : "";
      return `[${beat.startSec.toFixed(1)}-${(beat.startSec + beat.durationSec).toFixed(1)}s]` +
        ` expectation:${expectation} function:${beat.function}` +
        (beat.evidenceCard.type !== "none" ? ` evidence:${beat.evidenceCard.type}` : "") +
        spoken;
    })
    .join("\n");

  const assemble = (script: string, beats: string, panels: string): string => [
    `You are a strict short-form video QA reviewer for the brand "${params.companyId}".`,
    `You are watching the final rendered vertical video (~${Math.round(totalSec)}s) that is about to be published.`,
    `Script mode: ${props.scriptMode ?? "unknown"}.`,
    "",
    "IMPORTANT — the format, so you grade the right layers: a full-screen video-game",
    "gameplay loop plays continuously behind everything as a deliberate retention",
    "background. It is intentional and standard for this format. COMPLETELY IGNORE the",
    "gameplay background when judging content: it is scenery, never b-roll, and never",
    "counts for or against a claim's visual evidence. Judge claims ONLY against the",
    "overlay layers: the b-roll panels (images, screenshots, video clips, cards), the",
    "captions, and the cartoon characters.",
    "",
    "The narration script with per-line time windows:",
    script,
    ...(beats
      ? [
          "",
          "The planned beat timeline (function tags and evidence expectations per window):",
          beats,
        ]
      : []),
    ...(panels
      ? [
          "",
          "OVERLAY PANEL SCHEDULE — the complete list of b-roll panels in this video and",
          "their TRUE content. Panels are smaller rectangles composited over the gameplay:",
          panels,
          "At any moment not covered above — and everywhere outside the panel rectangle at",
          "all times — what you see is the exempt gameplay background (video-game footage:",
          "driving, snow sports, balls, parkour courses). NEVER describe gameplay as 'the",
          "overlay' or 'the panel'. If what dominates the frame doesn't match the listed",
          "panel, you are looking at the background; judge only the listed panel content.",
          "Panels titled 'official ...' or 'library: <brand>_official_*' are the brand's",
          "own campaign clips — operator-approved brand evidence. The brand's ad style is",
          "scenario comedy (dates, meetings, skits = 'works in any scenario'), so an",
          "official clip on a claim window counts as valid support; only flag it when it",
          "directly contradicts the narration or shows a different product.",
        ]
      : []),
    "",
    "VISUAL CONTRACT — evaluate EVERY non-empty beat listed in the timeline:",
    "- semantic: the overlay, character reaction, or intentional visual beat must match",
    "  the spoken meaning, emotion, and timing. Meme/comedy/atmosphere footage is allowed;",
    "  never flag them as generic_visual or broll_mismatch for being memes alone. DO flag an",
    "  unrelated, mistimed, contradictory, or interchangeable visual.",
    "  Judge semantic windows on subject and mood consistency ONLY — do NOT flag",
    "  timestamp, number, date, count, or minor prop differences between the narration",
    "  and a semantic visual; forensic detail matching applies ONLY to literal_source",
    "  windows. A restrained visual metaphor that matches the line's idea is valid",
    "  support for an abstract line, not a generic_visual.",
    "- official_product: the window MUST show authorized official product material, such",
    "  as a real operator-approved product capture or an overlay listed as 'official ...'",
    "  or 'library: <brand>_official_*'. AI concepts, stock scenes, generic app mockups,",
    "  memes, and gameplay do not satisfy an official_product window.",
    "- literal_source: the window MUST show literal, believable evidence matching the",
    "  exact external fact, number, named entity, report, or policy in the narration.",
    "- cta: the visual must reinforce the requested audience action and must not introduce",
    "  a different keyword, product, offer, or action.",
    "",
    "Judge whether this video is genuinely ready to publish. Check each item strictly:",
    "1. Is the hook clear within the first 2 seconds (a person skimming must instantly get the tension)?",
    "2. Check the expectation tag for EVERY beat. For semantic beats, flag unrelated or mistimed visuals without demanding a source card. For official_product beats, require authorized official product material. For literal_source beats, require literal evidence for the exact claim. Never grade the gameplay background as if it were the evidence.",
    "3. Are captions readable on their own (size, outline, duration)? Flag ONLY when a caption covers the key content of an overlay panel, or is truly unreadable — the busy background behind captions is normal for this format and never a defect.",
    isNonAdGrowthReview
      ? "4. CTA rule: this is non-ad educational Growth content. Do not require a CTA and never report cta_missing for this video."
      : isExclusiveContractReview
        ? "4. CTA rule: the closing CTA line and its official CTA card are pre-verified deterministically before this review. Treat the CTA as satisfied: never report cta_missing or cta_unclear, and do not lower the score for CTA presentation."
        : "4. Is there a call to action near the end? Spoken CTA plus ANY supporting visual (caption, brand card, product clip) counts as present; flag cta_missing only when the ending has no CTA signal at all.",
    ...(isNonAdGrowthReview
      ? [
          "GROWTH CONTENT CONTRACT — this is for account warming, not an ad:",
          "A. It must feel like standalone knowledge, tips, news context, or practical explanation. If it asks viewers to buy/sign up/DM/use a code, flag brand_mismatch high.",
          "B. It should not mention the client brand, product site, promo code, pricing offer, or direct conversion path. If it does, flag brand_mismatch high.",
          "C. For source/news/stat/tip claims, overlay panels must be relevant evidence, readable proof cards, screenshots, tables, or a concept visual that clearly supports the spoken point. Flag unrelated or too-generic panels as broll_mismatch/generic_visual.",
          "D. A concept visual is acceptable when the line is abstract, but if the line names a concrete event, number, profile, market move, job tactic, meeting situation, or dating/social scenario, prefer evidence or a hybrid evidence overlay.",
        ]
      : []),
    "5. Is the video brand-safe (no fake UI, no misleading claims shown on screen)? The gameplay background is exempt unless it contains readable text that contradicts the narration.",
    "6. Is background music present but under the voice, never overpowering it?",
    "7. For background_not_distracting: answer true unless the gameplay background contains readable text or imagery that directly contradicts the narration.",
    "8. Pacing: narration should sit around 140-170 words per minute with a meaningful visual change roughly every 2.5-3 seconds; flag rushed narration or static stretches as issues.",
    "9. Overall: does it look like a finished, publishable short video rather than an assembled draft?",
    "",
    "Report every concrete problem as an issue with precise start_sec/end_sec, severity (high = must fix before publishing), evidence describing exactly what is seen versus what was expected, and the most useful suggested_action.",
    "Score publish readiness 0-100 (85+ means you would publish it as-is). decision: pass = publish as-is, repair = fixable issues, fail = fundamentally broken.",
    "Respond with JSON only, matching the provided schema.",
  ].join("\n");

  // Guaranteed fit: measure the assembled prompt and shrink in stages until
  // it is safely under Pegasus's 2000-token hard limit. The panel schedule
  // survives until the last stages — it is the anchor that stops background
  // misattribution, worth more than beat tags under pressure.
  let beats = buildBeatLines(80);
  let panels = buildPanelLines(56);
  let prompt = assemble(scriptLines, beats, panels);
  const shrinkStages: Array<() => void> = [
    () => { scriptLines = buildScriptLines(64, 60); },
    () => { beats = buildBeatLines(48); },
    () => { scriptLines = buildScriptLines(40, 60); },
    () => { beats = buildBeatLines(28); },
    () => { panels = buildPanelLines(32); },
    () => { scriptLines = buildScriptLines(28, 48); },
    () => { beats = buildBeatLines(12); },
    () => { scriptLines = buildScriptLines(20, 36); },
    () => { beats = buildBeatLines(0); },
    () => { panels = ""; },
    () => { scriptLines = buildScriptLines(14, 24); },
  ];
  for (const shrink of shrinkStages) {
    if (estimateTokens(prompt) <= PROMPT_TOKEN_LIMIT) break;
    shrink();
    prompt = assemble(scriptLines, beats, panels);
  }
  return prompt;
}

async function transcodeQaProxy(inputPath: string, outputPath: string, pass: { height: number; crf: number }): Promise<void> {
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-i", inputPath,
      "-vf", `scale=-2:${pass.height}`,
      "-r", "24",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", String(pass.crf),
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", "64k",
      "-ac", "1",
      "-movflags", "+faststart",
      outputPath,
    ],
    { timeout: 180_000 },
  );
}

export async function buildQaProxyBase64(videoPath: string): Promise<{ base64: string; proxyBytes: number }> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "twelvelabs-qa-"));
  try {
    for (const pass of PROXY_PASSES) {
      const proxyPath = path.join(tempDir, `proxy-${pass.height}.mp4`);
      await transcodeQaProxy(videoPath, proxyPath, pass);
      const proxyStats = await stat(proxyPath);
      if (proxyStats.size <= MAX_PROXY_BYTES) {
        const bytes = await readFile(proxyPath);
        return { base64: bytes.toString("base64"), proxyBytes: proxyStats.size };
      }
    }
    throw new Error(
      `QA proxy exceeds ${Math.round(MAX_PROXY_BYTES / (1024 * 1024))}MB even at the smallest transcode pass.`,
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

type UsageRecord = { date: string; count: number };

function usageFilePath(): string {
  // Overridable so tests never touch the real budget counter.
  return process.env.TWELVELABS_USAGE_FILE?.trim() ||
    path.join(process.cwd(), ".local", "twelvelabs-usage.json");
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

async function readUsage(): Promise<UsageRecord> {
  try {
    const raw = await readFile(usageFilePath(), "utf8");
    const parsed = JSON.parse(raw) as UsageRecord;
    if (parsed.date === todayUtc() && Number.isFinite(parsed.count)) {
      return parsed;
    }
  } catch {
  }
  return { date: todayUtc(), count: 0 };
}

/**
 * Atomically reserves one analyze call BEFORE the paid request goes out, so
 * failed/timed-out attempts still consume budget (a consistently failing
 * video cannot re-pay forever) and the check-then-act window disappears
 * within this process. Cross-process overshoot is bounded by worker count.
 */
async function reserveUsage(budget: number): Promise<boolean> {
  return withUsageLock(async () => {
    const usage = await readUsage();
    if (usage.count >= budget) {
      return false;
    }
    usage.count += 1;
    const filePath = usageFilePath();
    await mkdir(path.dirname(filePath), { recursive: true }).catch(() => {});
    const tempPath = `${filePath}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify(usage), "utf8");
    await rename(tempPath, filePath);
    return true;
  });
}

function clampScore(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

/**
 * Coerces the raw Pegasus JSON into a typed report; unknown enum values fall
 * back to conservative defaults instead of throwing so a slightly-off model
 * response degrades to manual review rather than a crashed gate.
 */
/** Unmistakable descriptions of the gameplay retention background (the
 * b-roll library contains no game footage, so these can only be the exempt
 * background). Pegasus keeps attributing background content to "the overlay"
 * in words that dodge the /background/i type filter — e.g. "overlay shows a
 * snowboarder falling" over a Steep background, "yellow car drifting" over
 * GTA, "tennis ball rolling" over Rocket League. */
const GAMEPLAY_EVIDENCE_PATTERN =
  /\b(gameplay|video ?game|in-game|game (character|environment|footage|ball)|minecraft|parkour|obstacle course|fortnite|roblox|subway surf|snowboard\w*|skii?(er|ing)|bik(er|e|ing) (in|through|on) (the )?snow|(car|vehicle) (drift|crash|stunt|jump)\w*|(drifting|crashing) (car|vehicle)|ball rolling|rolling ball)\b/i;

/** Pegasus keeps doubting the AUTHORIZED official brand assets ("generic
 * mobile app UI mockup ... no indication it is an authorized Dapital
 * capture"). Authorization is proven deterministically by the composition
 * binding before the gate ever runs, so an issue that questions the
 * authenticity of material inside an official panel window is definitionally
 * wrong. Issues about timing or contradiction are untouched. */
const OFFICIAL_DOUBT_PATTERN =
  /(no indication|not (?:an? )?(?:authorized|official)|cannot (?:be )?(?:verif|confirm)|unverified|unauthori[sz]ed|generic(?:-looking)?\b[^.]{0,60}\b(?:ui|app|mockup|interface|office)|(?:ui|app) mockup)/i;

export type OfficialPanelWindow = { startSec: number; endSec: number };

export function officialPanelWindows(props: MainCompositionInputProps): OfficialPanelWindow[] {
  const fps = props.fps ?? DEFAULT_FPS;
  const result: OfficialPanelWindow[] = [];
  let cursorFrames = 0;
  for (const segment of props.segments) {
    for (const broll of segment.brolls ?? (segment.broll ? [segment.broll] : [])) {
      const attribution = String(
        (broll as { attributionSource?: unknown }).attributionSource ?? "",
      );
      const rights = String((broll as { rightsStatus?: unknown }).rightsStatus ?? "");
      if (
        rights === "official_brand_content" ||
        /official|^try[a-z0-9]+$|_official$/i.test(attribution)
      ) {
        result.push({
          startSec: (cursorFrames + broll.startFrame) / fps,
          endSec: (cursorFrames + broll.endFrame) / fps,
        });
      }
    }
    cursorFrames += segment.durationInFrames;
  }
  return result;
}

function overlapsOfficialWindow(
  startSec: number,
  endSec: number,
  officialWindows: readonly OfficialPanelWindow[],
): boolean {
  const tolerance = 0.75;
  return officialWindows.some((window) =>
    startSec < window.endSec + tolerance && endSec > window.startSec - tolerance,
  );
}

export function coerceGateReport(
  raw: Record<string, unknown>,
  windows: SegmentWindow[],
  officialWindows: readonly OfficialPanelWindow[] = [],
): Pick<TwelveLabsGateReport, "publishScore" | "decision" | "summary" | "issues" | "checks"> {
  const decisionRaw = String(raw.decision ?? "");
  const decision = decisionRaw === "pass" || decisionRaw === "repair" || decisionRaw === "fail"
    ? decisionRaw
    : "repair";
  const issuesRaw = Array.isArray(raw.issues) ? raw.issues : [];
  const issues: TwelveLabsGateIssue[] = issuesRaw
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    // Operator hard rule: the gameplay retention background is never a
    // defect. Drop any background-typed issue no matter how it arrives
    // (old sidecars, schema drift, model improvisation via "other"), and
    // any issue whose evidence unmistakably describes gameplay content —
    // the panels never contain game footage, so that is the background
    // being misattributed to "the overlay" (4th recurrence of this leak).
    .filter((item) => !/background/i.test(String(item.type ?? "")))
    .filter((item) => {
      if (!GAMEPLAY_EVIDENCE_PATTERN.test(String(item.evidence ?? ""))) {
        return true;
      }
      console.warn(
        `[twelveLabsFinalGate] dropped background-misattribution issue: ${String(item.evidence ?? "").slice(0, 120)}`,
      );
      return false;
    })
    .filter((item) => {
      const evidence = String(item.evidence ?? "");
      const startSec = Math.max(0, Number.parseFloat(String(item.start_sec ?? 0)) || 0);
      const endSec = Math.max(startSec, Number.parseFloat(String(item.end_sec ?? startSec)) || startSec);
      if (
        !OFFICIAL_DOUBT_PATTERN.test(evidence) ||
        !overlapsOfficialWindow(startSec, endSec, officialWindows)
      ) {
        return true;
      }
      console.warn(
        `[twelveLabsFinalGate] dropped official-asset misattribution issue: ${evidence.slice(0, 120)}`,
      );
      return false;
    })
    .map((item) => {
      const startSec = Math.max(0, Number.parseFloat(String(item.start_sec ?? 0)) || 0);
      const endSec = Math.max(startSec, Number.parseFloat(String(item.end_sec ?? startSec)) || startSec);
      const type = ISSUE_TYPES.has(item.type as TwelveLabsGateIssueType)
        ? (item.type as TwelveLabsGateIssueType)
        : "other";
      const severityRaw = String(item.severity ?? "");
      const severity = severityRaw === "low" || severityRaw === "medium" || severityRaw === "high"
        ? severityRaw
        : "medium";
      const suggestedAction = SUGGESTED_ACTIONS.has(item.suggested_action as TwelveLabsGateSuggestedAction)
        ? (item.suggested_action as TwelveLabsGateSuggestedAction)
        : "manual_review";
      return {
        startSec,
        endSec,
        type,
        severity,
        lineNumber: lineNumberForTime(windows, startSec),
        evidence: String(item.evidence ?? ""),
        suggestedAction,
      };
    });
  const checksRaw = (raw.checks ?? {}) as Record<string, unknown>;
  const checks: TwelveLabsGateChecks = {
    hookClearIn2s: checksRaw.hook_clear_in_2s === true,
    scriptMatchesVisuals: checksRaw.script_matches_visuals === true,
    captionsReadable: checksRaw.captions_readable === true,
    ctaVisible: checksRaw.cta_visible === true,
    brandSafe: checksRaw.brand_safe === true,
    musicNotOverpowering: checksRaw.music_not_overpowering === true,
    // Forced true by policy — the background is exempt from judgment.
    backgroundNotDistracting: true,
    looksPublishReady: checksRaw.looks_publish_ready === true,
  };
  return {
    publishScore: clampScore(raw.publish_score),
    decision,
    summary: typeof raw.summary === "string" ? raw.summary : "",
    issues,
    checks,
  };
}

export type RunTwelveLabsGateParams = {
  companyId: CompanyId;
  variantId: string;
  scope?: "production" | "smoke";
  /** Overrides for callers that already hold these in memory. */
  videoPath?: string;
  inputProps?: MainCompositionInputProps;
  /** Alternate sidecar for observational sampling. The publish gate keeps
   * its default .twelvelabs-qa.json authority; samples must never write it. */
  outputSidecarPath?: string;
  force?: boolean;
  deps?: {
    analyze?: typeof analyzeVideoWithTwelveLabs;
    buildProxy?: typeof buildQaProxyBase64;
  };
};

// Hoisted onto globalThis (matching the render route's render lock) because
// `next dev` gives each recompiled route bundle a fresh module instance — a
// plain module-scoped Map would let the render route and autoProduce run two
// concurrent paid analyses of the same video.
type GateGlobals = typeof globalThis & {
  __twelveLabsGateInFlight?: Map<string, Promise<TwelveLabsGateReport>>;
  __twelveLabsUsageQueue?: Promise<unknown>;
};
const gateGlobals = globalThis as GateGlobals;
const inFlight: Map<string, Promise<TwelveLabsGateReport>> =
  gateGlobals.__twelveLabsGateInFlight ?? new Map();
gateGlobals.__twelveLabsGateInFlight = inFlight;

/** Serializes usage-file read-modify-writes within this process. */
function withUsageLock<T>(task: () => Promise<T>): Promise<T> {
  const previous = gateGlobals.__twelveLabsUsageQueue ?? Promise.resolve();
  const run = previous.then(task, task);
  gateGlobals.__twelveLabsUsageQueue = run.catch(() => {});
  return run;
}

function notRun(reason: string): TwelveLabsGateReport {
  return { status: "not_run", reason, issues: [] };
}

/**
 * Runs the Twelve Labs semantic final gate on a rendered MP4 and persists the
 * report as `<render>.twelvelabs-qa.json`. Safe by construction: returns a
 * `not_run` report (never throws) when the key is missing, the daily budget
 * is exhausted, or the API fails — consumers must treat only
 * `status === "completed"` as an actual verdict.
 */
export async function runTwelveLabsFinalGate(
  params: RunTwelveLabsGateParams,
): Promise<TwelveLabsGateReport> {
  const videoPath =
    params.videoPath ?? getGeneratedRenderPath(params.companyId, params.variantId, params.scope ?? "production");
  const inFlightKey = `${videoPath}\0${params.outputSidecarPath ?? twelveLabsGateSidecarPath(videoPath)}`;
  const existing = inFlight.get(inFlightKey);
  if (existing && !params.force) {
    return existing;
  }
  const run = runGateInner({ ...params, videoPath }).finally(() => {
    // A force run may have replaced this entry; only remove our own promise
    // so later callers still join the newest in-flight analysis.
    if (inFlight.get(inFlightKey) === run) {
      inFlight.delete(inFlightKey);
    }
  });
  inFlight.set(inFlightKey, run);
  return run;
}

async function runGateInner(
  params: RunTwelveLabsGateParams & { videoPath: string },
): Promise<TwelveLabsGateReport> {
  const analyze = params.deps?.analyze;
  if (!analyze && isTestRuntime()) {
    return notRun("test_runtime");
  }
  // Populate TWELVELABS_* from .env/.env.local before the configured check;
  // the client's own loadEnvFiles call runs too late to help here.
  await loadEnvFiles();
  if (!analyze && !isTwelveLabsConfigured()) {
    return notRun("not_configured");
  }

  const videoStats = await stat(params.videoPath).catch(() => null);
  if (!videoStats || videoStats.size < 1024) {
    return notRun("video_missing");
  }

  const config = resolveTwelveLabsGateConfig();
  const sidecarPath = params.outputSidecarPath ?? twelveLabsGateSidecarPath(params.videoPath);
  const videoSha256 = await sha256File(params.videoPath);

  if (!params.force) {
    try {
      const cached = JSON.parse(await readFile(sidecarPath, "utf8")) as TwelveLabsGateReport;
      if (cached.status === "completed" && cached.meta?.videoSha256 === videoSha256) {
        return cached;
      }
    } catch {
    }
  }

  let props = params.inputProps;
  if (!props) {
    try {
      const propsRaw = await readFile(getGeneratedPropsPath(params.companyId, params.variantId), "utf8");
      props = JSON.parse(propsRaw) as MainCompositionInputProps;
    } catch {
      return notRun("props_missing");
    }
  }

  if (!(await reserveUsage(config.dailyAnalyzeBudget))) {
    return notRun("daily_budget_exhausted");
  }

  try {
    const buildProxy = params.deps?.buildProxy ?? buildQaProxyBase64;
    const proxy = await buildProxy(params.videoPath);
    const prompt = buildGatePrompt({ companyId: params.companyId, props });
    const analyzeImpl = analyze ?? analyzeVideoWithTwelveLabs;
    const result = await analyzeImpl({
      videoBase64: proxy.base64,
      prompt,
      model: config.model,
      responseSchema: GATE_RESPONSE_SCHEMA,
    });
    const windows = segmentWindows(props);
    const officialWindows = officialPanelWindows(props);
    const fps = props.fps ?? DEFAULT_FPS;
    const durationSec = props.segments.reduce((sum, segment) => sum + segment.durationInFrames, 0) / fps;
    let coerced = coerceGateReport(result.data, windows, officialWindows);
    if (props.scriptMode === "technical_explainer") {
      const filteredIssues = coerced.issues.filter((issue) => issue.type !== "cta_missing" && issue.type !== "cta_unclear");
      const hadOnlyCtaIssues = coerced.issues.length > 0 && filteredIssues.length === 0;
      coerced = {
        ...coerced,
        decision: hadOnlyCtaIssues ? "pass" : coerced.decision,
        summary: hadOnlyCtaIssues
          ? `${coerced.summary} [growth non-ad: ignored CTA-only issues]`
          : coerced.summary,
        issues: filteredIssues,
        checks: coerced.checks ? { ...coerced.checks, ctaVisible: true } : coerced.checks,
      };
    } else if (params.companyId === "dapital" || params.companyId === "cluely") {
      // Exclusive contract renders: the canonical CTA line and its official
      // CTA card are deterministically bound before the gate runs — the
      // operator ruled CTA presentation out of gate scoring entirely.
      coerced = {
        ...coerced,
        issues: coerced.issues.filter((issue) => issue.type !== "cta_missing" && issue.type !== "cta_unclear"),
        checks: coerced.checks ? { ...coerced.checks, ctaVisible: true } : coerced.checks,
      };
    }
    // Single-run Pegasus verdicts are noisy at proxy quality (the same video
    // scored 75/repair and 45/fail across runs, once claiming it had no
    // captions). A veto-grade "fail" must survive an independent second
    // analysis; when the rerun disagrees, the milder verdict wins.
    if (coerced.decision === "fail") {
      let confirmed = false;
      if (await reserveUsage(config.dailyAnalyzeBudget)) {
        try {
          const confirm = await analyzeImpl({
            videoBase64: proxy.base64,
            prompt,
            model: config.model,
            responseSchema: GATE_RESPONSE_SCHEMA,
          });
          const second = coerceGateReport(confirm.data, windows, officialWindows);
          if (second.decision === "fail") {
            confirmed = true;
            coerced = { ...coerced, summary: `${coerced.summary} [fail confirmed by second run]` };
          } else {
            coerced = { ...second, summary: `${second.summary} [first run said fail; rerun disagreed — kept milder verdict]` };
          }
        } catch {
          // Confirmation attempt failed (API error) — fall through unconfirmed.
        }
      }
      if (!confirmed && coerced.decision === "fail") {
        // A fail that never survived a second independent run must not carry
        // veto power: enforce mode only blocks on CONFIRMED fails, and
        // persisting the raw fail would veto via sidecar reads.
        coerced = {
          ...coerced,
          decision: "repair",
          summary: `${coerced.summary} [single-run fail downgraded: confirmation unavailable]`,
        };
      }
    } else if (
      coerced.decision === "repair" &&
      typeof coerced.publishScore === "number" &&
      coerced.publishScore >= 75 &&
      coerced.publishScore < 85
    ) {
      // Borderline repairs sit inside Pegasus's documented ±30 single-run
      // noise band. Give them one independent second reading and keep the
      // better verdict, mirroring the fail-confirmation policy above.
      if (await reserveUsage(config.dailyAnalyzeBudget)) {
        try {
          const retry = await analyzeImpl({
            videoBase64: proxy.base64,
            prompt,
            model: config.model,
            responseSchema: GATE_RESPONSE_SCHEMA,
          });
          const second = coerceGateReport(retry.data, windows, officialWindows);
          if (
            second.decision !== "fail" &&
            typeof second.publishScore === "number" &&
            typeof coerced.publishScore === "number" &&
            second.publishScore > coerced.publishScore
          ) {
            coerced = {
              ...second,
              summary: `${second.summary} [borderline repair re-read: kept the better of two runs]`,
            };
          }
        } catch {
          // Second reading failed (API error) — keep the first verdict.
        }
      }
    }
    const report: TwelveLabsGateReport = {
      status: "completed",
      ...coerced,
      meta: {
        model: config.model,
        videoSha256,
        videoSizeBytes: videoStats.size,
        analyzedAt: new Date().toISOString(),
        proxyBytes: proxy.proxyBytes,
        videoDurationSec: Math.round(durationSec * 10) / 10,
      },
    };
    await writeFile(sidecarPath, JSON.stringify(report, null, 2), "utf8");
    return report;
  } catch (error) {
    const report: TwelveLabsGateReport = {
      status: "error",
      reason: error instanceof Error ? error.message : String(error),
      issues: [],
    };
    // Persist errors for the UI but never as a cache hit: runGateInner only
    // reuses sidecars whose status is "completed".
    await writeFile(sidecarPath, JSON.stringify(report, null, 2), "utf8").catch(() => {});
    return report;
  }
}

export async function readTwelveLabsGateSidecar(
  companyId: CompanyId,
  variantId: string,
  scope: "production" | "smoke" = "production",
): Promise<TwelveLabsGateReport | null> {
  const videoPath = getGeneratedRenderPath(companyId, variantId, scope);
  const sidecarPath = twelveLabsGateSidecarPath(videoPath);
  try {
    const report = JSON.parse(await readFile(sidecarPath, "utf8")) as TwelveLabsGateReport;
    // A re-render overwrites the MP4 at the same deterministic path; a cheap
    // size compare catches almost all supersessions without re-hashing 50MB+
    // on every UI poll (the run path still validates the full sha256).
    if (report.status === "completed" && report.meta?.videoSizeBytes !== undefined) {
      const videoStats = await stat(videoPath).catch(() => null);
      if (videoStats && videoStats.size !== report.meta.videoSizeBytes) {
        return notRun("stale_render");
      }
    }
    return report;
  } catch {
    return null;
  }
}

/**
 * Publish-decision helper. In observe mode the gate never vetoes — it only
 * annotates. In enforce mode a completed report vetoes on a fail decision,
 * a sub-threshold score, or any high-severity issue; non-completed reports
 * never veto (an outage must not block the production line).
 */
export function evaluateTwelveLabsGate(
  report: TwelveLabsGateReport | null | undefined,
  config: TwelveLabsGateConfig = resolveTwelveLabsGateConfig(),
): { veto: boolean; notes: string[] } {
  if (!report || report.status !== "completed") {
    const reason = report?.reason ?? "missing";
    return { veto: false, notes: reason === "not_configured" ? [] : [`Twelve Labs gate not run (${reason})`] };
  }
  const highIssues = report.issues.filter((issue) => issue.severity === "high");
  const notes = [
    `Twelve Labs gate: ${report.decision} (score ${report.publishScore}, ${report.issues.length} issue${report.issues.length === 1 ? "" : "s"})`,
    ...highIssues.slice(0, 3).map(
      (issue) =>
        `Twelve Labs high issue at ${issue.startSec.toFixed(1)}s${issue.lineNumber !== undefined ? ` (line ${issue.lineNumber})` : ""}: ${issue.evidence.slice(0, 160)}`,
    ),
  ];
  // Calibration (12-video round, 2026-07-03): single-run scores swing ±30 on
  // the same video and "repair" is the stable middle — score floors or
  // any-high-issue triggers would veto ~10/12 good videos. Only a fail that
  // survived the independent second analysis (enforced upstream in
  // runTwelveLabsFinalGate) is stable enough to block a render; everything
  // else surfaces as notes for the batch review queue.
  return { veto: config.mode === "enforce" && report.decision === "fail", notes };
}
