import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { capSfxEventDensity } from "@/lib/beatTimeline";
import { loadBrandPlaybook, type BrandPlaybook, type PlaybookSlot } from "@/lib/brandPlaybook";
import {
  exclusiveContractLineAllowsAiFallback,
  exclusiveContractLineContinuesPreviousVisual,
  type ExclusiveVisualContract,
  type ExclusiveVisualContractLine,
} from "@/lib/exclusiveVisualContract";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { validateLocalImageFile } from "@/lib/localImageDecode";
import { generateImageWithOpenAI } from "@/lib/openai";
import {
  cacheDapitalLibraryClipUrl,
  dapitalCandidateSemanticRelevance,
  listDapitalLibraryCandidatesForSlot,
  rotateNearTopCandidates,
} from "@/lib/dapitalBrollLibrary";
import { hookGraphicPrompt } from "@/lib/studioBroll";
import { deliveredDurationSec, generateBrollVideo, generateBrollVideoFromImage } from "@/lib/_node/videoGenClient";
import type {
  BeatTimelineBeat,
  FrameBroll,
  FrameSegment,
  MainCompositionInputProps,
  PlannedSegment,
  SfxEvent,
} from "@/lib/types";

/**
 * Generic, playbook-driven beat b-roll engine — the parameterized form of the
 * cluely applier. Every brand constant (slot taxonomy, keyword routing, AI
 * briefs, reveal rules, gallery bars, SFX assets) comes from the company's
 * playbook JSON, so onboarding a new company needs no code.
 */

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

/** Gameplay peek left at each panel's tail (~0.5s at 30fps) so the parkour
 * background stays visible for rhythm — the format's retention premise. */
const RHYTHM_GAP_FRAMES = 14;

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" ||
    process.env.npm_lifecycle_event === "test" ||
    process.env.NODE_TEST_CONTEXT === "child-v8";
}

function wordRegex(body: string): RegExp {
  return new RegExp(`\\b(${body})\\b`, "i");
}

function slotForText(
  playbook: BrandPlaybook,
  text: string,
  beatFunction?: BeatTimelineBeat["function"],
  speaker?: string,
): PlaybookSlot {
  const beat = playbook.beatBroll!;
  const byName = new Map(beat.slots.map((slot) => [slot.name, slot]));
  const brandRegex = wordRegex(playbook.brandMentionPattern);
  const reactionSlot = beat.slots.find((slot) => slot.isReactionMeme);
  if (
    reactionSlot?.keywords &&
    speaker?.toLowerCase() === "stewie" &&
    beatFunction !== "cta" &&
    wordRegex(reactionSlot.keywords).test(text.toLowerCase()) &&
    !brandRegex.test(text)
  ) {
    return reactionSlot;
  }
  const ctaSlot = byName.get(beat.ctaSlot)!;
  if (beatFunction === "cta" || (ctaSlot.keywords && wordRegex(ctaSlot.keywords).test(text.toLowerCase()))) {
    return ctaSlot;
  }
  for (const slot of beat.slots) {
    if (slot.isReactionMeme || slot.name === beat.ctaSlot) continue;
    if (slot.keywords && wordRegex(slot.keywords).test(text.toLowerCase())) {
      return slot;
    }
  }
  return byName.get(beat.defaultSlot)!;
}

export function exclusiveContractSemanticAiPrompt(spokenText: string): string {
  const moderationSafeScene = spokenText
    .replace(/\b(?:lobotomy patient|lobotomized person)\b/gi, "person suddenly forgetting what to say")
    .replace(/\braw[- ]?dogg(?:ed|ing)?\b/gi, "improvised without preparation")
    .replace(/\b(?:shit|bullshit|fuck(?:ed|ing)?|bitch|asshole)\b/gi, "nonsense")
    .replace(/\b(?:my|your|his|her|their) ex gave (?:me|you|him|her|them) in bed\b/gi, "someone showed during an awkward conversation")
    .replace(/\bdead eyes\b/gi, "a disappointed expression")
    .replace(/\bsilent prayer for it to end\b/gi, "quietly wishing the awkward moment would end")
    .replace(/\bfaked? (?:my|your|his|her|their) resume\b/gi, "felt unprepared in the interview");
  return [
    "Create a realistic cinematic horizontal 16:9 B-roll still for a fast dialogue video.",
    `Illustrate this spoken line as a clear real-world scene or one restrained, immediately readable visual metaphor: ${moderationSafeScene}`,
    "Prefer literal people, objects, actions, settings, and emotion when the line provides them. For an abstract line, use one simple visual metaphor without inventing an event or fact.",
    "No logos, readable text, captions, subtitles, watermarks, floating panels, software interfaces, assistant suggestions, or invented claims.",
    "Do not add any capability or event that is absent from the supplied scene.",
  ].join("\n");
}

export function exclusiveContractAiSpokenText(
  contractLine: Pick<ExclusiveVisualContractLine, "spokenText"> | undefined,
  beatSpokenText: string,
): string {
  return contractLine?.spokenText ?? beatSpokenText;
}

function promptForSlot(
  playbook: BrandPlaybook,
  slot: PlaybookSlot,
  spokenText: string,
  context: string,
  contractBound = false,
): string {
  if (contractBound) {
    return exclusiveContractSemanticAiPrompt(spokenText);
  }
  if (slot.librarySlot === "hook_graphic") {
    // Hooks get the thumbnail-grade studio template (big claim typography,
    // giant number, evidence collage) — playbook brief/rules feed it via
    // studioBroll's playbook-aware brand branches.
    return hookGraphicPrompt(`${spokenText} ${context}`.slice(0, 400), playbook.companyId);
  }

  // Cluely's whole product IS a real-time on-screen answer overlay, so its
  // b-roll must SHOW that capability — a person on a call with a subtle
  // floating assistant panel surfacing a suggested answer the moment they'd
  // otherwise blank. The generic "no app UI / no readable text" ban below
  // erases exactly the thing the operator wants demonstrated, so cluely gets
  // a tailored brief that permits a tasteful, abstract overlay.
  if (playbook.companyId === "cluely") {
    return [
      "Create a realistic cinematic horizontal 16:9 B-roll image for a fast TikTok-style Cluely Peter/Stewie video.",
      "CORE SUBJECT: Cluely's real-time assist in action — a person mid video-call or interview (headphones, laptop) with a SUBTLE translucent floating answer panel glowing at the edge of their screen, as if it just surfaced the perfect thing to say the moment they'd otherwise freeze.",
      "The overlay may include text only if it is sparse, large, crisp, and intentionally readable. Prefer soft glassy blocks, dots, glow bars, or skeleton rows; never create dense fake suggested-answer lines, pricing, logos, specific claims, placeholder words, or garbled text.",
      "Premium blue workspace lighting, confident calm subject, instantly readable at a glance.",
      "Do not include Peter, Stewie, Family Guy characters, brand logos, captions, or subtitles.",
      `Script line: ${spokenText}`,
      `Nearby context: ${context}`,
      slot.aiBrief ?? "Show the real-time answer overlay helping someone nail the moment.",
    ].join("\n");
  }

  return [
    `Create a realistic horizontal 16:9 B-roll image for a fast TikTok-style ${playbook.displayName} Peter/Stewie video.`,
    "The image should be concrete, cinematic, and easy to understand at a glance.",
    "Do not include Peter, Stewie, Family Guy characters, unauthorized logos, captions, subtitles, fake claims, fake pricing, watermark, or garbled text.",
    `If screens appear, readable text is allowed only when it is sparse, large, crisp, and intentionally designed; otherwise use abstract blocks, shapes, or glow. Do not show anything that makes ${playbook.displayName} look malicious or scammy.`,
    `Script line: ${spokenText}`,
    `Nearby context: ${context}`,
    slot.aiBrief ?? "Show a concrete, relevant scene for this line with premium lighting.",
  ].join("\n");
}

function videoPromptForSlot(
  playbook: BrandPlaybook,
  slot: PlaybookSlot,
  spokenText: string,
  durationSec: number,
): string {
  return [
    `Cinematic 16:9 b-roll video clip for a fast ${playbook.displayName} TikTok-style video. ${durationSec} seconds.`,
    slot.aiBrief ?? "A concrete, relevant scene for this line with premium lighting.",
    `The moment being illustrated: ${spokenText.slice(0, 200)}`,
    "Smooth subtle camera movement, realistic motion, premium color grade.",
    "No text, no captions, no logos, no watermarks, no readable UI, no cartoon characters.",
  ].join(" ");
}

/** Every paid submit consumes budget, success or not — otherwise a failing
 * provider turns maxPerVideo into a per-segment retry loop of billed calls. */
export type VideoGenBudget = { paidCalls: number };

/** Prompts that failed generation recently — do not re-bill the same prompt
 * from every fanout variant in the same process while the provider or the
 * prompt itself is the problem. */
const videoFailureCooldown = new Map<string, number>();
const VIDEO_FAILURE_COOLDOWN_MS = 15 * 60_000;

/** True when the cache file at outputPath is usable. Distinguishes "ffprobe
 * says broken" (false) from "ffprobe unavailable" (null) — on hosts without
 * ffprobe fall back to a size sanity check instead of treating every cached
 * clip as a miss (which would re-bill generation on every render) or every
 * missing file as a hit. */
async function cachedGeneratedFileUsable(outputPath: string, minBytes: number): Promise<boolean> {
  const verdict = await validateLocalImageFile(outputPath).catch(() => false);
  if (verdict === false) return false;
  if (verdict === true) return true;
  const size = await stat(outputPath).then((s) => s.size).catch(() => 0);
  return size > minBytes;
}

/** Cache key deliberately EXCLUDES the per-video seed: fanout variants of the
 * same script reuse the clip, so generation cost scales per script. It DOES
 * include the requested duration, so a playbook duration change never serves
 * stale clips of the old length. */
async function generateAiVideoBroll(params: {
  playbook: BrandPlaybook;
  slot: PlaybookSlot;
  spokenText: string;
  budget: VideoGenBudget;
}): Promise<{ url: string; durationSec: number } | null> {
  if (isTestRuntime()) {
    return null;
  }
  const config = params.playbook.beatBroll?.aiVideo;
  if (!config?.enabled) {
    return null;
  }
  const requestedSec = config.durationSec ?? 5;
  const prompt = videoPromptForSlot(params.playbook, params.slot, params.spokenText, requestedSec);
  const durationSec = deliveredDurationSec(config.provider, requestedSec);
  const filename = `${params.playbook.companyId}-aivid-${hashValue(`${params.slot.name}:${prompt}:${requestedSec}`).slice(0, 16)}.mp4`;
  const outputPath = path.join(GENERATED_BROLL_DIR, filename);
  if (await cachedGeneratedFileUsable(outputPath, 100_000)) {
    return { url: generatedAssetUrl("broll", filename), durationSec };
  }
  const failedAt = videoFailureCooldown.get(filename);
  if (failedAt && Date.now() - failedAt < VIDEO_FAILURE_COOLDOWN_MS) {
    return null;
  }
  if (params.budget.paidCalls >= config.maxPerVideo) {
    return null;
  }
  const tempPath = `${outputPath}.${process.pid}.tmp`;
  try {
    params.budget.paidCalls += 1;
    const bytes = await generateBrollVideo({
      prompt,
      durationSec: requestedSec,
      provider: config.provider,
      model: config.model,
    });
    if (bytes.length < 100_000) {
      throw new Error(`suspiciously small video (${bytes.length}B)`);
    }
    await writeFile(tempPath, bytes);
    const verdict = await validateLocalImageFile(tempPath);
    if (verdict === false) {
      throw new Error("generated clip failed ffprobe validation");
    }
    if (verdict === null) {
      console.warn(`[playbookBeatBroll:${params.playbook.companyId}] ffprobe unavailable — accepting AI video clip on size check only`);
    }
    await rename(tempPath, outputPath);
    videoFailureCooldown.delete(filename);
    return { url: generatedAssetUrl("broll", filename), durationSec };
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    videoFailureCooldown.set(filename, Date.now());
    console.warn(`[playbookBeatBroll:${params.playbook.companyId}] AI video generation failed:`, error instanceof Error ? error.message : error);
    return null;
  }
}

function positiveEnvNumber(name: string, fallback: number, min: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  return Number.isFinite(parsed) ? Math.max(min, parsed) : fallback;
}

const PLAYBOOK_AI_BROLL_TIMEOUT_MS = positiveEnvNumber(
  "PLAYBOOK_AI_BROLL_TIMEOUT_MS",
  165_000,
  5_000,
);
const PLAYBOOK_AI_BROLL_TIMEOUT_THRESHOLD = positiveEnvNumber(
  "PLAYBOOK_AI_BROLL_TIMEOUT_THRESHOLD",
  2,
  1,
);
const PLAYBOOK_AI_BROLL_COOLDOWN_MS = positiveEnvNumber(
  "PLAYBOOK_AI_BROLL_COOLDOWN_MS",
  3 * 60_000,
  15_000,
);

let consecutiveAiBrollTimeouts = 0;
let aiBrollCooldownUntil = 0;

function aiBrollCircuitOpen(): boolean {
  return Date.now() < aiBrollCooldownUntil;
}

function noteAiBrollSuccess(): void {
  consecutiveAiBrollTimeouts = 0;
}

function noteAiBrollTimeout(label: string): void {
  consecutiveAiBrollTimeouts += 1;
  if (consecutiveAiBrollTimeouts >= PLAYBOOK_AI_BROLL_TIMEOUT_THRESHOLD) {
    aiBrollCooldownUntil = Date.now() + PLAYBOOK_AI_BROLL_COOLDOWN_MS;
    console.warn(
      `[playbookBeatBroll] AI b-roll relay degraded after ${consecutiveAiBrollTimeouts} timeouts (${label}); ` +
        `skipping AI b-roll for ${Math.round(PLAYBOOK_AI_BROLL_COOLDOWN_MS / 1000)}s and using library b-roll`,
    );
  }
}

/** Content-filter rejections (Azure/OpenAI 429 moderation_blocked). These are
 * NOT relay-health signals: they return in ~1s, are substantially stochastic
 * (the identical prompt often passes on retry), and must never trip the
 * degraded-relay breaker or masquerade as timeouts. */
function isModerationBlocked(error: unknown): boolean {
  return (
    error instanceof Error &&
    /moderation_blocked|content_policy|content policy|safety system|responsible ai/i.test(error.message)
  );
}

function isAiBrollTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    !isModerationBlocked(error) &&
    /\b(timeout|timed out|abort|aborted|operation was aborted|saturat|overload|429|socket|terminated)\b/i.test(error.message)
  );
}

/** How many image attempts a contract-bound AI line may spend on moderation
 * blocks outside operator speed mode. The relay may take tens of seconds to
 * return a moderation decision, so speed mode applies its own lower cap. */
const PLAYBOOK_CONTRACT_MODERATION_MAX_ATTEMPTS = positiveEnvNumber(
  "PLAYBOOK_CONTRACT_MODERATION_MAX_ATTEMPTS",
  6,
  1,
);

/** Benign style riders appended on later moderation retries. They vary the
 * wording the filter scores without changing the scene the prompt asks for. */
const MODERATION_RETRY_RIDERS = [
  "Brand-safe professional editorial illustration, family-friendly tone.",
  "Wholesome workplace stock-photography style, clean positive framing.",
  "Neutral corporate documentary style, respectful and safe-for-work.",
  "Bright optimistic advertising photography, universally appropriate subject matter.",
];

async function withAiBrollTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  label: string,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(
        new Error(
          `${label} timed out after ${Math.round(PLAYBOOK_AI_BROLL_TIMEOUT_MS / 1000)}s`,
        ),
      );
    }, PLAYBOOK_AI_BROLL_TIMEOUT_MS);
    timeout.unref?.();
  });
  try {
    return await Promise.race([run(controller.signal), timeoutPromise]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Motion brief for animating a contract still — the still already carries
 * the composition, so the video prompt only directs movement (dapital's
 * storyboardMotionPrompt pattern). */
function contractStillMotionPrompt(spokenText: string): string {
  return [
    "Animate this scene with subtle, realistic cinematic motion: gentle camera push-in or drift,",
    "ambient life (people shifting, soft light movement, natural secondary motion).",
    "Keep every element stable and legible. No scene change, no new text.",
    `Scene context: ${spokenText.replace(/\s+/g, " ").trim().slice(0, 200)}`,
  ].join(" ");
}

type AiBrollResult = {
  url: string;
  mediaType: "image" | "video";
  sourceDurationSec?: number;
};

async function generateAiBroll(params: {
  playbook: BrandPlaybook;
  slot: PlaybookSlot;
  spokenText: string;
  context: string;
  seed: string;
  singlePaidAttempt?: boolean;
  contractBound?: boolean;
}): Promise<AiBrollResult | null> {
  if (isTestRuntime()) {
    return null;
  }
  const prompt = promptForSlot(
    params.playbook,
    params.slot,
    params.spokenText,
    params.context,
    params.contractBound,
  );
  const baseName = `${params.playbook.companyId}-ai-${hashValue(`${params.seed}:${params.slot.name}:${params.spokenText}:${prompt}`).slice(0, 16)}`;
  const filename = `${baseName}.png`;
  const outputPath = path.join(GENERATED_BROLL_DIR, filename);
  const videoFilename = `${baseName}-motion.mp4`;
  const videoPath = path.join(GENERATED_BROLL_DIR, videoFilename);
  const animatedSec = deliveredDurationSec(undefined, 5);

  // Contract stills get dapital's image-to-video animation pass (operator
  // request: stop shipping static AI stills when the video model is connected),
  // gated by the playbook's aiVideo config so cost posture stays configurable.
  // Animation failure keeps the still.
  const speedMode = process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1";
  const animateContractStill = async (signal: AbortSignal): Promise<AiBrollResult | null> => {
    if (signal.aborted) throw new Error("AI b-roll generation aborted by its bounded deadline.");
    if (!params.contractBound) return null;
    if (!params.playbook.beatBroll?.aiVideo?.enabled) return null;
    // Production speed mode already gives still B-roll a restrained Ken Burns
    // treatment in BRollLayer. Do not turn an accepted still into a second
    // paid provider wait: the image-to-video client has its own multi-minute
    // poll lifecycle and cannot currently inherit this caller's AbortSignal.
    // Strict mode retains animation; speed mode keeps the real still instead
    // of holding the whole exclusive row for an optional embellishment.
    if (speedMode) return null;
    try {
      if (await cachedGeneratedFileUsable(videoPath, 50_000)) {
        return { url: generatedAssetUrl("broll", videoFilename), mediaType: "video", sourceDurationSec: animatedSec };
      }
      const stillBytes = await readFile(outputPath);
      const clip = await generateBrollVideoFromImage({
        imageBytes: stillBytes,
        prompt: contractStillMotionPrompt(params.spokenText),
        durationSec: 5,
      });
      if (signal.aborted) throw new Error("AI b-roll animation finished after its bounded deadline.");
      await writeFile(videoPath, clip);
      if (await cachedGeneratedFileUsable(videoPath, 50_000)) {
        return { url: generatedAssetUrl("broll", videoFilename), mediaType: "video", sourceDurationSec: animatedSec };
      }
      return null;
    } catch (error) {
      console.warn(
        `[playbookBeatBroll:${params.playbook.companyId}] image-to-video animation failed; keeping the still:`,
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }
  };

  const generate = async (signal: AbortSignal): Promise<AiBrollResult | null> => {
    if (await cachedGeneratedFileUsable(outputPath, 1_000)) {
      const animated = await animateContractStill(signal);
      if (animated) return animated;
      return { url: generatedAssetUrl("broll", filename), mediaType: "image" };
    }
    const requestBytes = async (): Promise<Buffer> => {
      const maxAttempts = params.contractBound
        ? (speedMode ? Math.min(2, PLAYBOOK_CONTRACT_MODERATION_MAX_ATTEMPTS) : PLAYBOOK_CONTRACT_MODERATION_MAX_ATTEMPTS)
        : 1;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (signal.aborted) throw new Error("AI b-roll generation aborted by its bounded deadline.");
        // First two attempts keep the exact prompt (identical retries clear a
        // stochastic filter surprisingly often); later ones add a style rider.
        const attemptPrompt = attempt < 2
          ? prompt
          : `${prompt} ${MODERATION_RETRY_RIDERS[(attempt - 2) % MODERATION_RETRY_RIDERS.length]}`;
        try {
          // Outside speed mode contract lines retain the full transport retry
          // chain. Speed mode uses one transport/model and an abortable 60s
          // ceiling, then lets the verified library fallback carry the line.
          return await generateImageWithOpenAI(attemptPrompt, {
            size: "1536x1024",
            signal,
            ...(params.contractBound && speedMode
              ? {
                  timeoutMs: Math.min(60_000, PLAYBOOK_AI_BROLL_TIMEOUT_MS),
                  requestAttempts: 1,
                  allowModelFallback: false,
                }
              : {}),
          });
        } catch (error) {
          lastError = error;
          if (!isModerationBlocked(error) || attempt + 1 >= maxAttempts) {
            throw error;
          }
          console.warn(
            `[playbookBeatBroll:${params.playbook.companyId}] moderation blocked attempt ${attempt + 1}/${maxAttempts} on contract line; retrying`,
          );
          await new Promise((resolve) => setTimeout(resolve, 400 + Math.floor(Math.random() * 900)));
        }
      }
      throw lastError instanceof Error ? lastError : new Error("AI b-roll generation failed.");
    };
    try {
      const bytes = await requestBytes();
      await writeFile(outputPath, bytes);
      if ((await validateLocalImageFile(outputPath)) === false) {
        return null;
      }
      const animated = await animateContractStill(signal);
      if (animated) return animated;
      return { url: generatedAssetUrl("broll", filename), mediaType: "image" };
    } catch (error) {
      console.warn(`[playbookBeatBroll:${params.playbook.companyId}] AI B-roll generation failed:`, error);
      if (isAiBrollTimeout(error)) {
        throw error;
      }
      return null;
    }
  };

  // Outside speed mode, contract-bound lines bypass an open breaker because
  // their empty assetIds slot requires generation. Speed mode's binding audit
  // explicitly accepts a relevant library clip, so it obeys the breaker too.
  const label = `${params.playbook.companyId} AI b-roll (${params.slot.name} line)`;
  if (aiBrollCircuitOpen() && (!params.contractBound || speedMode)) {
    console.warn(
      `[playbookBeatBroll:${params.playbook.companyId}] AI b-roll circuit open; using library fallback for ${label}`,
    );
    return null;
  }
  try {
    const result = await withAiBrollTimeout(generate, label);
    if (result) {
      noteAiBrollSuccess();
    }
    return result;
  } catch (error) {
    if (isAiBrollTimeout(error)) {
      noteAiBrollTimeout(label);
    }
    console.warn(
      `[playbookBeatBroll:${params.playbook.companyId}] AI b-roll skipped for ${label}; using library fallback:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function wordFrameForAnchor(segment: FrameSegment, anchor: RegExp): number {
  const word = segment.words.find((item) => anchor.test(item.text));
  return word?.startFrame ?? 0;
}

function startFrameForSlot(segment: FrameSegment, slot: PlaybookSlot): number {
  if (!slot.startAnchor) {
    return 0;
  }
  return wordFrameForAnchor(segment, wordRegex(slot.startAnchor));
}

function durationFramesForSlot(slot: PlaybookSlot, segment: FrameSegment, startFrame: number): number {
  return Math.max(42, Math.min(slot.durationFrames, segment.durationInFrames - startFrame));
}

/** dapital's normalizeSegmentBrolls rule, ported: enforce the minimum hold
 * AFTER clamping to the segment end. The pre-clamp floor above is defeated
 * whenever a startAnchor lands near the last word — endFrame gets clamped
 * and the panel flickers for a few frames (0.4s panels shipped). Pull the
 * start back to recover 42 frames (1.4s); drop anything still under 10. */
function finalizePanel(broll: FrameBroll | null, segment: FrameSegment): FrameBroll | null {
  if (!broll) return null;
  const endFrame = Math.min(segment.durationInFrames, broll.endFrame);
  const startFrame = endFrame - broll.startFrame < 42
    ? Math.max(0, endFrame - 42)
    : broll.startFrame;
  if (endFrame - startFrame < 10) {
    return null;
  }
  if (startFrame === broll.startFrame && endFrame === broll.endFrame) {
    return broll;
  }
  return { ...broll, startFrame, endFrame };
}

/** Stretches a chosen b-roll toward the segment end (bounded by BRollLayer's
 * per-media display caps) so long lines are not left with bare tails. */
function extendBrollToSegment(broll: FrameBroll, segment: FrameSegment): FrameBroll {
  const tail = segment.durationInFrames - broll.endFrame;
  if (tail <= 36) {
    return broll;
  }
  const isProductish = /product|cta|proof/i.test(`${broll.query ?? ""} ${broll.title ?? ""}`);
  const capFrames = broll.mediaType === "video" || broll.mediaType === "gif"
    ? (isProductish ? 216 : 168)
    : 174;
  return {
    ...broll,
    endFrame: Math.min(segment.durationInFrames, Math.max(broll.endFrame, broll.startFrame + capFrames)),
  };
}

function contextForSegment(inputProps: MainCompositionInputProps, segment: FrameSegment): string {
  const index = inputProps.segments.findIndex((item) => item.id === segment.id);
  const start = Math.max(0, index - 2);
  const end = Math.min(inputProps.segments.length, index + 3);
  return inputProps.segments
    .slice(start, end)
    .map((item) => `${item.speaker}: ${item.text}`)
    .join("\n")
    .slice(0, 1000);
}

function seedFromInputProps(inputProps: MainCompositionInputProps): string {
  return hashValue(inputProps.segments.map((segment) => segment.audioUrl || segment.text).join("|")).slice(0, 10);
}

function brandReferenceBroll(playbook: BrandPlaybook, segment: FrameSegment, slot: PlaybookSlot): FrameBroll | null {
  if (!playbook.brandReferenceAsset) {
    return null;
  }
  const startFrame = Math.max(0, Math.min(segment.durationInFrames - 1, startFrameForSlot(segment, slot)));
  const durationFrames = durationFramesForSlot(slot, segment, startFrame);
  return {
    url: playbook.brandReferenceAsset,
    startFrame,
    endFrame: Math.min(segment.durationInFrames, startFrame + durationFrames),
    source: "manual",
    mediaType: "image",
    query: `${playbook.companyId} approved brand reference | ${slot.name}`,
    title: slot.name === playbook.beatBroll!.ctaSlot
      ? `${playbook.displayName} CTA brand reference`
      : `${playbook.displayName} product reference`,
    anchorPhrase: null,
    attributionSource: `${playbook.companyId}_brand_reference`,
  };
}

function plannedSegmentFor(slot: PlaybookSlot, segment: FrameSegment, text: string, companyId: string): PlannedSegment {
  return {
    id: `${segment.id}-${slot.name}`,
    lineNumber: segment.lineNumber,
    rawLine: `${segment.speaker}: ${text}`,
    text,
    scriptMode: segment.scriptMode,
    speaker: segment.speaker,
    speakerSource: "inferred",
    manualBroll: null,
    highlightPhrases: [],
    highlightSource: "none",
    brollPlan: {
      decisionSource: "director",
      sopSlotType: slot.librarySlot,
      visualType: slot.librarySlot === "reaction_meme" ? "reaction_meme" : "playbook_visual",
      searchQuery: `${text} ${companyId} approved library`,
      reactionQuery: slot.librarySlot === "reaction_meme" ? text : "",
      generationPrompt: "",
      anchorPhrase: null,
      confidence: 1,
      visualReason: `Playbook slot ${slot.name} mapped to library slot ${slot.librarySlot}.`,
      reuseReason: "none",
    },
  };
}

async function galleryBrollForSegment(params: {
  playbook: BrandPlaybook;
  segment: FrameSegment;
  slot: PlaybookSlot;
  text: string;
  usedBrollUrls: Set<string>;
  isPreReveal: boolean;
  seed: string;
  requiredAssetIds?: readonly string[];
  minSemanticKeywordOverlap?: number;
}): Promise<FrameBroll | null> {
  const { playbook, slot } = params;
  const librarySlot = slot.librarySlot;
  if (params.isPreReveal && (librarySlot === "product_bridge" || librarySlot === "cta_card")) {
    return null;
  }
  const listedCandidates = await listDapitalLibraryCandidatesForSlot({
    companyId: playbook.companyId as never,
    slot: librarySlot,
    limit: params.requiredAssetIds === undefined ? 4 : 200,
    segment: plannedSegmentFor(slot, params.segment, params.text, playbook.companyId),
  });
  const requiredAssetIds = params.requiredAssetIds === undefined
    ? undefined
    : new Set(params.requiredAssetIds.map((assetId) => assetId.trim()).filter(Boolean));
  const contractBound = requiredAssetIds !== undefined;
  const candidates = rotateNearTopCandidates(
    requiredAssetIds === undefined
      ? listedCandidates
      : listedCandidates.filter((candidate) => requiredAssetIds.has(candidate.clipId)),
    (candidate) => candidate.score,
    `${params.seed}:${librarySlot}:${params.segment.lineNumber}`,
  );
  const isProductSlotHit = librarySlot === "product_bridge" || librarySlot === "cta_card";
  let reusableRequired: FrameBroll | null = null;
  for (const candidate of candidates) {
    if (
      params.minSemanticKeywordOverlap !== undefined &&
      dapitalCandidateSemanticRelevance(candidate, params.text).keywordOverlap <
        params.minSemanticKeywordOverlap
    ) {
      continue;
    }
    const isOfficial = /^official_v\d+$/.test(candidate.group ?? "");
    if (params.isPreReveal && isOfficial && !contractBound) {
      continue; // No brand content before the reveal, in any slot.
    }
    const isCuratedMeme = /meme/i.test(candidate.group ?? "");
    // Officials are NOT relevance-exempt outside product slots: unranked
    // official skits landing on concept/scene lines were the top source of
    // "panel has nothing to do with the narration" (operator complaint).
    // They get a softer bar than stock since intel boosts are organic.
    if (!isProductSlotHit && !contractBound) {
      if (isOfficial) {
        if (candidate.score < (playbook.beatBroll!.officialMinScore ?? 110)) {
          continue;
        }
      } else if (!isCuratedMeme && librarySlot !== "reaction_meme" &&
          candidate.score < playbook.beatBroll!.stockMinScore) {
        continue;
      }
    }
    const cached = await cacheDapitalLibraryClipUrl(
      candidate.clipId,
      playbook.companyId,
    ).catch(() => null);
    if (!cached) {
      continue;
    }
    const startFrame = Math.max(0, Math.min(params.segment.durationInFrames - 1, startFrameForSlot(params.segment, slot)));
    const durationFrames = durationFramesForSlot(slot, params.segment, startFrame);
    const resolved: FrameBroll = {
      url: cached.url,
      startFrame,
      endFrame: Math.min(params.segment.durationInFrames, startFrame + durationFrames),
      source: "manual",
      mediaType: cached.mediaType,
      sourceDurationSec: cached.durationSec,
      query: `${playbook.companyId}-library | ${librarySlot} | score:${candidate.score}`,
      title: `library: ${candidate.clipId}`,
      anchorPhrase: null,
      attributionSource: isOfficial ? `${playbook.companyId}_official` : `${playbook.companyId}_library`,
      libraryClipId: cached.libraryClipId,
      sourceManifest: cached.sourceManifest,
      rightsStatus: cached.rightsStatus,
      allowedUse: cached.allowedUse,
      qaStatus: cached.qaStatus,
      approvalBasis: cached.approvalBasis,
      sopSlotType: librarySlot,
      librarySlotTypes: cached.librarySlotTypes,
    };
    if (params.usedBrollUrls.has(cached.url)) {
      // Keep legacy variety, but let a contract reuse an explicitly required
      // safe id after every unused id in that required pool has been tried.
      if (contractBound && !reusableRequired) reusableRequired = resolved;
      continue;
    }
    params.usedBrollUrls.add(cached.url);
    return resolved;
  }
  if (reusableRequired) params.usedBrollUrls.add(reusableRequired.url);
  return reusableRequired;
}

/** Master switch for playbook (cluely and every future onboard) AI b-roll.
 * `PLAYBOOK_AI_BROLL=0|false|off|no` disables generation entirely; anything
 * else, including unset, leaves it on. */
export function playbookAiBrollEnabled(): boolean {
  return !["0", "false", "off", "no"].includes(
    (process.env.PLAYBOOK_AI_BROLL ?? "1").trim().toLowerCase(),
  );
}

/** Per-render cap on generated AI concept media for playbook companies.
 * Unset means uncapped (previous behaviour); set it to trade visual variety
 * for throughput. */
export function playbookAiBrollMaxPerRender(): number {
  const raw = process.env.PLAYBOOK_AI_BROLL_MAX_PER_RENDER;
  if (raw === undefined || raw.trim() === "") return Number.POSITIVE_INFINITY;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : Number.POSITIVE_INFINITY;
}

async function generatedBrollForSegment(params: {
  playbook: BrandPlaybook;
  inputProps: MainCompositionInputProps;
  segment: FrameSegment;
  slot: PlaybookSlot;
  text: string;
  startFrame: number;
  durationFrames: number;
  usedGeneratedCount: number;
  usedVideoCount: number;
  videoGenBudget: VideoGenBudget;
  seed: string;
  usedBrollUrls: Set<string>;
  contractBound?: boolean;
}): Promise<FrameBroll | null> {
  // Throughput switch (operator, 2026-07-27). AI concept media is the single
  // largest cost per video — 6-10 image generations at 20-35s each. When a
  // deadline needs volume over visual variety, cap or disable it and the
  // engine falls back to approved library clips for those slots.
  // Unset => unchanged behaviour, so this is opt-in and reversible by
  // removing the env var. Same shape as the dapital knobs
  // (DAPITAL_AI_BROLL_MAX_PER_RENDER / DAPITAL_AI_VIDEO_BROLL).
  if (!playbookAiBrollEnabled()) return null;
  if (params.usedGeneratedCount >= playbookAiBrollMaxPerRender()) return null;

  const beatConfig = params.playbook.beatBroll!;
  const videoConfig = beatConfig.aiVideo;
  const videoEligible =
    !params.contractBound &&
    videoConfig?.enabled &&
    params.usedVideoCount < videoConfig.maxPerVideo &&
    params.slot.librarySlot !== "hook_graphic" &&
    (videoConfig.slots ? videoConfig.slots.includes(params.slot.name) : true);
  if (videoEligible) {
    const video = await generateAiVideoBroll({
      playbook: params.playbook,
      slot: params.slot,
      spokenText: params.text,
      budget: params.videoGenBudget,
    });
    if (video && !params.usedBrollUrls.has(video.url)) {
      params.usedBrollUrls.add(video.url);
      return {
        url: video.url,
        startFrame: params.startFrame,
        endFrame: Math.min(params.segment.durationInFrames, params.startFrame + params.durationFrames),
        source: "generated",
        mediaType: "video",
        sourceDurationSec: video.durationSec,
        query: `${params.playbook.companyId}-aivideo | ${params.slot.name} | ${params.text.slice(0, 90)}`,
        title: `AI video B-roll: ${params.playbook.displayName} ${params.slot.name.replace(/_/g, " ")}`,
        anchorPhrase: null,
        attributionSource: `aivideo_${params.playbook.companyId}`,
        sopSlotType: params.slot.librarySlot,
      };
    }
  }
  // In contract mode the server has already selected a bounded set of AI-only
  // lines (and rejected product/proof/CTA AI). Do not apply the legacy whole-
  // video image cap a second time: each approved AI line gets one cached still
  // attempt, while a single line still cannot retry or fan out to AI video.
  if (!params.contractBound && params.usedGeneratedCount >= beatConfig.maxGeneratedImages) return null;
  const generated = await generateAiBroll({
    playbook: params.playbook,
    slot: params.slot,
    spokenText: params.text,
    context: contextForSegment(params.inputProps, params.segment),
    seed: `${params.seed}:${params.segment.lineNumber}:${params.slot.name}`,
    singlePaidAttempt: params.contractBound,
    contractBound: params.contractBound,
  });
  if (!generated) return null;
  return {
    url: generated.url,
    startFrame: params.startFrame,
    endFrame: Math.min(params.segment.durationInFrames, params.startFrame + params.durationFrames),
    source: "generated",
    mediaType: generated.mediaType,
    sourceDurationSec: generated.sourceDurationSec,
    query: `${params.playbook.companyId}-ai | ${params.slot.name} | ${params.text.slice(0, 90)}`,
    title: `AI B-roll: ${params.playbook.displayName} ${params.slot.name.replace(/_/g, " ")}`,
    anchorPhrase: null,
    attributionSource: `openai_${params.playbook.companyId}_script_context`,
    sopSlotType: params.slot.librarySlot,
  };
}

async function brollForSegment(params: {
  playbook: BrandPlaybook;
  inputProps: MainCompositionInputProps;
  segment: FrameSegment;
  beat?: BeatTimelineBeat;
  usedGeneratedCount: number;
  usedVideoCount: number;
  videoGenBudget: VideoGenBudget;
  brandRefBudget: { used: number };
  seed: string;
  usedBrollUrls: Set<string>;
  isPreReveal: boolean;
  preferGeneratedConcept?: boolean;
  contractLine?: ExclusiveVisualContractLine;
  /** Reveal geometry for the operator's adaptive library/AI mix. */
  segmentIndex?: number;
  revealIndex?: number;
  totalSegments?: number;
  /** Topic-card hooks carry an exact event advantage. They must attempt their
   * reserved semantic still before any broad hook library search, and a
   * failed still must not degrade to a weakly related generic clip. */
  forceContractAiFirst?: boolean;
}): Promise<FrameBroll | null> {
  const { playbook } = params;
  const beatConfig = playbook.beatBroll!;
  const text = params.beat?.spokenText || params.segment.text;
  let slot = slotForText(playbook, text, params.beat?.function, params.segment.speaker);
  if (params.contractLine && slot.librarySlot !== params.contractLine.slot) {
    const contractSlot = beatConfig.slots.find((candidate) =>
      candidate.librarySlot === params.contractLine?.slot,
    );
    if (!contractSlot) {
      return null;
    }
    slot = contractSlot;
  }
  const isProductSlot = (candidate: PlaybookSlot): boolean =>
    candidate.isProductSlot === true ||
    candidate.librarySlot === "product_bridge" ||
    candidate.librarySlot === "cta_card";
  if (params.isPreReveal && isProductSlot(slot)) {
    if (params.contractLine) {
      // Do not silently substitute a semantic clip for a contract-bound
      // product line. A product reveal before the permitted window is a
      // script/contract error and must fail closed.
      return null;
    }
    // No brand visuals before the first reveal — cover the line with
    // situational footage instead.
    const fallbackName = slot.name === beatConfig.ctaSlot ? undefined : beatConfig.defaultSlot;
    slot = beatConfig.slots.find((item) =>
      fallbackName ? item.name === fallbackName : item.librarySlot === "hook_graphic",
    ) ?? beatConfig.slots.find((item) => item.name === beatConfig.defaultSlot)!;
  }
  const startFrame = Math.max(0, Math.min(params.segment.durationInFrames - 1, startFrameForSlot(params.segment, slot)));
  const durationFrames = durationFramesForSlot(slot, params.segment, startFrame);
  if (durationFrames < 10) {
    return null;
  }

  const contractAllowsAi = exclusiveContractLineAllowsAiFallback(params.contractLine);
  const contractHasAssets = (params.contractLine?.assetIds.length ?? 0) > 0;
  // Speed mode only: set when a contract AI line exhausted every generation
  // attempt against the upstream content filter. Unlocks the library search
  // below (an empty assetIds filter would otherwise match zero clips).
  let speedModeAiLibraryFallback = false;
  if (params.contractLine && contractAllowsAi && !contractHasAssets &&
    slot.librarySlot !== "proof_source" && !isProductSlot(slot)) {
    // Operator broll policy (2026-07-19): the hook comes from the library;
    // BEFORE the reveal AI carries the load; AFTER the reveal the mix depends
    // on where the reveal landed — an early reveal leaves room to alternate
    // AI and library, a late reveal makes the remaining lines library-first
    // so the video still ships a healthy library share. Library picks stay
    // relevance-thresholded; AI covers whatever the library can't.
    if (process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1") {
      const totalSegments = Math.max(1, params.totalSegments ?? 0);
      const revealIndex = params.revealIndex ?? -1;
      const segmentIndex = params.segmentIndex ?? -1;
      const lateReveal = revealIndex >= 1 && revealIndex / totalSegments > 0.5;
      const postRevealOrdinal = revealIndex >= 1 && segmentIndex > revealIndex
        ? segmentIndex - revealIndex
        : -1;
      const tryLibraryFirst =
        (!params.forceContractAiFirst && slot.librarySlot === "hook_graphic") ||
        (!params.isPreReveal && postRevealOrdinal >= 0 && (
          lateReveal || postRevealOrdinal % 2 === 1
        ));
      if (tryLibraryFirst) {
        const libraryFirst = await galleryBrollForSegment({
          playbook,
          segment: params.segment,
          slot,
          text,
          usedBrollUrls: params.usedBrollUrls,
          isPreReveal: params.isPreReveal,
          seed: params.seed,
          requiredAssetIds: undefined,
          minSemanticKeywordOverlap:
            slot.librarySlot === "concept_visual" ? 1 : undefined,
        });
        if (libraryFirst) {
          return libraryFirst;
        }
      }
    }
    // Each contract-selected AI line owns one paid still attempt in speed
    // mode. Strict mode retains the historical same-seed retry because it
    // cannot use the library fallback accepted by the speed-mode audit.
    const contractText = exclusiveContractAiSpokenText(params.contractLine, text);
    const firstAttempt = await generatedBrollForSegment({
      ...params,
      slot,
      text: contractText,
      startFrame,
      durationFrames,
      contractBound: true,
    });
    if (firstAttempt) {
      return firstAttempt;
    }
    if (process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1") {
      if (params.forceContractAiFirst) {
        return null;
      }
      console.warn(
        `[playbookBeatBroll:${playbook.companyId}] contract AI line exhausted its one bounded speed-mode attempt; falling back to library`,
      );
      speedModeAiLibraryFallback = true;
    } else {
      // A strict-mode failed contract still leaves the line visually empty,
      // so retain its historical same-seed retry and return its outcome.
      const secondAttempt = await generatedBrollForSegment({
        ...params,
        slot,
        text: contractText,
        startFrame,
        durationFrames,
        contractBound: true,
      });
      return secondAttempt;
    }
  }
  if (
    !params.contractLine && params.preferGeneratedConcept &&
    slot.librarySlot === "concept_visual" &&
    !isProductSlot(slot)
  ) {
    const requiredAi = await generatedBrollForSegment({
      ...params,
      slot,
      text,
      startFrame,
      durationFrames,
      contractBound: false,
    });
    if (requiredAi) return requiredAi;
  }

  const gallery = await galleryBrollForSegment({
    playbook,
    segment: params.segment,
    slot,
    text,
    usedBrollUrls: params.usedBrollUrls,
    isPreReveal: params.isPreReveal,
    seed: params.seed,
    // The speed-mode AI fallback searches the slot's library freely (an empty
    // contract assetIds filter would match nothing) under the normal
    // relevance thresholds and pre-reveal rules. Concept fallbacks also use
    // the same literal-overlap floor as the verified binding audit; if no
    // relevant clip exists, speed mode intentionally leaves the line empty
    // instead of attaching a generic wordmark or unrelated official clip.
    requiredAssetIds: speedModeAiLibraryFallback ? undefined : params.contractLine?.assetIds,
    minSemanticKeywordOverlap:
      speedModeAiLibraryFallback && slot.librarySlot === "concept_visual"
        ? 1
        : undefined,
  });
  if (gallery) {
    return gallery;
  }

  if (params.contractLine) {
    if (!contractAllowsAi || isProductSlot(slot) || slot.librarySlot === "proof_source") {
      return null;
    }
    return null;
  }

  if (isProductSlot(slot)) {
    // The static homepage screenshot is a legitimate product fill, but
    // repeating it several times per video reads as filler (QA flagged it) —
    // cap it and let capped lines fall through to the AI paths below.
    if (params.brandRefBudget.used < 3) {
      const reference = brandReferenceBroll(playbook, params.segment, slot);
      if (reference) {
        params.brandRefBudget.used += 1;
        return reference;
      }
    }
  }

  const generated = await generatedBrollForSegment({
    ...params,
    slot,
    text,
    startFrame,
    durationFrames,
  });
  if (!generated) {
    if (params.isPreReveal || params.brandRefBudget.used >= 3) {
      return null;
    }
    const reference = brandReferenceBroll(playbook, params.segment, slot);
    if (reference) {
      params.brandRefBudget.used += 1;
    }
    return reference;
  }
  return generated;
}

export function topicNewsHookRequiresAiFirst(
  contract: ExclusiveVisualContract | undefined,
  line: ExclusiveVisualContractLine | undefined,
): boolean {
  return Boolean(
    contract?.topicId?.trim() &&
    line?.slot === "hook_graphic" &&
    line.assetIds.length === 0 &&
    exclusiveContractLineAllowsAiFallback(line),
  );
}

const SEMANTIC_REUSE_STOP_WORDS = new Set([
  "about", "after", "again", "before", "from", "have", "into", "just",
  "more", "that", "their", "then", "this", "with", "would", "your",
  // Render metadata and recurring characters are not content evidence. If
  // they counted, any two unrelated Cluely jokes mentioning Peter could
  // reuse the same still.
  "broll", "cluely", "dapital", "generated", "meeting", "peter", "stewie",
]);

const SEMANTIC_REUSE_SHORT_KEYWORDS = new Set([
  "ai", "amd", "btc", "cex", "dex", "eth", "gpu", "llm",
]);

function semanticReuseTokens(text: string): Set<string> {
  return new Set(
    text.toLowerCase().match(/[a-z0-9]+/g)?.filter((token) =>
      (token.length >= 4 || SEMANTIC_REUSE_SHORT_KEYWORDS.has(token)) &&
      !SEMANTIC_REUSE_STOP_WORDS.has(token)
    ) ?? [],
  );
}

/** Reuse an already-paid generated still only when its original prompt shares
 * a concrete token with the uncovered line. This fills bounded AI-budget gaps
 * without buying another image or pasting a generic brand/library panel. */
export function priorGeneratedBrollForSemanticReuse(params: {
  priorSegments: readonly FrameSegment[];
  spokenText: string;
  startFrame: number;
  endFrame: number;
}): FrameBroll | null {
  const wanted = semanticReuseTokens(params.spokenText);
  if (wanted.size === 0) return null;
  let best: { broll: FrameBroll; overlap: number; recency: number } | null = null;
  for (let segmentIndex = params.priorSegments.length - 1; segmentIndex >= 0; segmentIndex -= 1) {
    const segment = params.priorSegments[segmentIndex];
    const brolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
    for (const broll of brolls) {
      if (broll.source !== "generated") continue;
      const offered = semanticReuseTokens(`${broll.query ?? ""} ${broll.title ?? ""}`);
      const overlap = [...wanted].filter((token) => offered.has(token)).length;
      if (overlap === 0) continue;
      if (!best || overlap > best.overlap || (overlap === best.overlap && segmentIndex > best.recency)) {
        best = { broll, overlap, recency: segmentIndex };
      }
    }
  }
  if (!best) return null;
  return {
    ...best.broll,
    startFrame: params.startFrame,
    endFrame: params.endFrame,
    query: `${best.broll.query ?? "generated"} | bounded semantic reuse`,
    title: `${best.broll.title ?? "Generated B-roll"} (semantic reuse)`,
  };
}

/** Every segment that can host a full-length panel gets one — dapital's rule
 * (every beat carries an evidence card, zero structural blanks). The old
 * worthy-pattern/min-frames test skipped whole explanation lines and left
 * 3-4s of bare gameplay right after the hook. Floor is the comfort hold: a
 * line shorter than 1.4s can't host a panel without flickering, so it stays
 * gameplay-only (dapital's MIN_BEAT_SEC is the same 1.35s). */
function shouldUseBroll(_playbook: BrandPlaybook, segment: FrameSegment, _index: number): boolean {
  return segment.durationInFrames >= 42;
}

/** How many panels a segment WANTS by content: worthy/long lines (the old
 * coverage triggers) earn multi-panel treatment like dapital's per-line caps
 * (CTA 1 / brand 3 / other 2). The actual count is then shrunk by the layout
 * loop so every panel still clears the comfort hold. */
function panelCapForSegment(
  playbook: BrandPlaybook,
  segment: FrameSegment,
  index: number,
  brandRegex: RegExp,
  isLast: boolean,
): number {
  const beat = playbook.beatBroll!;
  const worthy = index === 0 ||
    wordRegex(beat.brollWorthyPattern).test(segment.text.toLowerCase()) ||
    segment.durationInFrames >= beat.minSegmentFrames;
  if (!worthy) return 1;
  const ctaRegex = beat.slots.find((slot) => slot.name === beat.ctaSlot)?.keywords;
  if (isLast || (ctaRegex && wordRegex(ctaRegex).test(segment.text))) {
    return 1;
  }
  return brandRegex.test(segment.text) ? 3 : 2;
}

// Events must carry explicit assetPaths: SfxLayer can resolve by type, but
// the ffmpeg mux paths (manual-mux fallback + CLI pipeline) drop events
// without one, silencing these pops in muxed renders.
function buildBrollSfxEvents(playbook: BrandPlaybook, segments: FrameSegment[], fps: number): SfxEvent[] {
  const sfxAssets = playbook.beatBroll!.sfxAssets;
  const events: SfxEvent[] = [];
  let cursor = 0;
  let lastFrame = -999;
  for (const segment of segments) {
    const brolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
    for (const broll of brolls) {
      const frame = cursor + broll.startFrame;
      if (frame - lastFrame < fps * 4.5) {
        continue;
      }
      const descriptor = `${broll.title ?? ""} ${broll.query ?? ""}`.toLowerCase();
      const isCta = /\bcta|comment|brand reference\b/.test(descriptor);
      const type = isCta ? ("cta_pop" as const) : ("card_pop" as const);
      if (!sfxAssets[type]) {
        continue;
      }
      events.push({
        frame,
        type,
        volume: isCta ? 0.22 : 0.18,
        assetPath: sfxAssets[type],
        reason: `${playbook.companyId}_broll_in:${segment.lineNumber}:${broll.title ?? broll.query ?? "broll"}`,
      });
      lastFrame = frame;
    }
    cursor += segment.durationInFrames;
  }
  return events.slice(0, 14);
}

export async function applyPlaybookBrollToFrameProps(
  inputProps: MainCompositionInputProps,
  qualityContract?: ExclusiveVisualContract,
): Promise<MainCompositionInputProps> {
  const playbook = inputProps.companyId ? loadBrandPlaybook(inputProps.companyId) : null;
  if (!playbook || playbook.brollEngine !== "playbook" || !playbook.beatBroll || !inputProps.beatTimeline) {
    return inputProps;
  }
  if (
    qualityContract &&
    (
      qualityContract.companyId !== playbook.companyId ||
      !qualityContract.approved ||
      qualityContract.errors.length > 0
    )
  ) {
    throw new Error("Playbook B-roll renderer received an invalid exclusive visual contract.");
  }
  const beatConfig = playbook.beatBroll;
  const brandRegex = wordRegex(playbook.brandMentionPattern);
  const contractLines = new Map(
    qualityContract?.companyId === playbook.companyId && qualityContract.approved && qualityContract.errors.length === 0
      ? qualityContract.lines.map((line) => [line.lineNumber, line] as const)
      : [],
  );
  const contractBound = contractLines.size > 0;

  const beatsByLine = new Map<number, BeatTimelineBeat[]>();
  for (const beat of inputProps.beatTimeline.beats) {
    const list = beatsByLine.get(beat.lineNumber) ?? [];
    list.push(beat);
    beatsByLine.set(beat.lineNumber, list);
  }

  const seed = seedFromInputProps(inputProps);
  let generatedCount = 0;
  let videoCount = 0;
  // Legacy renders reserve one generated concept. Contract renders do not use
  // this global flag: several selected concepts may be adjacent.
  let legacyRequiredAiUsed = false;
  // Paid-submit budget shared across the whole video: failed generations
  // consume it too, so a broken provider can't multiply billed calls.
  const videoGenBudget: VideoGenBudget = { paidCalls: 0 };
  const usedBrollUrls = new Set<string>();
  // The reveal never lands on the opening segment: brand content in the
  // first second reads as an ad and kills the hook (operator feedback).
  const revealIndex = inputProps.segments.findIndex(
    (segment, index) => index >= 1 && brandRegex.test(segment.text),
  );
  const isPreReveal = (index: number): boolean =>
    revealIndex >= 1 ? index < revealIndex : index === 0;
  let hasUsedRevealAd = false;
  const brandRefBudget = { used: 0 };
  const fps = inputProps.fps ?? 30;
  const segments: FrameSegment[] = [];
  const spanningBrolls: FrameBroll[] = [];
  // Segments whose visual is already carried by a spanning clip from the
  // previous line — they render character/caption/audio but no own panel.
  const coveredBySpan = new Set<number>();
  // Absolute composition start frame of each segment (index -> frame).
  const absStartFrame: number[] = [];
  {
    let cursor = 0;
    for (const seg of inputProps.segments) {
      absStartFrame.push(cursor);
      cursor += seg.durationInFrames;
    }
  }
  for (let index = 0; index < inputProps.segments.length; index += 1) {
    const segment = inputProps.segments[index];
    const contractLine = contractLines.get(segment.lineNumber);
    if (exclusiveContractLineContinuesPreviousVisual(contractLine)) {
      // Operator 2026-07-20 (speed mode): plain gameplay gaps on every short
      // reaction line read as "too empty". Cluely now has a real family-guy
      // meme pool, so continuation lines try a relevance-thresholded
      // reaction-meme pick; lines with no fitting meme stay a gameplay gap.
      if (process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1") {
        const reactionSlot = playbook.beatBroll!.slots.find((item) => item.isReactionMeme);
        const memePick = reactionSlot ? await galleryBrollForSegment({
          playbook,
          segment,
          slot: reactionSlot,
          text: segment.text,
          usedBrollUrls,
          isPreReveal: isPreReveal(index),
          seed,
          requiredAssetIds: undefined,
        }) : null;
        if (memePick) {
          segments.push({ ...segment, broll: null, brolls: [memePick] });
          continue;
        }
      }
      segments.push({ ...segment, broll: null, brolls: [] });
      continue;
    }
    if (coveredBySpan.has(index)) {
      // The previous line's spanning clip already covers this one.
      segments.push({ ...segment, broll: null, brolls: [] });
      continue;
    }
    const beats = beatsByLine.get(segment.lineNumber)?.sort((left, right) => left.startSec - right.startSec) ?? [];
    if (!contractLine && !shouldUseBroll(playbook, segment, index)) {
      segments.push({ ...segment, broll: null, brolls: [] });
      continue;
    }
    // The first brand mention plays the official reveal clip — the brand's
    // first appearance must be the polished promo.
    if (!contractLine && !hasUsedRevealAd && beatConfig.revealClipId && revealIndex >= 1 && index === revealIndex) {
      const ad = await cacheDapitalLibraryClipUrl(
        beatConfig.revealClipId,
        playbook.companyId,
      ).catch(() => null);
      if (ad && !usedBrollUrls.has(ad.url)) {
        hasUsedRevealAd = true;
        usedBrollUrls.add(ad.url);
        const revealSlot = beatConfig.slots.find((slot) => slot.name === (beatConfig.revealSlot ?? beatConfig.defaultSlot))
          ?? beatConfig.slots[0];
        const startFrame = Math.max(0, wordFrameForAnchor(segment, brandRegex));
        const endFrame = Math.min(segment.durationInFrames, startFrame + durationFramesForSlot(revealSlot, segment, startFrame));
        const revealBroll: FrameBroll = {
          url: ad.url,
          startFrame,
          endFrame,
          sourceDurationSec: ad.durationSec,
          source: "manual",
          mediaType: ad.mediaType,
          query: `${playbook.companyId}-official-library | first product reveal ad`,
          title: `official ${playbook.displayName} reveal ad (first mention)`,
          anchorPhrase: null,
          attributionSource: `${playbook.companyId}_official`,
          libraryClipId: ad.libraryClipId,
          sourceManifest: ad.sourceManifest,
          rightsStatus: ad.rightsStatus,
          allowedUse: ad.allowedUse,
          qaStatus: ad.qaStatus,
          approvalBasis: ad.approvalBasis,
          sopSlotType: revealSlot.librarySlot,
          librarySlotTypes: ad.librarySlotTypes,
        };
        const extended = finalizePanel(extendBrollToSegment(revealBroll, segment), segment);
        segments.push({ ...segment, broll: extended, brolls: extended ? [extended] : [] });
        continue;
      }
    }
    // Multi-panel layout: divide the segment into even sub-windows (each >=
    // MIN_HOLD_FRAMES) and give each a panel. Even division guarantees full
    // coverage with no bare starts/tails and uniform holds — anchoring at
    // beat starts (an earlier attempt) left bare segment heads and clamped
    // panels to the flicker floor. Each window's CONTENT is chosen from its
    // matching evidence beat so the panel still tracks the line's meaning.
    const evidenceBeats = beats.filter((item) => item.evidenceCard.type !== "none");
    const targetBeats = evidenceBeats.length > 0 ? evidenceBeats : beats.slice(0, 1);

    // Cross-segment spanning: when a genuinely long clip (>= 6s source video)
    // lands on a short line whose neighbour is also short and broll-worthy,
    // let ONE clip hold across both lines instead of cutting at the boundary
    // (operator: "sometimes two lines can just use one long video"). Kept
    // occasional by the length gates so it reads as a deliberate long take.
    const next = inputProps.segments[index + 1];
    const spanCandidate = contractBound ? null : await brollForSegment({
        playbook, inputProps, segment,
        beat: targetBeats[0],
        usedGeneratedCount: generatedCount,
        usedVideoCount: videoCount,
        videoGenBudget, brandRefBudget, seed, usedBrollUrls,
        segmentIndex: index, revealIndex, totalSegments: inputProps.segments.length,
        isPreReveal: isPreReveal(index),
        preferGeneratedConcept: !legacyRequiredAiUsed && index > 0 && index !== revealIndex && index < inputProps.segments.length - 1,
        contractLine,
      });
    if (spanCandidate?.source === "generated") {
      legacyRequiredAiUsed = true;
      if (spanCandidate.mediaType === "video") videoCount += 1;
      else generatedCount += 1;
    }
    // Spanning is for a substantial CONTENT clip held across two lines — not
    // the hook, not memes/reactions, and not the reveal. Only official /
    // AI-scene video qualifies.
    const spanClipIsContent =
      !!spanCandidate &&
      /(_official$|official|aivideo)/i.test(spanCandidate.attributionSource ?? "") &&
      !/family_guy|meme|reaction/i.test(`${spanCandidate.title ?? ""} ${spanCandidate.attributionSource ?? ""}`);
    const spanStart = absStartFrame[index];
    const spanEnd = next ? absStartFrame[index + 1] + next.durationInFrames - RHYTHM_GAP_FRAMES : spanStart;
    const spanDurationSec = (spanEnd - spanStart) / fps;
    const spanEligible =
      !contractBound &&
      !beatConfig.disableCrossLineSpan &&
      spanCandidate &&
      spanClipIsContent &&
      spanCandidate.mediaType === "video" &&
      // Source must cover the whole span so the clip never loops/resets —
      // a real continuous long take, not a repeat.
      (spanCandidate.sourceDurationSec ?? 0) >= spanDurationSec &&
      index > 0 &&
      index !== revealIndex &&
      next !== undefined &&
      !coveredBySpan.has(index + 1) &&
      index + 1 !== revealIndex &&
      shouldUseBroll(playbook, next, index + 1) &&
      isPreReveal(index) === isPreReveal(index + 1) &&
      segment.durationInFrames <= 108 &&
      next.durationInFrames <= 108 &&
      spanDurationSec <= 8.5;
    if (spanEligible && spanCandidate) {
      spanningBrolls.push({
        ...spanCandidate,
        startFrame: spanStart,
        endFrame: spanEnd,
        spanning: true,
      });
      coveredBySpan.add(index + 1);
      segments.push({ ...segment, broll: null, brolls: [] });
      continue;
    }

    const requestedCap = panelCapForSegment(playbook, segment, index, brandRegex, index === inputProps.segments.length - 1);
    // Shrink the count until every window clears the comfort hold (never below
    // one panel). The comfort hold trades density for calm: 90f/3s keeps panels
    // long (a line only splits at >= 6s) but caps visual density ~15-17/min;
    // lower it (e.g. 70f/2.3s) so medium lines earn a 2nd panel and density
    // climbs toward winners' ~24/min, while staying above the 42f/1.4s flicker
    // floor. Playbook-configurable per brand.
    const comfortHoldFrames = beatConfig.comfortHoldFrames ?? 90;
    let panelCount = Math.max(1, Math.min(requestedCap, targetBeats.length || 1));
    while (panelCount > 1 && Math.floor(segment.durationInFrames / panelCount) < comfortHoldFrames) {
      panelCount -= 1;
    }
    // Density lever (metric is panel count / min): force long content lines to
    // split so broll keeps changing — but keep every window within
    // [minHold, maxHold]. Splitting only down to the 1.4s flicker floor read as
    // choppy and diluted the per-panel evidence (repair gate); the min-hold
    // floor keeps panels ~2.5s like winners. The FINAL segment is exempt so the
    // branded outro/CTA stays one held clip.
    const maxHoldFrames = beatConfig.maxHoldFrames ?? 0;
    const minHoldFrames = beatConfig.minHoldFrames ?? 42;
    const isFinalSegment = index === inputProps.segments.length - 1;
    if (maxHoldFrames > 0 && !isFinalSegment) {
      // Most panels that keep every window >= minHold (never go choppier).
      const capByMinHold = Math.max(1, Math.floor(segment.durationInFrames / minHoldFrames));
      // Fewest panels that keep every window <= maxHold.
      const wantForMaxHold = Math.ceil(segment.durationInFrames / maxHoldFrames);
      panelCount = Math.min(Math.max(panelCount, Math.min(wantForMaxHold, capByMinHold)), capByMinHold);
    }
    if (contractLine) {
      // A contract is line-level. Bound its panel count to the approved asset
      // set, and reserve one paid generation for each selected AI-only line.
      // Otherwise a long sentence split into multiple beats could multiply
      // image/video calls even though preflight approved only one concept.
      panelCount = contractLine.assetIds.length === 0
        ? 1
        : Math.min(panelCount, contractLine.assetIds.length);
    }
    // Reuse the clip already fetched for the span probe as the first panel so
    // we don't fetch (and pay for / dedup) twice.
    let firstPanelClip: FrameBroll | null = spanCandidate;
    const share = Math.floor(segment.durationInFrames / panelCount);
    const panels: FrameBroll[] = [];
    for (let panelIndex = 0; panelIndex < panelCount; panelIndex += 1) {
      const windowStart = panelIndex * share;
      const windowRawEnd = panelIndex === panelCount - 1 ? segment.durationInFrames : windowStart + share;
      // Leave a short gameplay peek at each window's tail — the parkour
      // background is the format's retention engine and must stay visible for
      // rhythm. Target dapital's 65-85% coverage band, not wall-to-wall.
      const windowEnd = Math.max(windowStart + 42, windowRawEnd - RHYTHM_GAP_FRAMES);
      const beat = targetBeats[Math.min(panelIndex, targetBeats.length - 1)] ?? beats[0];
      let brollRaw: FrameBroll | null;
      if (panelIndex === 0 && firstPanelClip) {
        // Already fetched (and counted) as the span probe.
        brollRaw = firstPanelClip;
        firstPanelClip = null;
      } else {
        brollRaw = await brollForSegment({
          playbook,
          inputProps,
          segment,
          beat,
          usedGeneratedCount: generatedCount,
          usedVideoCount: videoCount,
          videoGenBudget,
          brandRefBudget,
          seed,
          usedBrollUrls,
          segmentIndex: index,
          revealIndex,
          totalSegments: inputProps.segments.length,
          isPreReveal: isPreReveal(index),
          preferGeneratedConcept: !legacyRequiredAiUsed && index > 0 && index !== revealIndex && index < inputProps.segments.length - 1,
          contractLine,
          forceContractAiFirst: topicNewsHookRequiresAiFirst(qualityContract, contractLine),
        });
        if (brollRaw?.source === "generated") {
          legacyRequiredAiUsed = true;
          if (brollRaw.mediaType === "video") {
            videoCount += 1;
          } else {
            generatedCount += 1;
          }
        }
      }
      if (!brollRaw) {
        // A bare window reads as dead space (operator: "空白处太多"). Rather
        // than leave the whole share blank when this window's clip can't be
        // resolved (library empty + AI generation failed/saturated), hold the
        // previous panel across it, or fall back to the brand reference so
        // SOMETHING on-brand fills the gap.
        const prev = panels[panels.length - 1];
        if (prev) {
          prev.endFrame = Math.min(segment.durationInFrames, windowEnd);
          continue;
        }
        const generatedReuse = exclusiveContractLineAllowsAiFallback(contractLine)
          ? priorGeneratedBrollForSemanticReuse({
              priorSegments: segments,
              spokenText: segment.text,
              startFrame: windowStart,
              endFrame: windowEnd,
            })
          : null;
        if (generatedReuse) {
          panels.push(generatedReuse);
          continue;
        }
        const fallbackSlot = beatConfig.slots.find((s) => s.name === beatConfig.defaultSlot) ?? beatConfig.slots[0];
        const ref = !contractLine && fallbackSlot
          ? brandReferenceBroll(playbook, segment, fallbackSlot)
          : null;
        if (ref) {
          const placedRef = finalizePanel({ ...ref, startFrame: windowStart, endFrame: windowEnd }, segment);
          if (placedRef) panels.push(placedRef);
        }
        continue;
      }
      // Fit the chosen content into this window (fills it end to end).
      const placed = finalizePanel(
        { ...brollRaw, startFrame: windowStart, endFrame: windowEnd },
        segment,
      );
      if (placed) {
        panels.push(placed);
      }
    }
    segments.push({ ...segment, broll: panels[0] ?? null, brolls: panels });
  }

  const brollSfx = buildBrollSfxEvents(playbook, segments, inputProps.fps ?? 30);
  return {
    ...inputProps,
    segments,
    spanningBrolls: spanningBrolls.length > 0 ? spanningBrolls : undefined,
    sfxEvents: capSfxEventDensity(
      [...(inputProps.sfxEvents ?? []), ...brollSfx],
      inputProps.fps ?? 30,
    ),
  };
}
