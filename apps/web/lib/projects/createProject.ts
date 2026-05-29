import { preferredEngineForSource } from "./engineAdapters";
import type { Project, ProjectSourceKind } from "./types";

const SOURCE_KINDS: ProjectSourceKind[] = [
  "topic",
  "manual_script",
  "social_url",
  "discovery_candidate",
  "instagram_or_upload",
  "reference_product",
];

type ProjectInput = Record<string, unknown>;

type CreateDraftOptions = {
  id?: string;
  now?: string;
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function isProjectSourceKind(value: unknown): value is ProjectSourceKind {
  return SOURCE_KINDS.includes(value as ProjectSourceKind);
}

export function createDraftProjectFromInput(
  input: ProjectInput,
  options: CreateDraftOptions = {},
): Project {
  const sourceKind = isProjectSourceKind(input.sourceKind)
    ? input.sourceKind
    : "topic";
  const now = options.now ?? new Date().toISOString();
  const title = stringValue(input.title) ?? "Untitled project";

  return {
    id: options.id ?? makeId("project"),
    title,
    companyId: stringValue(input.companyId) ?? "interviewcoder",
    sourceKind,
    engine: preferredEngineForSource(sourceKind),
    status: "draft",
    source: {
      url: stringValue(input.url),
      text: stringValue(input.text),
      platform: stringValue(input.platform),
      candidateId: stringValue(input.candidateId),
      uploadedFileName: stringValue(input.uploadedFileName),
    },
    variants: [],
    renders: [],
    createdAt: now,
    updatedAt: now,
  };
}
