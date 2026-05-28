import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { getCompanyConfig } from "@/config/brand";
import { getBackgroundPublicUrl } from "@/config/backgroundVideos";
import { selectRandomBackgroundVideo, selectStandardBackgroundVideo } from "@/lib/backgroundSelection";
import { parseScript, ScriptParseError, normalizeForMatch } from "@/lib/parseScript";
import { synthesizeSpeechDetailed } from "@/lib/elevenlabs";
import { transcribeWords } from "@/lib/whisper";
import { getCharacter } from "@/config/characters";
import { INTER_SEGMENT_PAUSE_SEC, resolveSegmentDurationSec } from "@/lib/audioTiming";
import { captionCoverageReport, toFrameSegments } from "@/lib/toFrameSegments";
import { alignCaptionWordsToTimings, detectTtsCaptionWarnings, prepareTtsText } from "@/lib/ttsText";
import { planSegments } from "@/lib/planner";
import { resolveBrollForSegment } from "@/lib/broll";
import {
  attachBackgroundToStyle,
  createCreativeProfile,
} from "@/lib/creativeDiversity";
import { readRecentCreativeUsage, recordCreativeUsage } from "@/lib/creativeUsageStore";
import {
  GENERATED_AUDIO_DIR,
  GENERATED_BACKGROUNDS_DIR,
  ensureGeneratedDirs,
  generatedAssetUrl,
  getGeneratedPropsPath,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import { updateHistorySelection } from "@/lib/history";
import { getCompanyScopedVariantId, isSafeVariantId } from "@/lib/variant";
import type {
  GenerateResponse,
  InputSegment,
  MainCompositionInputProps,
  RenderedSegment,
} from "@/lib/types";

type GenerateQualityReport = NonNullable<GenerateResponse["qualityReport"]>;

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

function cardKindFromUrl(url: string): string | null {
  if (!url.startsWith("card://")) {
    return null;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { kind?: unknown; title?: unknown; lines?: unknown };
    if (typeof parsed.kind === "string") {
      return parsed.kind;
    }
  } catch {
  }
  return null;
}

function isGenericCardUrl(url: string): boolean {
  if (!url.startsWith("card://")) {
    return false;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { title?: unknown; lines?: unknown };
    const title = typeof parsed.title === "string" ? parsed.title : "";
    const lines = Array.isArray(parsed.lines) ? parsed.lines.filter((line): line is string => typeof line === "string") : [];
    const genericLineRe = /^(picture|it|this|that|there|here|peter|stewie|comment|wait|bro|source proof|202[0-9])$/i;
    return lines.length === 0 || title === "SOURCE PROOF" || lines.some((line) => genericLineRe.test(line.trim()));
  } catch {
    return true;
  }
}

function brollDistributionReport(segments: RenderedSegment[]): {
  totalDurationSec: number;
  beatStartsSec: number[];
  firstBeatSec?: number;
  lastBeatSec?: number;
  maxGapSeconds: number;
  frontLoaded: boolean;
} {
  let elapsedSec = 0;
  const windows: Array<{ start: number; end: number }> = [];
  for (const segment of segments) {
    if (segment.broll) {
      windows.push({
        start: elapsedSec + segment.broll.start,
        end: elapsedSec + segment.broll.end,
      });
    }
    elapsedSec += segment.durationSec;
  }

  const sorted = windows.sort((left, right) => left.start - right.start);
  let cursor = 0;
  let maxGapSeconds = elapsedSec;
  if (sorted.length > 0) {
    maxGapSeconds = Math.max(0, sorted[0].start);
    for (const window of sorted) {
      maxGapSeconds = Math.max(maxGapSeconds, Math.max(0, window.start - cursor));
      cursor = Math.max(cursor, window.end);
    }
    maxGapSeconds = Math.max(maxGapSeconds, Math.max(0, elapsedSec - cursor));
  }

  const firstThirdLimit = elapsedSec / 3;
  const firstThirdCount = sorted.filter((window) => window.start <= firstThirdLimit).length;
  return {
    totalDurationSec: Math.round(elapsedSec * 10) / 10,
    beatStartsSec: sorted.map((window) => Math.round(window.start * 10) / 10),
    firstBeatSec: sorted[0] ? Math.round(sorted[0].start * 10) / 10 : undefined,
    lastBeatSec: sorted[sorted.length - 1]
      ? Math.round(sorted[sorted.length - 1].start * 10) / 10
      : undefined,
    maxGapSeconds: Math.round(maxGapSeconds * 10) / 10,
    frontLoaded: sorted.length >= 4 && firstThirdCount / sorted.length > 0.6,
  };
}

function brollStyleWarnings(params: {
  distribution: ReturnType<typeof brollDistributionReport>;
  resolvedCount: number;
  cardCount: number;
  generatedCount: number;
  meaningfulVisualBeats: number;
}): string[] {
  const warnings: string[] = [];
  if (params.distribution.maxGapSeconds > 15) {
    warnings.push(`max visual gap ${params.distribution.maxGapSeconds}s`);
  }
  if (params.distribution.frontLoaded) {
    warnings.push("visual beats are front-loaded");
  }
  if (params.cardCount > Math.max(2, Math.floor(params.resolvedCount * 0.35))) {
    warnings.push("too many fallback cards");
  }
  if (params.meaningfulVisualBeats < 3) {
    warnings.push("not enough meaningful B-roll");
  }
  return warnings.slice(0, 4);
}

function validateMp3Bytes(bytes: Buffer): boolean {
  if (bytes.length < 3) return false;
  // ID3-tagged MP3
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  // Raw MP3 frame sync: 0xFF followed by 0xE0–0xFF
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
  return false;
}

async function measureMp3DurationSec(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

const HIGHLIGHT_COLORS = ["#EF4444", "#22C55E", "#3B82F6", "#F59E0B", "#A855F7"];
const GENERATE_CONCURRENCY = 3;
const MAX_BACKGROUND_BYTES = 250_000_000;

async function cacheBackgroundVideo(
  background: MainCompositionInputProps["background"],
): Promise<MainCompositionInputProps["background"]> {
  if (!background || background.path.startsWith("/generated/")) {
    return background;
  }

  const remoteUrl = getBackgroundPublicUrl(background.path);
  if (!remoteUrl) {
    return background;
  }

  const fileName = `${background.id}.mp4`;
  const filePath = path.join(GENERATED_BACKGROUNDS_DIR, fileName);
  try {
    await stat(filePath);
    return {
      ...background,
      path: generatedAssetUrl("backgrounds", fileName),
    };
  } catch {
  }

  try {
    await mkdir(GENERATED_BACKGROUNDS_DIR, { recursive: true });
    const response = await fetch(remoteUrl, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BACKGROUND_BYTES) {
      throw new Error(`background is too large (${contentLength} bytes)`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BACKGROUND_BYTES) {
      throw new Error(`invalid background size (${bytes.length} bytes)`);
    }
    await writeFile(filePath, bytes);
    return {
      ...background,
      path: generatedAssetUrl("backgrounds", fileName),
    };
  } catch (error) {
    console.warn(
      `[generate] Background cache failed for ${background.id}; using bundled fallback background:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function resolveHighlightIndices(
  rawWords: Array<{ text: string; start: number; end: number }>,
  phrases: string[],
): Map<number, string> {
  const highlighted = new Map<number, string>();
  const normalizedWords = rawWords.map((word) => normalizeForMatch(word.text));

  phrases.slice(0, HIGHLIGHT_COLORS.length).forEach((phrase, phraseIndex) => {
    const color = HIGHLIGHT_COLORS[phraseIndex];
    const tokens = phrase
      .split(/\s+/)
      .map((token) => normalizeForMatch(token))
      .filter(Boolean);

    if (tokens.length === 0) {
      return;
    }

    let matched = false;
    for (
      let startIndex = 0;
      startIndex <= normalizedWords.length - tokens.length;
      startIndex++
    ) {
      let ok = true;
      for (let offset = 0; offset < tokens.length; offset++) {
        if (normalizedWords[startIndex + offset] !== tokens[offset]) {
          ok = false;
          break;
        }
      }

      if (ok) {
        for (let offset = 0; offset < tokens.length; offset++) {
          highlighted.set(startIndex + offset, color);
        }
        matched = true;
        break;
      }
    }

    if (!matched && tokens.length === 1) {
      normalizedWords.forEach((word, index) => {
        if (word === tokens[0]) {
          highlighted.set(index, color);
        }
      });
    }
  });

  return highlighted;
}

function encodeSse(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

export async function POST(req: Request) {
  let body: {
    companyId?: unknown;
    script?: string;
    sourceUrl?: string;
    postText?: string;
    variantId?: unknown;
    enableBroll?: boolean;
    sourcePlatform?: unknown;
    accountId?: unknown;
    creativeMode?: unknown;
    enableCreativeDiversity?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Body must be JSON with a `script` field." },
      { status: 400 },
    );
  }

  if (typeof body.script !== "string" || body.script.trim() === "") {
    return NextResponse.json(
      { error: "`script` must be a non-empty string." },
      { status: 400 },
    );
  }
  const script = body.script;

  const company = getCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json(
      { error: "`companyId` must be one of: interviewcoder, cluely, luel." },
      { status: 400 },
    );
  }

  if (!isSafeVariantId(body.variantId)) {
    return NextResponse.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }
  const variantId = body.variantId;
  const sourcePlatform =
    typeof body.sourcePlatform === "string" ? body.sourcePlatform : null;
  const accountId = typeof body.accountId === "string" ? body.accountId : null;
  const useCreativeDiversity =
    body.creativeMode === "diverse" || body.enableCreativeDiversity === true;

  let parsed: InputSegment[];
  try {
    parsed = parseScript(script);
  } catch (error) {
    if (error instanceof ScriptParseError) {
      return NextResponse.json(
        {
          error: error.message,
          lineNumber: error.lineNumber,
          rawLine: error.rawLine,
        },
        { status: 400 },
      );
    }
    throw error;
  }

  if (parsed.length === 0) {
    return NextResponse.json(
      { error: "Script parsed to zero segments. Did you paste any lines?" },
      { status: 400 },
    );
  }

  const scopedVariantId = getCompanyScopedVariantId(company.id, variantId);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encodeSse(event, data));
      };

      try {
        await ensureGeneratedDirs();
        send("progress", { stage: "planning", progress: 0.05 });
        const recentCreativeUsage = useCreativeDiversity
          ? readRecentCreativeUsage({
              companyId: company.id,
              limit: 100,
            })
          : [];
        const visualProfile = useCreativeDiversity
          ? createCreativeProfile({
              companyId: company.id,
              variantId,
              platform: sourcePlatform,
              accountId,
              recentUsage: recentCreativeUsage,
            })
          : undefined;

        const planned = await planSegments(parsed, company);
        const plannedVisualBeats = planned.filter((segment) => segment.brollPlan !== null).length;
        const rendered: Array<RenderedSegment | null> = new Array(planned.length).fill(null);
        const usedBrollUrls = new Set<string>();
        const brollSkipped: GenerateQualityReport["brollSkipped"] = [];
        const ttsNormalizations: GenerateQualityReport["ttsNormalizations"] = [];
        const captionWarnings: GenerateQualityReport["captionWarnings"] = [];

        for (let start = 0; start < planned.length; start += GENERATE_CONCURRENCY) {
          const batch = planned.slice(start, start + GENERATE_CONCURRENCY);
          const batchResults = await Promise.all(
            batch.map(async (segment, batchIndex) => {
              const index = start + batchIndex;
              const preparedText = prepareTtsText(segment.text);
              if (preparedText.changes.length > 0) {
                ttsNormalizations.push({
                  lineNumber: segment.lineNumber,
                  changes: preparedText.changes,
                });
              }
              const character = getCharacter(segment.speaker);
              if (!character) {
                throw new Error(`Unknown speaker "${segment.speaker}" slipped past planning.`);
              }

              send("progress", {
                stage: "audio",
                segment: index + 1,
                total: planned.length,
                progress: 0.1 + (index / planned.length) * 0.7,
              });

              const speech = await synthesizeSpeechDetailed({
                text: preparedText.spokenText,
                voice: character.voice,
              });
              const mp3 = speech.audio;

              const fileName = `seg-${scopedVariantId}-${String(index).padStart(3, "0")}.mp3`;
              const filePath = path.join(GENERATED_AUDIO_DIR, fileName);
              await writeFile(filePath, mp3);
              const audioUrl = generatedAssetUrl("audio", fileName);

              if (!validateMp3Bytes(mp3)) {
                console.warn(`[generate] TTS returned invalid audio for segment ${index + 1} (${mp3.length}B), skipping segment.`);
                return { index, result: null };
              }

              const measuredSec = await measureMp3DurationSec(filePath);
              if (measuredSec === null) {
                console.warn(`[generate] ffprobe unavailable for ${fileName}, falling back to Whisper-estimated duration`);
              }

              const timedWords = speech.words ?? await transcribeWords(mp3);
              const alignedWords = alignCaptionWordsToTimings(
                preparedText.captionText,
                timedWords,
                preparedText.tokenMap,
                measuredSec ?? undefined,
              );
              for (const warning of detectTtsCaptionWarnings(alignedWords)) {
                captionWarnings.push({
                  lineNumber: segment.lineNumber,
                  warning,
                });
              }
              const highlightIndices = resolveHighlightIndices(
                alignedWords,
                segment.highlightPhrases,
              );
              const words = alignedWords.map((word, wordIndex) => ({
                ...word,
                highlighted: highlightIndices.has(wordIndex) ? true : undefined,
                highlightColor: highlightIndices.get(wordIndex),
              }));

              const durationSec = measuredSec !== null
                ? measuredSec + INTER_SEGMENT_PAUSE_SEC
                : resolveSegmentDurationSec(words);

              const broll = body.enableBroll === false
                ? null
                : await (async () => {
                    send("progress", {
                      stage: "broll",
                      segment: index + 1,
                      total: planned.length,
                      progress: 0.15 + (index / planned.length) * 0.75,
                    });
                    return resolveBrollForSegment({
                      segment,
                      words,
                      durationSec,
                      company,
                      usedBrollUrls: new Set(usedBrollUrls),
                      visualStyle: visualProfile,
                    });
                  })();
              if (body.enableBroll !== false && segment.brollPlan && !broll) {
                brollSkipped.push({
                  lineNumber: segment.lineNumber,
                  reason: `Skipped ${segment.brollPlan.visualType} B-roll: no safe high-quality visual found.`,
                });
              }

              return {
                index,
                result: {
                  id: segment.id,
                  lineNumber: segment.lineNumber,
                  text: preparedText.captionText,
                  speaker: segment.speaker,
                  speakerSource: segment.speakerSource,
                  highlightPhrases: segment.highlightPhrases,
                  highlightSource: segment.highlightSource,
                  audioUrl,
                  durationSec,
                  broll,
                  words,
                } satisfies RenderedSegment,
              };
            }),
          );

          for (const item of batchResults) {
            if (item.result !== null && item.result.broll?.url) {
              if (usedBrollUrls.has(item.result.broll.url)) {
                brollSkipped.push({
                  lineNumber: item.result.lineNumber,
                  reason: `Skipped duplicate B-roll asset: ${item.result.broll.title ?? item.result.broll.url}`,
                });
                item.result.broll = null;
              } else {
                usedBrollUrls.add(item.result.broll.url);
              }
            }
            rendered[item.index] = item.result;
          }
        }

        const response: GenerateResponse = {
          fps: 30,
          companyId: company.id,
          companyAssetFolder: company.assetFolder,
          background: null,
          segments: rendered.filter((segment): segment is RenderedSegment => segment !== null),
          qualityReport: {
            brollSkipped,
            ttsNormalizations,
            captionWarnings,
          },
        };

        const frameProps = toFrameSegments(response);
        const coverage = captionCoverageReport(frameProps);
        const resolvedBroll = response.segments.filter((segment) => segment.broll !== null);
        response.qualityReport!.captionWarnings = [
          ...captionWarnings,
          ...frameProps.segments.flatMap((segment) =>
          segment.captionGroups
            .filter((group) => (
              group.layout.tooDense ||
              group.endFrame - group.startFrame < 18 ||
              group.endFrame - group.startFrame > 110
            ))
            .map((group) => ({
              lineNumber: segment.lineNumber,
              warning: group.layout.tooDense
                ? `Dense caption group: "${group.text}"`
                : group.endFrame - group.startFrame > 110
                  ? `Long caption hold: "${group.text}"`
                  : `Short caption display: "${group.text}"`,
            })),
          ),
          ...(coverage.gapFrames > 0 || coverage.emptyCaptionSegments > 0
            ? [{
                lineNumber: 0,
                warning: `Caption coverage low: ${coverage.coveragePercent}% with ${coverage.gapFrames} uncovered frames`,
              }]
            : []),
        ];
        response.qualityReport!.captionCoverage = coverage;
        const cardBroll = resolvedBroll.filter((segment) => segment.broll?.url.startsWith("card://"));
        const genericCardCount = cardBroll.filter((segment) => isGenericCardUrl(segment.broll!.url)).length;
        const generatedBrollCount = resolvedBroll.filter((segment) => segment.broll?.source === "generated").length;
        const dataVisualCount = resolvedBroll.filter((segment) => {
          const kind = segment.broll?.url ? cardKindFromUrl(segment.broll.url) : null;
          return kind === "data_card" || /\b(data|salary|jobs?|layoffs?|percent|dollars?|ranking|headcount)\b/i.test(`${segment.broll?.title ?? ""} ${segment.broll?.query ?? ""}`);
        }).length;
        const reactionVisualCount = resolvedBroll.filter((segment) =>
          segment.broll?.source === "klipy" ||
          segment.broll?.source === "giphy" ||
          (segment.broll?.url ? cardKindFromUrl(segment.broll.url) === "reaction_card" : false),
        ).length;
        const entityVisualCount = resolvedBroll.filter((segment) =>
          segment.broll?.source === "brave" &&
          /\b(microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|scale ai|hugging face|databricks|github|linkedin|sam altman|andrew ng|company|logo|news|posting|careers|dataset|training data)\b/i.test(
            `${segment.broll.title ?? ""} ${segment.broll.query ?? ""}`,
          ),
        ).length;
        const meaningfulVisualBeats = Math.max(
          0,
          resolvedBroll.length - genericCardCount,
        );
        const brollQualityScore = Math.max(
          0,
          Math.min(
            100,
            meaningfulVisualBeats * 22 +
              entityVisualCount * 8 +
              dataVisualCount * 8 +
              reactionVisualCount * 6 -
              genericCardCount * 40,
          ),
        );
        const brollDistribution = brollDistributionReport(response.segments);
        const maxVisualGapSeconds = brollDistribution.maxGapSeconds;
        const styleWarnings = brollStyleWarnings({
          distribution: brollDistribution,
          resolvedCount: resolvedBroll.length,
          cardCount: cardBroll.length,
          generatedCount: generatedBrollCount,
          meaningfulVisualBeats,
        });
        response.qualityReport!.visualBeats = {
          planned: plannedVisualBeats,
          resolved: resolvedBroll.length,
          fallbackCards: cardBroll.length,
          meaningfulVisualBeats,
          genericCardCount,
          entityVisualCount,
          dataVisualCount,
          reactionVisualCount,
          brollQualityScore,
          brollDistribution,
          maxVisualGapSeconds,
          brollStyleWarnings: styleWarnings,
        };
        response.background = useCreativeDiversity && visualProfile
          ? selectRandomBackgroundVideo({
              companyId: company.id,
              fps: response.fps,
              segments: frameProps.segments,
              profileSlot: visualProfile.profileSlot,
              recentUsage: recentCreativeUsage,
            })
          : selectStandardBackgroundVideo({
              companyId: company.id,
              fps: response.fps,
              segments: frameProps.segments,
            });
        response.background = await cacheBackgroundVideo(response.background);
        if (useCreativeDiversity && visualProfile) {
          response.visualStyle = attachBackgroundToStyle({
            companyId: company.id,
            visualStyle: visualProfile,
            background: response.background,
            recentUsage: recentCreativeUsage,
          });
          response.qualityReport!.creativeDiversity = {
            profileSlot: response.visualStyle.profileSlot,
            creativeFingerprint: response.visualStyle.creativeFingerprint,
            creativeDiversityScore: response.visualStyle.creativeDiversityScore,
            duplicateRisk: response.visualStyle.duplicateRisk,
            backgroundId: response.visualStyle.backgroundId,
            layout: response.visualStyle.captionPreset,
            characterPreset: response.visualStyle.characterPreset,
            brollStyle: response.visualStyle.brollStyle,
          };
        }
        const renderProps: MainCompositionInputProps = {
          ...frameProps,
          background: response.background,
          visualStyle: response.visualStyle,
        };

        const variantPath = getGeneratedPropsPath(company.id, variantId);
        await writeGeneratedJsonAtomically(variantPath, renderProps);
        if (useCreativeDiversity) {
          recordCreativeUsage({
            companyId: company.id,
            variantId,
            visualStyle: renderProps.visualStyle,
          });
        }
        await updateHistorySelection({
          companyId: company.id,
          sourceUrl: body.sourceUrl ?? null,
          postText: body.postText ?? null,
          selectedScript: script,
        });

        send("done", response);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send("error", { message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
