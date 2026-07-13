import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { companyIdErrorMessage } from "@/config/brand";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { getCharacter } from "@/config/characters";
import { resolveInterSegmentPauseSec, resolveTailPaddingSec, resolveSegmentDurationSec, type SegmentPacing } from "@/lib/audioTiming";
import { writeSpeechAudioWithVoiceVariation } from "@/lib/audioVoiceVariation";
import { resolveBrollForSegment } from "@/lib/broll";
import { synthesizeSpeechDetailed } from "@/lib/elevenlabs";
import { padMp3TrailingSilence } from "@/lib/_node/audioPadding";
import {
  GENERATED_AUDIO_DIR,
  ensureGeneratedDirs,
  generatedAssetUrl,
  getGeneratedPropsPath,
  getGeneratedQualityContractPath,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import { generatedSegmentAudioFileName } from "@/lib/generatedAudio";
import { updateHistorySelection } from "@/lib/history";
import { planSegments } from "@/lib/planner";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import { inferScriptMode } from "@/lib/sopCompliance";
import { normalizeForMatch, parseScript, ScriptParseError } from "@/lib/parseScript";
import { applyExclusiveBeatPipeline } from "@/lib/beatRenderProps";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import {
  ExclusiveRenderPreflightError,
  rebuildExclusiveRenderQualityContract,
} from "@/lib/exclusiveRenderQuality";
import {
  createExclusiveVisualContractAuthority,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import { toFrameSegments } from "@/lib/toFrameSegments";
import { alignCaptionWordsToTimings, prepareTtsText } from "@/lib/ttsText";
import {
  isSelectedBackgroundVideo,
  isScriptMode,
  type GenerateResponse,
  type InputSegment,
  type MainCompositionInputProps,
  type RenderedSegment,
  type SelectedBackgroundVideo,
} from "@/lib/types";
import { getCompanyScopedVariantId, isSafeVariantId } from "@/lib/variant";
import { transcribeWords } from "@/lib/whisper";

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

function validateMp3Bytes(bytes: Buffer): boolean {
  if (bytes.length < 3) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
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

async function readExistingRenderContext(
  propsPath: string,
): Promise<{
  background: SelectedBackgroundVideo | null;
  visualStyle: MainCompositionInputProps["visualStyle"];
}> {
  try {
    const raw = await readFile(propsPath, "utf8");
    const props = JSON.parse(raw) as Partial<MainCompositionInputProps>;
    return {
      background: isSelectedBackgroundVideo(props.background) ? props.background : null,
      visualStyle: props.visualStyle,
    };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { background: null, visualStyle: undefined };
    }
    throw new Error("Existing generated props are unreadable or malformed; refusing a lossy segment PATCH.", {
      cause: error,
    });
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

    for (let startIndex = 0; startIndex <= normalizedWords.length - tokens.length; startIndex++) {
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
        return;
      }
    }
  });

  return highlighted;
}

async function patch(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: {
    companyId?: unknown;
    variantId?: unknown;
    script?: string;
    lineNumber?: number;
    replacementText?: string;
    sourceUrl?: string;
    postText?: string;
    scriptMode?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (!body.script || typeof body.lineNumber !== "number" || !body.replacementText) {
    return NextResponse.json({ error: "`script`, `lineNumber`, and `replacementText` are required." }, { status: 400 });
  }

  const company = resolveCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json(
      { error: companyIdErrorMessage() },
      { status: 400 },
    );
  }
  const { loadBrandPlaybook } = await import("@/lib/brandPlaybook");
  const segmentPacing: SegmentPacing | undefined = loadBrandPlaybook(company.id)?.pacing;

  if (!isSafeVariantId(body.variantId)) {
    return NextResponse.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }
  const variantId = body.variantId;

  const scopedVariantId = getCompanyScopedVariantId(company.id, variantId);
  const propsPath = getGeneratedPropsPath(company.id, variantId);

  const lines = body.script.split(/\r?\n/);
  if (body.lineNumber < 1 || body.lineNumber > lines.length) {
    return NextResponse.json({ error: "Invalid lineNumber." }, { status: 400 });
  }

  lines[body.lineNumber - 1] = body.replacementText;
  const nextScript = lines.join("\n");

  let parsed: InputSegment[];
  try {
    parsed = parseScript(nextScript);
  } catch (error) {
    if (error instanceof ScriptParseError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
  const requestedScriptMode = isScriptMode(body.scriptMode) ? body.scriptMode : undefined;
  const scriptMode =
    requestedScriptMode ??
    inferScriptMode(parsed);
  let qualityContract: ExclusiveVisualContract | undefined;
  try {
    qualityContract = await rebuildExclusiveRenderQualityContract({
      companyId: company.id,
      script: nextScript,
      scriptMode,
      enableBroll: true,
      referenceId: "segment-repair",
    });
  } catch (error) {
    if (error instanceof ExclusiveRenderPreflightError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          issues: error.issues,
        },
        { status: 422 },
      );
    }
    throw error;
  }
  const qualityContractAuthority = qualityContract
    ? createExclusiveVisualContractAuthority(qualityContract)
    : undefined;

  const generationLock = await acquireExclusiveGenerationLock({ scopedVariantId });
  if (!generationLock.acquired) {
    return NextResponse.json(
      {
        error: `Generation for ${scopedVariantId} is already in progress.`,
        code: "GENERATION_IN_PROGRESS",
      },
      { status: 409 },
    );
  }

  try {
    await ensureGeneratedDirs();
    // Read the current props snapshot only after this PATCH owns the same
    // variant lock used by PATCH/POST. A waiter/retry can no longer preserve
    // stale background or voice/style values over a newer generation.
    const {
      background: existingBackground,
      visualStyle: existingVisualStyle,
    } = await readExistingRenderContext(propsPath);
    if (qualityContractAuthority) {
      // Keep the PATCH path's persisted props and no-spend authority sidecar
      // on the same digest as the server-rebuilt replacement-script contract.
      await writeGeneratedJsonAtomically(
        getGeneratedQualityContractPath(company.id, variantId),
        qualityContractAuthority,
      );
    }
    // Contract authority is persisted before the planner (an AI call), TTS,
    // or B-roll resolution can spend anything.
    let planned = await planSegments(parsed, company, scriptMode);
    planned = planned.map((segment) => ({ ...segment, scriptMode }));
    const rendered: RenderedSegment[] = [];
    const usedBrollUrls = new Set<string>();

    for (let index = 0; index < planned.length; index++) {
      const segment = planned[index];
      const preparedText = prepareTtsText(segment.text);
      const character = getCharacter(segment.speaker);
      if (!character) {
        throw new Error(`Unknown speaker "${segment.speaker}" slipped past planning.`);
      }

      const speech = await synthesizeSpeechDetailed({
        text: preparedText.spokenText,
        voice: character.voice,
      });
      const fileName = generatedSegmentAudioFileName({
        scopedVariantId,
        segmentIndex: index,
        speaker: segment.speaker,
        spokenText: preparedText.spokenText,
        voiceVariation: existingVisualStyle?.voiceVariation,
      });
      const filePath = path.join(GENERATED_AUDIO_DIR, fileName);
      const mp3 = await writeSpeechAudioWithVoiceVariation({
        audio: speech.audio,
        outputPath: filePath,
        variationId: existingVisualStyle?.voiceVariation,
      });
      const audioUrl = generatedAssetUrl("audio", fileName);

      if (!validateMp3Bytes(mp3)) {
        console.warn(`[generate/segment] TTS returned invalid audio for segment ${index + 1} (${mp3.length}B), skipping segment.`);
        continue;
      }

      const tailPaddingSec = resolveTailPaddingSec(segmentPacing);
      const tailPadded = await padMp3TrailingSilence(filePath, tailPaddingSec);

      const measuredSec = await measureMp3DurationSec(filePath);
      if (measuredSec === null) {
        throw new Error(`Generated audio for line ${segment.lineNumber} could not be duration-checked. Install ffprobe or regenerate the audio before previewing.`);
      }

      let timedWords = speech.words;
      if (!timedWords) {
        try {
          timedWords = await transcribeWords(mp3);
        } catch {
          console.warn("[generate/segment] Whisper transcription unavailable; using estimated caption timing.");
          timedWords = [];
        }
      }
      const alignedWords = alignCaptionWordsToTimings(
        preparedText.captionText,
        timedWords,
        preparedText.tokenMap,
        measuredSec ?? undefined,
      );
      const highlightIndices = resolveHighlightIndices(alignedWords, segment.highlightPhrases);
      const words = alignedWords.map((word, wordIndex) => ({
        ...word,
        highlighted: highlightIndices.has(wordIndex) ? true : undefined,
        highlightColor: highlightIndices.get(wordIndex),
      }));

      const durationSec = measuredSec !== null
        ? measuredSec + (tailPadded ? 0 : tailPaddingSec) + resolveInterSegmentPauseSec(segmentPacing)
        : resolveSegmentDurationSec(words, segmentPacing);
      const broll = await resolveBrollForSegment({
        company,
        segment,
        words,
        durationSec,
        usedBrollUrls,
        visualStyle: existingVisualStyle,
      });
      if (broll?.url) {
        usedBrollUrls.add(broll.url);
      }

      rendered.push({
        id: segment.id,
        lineNumber: segment.lineNumber,
        text: preparedText.captionText,
        scriptMode: segment.scriptMode ?? scriptMode,
        speaker: segment.speaker,
        speakerSource: segment.speakerSource,
        highlightPhrases: segment.highlightPhrases,
        highlightSource: segment.highlightSource,
        audioUrl,
        durationSec,
        broll,
        words,
      });
    }

    const response: GenerateResponse = {
      fps: 30,
      companyId: company.id,
      companyAssetFolder: company.assetFolder,
      scriptMode,
      background: existingBackground,
      visualStyle: existingVisualStyle,
      authoritativeQualityContract: qualityContractAuthority,
      segments: rendered,
    };
    const patchedProps = await applyExclusiveBeatPipeline({
      companyId: company.id,
      enableBroll: true,
      scriptMode,
      script: nextScript,
      segments: rendered,
      props: toFrameSegments(response),
      qualityContract,
    });
    await writeGeneratedJsonAtomically(propsPath, patchedProps);
    await updateHistorySelection({
      companyId: company.id,
      sourceUrl: body.sourceUrl ?? null,
      postText: body.postText ?? null,
      selectedScript: nextScript,
    });

    return NextResponse.json({ script: nextScript, response });
  } finally {
    await generationLock.release();
  }
}

export const PATCH = auditedOperatorRoute(patch);
