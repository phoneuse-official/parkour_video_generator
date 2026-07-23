import type { Word } from "./types";

export type TtsTokenMapEntry = {
  captionToken: string;
  spokenTokens: string[];
  spokenStart: number;
  spokenEnd: number;
};

export type PreparedTtsText = {
  captionText: string;
  spokenText: string;
  changes: string[];
  tokenMap: TtsTokenMapEntry[];
};

const ACRONYM_PRONUNCIATIONS = new Map<string, string>([
  ["YOE", "years of experience"],
  ["SWE", "software engineer"],
  ["FAANG", "fang"],
  ["SQL", "sequel"],
  ["API", "A P I"],
  ["OA", "online assessment"],
  ["DSA", "data structures and algorithms"],
  ["CS", "computer science"],
  ["LLM", "L L M"],
  ["AI", "A.I."],
]);

/** Real acronyms that MUST stay spelled out even though they look like words —
 * exempt from the all-caps-word lowercasing below. */
const KEEP_AS_LETTERS = new Set(["CEO", "CTO", "CFO", "IPO", "PNL", "ETF", "CPI", "FED", "USD", "XRP", "SOL", "BTC", "ETH", "NYSE", "KRX", "OK"]);

/** Brand/proper-noun names Fish/ElevenLabs mangles; caption keeps the real
 * spelling, TTS gets a phonetic respelling (no spaces → no injected pause). */
const NAME_PRONUNCIATIONS = new Map<string, string>([
  ["CLUELY", "Cluelee"],
  // Dapital reads correctly as-is — a respelling only mangles it ("dupital").
  // Only add a brand here if the TTS genuinely mispronounces it.
  ["HYPERLIQUID", "Hyper-liquid"],
  ["KIOXIA", "Kee-ox-ee-uh"],
  ["ROBINHOOD", "Robin-hood"],
]);

function stripJunkTokens(text: string): string {
  return text
    .replace(/\binterviewcoder\.co\b/gi, "interviewcoder__dot__co")
    .replace(/\[[^\]]+\]\(([^)]+)\)/g, "$1")
    .replace(/\bvertical\s*\|\s*(peter|stewie)\b/gi, "")
    .replace(/\b(peter|stewie)\s*\|\s*vertical\b/gi, "")
    .replace(/\b(peter|stewie)\s*\|\s*caption\b/gi, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, ", ")
    .replace(/\b(\d+)\.\s+(\d+)\b/g, "$1.$2")
    .replace(/([a-z])\.([A-Z])/g, "$1. $2")
    .replace(/([a-z])\.([a-z])/g, "$1. $2")
    .replace(/([.!?])(?=\S)/g, (match, punctuation: string, offset: number, source: string) =>
      /\d/.test(source[offset - 1] ?? "") && /\d/.test(source[offset + 1] ?? "")
        ? punctuation
        : `${match} `,
    )
    .replace(/[#*@]/g, " ")
    .replace(/&/g, " and ")
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/\binterviewcoder__dot__co\b/gi, "interviewcoder.co")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return text.split(/\s+/).map((token) => token.trim()).filter(Boolean);
}

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function addChange(changes: string[], label: string): void {
  if (!changes.includes(label)) {
    changes.push(label);
  }
}

function splitAffixes(token: string): { core: string; suffix: string } {
  const match = token.match(/^(.*?)([.,!?;:]*)$/);
  return {
    core: match?.[1] ?? token,
    suffix: match?.[2] ?? "",
  };
}

function withSuffix(words: string[], suffix: string): string[] {
  if (!suffix || words.length === 0) {
    return words;
  }
  const next = [...words];
  next[next.length - 1] = `${next[next.length - 1]}${suffix}`;
  return next;
}

function formatLargeNumber(value: number): string[] | null {
  if (!Number.isFinite(value)) {
    return null;
  }
  if (value >= 1_000_000_000 && value % 1_000_000_000 === 0) {
    return [String(value / 1_000_000_000), "billion"];
  }
  if (value >= 1_000_000 && value % 1_000_000 === 0) {
    return [String(value / 1_000_000), "million"];
  }
  if (value >= 10_000 && value % 1000 === 0) {
    return [String(value / 1000), "thousand"];
  }
  return null;
}

function expandNumericCore(core: string, changes: string[]): string[] | null {
  const moneyMatch = core.match(/^\$(\d+(?:\.\d+)?)([kmb])?$/i);
  if (moneyMatch) {
    addChange(changes, "expanded money");
    const amount = Number(moneyMatch[1]);
    const suffix = moneyMatch[2]?.toLowerCase();
    if (suffix === "k") return [moneyMatch[1], "thousand", "dollars"];
    if (suffix === "m") return [moneyMatch[1], "million", "dollars"];
    if (suffix === "b") return [moneyMatch[1], "billion", "dollars"];
    return [...(formatLargeNumber(amount) ?? [moneyMatch[1]]), "dollars"];
  }

  const percentMatch = core.match(/^(\d+(?:\.\d+)?)%$/);
  if (percentMatch) {
    addChange(changes, "expanded percent sign");
    return [percentMatch[1], "percent"];
  }

  const suffixMatch = core.match(/^(\d+(?:\.\d+)?)([kmb])$/i);
  if (suffixMatch) {
    const suffix = suffixMatch[2].toLowerCase();
    addChange(changes, `expanded ${suffix} suffix`);
    if (suffix === "k") return [suffixMatch[1], "thousand"];
    if (suffix === "m") return [suffixMatch[1], "million"];
    return [suffixMatch[1], "billion"];
  }

  if (/^\d+$/.test(core)) {
    const expanded = formatLargeNumber(Number(core));
    if (expanded) {
      addChange(changes, "expanded large number");
      return expanded;
    }
  }

  return null;
}

function expandCaptionTokenForSpeech(token: string, changes: string[]): string[] {
  const { core, suffix } = splitAffixes(token);
  if (!core) {
    return [token];
  }

  const numeric = expandNumericCore(core, changes);
  if (numeric) {
    return withSuffix(numeric, suffix);
  }

  const levelComparison = core.match(/^L(\d+)\/L(\d+)$/i);
  if (levelComparison) {
    addChange(changes, "expanded level comparison");
    return withSuffix(["level", levelComparison[1], "versus", "level", levelComparison[2]], suffix);
  }

  const numericSlash = core.match(/^(\d+)\/(\d+)$/);
  if (numericSlash) {
    addChange(changes, "expanded slash number");
    return withSuffix([numericSlash[1], "out", "of", numericSlash[2]], suffix);
  }

  const decimal = core.match(/^(\d+)\.(\d+)$/);
  if (decimal) {
    addChange(changes, "expanded decimal");
    const decimalWords = decimal[2].split("").map((digit) => (digit === "0" ? "oh" : digit));
    return withSuffix([decimal[1], "point", ...decimalWords], suffix);
  }

  const level = core.match(/^L(\d+)$/i);
  if (level) {
    addChange(changes, "expanded level shorthand");
    return withSuffix(["level", level[1]], suffix);
  }

  if (/^interviewcoder\.co$/i.test(core)) {
    addChange(changes, "expanded InterviewCoder domain");
    return withSuffix(["Interview", "Coder", "dot", "co"], suffix);
  }

  if (/^InterviewCoder$/i.test(core)) {
    addChange(changes, "expanded InterviewCoder pronunciation");
    return withSuffix(["Interview", "Coder"], suffix);
  }

  if (/^LeetCode$/i.test(core)) {
    addChange(changes, "expanded LeetCode pronunciation");
    return withSuffix(["leet", "code"], suffix);
  }

  const acronym = ACRONYM_PRONUNCIATIONS.get(core.toUpperCase());
  if (acronym && core.toUpperCase() === core) {
    addChange(changes, `expanded ${core.toUpperCase()}`);
    return withSuffix(acronym.split(/\s+/), suffix);
  }

  // Brand/proper names the model mispronounces (Cluely -> "C-L-uel-ly").
  const name = NAME_PRONUNCIATIONS.get(core.toUpperCase());
  if (name) {
    addChange(changes, `respelled ${core}`);
    return withSuffix([name], suffix);
  }

  // ALL-CAPS emphasis words (LIE, STOP, NEVER) read letter-by-letter by the
  // TTS ("L-I-E"). Lowercase them for speech — the caption keeps the caps.
  // Skip real acronyms (CEO, IPO...) and anything without a vowel.
  if (
    core.length >= 2 &&
    core === core.toUpperCase() &&
    /[A-Z]/.test(core) &&
    /[AEIOU]/.test(core) &&
    !KEEP_AS_LETTERS.has(core.toUpperCase())
  ) {
    addChange(changes, "lowercased all-caps emphasis word");
    return withSuffix([core.toLowerCase()], suffix);
  }

  return [token];
}

function expandContextualSlangToken(
  captionTokens: string[],
  index: number,
  changes: string[],
): string[] | null {
  const { core, suffix } = splitAffixes(captionTokens[index] ?? "");
  const normalized = normalizeToken(core);
  if (normalized === "fr") {
    addChange(changes, "expanded slang fr");
    return withSuffix(["for", "real"], suffix);
  }
  // Edgier cluely/dapital voice leans on short slang that TTS would otherwise
  // read letter-by-letter ("n-g-l") or mispronounce. Spell them out for speech;
  // the caption keeps the original token.
  if (normalized === "ngl") {
    addChange(changes, "expanded slang ngl");
    return withSuffix(["not", "gonna", "lie"], suffix);
  }
  // Only lowercase "af" is the slang; uppercase "AF" is an acronym
  // (atrial fibrillation, camera AF) and must not become "as hell".
  if (core === "af") {
    addChange(changes, "expanded slang af");
    return withSuffix(["as", "hell"], suffix);
  }
  if (normalized === "istg") {
    addChange(changes, "expanded slang istg");
    return withSuffix(["I", "swear", "to", "god"], suffix);
  }
  if (normalized === "tbh") {
    addChange(changes, "expanded slang tbh");
    return withSuffix(["to", "be", "honest"], suffix);
  }
  if (normalized === "live") {
    const next = normalizeToken(splitAffixes(captionTokens[index + 1] ?? "").core);
    if (next === "in" || next === "inside") {
      addChange(changes, "disambiguated live verb");
      return withSuffix(["exist"], suffix);
    }
  }
  if (normalized === "bet") {
    const previous = captionTokens[index - 1] ?? "";
    const next = captionTokens[index + 1] ?? "";
    const standaloneResponse =
      index === 0 ||
      /[.!?]$/.test(previous) ||
      next === "" ||
      /^[.!?]/.test(next);
    if (standaloneResponse) {
      addChange(changes, "smoothed slang bet");
      return withSuffix(["yeah,", "bet"], suffix);
    }
  }
  return null;
}

export function prepareTtsText(text: string): PreparedTtsText {
  const changes: string[] = [];
  const captionText = stripJunkTokens(text);
  const captionTokens = tokenize(captionText);
  const spokenTokens: string[] = [];
  const tokenMap: TtsTokenMapEntry[] = [];

  for (let index = 0; index < captionTokens.length; index++) {
    const captionToken = captionTokens[index];
    const expanded =
      expandContextualSlangToken(captionTokens, index, changes) ??
      expandCaptionTokenForSpeech(captionToken, changes);
    const spokenStart = spokenTokens.length;
    spokenTokens.push(...expanded);
    tokenMap.push({
      captionToken,
      spokenTokens: expanded,
      spokenStart,
      spokenEnd: spokenTokens.length,
    });
  }

  return {
    captionText,
    spokenText: spokenTokens.join(" ").replace(/\s+([.,!?;:])/g, "$1").trim(),
    changes,
    tokenMap,
  };
}

function mapCaptionTokensToSpokenTiming(
  captionTokens: string[],
  timedWords: Array<{ text: string; start: number; end: number }>,
  tokenMap: TtsTokenMapEntry[],
): Word[] | null {
  if (timedWords.length === 0) {
    return null;
  }

  const words: Word[] = [];
  const timedNormalized = timedWords.map((word) => normalizeToken(word.text));
  const totalStart = timedWords[0].start;
  const totalEnd = timedWords[timedWords.length - 1].end;
  const totalDuration = Math.max(0.15, totalEnd - totalStart);
  const perSpokenToken = totalDuration / Math.max(1, timedWords.length);
  let timedCursor = 0;

  const findSubsequence = (needles: string[], fromIndex: number): { start: number; end: number } | null => {
    const normalizedNeedles = needles.map(normalizeToken).filter(Boolean);
    if (normalizedNeedles.length === 0) {
      return null;
    }

    for (let start = fromIndex; start < timedNormalized.length; start++) {
      if (timedNormalized[start] !== normalizedNeedles[0]) {
        continue;
      }
      let searchIndex = start + 1;
      let matched = 1;
      while (matched < normalizedNeedles.length && searchIndex < timedNormalized.length) {
        if (timedNormalized[searchIndex] === normalizedNeedles[matched]) {
          matched += 1;
        }
        searchIndex += 1;
      }
      if (matched === normalizedNeedles.length) {
        return { start, end: searchIndex };
      }
    }

    return null;
  };

  for (let index = 0; index < tokenMap.length; index++) {
    const entry = tokenMap[index];
    const matched = findSubsequence(entry.spokenTokens, timedCursor);
    const fallbackStart = Math.min(timedWords.length - 1, entry.spokenStart);
    const fallbackEnd = Math.min(timedWords.length, Math.max(entry.spokenEnd, entry.spokenStart + 1));
    const startIndex = matched?.start ?? fallbackStart;
    const endExclusive = matched?.end ?? fallbackEnd;
    const endIndex = Math.max(startIndex, Math.min(timedWords.length, endExclusive) - 1);
    const estimatedStart = words[words.length - 1]?.end ?? totalStart + perSpokenToken * entry.spokenStart;
    const rawStart = timedWords[startIndex]?.start ?? estimatedStart;
    const previousEnd = words[words.length - 1]?.end ?? rawStart;
    const start = Math.max(rawStart, previousEnd);
    const rawEnd = timedWords[endIndex]?.end ?? start + perSpokenToken * Math.max(1, entry.spokenTokens.length);
    const end = Math.max(rawEnd, start + Math.min(0.18, perSpokenToken * Math.max(1, entry.spokenTokens.length)));
    timedCursor = Math.max(timedCursor, endIndex + 1);
    words.push({
      text: captionTokens[index] ?? entry.captionToken,
      start,
      end: Math.max(start + 0.04, end),
    });
  }

  return words;
}

function maxPauseAfterToken(text: string): number {
  if (/[.!?]$/.test(text)) {
    return 0.52;
  }
  if (/[,;:]$/.test(text)) {
    return 0.32;
  }
  return 0.18;
}

function repairTimedWordsForCaption(
  timedWords: Array<{ text: string; start: number; end: number }>,
  maxDurationSec?: number,
): Array<{ text: string; start: number; end: number }> {
  const cleaned = timedWords
    .filter((word) => Number.isFinite(word.start) && Number.isFinite(word.end))
    .map((word) => ({
      text: word.text,
      start: Math.max(0, word.start),
      end: Math.max(Math.max(0, word.start) + 0.04, word.end),
    }));

  if (cleaned.length <= 1) {
    return cleaned;
  }

  const repaired: Array<{ text: string; start: number; end: number }> = [];
  let accumulatedShift = 0;
  for (const word of cleaned) {
    let start = Math.max(0, word.start - accumulatedShift);
    let end = Math.max(start + 0.04, word.end - accumulatedShift);
    const previous = repaired[repaired.length - 1];

    if (previous) {
      const gap = start - previous.end;
      const allowedGap = maxPauseAfterToken(previous.text);
      if (gap > allowedGap) {
        const shift = gap - allowedGap;
        accumulatedShift += shift;
        start -= shift;
        end -= shift;
      }

      if (start < previous.end) {
        const duration = Math.max(0.04, end - start);
        start = previous.end;
        end = start + duration;
      }
    }

    repaired.push({ text: word.text, start, end });
  }

  if (typeof maxDurationSec === "number" && maxDurationSec > 0) {
    const scaleAroundFirstWord = (scale: number) => {
      const first = repaired[0];
      for (let index = 0; index < repaired.length; index++) {
        const original = repaired[index];
        const start = first.start + (original.start - first.start) * scale;
        const end = first.start + (original.end - first.start) * scale;
        const previous = repaired[index - 1];
        const clampedStart = previous ? Math.max(start, previous.end) : start;
        repaired[index] = {
          ...original,
          start: clampedStart,
          end: Math.max(clampedStart + 0.04, end),
        };
      }
    };

    const first = repaired[0];
    const last = repaired[repaired.length - 1];
    const targetEnd = Math.max(first.start + 0.08, maxDurationSec - 0.18);
    if (last.end > targetEnd) {
      const span = Math.max(0.08, last.end - first.start);
      const targetSpan = Math.max(0.08, targetEnd - first.start);
      scaleAroundFirstWord(Math.min(1, targetSpan / span));
    } else if (last.end < targetEnd - 0.6) {
      const span = Math.max(0.08, last.end - first.start);
      const targetSpan = Math.max(0.08, targetEnd - first.start);
      if (span / targetSpan < 0.9) {
        scaleAroundFirstWord(Math.min(1.28, targetSpan / span));
      }
    }
  }

  return repaired;
}

function estimateCaptionWordWeight(text: string): number {
  const core = text.replace(/[.,!?;:]+$/g, "");
  if (/^\d+$/.test(core)) {
    return Math.max(0.8, Math.min(1.9, core.length * 0.22));
  }
  if (/[A-Z]{2,}|\/|\.co\b/.test(core)) {
    return Math.max(1.1, Math.min(2.4, core.length * 0.16));
  }
  return Math.max(0.75, Math.min(2.25, core.length * 0.14));
}

function estimateCaptionPauseWeight(text: string): number {
  if (/[.!?]$/.test(text)) {
    return 0.55;
  }
  if (/[,;:]$/.test(text)) {
    return 0.22;
  }
  return 0.06;
}

function hasSuspiciousCaptionTimeline(words: Word[], maxDurationSec?: number): boolean {
  if (words.length <= 1) {
    return false;
  }

  let maxGap = 0;
  let collapsedWords = 0;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word.end - word.start <= 0.055) {
      collapsedWords += 1;
    }
    const previous = words[index - 1];
    if (previous) {
      maxGap = Math.max(maxGap, word.start - previous.end);
    }
  }

  const last = words[words.length - 1];
  const targetEnd =
    typeof maxDurationSec === "number" && maxDurationSec > 0
      ? maxDurationSec
      : last.end;
  return (
    maxGap > 1.05 ||
    collapsedWords >= Math.max(3, Math.floor(words.length * 0.12)) ||
    last.end > targetEnd + 0.65 ||
    last.end < targetEnd - 1.6
  );
}

function linearizeCaptionWords(words: Word[], maxDurationSec?: number): Word[] {
  if (words.length === 0) {
    return words;
  }

  const firstStart = Math.max(0, Math.min(words[0].start, 0.08));
  const rawEnd = words[words.length - 1].end;
  const targetEnd =
    typeof maxDurationSec === "number" && maxDurationSec > 0
      ? Math.max(firstStart + 0.25, maxDurationSec - 0.18)
      : Math.max(firstStart + 0.25, rawEnd);
  const targetSpan = Math.max(0.25, targetEnd - firstStart);
  const units =
    words.reduce((sum, word, index) => {
      const pause = index === words.length - 1 ? 0 : estimateCaptionPauseWeight(word.text);
      return sum + estimateCaptionWordWeight(word.text) + pause;
    }, 0) || words.length;

  let cursor = firstStart;
  return words.map((word, index) => {
    const wordUnits = estimateCaptionWordWeight(word.text);
    const pauseUnits = index === words.length - 1 ? 0 : estimateCaptionPauseWeight(word.text);
    const duration = Math.max(0.07, (targetSpan * wordUnits) / units);
    const start = cursor;
    const end = Math.max(start + 0.06, cursor + duration);
    cursor = end + (targetSpan * pauseUnits) / units;
    return {
      ...word,
      start,
      end: index === words.length - 1 ? Math.min(targetEnd, Math.max(start + 0.06, end)) : end,
    };
  });
}

function finalizeCaptionTimeline(words: Word[], maxDurationSec?: number): Word[] {
  if (hasSuspiciousCaptionTimeline(words, maxDurationSec)) {
    return linearizeCaptionWords(words, maxDurationSec);
  }

  return words;
}

export function alignCaptionWordsToTimings(
  captionText: string,
  timedWords: Array<{ text: string; start: number; end: number }>,
  tokenMap?: TtsTokenMapEntry[],
  maxDurationSec?: number,
): Word[] {
  const captionTokens = tokenize(captionText);
  const repairedTimedWords = repairTimedWordsForCaption(timedWords, maxDurationSec);
  if (captionTokens.length === 0) {
    return finalizeCaptionTimeline(repairedTimedWords.map((word) => ({ ...word })), maxDurationSec);
  }
  if (repairedTimedWords.length === 0) {
    return finalizeCaptionTimeline(captionTokens.map((text, index) => ({
      text,
      start: index * 0.28,
      end: (index + 1) * 0.28,
    })), maxDurationSec);
  }

  if (tokenMap?.length === captionTokens.length) {
    const mapped = mapCaptionTokensToSpokenTiming(captionTokens, repairedTimedWords, tokenMap);
    if (mapped) {
      return finalizeCaptionTimeline(mapped, maxDurationSec);
    }
  }

  if (captionTokens.length === repairedTimedWords.length) {
    return finalizeCaptionTimeline(repairedTimedWords.map((word, index) => ({
      text: captionTokens[index],
      start: word.start,
      end: word.end,
    })), maxDurationSec);
  }

  const captionNormalized = captionTokens.map(normalizeToken);
  const timedNormalized = repairedTimedWords.map((word) => normalizeToken(word.text));
  const exactEnough =
    Math.abs(captionTokens.length - repairedTimedWords.length) <= 2 &&
    captionNormalized.filter((token) => timedNormalized.includes(token)).length >=
      Math.floor(captionTokens.length * 0.65);

  if (exactEnough) {
    let timedIndex = 0;
    return finalizeCaptionTimeline(captionTokens.map((text, captionIndex) => {
      const normalized = captionNormalized[captionIndex];
      const matchIndex = timedNormalized.findIndex(
        (candidate, index) => index >= timedIndex && candidate === normalized,
      );
      if (matchIndex !== -1) {
        timedIndex = matchIndex + 1;
        return {
          text,
          start: repairedTimedWords[matchIndex].start,
          end: repairedTimedWords[matchIndex].end,
        };
      }
      const fallbackIndex = Math.min(repairedTimedWords.length - 1, timedIndex);
      timedIndex = Math.min(repairedTimedWords.length - 1, timedIndex + 1);
      return {
        text,
        start: repairedTimedWords[fallbackIndex].start,
        end: repairedTimedWords[fallbackIndex].end,
      };
    }), maxDurationSec);
  }

  const totalStart = repairedTimedWords[0].start;
  const totalEnd = repairedTimedWords[repairedTimedWords.length - 1].end;
  const totalDuration = Math.max(0.15, totalEnd - totalStart);
  const perToken = totalDuration / captionTokens.length;

  return finalizeCaptionTimeline(captionTokens.map((text, index) => ({
    text,
    start: totalStart + perToken * index,
    end: totalStart + perToken * (index + 1),
  })), maxDurationSec);
}

export function detectTtsCaptionWarnings(words: Word[]): string[] {
  const warnings: string[] = [];
  const digitRun = words
    .map((word) => word.text)
    .join(" ")
    .match(/\b(?:one|two|three|four|five|six|seven|eight|nine|\d)\s+(?:\d\s+){2,}\d\b/i);
  if (digitRun) {
    warnings.push(`digit-spelled-as-separate-tokens: "${digitRun[0]}"`);
  }

  for (const word of words) {
    const duration = word.end - word.start;
    const suspiciousExpandedToken =
      (/L\d+\/L\d+/i.test(word.text) && duration < 0.7) ||
      (/interviewcoder\.co/i.test(word.text) && duration < 0.75) ||
      (/\$?\d{5,}/.test(word.text) && duration < 0.35);
    if (suspiciousExpandedToken) {
      warnings.push(`expanded-token-too-short: "${word.text}" only ${duration.toFixed(2)}s`);
    }
  }

  for (let index = 1; index < words.length; index++) {
    const previous = words[index - 1];
    const current = words[index];
    if (current.start < previous.end - 0.08) {
      warnings.push(`caption-spoken-drift: "${current.text}" overlaps previous token`);
      break;
    }
  }

  return warnings;
}

export function wordsFromCharacterAlignment(
  text: string,
  characters: string[],
  starts: number[],
  ends: number[],
): Word[] {
  const tokens = tokenize(text);
  if (
    characters.length === 0 ||
    starts.length !== characters.length ||
    ends.length !== characters.length ||
    tokens.length === 0
  ) {
    return [];
  }

  const words: Word[] = [];
  let charIndex = 0;

  for (const token of tokens) {
    while (charIndex < characters.length && /\s/.test(characters[charIndex])) {
      charIndex += 1;
    }

    const startIndex = charIndex;
    let consumed = 0;
    while (charIndex < characters.length && consumed < token.length) {
      if (!/\s/.test(characters[charIndex])) {
        consumed += 1;
      }
      charIndex += 1;
    }
    const endIndex = Math.max(startIndex, charIndex - 1);
    const start = starts[startIndex] ?? ends[startIndex] ?? 0;
    const end = ends[endIndex] ?? starts[endIndex] ?? start + 0.2;
    words.push({
      text: token,
      start,
      end: Math.max(start + 0.04, end),
    });
  }

  return words;
}
