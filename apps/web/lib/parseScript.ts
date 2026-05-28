import { getCharacter } from "@/config/characters";
import type { InputSegment } from "./types";

export class ScriptParseError extends Error {
  constructor(
    public lineNumber: number,
    public rawLine: string,
    message: string,
  ) {
    super(`Line ${lineNumber}: ${message} - "${rawLine}"`);
    this.name = "ScriptParseError";
  }
}

function extractManualHighlights(text: string): {
  cleanedText: string;
  phrases: string[];
} {
  const phrases: string[] = [];
  const cleanedText = text.replace(/\{([^}]+)\}/g, (_full, phrase: string) => {
    const trimmed = phrase.trim();
    if (trimmed) {
      phrases.push(trimmed);
    }
    return trimmed;
  });

  return {
    cleanedText: cleanedText.trim(),
    phrases,
  };
}

/**
 * Lowercases and strips punctuation so that "beat!" matches "beat".
 */
export function normalizeForMatch(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Parses loose or structured script input. Supported per-line forms:
 *
 *   Name: text to speak
 *   Name: [image.jpg] text to speak
 *   [image.jpg] text to speak
 *   text to speak
 *
 * Blank lines are ignored. Manual speaker / image / highlight markup is
 * extracted, and the remaining fields can be inferred downstream.
 */
export function parseScript(raw: string): InputSegment[] {
  const lines = raw.split(/\r?\n/);
  const segments: InputSegment[] = [];

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index];
    const trimmedLine = rawLine.trim();
    if (trimmedLine === "") {
      continue;
    }

    let workingText = trimmedLine;
    let manualSpeaker: string | null = null;
    let manualBroll: string | null = null;

    const speakerMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(workingText);
    if (speakerMatch) {
      const speakerCandidate = speakerMatch[1].toLowerCase();
      if (getCharacter(speakerCandidate)) {
        manualSpeaker = speakerCandidate;
        workingText = speakerMatch[2].trim();
      }
    }

    const brollMatch = /^\[([^\]]+)\]\s*(.*)$/.exec(workingText);
    if (brollMatch) {
      manualBroll = brollMatch[1].trim();
      workingText = brollMatch[2].trim();
    }

    const { cleanedText, phrases } = extractManualHighlights(workingText);
    if (cleanedText === "") {
      throw new ScriptParseError(
        index + 1,
        rawLine,
        "Each non-empty line must contain spoken text after any overrides",
      );
    }

    segments.push({
      id: `seg-${String(segments.length).padStart(3, "0")}`,
      lineNumber: index + 1,
      rawLine,
      text: cleanedText,
      manualSpeaker,
      manualBroll,
      manualHighlightPhrases: phrases,
    });
  }

  return segments;
}
