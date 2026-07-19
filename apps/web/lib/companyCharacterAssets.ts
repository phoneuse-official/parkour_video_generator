import "server-only";

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { getCompanyConfig, type CompanyId } from "@/config/brand";

export type AvatarCharacterKind = "peter" | "stewie";

export type CompanyCharacterReference = {
  id: string;
  companyId: CompanyId;
  kind: AvatarCharacterKind;
  label: string;
  assetPath: string;
  description: string;
  source: "company-pipeline" | "workflow-upload";
  brandName: string;
  kitId?: string;
  clothingContract: string;
};

type BuiltinReference = Omit<CompanyCharacterReference, "assetPath" | "source"> & {
  relativeAssetPath: string;
};

type WorkflowCharacterRecord = {
  id?: unknown;
  name?: unknown;
  label?: unknown;
  slot?: unknown;
  asset_path?: unknown;
  assetPath?: unknown;
  description?: unknown;
  brandName?: unknown;
  kitId?: unknown;
};

const BUILTIN_REFERENCES: Partial<Record<CompanyId, BuiltinReference[]>> = {
  dapital: [{
    id: "peter_dapital",
    companyId: "dapital",
    kind: "peter",
    label: "Dapital Peter",
    relativeAssetPath: "character_assets/peter_dapital_black.png",
    description: "Black Dapital outfit Peter with the official Dapital wordmark, bull artwork, and matching branded mug.",
    brandName: "Dapital",
    clothingContract: "Use this as the approved Dapital identity and outfit reference. Preserve the black outfit, white Dapital wordmark, bull artwork, black trousers, belt, shoes, and branded mug while re-posing the same character inside one coherent full scene; never change the brand treatment.",
  }],
  cluely: [{
    id: "peter_cluely",
    companyId: "cluely",
    kind: "peter",
    label: "Cluely Peter",
    relativeAssetPath: "character_assets/peter_cluely_blue.png",
    description: "Peter wearing the approved blue Cluely shirt and white Cluely brand mark.",
    brandName: "Cluely",
    clothingContract: "Use this as the approved Cluely identity and outfit reference. Preserve the blue shirt, white Cluely icon and wordmark treatment, trousers, belt, and character proportions while re-posing the same character inside one coherent full scene; never change the brand treatment.",
  }],
  interviewcoder: [{
    id: "peter_interviewcoder",
    companyId: "interviewcoder",
    kind: "peter",
    label: "InterviewCoder Peter",
    relativeAssetPath: "character_assets/peter_interviewcoder_yellow_transparent.png",
    description: "Peter wearing the approved yellow Interview Peter shirt and wing mark.",
    brandName: "InterviewCoder",
    clothingContract: "Use this as the approved InterviewCoder identity and outfit reference. Preserve the yellow Interview Peter shirt, black shirt text, wing mark, trousers, belt, and character proportions while re-posing the same character inside one coherent full scene; never change the brand treatment.",
  }],
  levelsfyi: [{
    id: "peter_levels_fyi",
    companyId: "levelsfyi",
    kind: "peter",
    label: "levels.fyi Peter",
    relativeAssetPath: "character_assets/peter_levels_fyi_hoodie_transparent.png",
    description: "Peter wearing the approved black levels.fyi hoodie.",
    brandName: "levels.fyi",
    clothingContract: "Use this as the approved levels.fyi identity and outfit reference. Preserve the black hoodie, brand treatment, trousers, and character proportions while re-posing the same character inside one coherent full scene; never change the brand treatment.",
  }],
  kled: [{
    id: "peter_kled",
    companyId: "kled",
    kind: "peter",
    label: "KLED Peter",
    relativeAssetPath: "character_assets/peter_kled_white_transparent.png",
    description: "Peter wearing the approved white KLED shirt.",
    brandName: "KLED",
    clothingContract: "Use this as the approved KLED identity and outfit reference. Preserve the white shirt, brand mark and text treatment, trousers, and character proportions while re-posing the same character inside one coherent full scene; never change the brand treatment.",
  }],
};

function repoRoot(): string {
  const configuredWorker = process.env.VIDEO_WORKER_ROOT_DIR?.trim();
  if (configuredWorker) return path.resolve(configuredWorker, "..", "..");
  const cwd = process.cwd();
  if (existsSync(path.join(cwd, "services", "video-worker"))) return cwd;
  if (existsSync(path.join(cwd, "..", "..", "services", "video-worker"))) {
    return path.resolve(cwd, "..", "..");
  }
  return cwd;
}

function minecraftPipelineRoot(): string {
  return path.resolve(
    process.env.MINECRAFT_PIPELINE_ROOT?.trim() || path.join(repoRoot(), "vendor", "Minecraft"),
  );
}

function characterUploadsRoot(): string {
  const workerRoot = process.env.VIDEO_WORKER_ROOT_DIR?.trim() || path.join(repoRoot(), "services", "video-worker");
  const runtimeRoot = process.env.VIDEO_WORKER_RUNTIME_DIR?.trim() || path.join(workerRoot, ".runtime");
  return path.resolve(runtimeRoot, "character_uploads");
}

function normalized(value: unknown): string {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function recordMatchesCompany(record: WorkflowCharacterRecord, companyId: CompanyId): boolean {
  const company = getCompanyConfig(companyId);
  if (!company) return false;
  const exactTokens = new Set([
    normalized(companyId),
    normalized(company.name),
    normalized(company.assetFolder),
    ...company.mentionAliases.map(normalized),
  ].filter(Boolean));
  const explicit = [record.brandName, record.kitId].map(normalized).filter(Boolean);
  return explicit.some((token) => exactTokens.has(token));
}

function kindForRecord(record: WorkflowCharacterRecord): AvatarCharacterKind | null {
  const identity = normalized([record.id, record.name, record.label, record.description].join(" "));
  if (identity.includes("stewie")) return "stewie";
  if (identity.includes("peter")) return "peter";
  if (String(record.slot ?? "").trim().toLowerCase() === "left") return "stewie";
  if (String(record.slot ?? "").trim().toLowerCase() === "right") return "peter";
  return null;
}

async function safeWorkflowAssetPath(value: unknown, uploadsRoot: string): Promise<string | null> {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  const candidate = path.resolve(raw);
  const candidateInfo = await lstat(candidate).catch(() => null);
  if (!candidateInfo?.isFile() || candidateInfo.isSymbolicLink()) return null;
  const root = await realpath(uploadsRoot).catch(() => uploadsRoot);
  const resolved = await realpath(candidate).catch(() => "");
  if (!resolved || (resolved !== root && !resolved.startsWith(`${root}${path.sep}`))) return null;
  if (!/\.(?:png|webp|jpe?g)$/i.test(resolved)) return null;
  return resolved;
}

async function workflowReferences(companyId: CompanyId): Promise<CompanyCharacterReference[]> {
  const uploadsRoot = characterUploadsRoot();
  const indexPath = path.join(uploadsRoot, "characters.json");
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(indexPath, "utf8")) as unknown; } catch { return []; }
  const records = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { characters?: unknown }).characters)
      ? (parsed as { characters: unknown[] }).characters
      : [];
  const references: CompanyCharacterReference[] = [];
  for (const raw of records) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as WorkflowCharacterRecord;
    if (!recordMatchesCompany(record, companyId)) continue;
    const kind = kindForRecord(record);
    if (!kind) continue;
    const assetPath = await safeWorkflowAssetPath(record.asset_path ?? record.assetPath, uploadsRoot);
    if (!assetPath) continue;
    const brandName = String(record.brandName || getCompanyConfig(companyId)?.name || companyId).trim();
    references.push({
      id: String(record.id || path.basename(assetPath, path.extname(assetPath))),
      companyId,
      kind,
      label: String(record.name || record.label || `${brandName} ${kind}`).trim(),
      assetPath,
      description: String(record.description || `${brandName} workflow character`).trim(),
      source: "workflow-upload",
      brandName,
      kitId: typeof record.kitId === "string" ? record.kitId.trim() : undefined,
      clothingContract: `Use the uploaded ${brandName} ${kind} as the approved identity and outfit reference. Preserve its character proportions, clothing, colors, logo, wordmark, and props while re-posing the same character inside one coherent full scene; never change the brand treatment.`,
    });
  }
  return references;
}

export async function listCompanyCharacterReferences(companyId: CompanyId): Promise<CompanyCharacterReference[]> {
  const pipelineRoot = minecraftPipelineRoot();
  const builtins = await Promise.all((BUILTIN_REFERENCES[companyId] ?? []).map(async (reference) => {
    const assetPath = path.resolve(pipelineRoot, reference.relativeAssetPath);
    const info = await lstat(assetPath).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink()) return null;
    const { relativeAssetPath: _relativeAssetPath, ...rest } = reference;
    void _relativeAssetPath;
    return { ...rest, assetPath, source: "company-pipeline" as const };
  }));
  const uploaded = await workflowReferences(companyId);
  const unique = new Map<string, CompanyCharacterReference>();
  for (const reference of builtins) {
    if (!reference) continue;
    unique.set(reference.id, reference);
  }
  for (const reference of uploaded) {
    if (!unique.has(reference.id)) unique.set(reference.id, reference);
  }
  return Array.from(unique.values());
}

export function selectCompanyCharacterReference(
  references: CompanyCharacterReference[],
  options: {
    preferredId?: string;
    preferredKind?: AvatarCharacterKind | "auto";
    selectionKey: string;
  },
): CompanyCharacterReference {
  if (options.preferredId?.trim()) {
    const exact = references.find((reference) => reference.id === options.preferredId?.trim());
    if (!exact) throw new Error(`The requested company character reference is unavailable: ${options.preferredId}`);
    if (options.preferredKind && options.preferredKind !== "auto" && exact.kind !== options.preferredKind) {
      throw new Error(`Character reference ${exact.id} is ${exact.kind}, not ${options.preferredKind}.`);
    }
    return exact;
  }
  const candidates = options.preferredKind && options.preferredKind !== "auto"
    ? references.filter((reference) => reference.kind === options.preferredKind)
    : references;
  if (candidates.length === 0) {
    const requested = options.preferredKind && options.preferredKind !== "auto"
      ? `branded ${options.preferredKind}`
      : "branded Peter or Stewie";
    throw new Error(`No ${requested} character asset exists for this company workflow.`);
  }
  const sorted = [...candidates].sort((left, right) => left.id.localeCompare(right.id));
  const digest = createHash("sha256").update(options.selectionKey).digest();
  return sorted[digest.readUInt32BE(0) % sorted.length]!;
}
