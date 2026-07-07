import type { ProjectSourceKind } from "@/lib/projects/types";
import { normalizeSourceMedia, type SourceMediaItem } from "@/lib/sourceMedia";
import { isScriptMode, type ScriptMode } from "@/lib/types";

export const STUDIO_HANDOFF_STORAGE_KEY = "parkourforge:create-studio-handoff";
export const STUDIO_HANDOFF_BACKUP_STORAGE_KEY = "parkourforge:create-studio-handoff-backup";

export type StudioHandoff = {
  version: 1;
  sourceKind: ProjectSourceKind;
  title: string;
  text: string;
  scriptMode?: ScriptMode;
  url?: string;
  candidateId?: string;
  sourceMedia?: SourceMediaItem[];
  autoBuild: boolean;
  createdAt: number;
};

export function trimStudioHandoffText(value: string, maxLength = 4000): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength - 3).trimEnd()}...`;
}

export function parseStudioHandoff(value: string | null): StudioHandoff | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as Partial<StudioHandoff>;
    if (
      parsed.version !== 1 ||
      typeof parsed.sourceKind !== "string" ||
      typeof parsed.title !== "string" ||
      typeof parsed.text !== "string" ||
      typeof parsed.autoBuild !== "boolean" ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }

    return {
      version: 1,
      sourceKind: parsed.sourceKind,
      title: parsed.title,
      text: parsed.text,
      scriptMode: isScriptMode(parsed.scriptMode) ? parsed.scriptMode : undefined,
      url: typeof parsed.url === "string" ? parsed.url : undefined,
      candidateId: typeof parsed.candidateId === "string" ? parsed.candidateId : undefined,
      sourceMedia: normalizeSourceMedia(parsed.sourceMedia),
      autoBuild: parsed.autoBuild,
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

export function readStudioHandoff(storage: Pick<Storage, "getItem" | "removeItem">): StudioHandoff | null {
  return parseStudioHandoff(storage.getItem(STUDIO_HANDOFF_STORAGE_KEY)) ??
    parseStudioHandoff(storage.getItem(STUDIO_HANDOFF_BACKUP_STORAGE_KEY));
}

export function clearStudioHandoff(storage: Pick<Storage, "removeItem">) {
  storage.removeItem(STUDIO_HANDOFF_STORAGE_KEY);
  storage.removeItem(STUDIO_HANDOFF_BACKUP_STORAGE_KEY);
}

export function writeStudioHandoff(storage: Pick<Storage, "setItem">, handoff: StudioHandoff) {
  const payload = JSON.stringify(handoff);
  storage.setItem(STUDIO_HANDOFF_STORAGE_KEY, payload);
  storage.setItem(STUDIO_HANDOFF_BACKUP_STORAGE_KEY, payload);
}
