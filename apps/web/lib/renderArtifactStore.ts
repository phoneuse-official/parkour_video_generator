import { mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { GENERATED_HISTORY_DIR, GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import type { TwelveLabsGateIssue, TwelveLabsGateReport } from "@/lib/types";
import { isSafeVariantId } from "@/lib/variant";

export type ArtifactPipeline = "remix" | "exclusive" | "production";
export type ArtifactRole = "master" | "variant" | "render" | "repair";
export type ArtifactAvailability = "available" | "missing";
export type ArtifactQaStatus =
  | "generated"
  | "gate_running"
  | "unscored"
  | "pass"
  | "repair"
  | "fail"
  | "manual_review"
  | "superseded";

export type RenderArtifact = {
  id: string;
  variantId: string;
  companyId?: string;
  pipeline: ArtifactPipeline;
  role: ArtifactRole;
  sourceId?: string;
  parentArtifactId?: string;
  batchId?: string;
  groupId: string;
  /** Original source identity, shared by every lineage re-cut from it. */
  sourceKey?: string;
  /** The hand-over this belongs to; top-ups inherit the original's id. */
  deliveryRootId?: string;
  title: string;
  filePath: string;
  href?: string;
  coverPath?: string;
  sizeBytes: number;
  durationSec?: number;
  qaStatus: ArtifactQaStatus;
  gateScore?: number;
  gateDecision?: TwelveLabsGateReport["decision"];
  gateIssues: TwelveLabsGateIssue[];
  gateReportPath?: string;
  readyToPost: boolean;
  availability: ArtifactAvailability;
  missingSince?: string;
  missingObservations: number;
  repairRound: number;
  supersededBy?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type PublishGateDecision = {
  status: "pass" | "repair" | "fail" | "unscored";
  readyToPost: boolean;
  score: number | null;
  reasons: string[];
};

type SqliteStatement = {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  run: (...params: unknown[]) => unknown;
};
type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
};

// Keep PRAGMA user_version at 2 until every rollback-capable release can open
// newer schemas. Alias metadata below is an additive nullable extension that
// legacy v2 code safely ignores.
export const RENDER_ARTIFACT_SCHEMA_VERSION = 2;

export type RenderArtifactAlias = {
  aliasId: string;
  artifactId: string;
  sourceFingerprint?: string;
  groupId?: string;
  groupTitle?: string;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactDownloadKind = "single" | "bundle";

export type RenderArtifactDownloadSummary = {
  artifactId: string;
  downloadedAt: string;
  downloadCount: number;
};

export type RenderArtifactStoreHealth = {
  ok: boolean;
  schemaVersion: number;
  expectedSchemaVersion: number;
  integrity: string[];
  foreignKeyViolations: number;
  invalidArtifacts: number;
  duplicateFilePaths: number;
  danglingAliases: number;
  invalidDownloadReceipts: number;
  missingSchemaObjects: string[];
};

export type RenderArtifactWriteInput = Omit<
  RenderArtifact,
  "sizeBytes" | "gateIssues" | "metadata" | "availability" | "missingSince" | "missingObservations" | "createdAt" | "updatedAt"
> & {
  sizeBytes?: number;
  gateIssues?: TwelveLabsGateIssue[];
  metadata?: Record<string, unknown>;
  availability?: ArtifactAvailability;
  missingSince?: string;
  missingObservations?: number;
};

const EXCLUSIVE_CONTRACT_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const MAX_EXCLUSIVE_VARIANT_ID_LENGTH = 160;

export function requiresExclusiveContractDigestAuthority(
  artifact: Pick<RenderArtifact, "pipeline" | "companyId">,
): boolean {
  const companyId = artifact.companyId?.trim().toLowerCase();
  return artifact.pipeline === "exclusive" &&
    (companyId === "dapital" || companyId === "cluely");
}

/** Dapital/Cluely Exclusive bytes are publishable only when the artifact row
 * carries the authoritative preflight contract digest used by the render.
 * Other companies retain their existing artifact semantics. */
export function hasExclusiveContractDigestAuthority(
  artifact: Pick<RenderArtifact, "pipeline" | "companyId" | "metadata">,
): boolean {
  if (!requiresExclusiveContractDigestAuthority(artifact)) return true;
  const digest = artifact.metadata.contractDigest;
  return typeof digest === "string" && EXCLUSIVE_CONTRACT_DIGEST_PATTERN.test(digest);
}

export function isAuthoritativeReadyRenderArtifact(
  artifact: Pick<
    RenderArtifact,
    "pipeline" | "companyId" | "metadata" | "readyToPost" | "qaStatus" | "gateScore" | "supersededBy"
  >,
): boolean {
  return artifact.readyToPost === true &&
    artifact.qaStatus === "pass" &&
    typeof artifact.gateScore === "number" && artifact.gateScore >= 85 &&
    !artifact.supersededBy &&
    hasExclusiveContractDigestAuthority(artifact);
}

/** A pre-digest Exclusive row can still say ready_to_post=1 in a legacy DB.
 * rowToArtifact lowers that bit, so pass/score plus the missing authority is
 * the stable signal used by the gallery to hide those historical outputs. */
export function isContractlessExclusivePassArtifact(
  artifact: Pick<RenderArtifact, "pipeline" | "companyId" | "metadata" | "qaStatus" | "gateScore">,
): boolean {
  return requiresExclusiveContractDigestAuthority(artifact) &&
    !hasExclusiveContractDigestAuthority(artifact) &&
    artifact.qaStatus === "pass" &&
    typeof artifact.gateScore === "number" && artifact.gateScore >= 85;
}

function loadDatabaseSync(): new (filename: string) => SqliteDatabase {
  const sqliteModule = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (sqliteModule as { DatabaseSync?: new (filename: string) => SqliteDatabase } | undefined)?.DatabaseSync ??
    (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync?: new (filename: string) => SqliteDatabase }).DatabaseSync;
  if (!DatabaseSync) throw new Error("node:sqlite is required for the render artifact registry.");
  return DatabaseSync;
}

const DatabaseSync = loadDatabaseSync();
export const RENDER_ARTIFACT_DB_PATH =
  process.env.RENDER_ARTIFACT_DB_PATH?.trim() || path.join(GENERATED_HISTORY_DIR, "render-artifacts.sqlite");
let singleton: SqliteDatabase | null = null;

const CREATE_RENDER_ARTIFACT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS render_artifacts (
    id TEXT PRIMARY KEY,
    variant_id TEXT NOT NULL,
    company_id TEXT,
    pipeline TEXT NOT NULL,
    role TEXT NOT NULL,
    source_id TEXT,
    parent_artifact_id TEXT,
    batch_id TEXT,
    group_id TEXT NOT NULL,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    href TEXT,
    cover_path TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    duration_sec REAL,
    qa_status TEXT NOT NULL,
    gate_score INTEGER,
    gate_decision TEXT,
    gate_issues_json TEXT NOT NULL DEFAULT '[]',
    gate_report_path TEXT,
    ready_to_post INTEGER NOT NULL DEFAULT 0,
    repair_round INTEGER NOT NULL DEFAULT 0,
    superseded_by TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(pipeline, file_path),
    CHECK(ready_to_post = 0 OR (qa_status = 'pass' AND gate_score >= 85))
  );
  CREATE INDEX IF NOT EXISTS idx_render_artifacts_pipeline_updated
    ON render_artifacts(pipeline, updated_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_render_artifacts_group
    ON render_artifacts(pipeline, group_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_render_artifacts_publish
    ON render_artifacts(ready_to_post, qa_status, updated_at DESC);
`;

const CREATE_RENDER_ARTIFACT_CONSTRAINTS = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_render_artifacts_file_path_unique
    ON render_artifacts(file_path);
  CREATE INDEX IF NOT EXISTS idx_render_artifacts_company_variant
    ON render_artifacts(company_id COLLATE NOCASE, variant_id COLLATE NOCASE, updated_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS render_artifact_id_aliases (
    alias_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES render_artifacts(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    CHECK(alias_id <> artifact_id)
  );
  CREATE INDEX IF NOT EXISTS idx_render_artifact_alias_target
    ON render_artifact_id_aliases(artifact_id);

  CREATE TRIGGER IF NOT EXISTS trg_render_artifacts_validate_insert
  BEFORE INSERT ON render_artifacts
  BEGIN
    SELECT RAISE(ABORT, 'invalid artifact id') WHERE length(trim(NEW.id)) = 0;
    SELECT RAISE(ABORT, 'invalid variant id') WHERE length(trim(NEW.variant_id)) = 0;
    SELECT RAISE(ABORT, 'invalid pipeline')
      WHERE NEW.pipeline NOT IN ('remix', 'exclusive', 'production');
    SELECT RAISE(ABORT, 'invalid artifact role')
      WHERE NEW.role NOT IN ('master', 'variant', 'render', 'repair');
    SELECT RAISE(ABORT, 'invalid QA status')
      WHERE NEW.qa_status NOT IN (
        'generated', 'gate_running', 'unscored', 'pass', 'repair', 'fail',
        'manual_review', 'superseded'
      );
    SELECT RAISE(ABORT, 'invalid file path') WHERE length(trim(NEW.file_path)) = 0;
    SELECT RAISE(ABORT, 'invalid group id') WHERE length(trim(NEW.group_id)) = 0;
    SELECT RAISE(ABORT, 'invalid title') WHERE length(trim(NEW.title)) = 0;
    SELECT RAISE(ABORT, 'invalid size') WHERE NEW.size_bytes < 0;
    SELECT RAISE(ABORT, 'invalid duration') WHERE NEW.duration_sec IS NOT NULL AND NEW.duration_sec < 0;
    SELECT RAISE(ABORT, 'invalid repair round') WHERE NEW.repair_round < 0;
    SELECT RAISE(ABORT, 'invalid gate score')
      WHERE NEW.gate_score IS NOT NULL AND (NEW.gate_score < 0 OR NEW.gate_score > 100);
    SELECT RAISE(ABORT, 'invalid gate decision')
      WHERE NEW.gate_decision IS NOT NULL AND NEW.gate_decision NOT IN ('pass', 'repair', 'fail');
    SELECT RAISE(ABORT, 'invalid ready flag') WHERE NEW.ready_to_post NOT IN (0, 1);
    SELECT RAISE(ABORT, 'invalid publish gate')
      WHERE NEW.ready_to_post = 1
        AND (NEW.qa_status <> 'pass' OR NEW.gate_score IS NULL OR NEW.gate_score < 85);
    SELECT RAISE(ABORT, 'superseded artifact cannot be ready')
      WHERE NEW.qa_status = 'superseded' AND NEW.ready_to_post <> 0;
    SELECT RAISE(ABORT, 'artifact cannot parent itself')
      WHERE NEW.parent_artifact_id = NEW.id;
    SELECT RAISE(ABORT, 'artifact cannot supersede itself')
      WHERE NEW.superseded_by = NEW.id;
    SELECT RAISE(ABORT, 'invalid timestamps')
      WHERE length(trim(NEW.created_at)) = 0 OR length(trim(NEW.updated_at)) = 0;
    SELECT RAISE(ABORT, 'invalid gate issues JSON')
      WHERE CASE WHEN json_valid(NEW.gate_issues_json) = 1
        THEN json_type(NEW.gate_issues_json) <> 'array' ELSE 1 END;
    SELECT RAISE(ABORT, 'invalid metadata JSON')
      WHERE CASE WHEN json_valid(NEW.metadata_json) = 1
        THEN json_type(NEW.metadata_json) <> 'object' ELSE 1 END;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_render_artifacts_validate_update
  BEFORE UPDATE ON render_artifacts
  BEGIN
    SELECT RAISE(ABORT, 'artifact id is immutable') WHERE NEW.id <> OLD.id;
    SELECT RAISE(ABORT, 'invalid variant id') WHERE length(trim(NEW.variant_id)) = 0;
    SELECT RAISE(ABORT, 'invalid pipeline')
      WHERE NEW.pipeline NOT IN ('remix', 'exclusive', 'production');
    SELECT RAISE(ABORT, 'invalid artifact role')
      WHERE NEW.role NOT IN ('master', 'variant', 'render', 'repair');
    SELECT RAISE(ABORT, 'invalid QA status')
      WHERE NEW.qa_status NOT IN (
        'generated', 'gate_running', 'unscored', 'pass', 'repair', 'fail',
        'manual_review', 'superseded'
      );
    SELECT RAISE(ABORT, 'invalid file path') WHERE length(trim(NEW.file_path)) = 0;
    SELECT RAISE(ABORT, 'invalid group id') WHERE length(trim(NEW.group_id)) = 0;
    SELECT RAISE(ABORT, 'invalid title') WHERE length(trim(NEW.title)) = 0;
    SELECT RAISE(ABORT, 'invalid size') WHERE NEW.size_bytes < 0;
    SELECT RAISE(ABORT, 'invalid duration') WHERE NEW.duration_sec IS NOT NULL AND NEW.duration_sec < 0;
    SELECT RAISE(ABORT, 'invalid repair round') WHERE NEW.repair_round < 0;
    SELECT RAISE(ABORT, 'invalid gate score')
      WHERE NEW.gate_score IS NOT NULL AND (NEW.gate_score < 0 OR NEW.gate_score > 100);
    SELECT RAISE(ABORT, 'invalid gate decision')
      WHERE NEW.gate_decision IS NOT NULL AND NEW.gate_decision NOT IN ('pass', 'repair', 'fail');
    SELECT RAISE(ABORT, 'invalid ready flag') WHERE NEW.ready_to_post NOT IN (0, 1);
    SELECT RAISE(ABORT, 'invalid publish gate')
      WHERE NEW.ready_to_post = 1
        AND (NEW.qa_status <> 'pass' OR NEW.gate_score IS NULL OR NEW.gate_score < 85);
    SELECT RAISE(ABORT, 'superseded artifact cannot be ready')
      WHERE NEW.qa_status = 'superseded' AND NEW.ready_to_post <> 0;
    SELECT RAISE(ABORT, 'artifact cannot parent itself')
      WHERE NEW.parent_artifact_id = NEW.id;
    SELECT RAISE(ABORT, 'artifact cannot supersede itself')
      WHERE NEW.superseded_by = NEW.id;
    SELECT RAISE(ABORT, 'invalid timestamps')
      WHERE length(trim(NEW.created_at)) = 0 OR length(trim(NEW.updated_at)) = 0;
    SELECT RAISE(ABORT, 'invalid gate issues JSON')
      WHERE CASE WHEN json_valid(NEW.gate_issues_json) = 1
        THEN json_type(NEW.gate_issues_json) <> 'array' ELSE 1 END;
    SELECT RAISE(ABORT, 'invalid metadata JSON')
      WHERE CASE WHEN json_valid(NEW.metadata_json) = 1
        THEN json_type(NEW.metadata_json) <> 'object' ELSE 1 END;
  END;
`;

function schemaVersion(database: SqliteDatabase): number {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version ?? 0);
}

function migrate(database: SqliteDatabase): void {
  const current = schemaVersion(database);
  if (current > RENDER_ARTIFACT_SCHEMA_VERSION) {
    throw new Error(
      `Render artifact schema ${current} is newer than supported version ${RENDER_ARTIFACT_SCHEMA_VERSION}.`,
    );
  }
  const migrations: Array<{ version: number; sql: string }> = [
    { version: 1, sql: CREATE_RENDER_ARTIFACT_SCHEMA },
    { version: 2, sql: CREATE_RENDER_ARTIFACT_CONSTRAINTS },
  ];
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(migration.sql);
      database.exec(`PRAGMA user_version = ${migration.version};`);
      database.exec("COMMIT;");
    } catch (error) {
      try { database.exec("ROLLBACK;"); } catch { /* Preserve the migration error. */ }
      throw error;
    }
  }
}

const ROLLBACK_COMPATIBLE_ALIAS_COLUMNS: Array<[string, string]> = [
  ["source_fingerprint", "TEXT"],
  ["group_id", "TEXT"],
  ["group_title", "TEXT"],
  ["updated_at", "TEXT"],
];

const ROLLBACK_COMPATIBLE_ARTIFACT_COLUMNS: Array<[string, string]> = [
  ["availability", "TEXT NOT NULL DEFAULT 'available'"],
  ["missing_since", "TEXT"],
  ["missing_observations", "INTEGER NOT NULL DEFAULT 0"],
  // Stable identity of the ORIGINAL source (e.g. "instagram:DKEjzAShOTL").
  // A source that gets re-imported produces a brand new lineage with its own
  // group id, so without this the Library shows one reel as two unrelated
  // batches. Nullable: pre-existing rows and non-remix pipelines have none.
  ["source_key", "TEXT"],
  // The delivery this artifact belongs to. A top-up, repair or re-run that
  // fills out an existing hand-over inherits the original delivery's id, so it
  // lands back on the same Library card; a genuinely new delivery gets its own
  // even when it re-cuts the same source reel. Nullable: rows without one fall
  // back to their own batch id, which is the common case.
  ["delivery_root_id", "TEXT"],
];

function ensureRollbackCompatibleExtensions(database: SqliteDatabase): void {
  database.exec("BEGIN IMMEDIATE;");
  try {
    const artifactColumns = new Set(database.prepare(
      "PRAGMA table_info(render_artifacts)",
    ).all().map((row) => String(row.name)));
    for (const [name, definition] of ROLLBACK_COMPATIBLE_ARTIFACT_COLUMNS) {
      if (!artifactColumns.has(name)) {
        database.exec(`ALTER TABLE render_artifacts ADD COLUMN ${name} ${definition};`);
      }
    }
    const columns = new Set(database.prepare(
      "PRAGMA table_info(render_artifact_id_aliases)",
    ).all().map((row) => String(row.name)));
    for (const [name, definition] of ROLLBACK_COMPATIBLE_ALIAS_COLUMNS) {
      if (!columns.has(name)) {
        database.exec(`ALTER TABLE render_artifact_id_aliases ADD COLUMN ${name} ${definition};`);
      }
    }
    database.exec(`
      -- These triggers shipped briefly before availability was made fully
      -- orthogonal to publish authority. Drop them so rollback releases can
      -- still update ready_to_post on archived rows.
      DROP TRIGGER IF EXISTS trg_render_artifacts_validate_availability_insert;
      DROP TRIGGER IF EXISTS trg_render_artifacts_validate_availability_update;

      UPDATE render_artifact_id_aliases SET updated_at = created_at WHERE updated_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_render_artifact_alias_source
        ON render_artifact_id_aliases(source_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_render_artifact_alias_group
        ON render_artifact_id_aliases(group_id, artifact_id);

      CREATE TABLE IF NOT EXISTS render_artifact_download_receipts (
        transfer_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL REFERENCES render_artifacts(id) ON DELETE CASCADE,
        download_kind TEXT NOT NULL CHECK(download_kind IN ('single', 'bundle')),
        downloaded_at TEXT NOT NULL,
        PRIMARY KEY (transfer_id, artifact_id),
        CHECK(length(trim(transfer_id)) > 0),
        CHECK(length(trim(downloaded_at)) > 0)
      );
      CREATE INDEX IF NOT EXISTS idx_render_artifact_download_receipts_artifact_time
        ON render_artifact_download_receipts(artifact_id, downloaded_at DESC);
      CREATE INDEX IF NOT EXISTS idx_render_artifacts_availability
        ON render_artifacts(availability, pipeline, updated_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS render_deliveries (
        delivery_id TEXT PRIMARY KEY,
        pipeline TEXT NOT NULL,
        source_key TEXT,
        cover_path TEXT,
        cover_artifact_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK(length(trim(delivery_id)) BETWEEN 1 AND 200)
      );

      CREATE TABLE IF NOT EXISTS render_cover_jobs (
        delivery_id TEXT PRIMARY KEY REFERENCES render_deliveries(delivery_id) ON DELETE CASCADE,
        artifact_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK(status IN ('pending', 'running', 'done', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        lease_token TEXT,
        lease_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_render_cover_jobs_pending
        ON render_cover_jobs(status, lease_expires_at, attempts, created_at);

      -- Historical top-ups confirmed by the operator. Idempotent on hosts
      -- where the one-off migration already ran, and reproducible on restore.
      UPDATE render_artifacts SET delivery_root_id='remix:job_3af9aa7f'
        WHERE group_id='remix:job_8004bb99' AND COALESCE(delivery_root_id, group_id) IN (group_id, 'remix:job_3af9aa7f');
      UPDATE render_artifacts SET delivery_root_id='remix:job_8e69ab44'
        WHERE group_id='remix:job_d390c741' AND COALESCE(delivery_root_id, group_id) IN (group_id, 'remix:job_8e69ab44');
      UPDATE render_artifacts SET delivery_root_id='remix:job_c7682abd'
        WHERE group_id='remix:job_bb2c6c0b' AND COALESCE(delivery_root_id, group_id) IN (group_id, 'remix:job_c7682abd');

      INSERT OR IGNORE INTO render_deliveries (
        delivery_id, pipeline, source_key, cover_path, cover_artifact_id, created_at, updated_at
      )
      SELECT COALESCE(NULLIF(delivery_root_id, ''), group_id), pipeline, source_key,
        cover_path, CASE WHEN cover_path IS NULL THEN NULL ELSE id END, created_at, updated_at
      FROM render_artifacts
      ORDER BY CASE WHEN cover_path IS NULL THEN 1 ELSE 0 END, updated_at DESC;
    `);
    database.exec("COMMIT;");
  } catch (error) {
    try { database.exec("ROLLBACK;"); } catch { /* Preserve the extension error. */ }
    throw error;
  }
}

function db(): SqliteDatabase {
  if (singleton) return singleton;
  mkdirSync(path.dirname(RENDER_ARTIFACT_DB_PATH), { recursive: true });
  const database = new DatabaseSync(RENDER_ARTIFACT_DB_PATH);
  try {
    database.exec("PRAGMA journal_mode = WAL;");
    database.exec("PRAGMA busy_timeout = 5000;");
    database.exec("PRAGMA foreign_keys = ON;");
    migrate(database);
    ensureRollbackCompatibleExtensions(database);
    singleton = database;
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return typeof value === "string" ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}

function rowToArtifact(row: Record<string, unknown>): RenderArtifact {
  const artifact: RenderArtifact = {
    id: String(row.id),
    variantId: String(row.variant_id),
    companyId: typeof row.company_id === "string" ? row.company_id : undefined,
    pipeline: String(row.pipeline) as ArtifactPipeline,
    role: String(row.role) as ArtifactRole,
    sourceId: typeof row.source_id === "string" ? row.source_id : undefined,
    parentArtifactId: typeof row.parent_artifact_id === "string" ? row.parent_artifact_id : undefined,
    batchId: typeof row.batch_id === "string" ? row.batch_id : undefined,
    groupId: String(row.group_id),
    sourceKey: typeof row.source_key === "string" && row.source_key ? row.source_key : undefined,
    deliveryRootId: typeof row.delivery_root_id === "string" && row.delivery_root_id
      ? row.delivery_root_id
      : undefined,
    title: String(row.title),
    filePath: String(row.file_path),
    href: typeof row.href === "string" ? row.href : undefined,
    coverPath: typeof row.cover_path === "string" ? row.cover_path : undefined,
    sizeBytes: Number(row.size_bytes ?? 0),
    durationSec: typeof row.duration_sec === "number" ? row.duration_sec : undefined,
    qaStatus: String(row.qa_status) as ArtifactQaStatus,
    gateScore: typeof row.gate_score === "number" ? row.gate_score : undefined,
    gateDecision: typeof row.gate_decision === "string" ? row.gate_decision as TwelveLabsGateReport["decision"] : undefined,
    gateIssues: parseJson<TwelveLabsGateIssue[]>(row.gate_issues_json, []),
    gateReportPath: typeof row.gate_report_path === "string" ? row.gate_report_path : undefined,
    readyToPost: row.ready_to_post === 1,
    availability: row.availability === "missing" ? "missing" : "available",
    missingSince: typeof row.missing_since === "string" ? row.missing_since : undefined,
    missingObservations: Number(row.missing_observations ?? 0),
    repairRound: Number(row.repair_round ?? 0),
    supersededBy: typeof row.superseded_by === "string" ? row.superseded_by : undefined,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  return artifact.availability === "missing" && artifact.readyToPost
    ? { ...artifact, readyToPost: false }
    : artifact.readyToPost && !isAuthoritativeReadyRenderArtifact(artifact)
    ? { ...artifact, readyToPost: false }
    : artifact;
}

export function evaluatePublishGate(
  report: TwelveLabsGateReport | null | undefined,
  minScore = 85,
): PublishGateDecision {
  if (!report || report.status !== "completed") {
    return {
      status: "unscored",
      readyToPost: false,
      score: null,
      reasons: [`Twelve Labs gate is not completed (${report?.reason || report?.status || "missing"}).`],
    };
  }
  const score = typeof report.publishScore === "number" ? report.publishScore : 0;
  const highIssues = report.issues.filter((issue) => issue.severity === "high");
  const reasons: string[] = [];
  if (report.decision !== "pass") reasons.push(`Gate decision is ${report.decision || "missing"}.`);
  if (score < minScore) reasons.push(`Gate score ${score} is below ${minScore}.`);
  if (report.checks?.looksPublishReady !== true) reasons.push("Twelve Labs did not confirm looksPublishReady.");
  if (highIssues.length > 0) reasons.push(`${highIssues.length} high-severity issue(s) remain.`);
  if (reasons.length === 0) return { status: "pass", readyToPost: true, score, reasons: [] };
  return {
    status: report.decision === "fail" ? "fail" : "repair",
    readyToPost: false,
    score,
    reasons,
  };
}

type MaterializedRenderArtifactInput = RenderArtifactWriteInput & {
  filePath: string;
  sizeBytes: number;
  gateIssues: TwelveLabsGateIssue[];
  metadata: Record<string, unknown>;
  availability: ArtifactAvailability;
  missingObservations: number;
};

function materializeInput(input: RenderArtifactWriteInput): MaterializedRenderArtifactInput {
  if (input.readyToPost && (input.qaStatus !== "pass" || (input.gateScore ?? 0) < 85)) {
    throw new Error("Invariant violation: readyToPost requires QA pass with score >= 85.");
  }
  const metadata = input.metadata ?? {};
  if (input.readyToPost && !hasExclusiveContractDigestAuthority({
    pipeline: input.pipeline,
    companyId: input.companyId,
    metadata,
  })) {
    throw new Error(
      "Invariant violation: Dapital/Cluely Exclusive readyToPost requires an authoritative lowercase SHA-256 contract digest.",
    );
  }
  if (!input.filePath?.trim()) throw new Error("Invariant violation: filePath is required.");
  const availability = input.availability ?? "available";
  const filePath = path.resolve(input.filePath);
  let sizeBytes = input.sizeBytes ?? 0;
  if (sizeBytes <= 0) {
    try { sizeBytes = statSync(filePath).size; } catch { sizeBytes = 0; }
  }
  return {
    ...input,
    filePath,
    sizeBytes,
    availability,
    missingSince: availability === "missing"
      ? input.missingSince ?? new Date().toISOString()
      : undefined,
    missingObservations: availability === "available" ? 0 : Math.max(0, input.missingObservations ?? 0),
    gateIssues: input.gateIssues ?? [],
    metadata,
  };
}

function artifactValues(input: MaterializedRenderArtifactInput, now: string): unknown[] {
  return [
    input.id, input.variantId, input.companyId ?? null, input.pipeline, input.role,
    input.sourceId ?? null, input.parentArtifactId ?? null, input.batchId ?? null,
    input.groupId, input.sourceKey ?? null, input.deliveryRootId ?? null, input.title, input.filePath, input.href ?? null, input.coverPath ?? null,
    input.sizeBytes, input.durationSec ?? null, input.qaStatus, input.gateScore ?? null,
    input.gateDecision ?? null, JSON.stringify(input.gateIssues), input.gateReportPath ?? null,
    input.readyToPost ? 1 : 0, input.availability, input.missingSince ?? null, input.missingObservations,
    input.repairRound, input.supersededBy ?? null,
    JSON.stringify(input.metadata), now, now,
  ];
}

const ARTIFACT_UPDATE_ASSIGNMENTS = `
  variant_id=excluded.variant_id, company_id=excluded.company_id,
  pipeline=excluded.pipeline, role=excluded.role, source_id=excluded.source_id,
  parent_artifact_id=excluded.parent_artifact_id, batch_id=excluded.batch_id,
  group_id=excluded.group_id, source_key=excluded.source_key,
  delivery_root_id=excluded.delivery_root_id, title=excluded.title, file_path=excluded.file_path,
  href=excluded.href, cover_path=excluded.cover_path, size_bytes=excluded.size_bytes,
  duration_sec=excluded.duration_sec, qa_status=excluded.qa_status,
  gate_score=excluded.gate_score, gate_decision=excluded.gate_decision,
  gate_issues_json=excluded.gate_issues_json, gate_report_path=excluded.gate_report_path,
  ready_to_post=excluded.ready_to_post, availability=excluded.availability,
  missing_since=excluded.missing_since, missing_observations=excluded.missing_observations,
  repair_round=excluded.repair_round,
  superseded_by=excluded.superseded_by, metadata_json=excluded.metadata_json,
  updated_at=excluded.updated_at
`;

const ARTIFACT_CHANGED_PREDICATE = `
  render_artifacts.variant_id IS NOT excluded.variant_id OR
  render_artifacts.company_id IS NOT excluded.company_id OR
  render_artifacts.pipeline IS NOT excluded.pipeline OR
  render_artifacts.role IS NOT excluded.role OR
  render_artifacts.source_id IS NOT excluded.source_id OR
  render_artifacts.parent_artifact_id IS NOT excluded.parent_artifact_id OR
  render_artifacts.batch_id IS NOT excluded.batch_id OR
  render_artifacts.group_id IS NOT excluded.group_id OR
  render_artifacts.source_key IS NOT excluded.source_key OR
  render_artifacts.delivery_root_id IS NOT excluded.delivery_root_id OR
  render_artifacts.title IS NOT excluded.title OR
  render_artifacts.file_path IS NOT excluded.file_path OR
  render_artifacts.href IS NOT excluded.href OR
  render_artifacts.cover_path IS NOT excluded.cover_path OR
  render_artifacts.size_bytes IS NOT excluded.size_bytes OR
  render_artifacts.duration_sec IS NOT excluded.duration_sec OR
  render_artifacts.qa_status IS NOT excluded.qa_status OR
  render_artifacts.gate_score IS NOT excluded.gate_score OR
  render_artifacts.gate_decision IS NOT excluded.gate_decision OR
  render_artifacts.gate_issues_json IS NOT excluded.gate_issues_json OR
  render_artifacts.gate_report_path IS NOT excluded.gate_report_path OR
  render_artifacts.ready_to_post IS NOT excluded.ready_to_post OR
  render_artifacts.availability IS NOT excluded.availability OR
  render_artifacts.missing_since IS NOT excluded.missing_since OR
  render_artifacts.missing_observations IS NOT excluded.missing_observations OR
  render_artifacts.repair_round IS NOT excluded.repair_round OR
  render_artifacts.superseded_by IS NOT excluded.superseded_by OR
  render_artifacts.metadata_json IS NOT excluded.metadata_json
`;

const ARTIFACT_INSERT_PREFIX = `
    INSERT INTO render_artifacts (
      id, variant_id, company_id, pipeline, role, source_id, parent_artifact_id,
      batch_id, group_id, source_key, delivery_root_id, title, file_path, href, cover_path, size_bytes,
      duration_sec, qa_status, gate_score, gate_decision, gate_issues_json,
      gate_report_path, ready_to_post, availability, missing_since, missing_observations,
      repair_round, superseded_by,
      metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function directArtifact(id: string): RenderArtifact | null {
  const row = db().prepare("SELECT * FROM render_artifacts WHERE id = ?").get(id);
  return row ? rowToArtifact(row) : null;
}

function aliasTarget(aliasId: string): string | null {
  return getRenderArtifactAlias(aliasId)?.artifactId ?? null;
}

function registerArtifactAlias(aliasId: string, artifactId: string): void {
  if (aliasId === artifactId) return;
  const direct = directArtifact(aliasId);
  if (direct && direct.id !== artifactId) {
    throw new Error(`Artifact ID ${aliasId} is already canonical for another file.`);
  }
  const existingTarget = aliasTarget(aliasId);
  if (existingTarget && existingTarget !== artifactId) {
    throw new Error(`Artifact alias ${aliasId} already resolves to ${existingTarget}.`);
  }
  db().prepare(`
    INSERT INTO render_artifact_id_aliases (alias_id, artifact_id, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(alias_id) DO NOTHING
  `).run(aliasId, artifactId, new Date().toISOString(), new Date().toISOString());
  const persistedTarget = aliasTarget(aliasId);
  if (persistedTarget !== artifactId) {
    throw new Error(`Artifact alias ${aliasId} concurrently resolved to ${persistedTarget ?? "nothing"}.`);
  }
}

function rowToAlias(row: Record<string, unknown>): RenderArtifactAlias {
  return {
    aliasId: String(row.alias_id),
    artifactId: String(row.artifact_id),
    sourceFingerprint: typeof row.source_fingerprint === "string" ? row.source_fingerprint : undefined,
    groupId: typeof row.group_id === "string" ? row.group_id : undefined,
    groupTitle: typeof row.group_title === "string" ? row.group_title : undefined,
    createdAt: String(row.created_at),
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : String(row.created_at),
  };
}

export function getRenderArtifactAlias(aliasId: string): RenderArtifactAlias | null {
  const row = db().prepare(
    "SELECT * FROM render_artifact_id_aliases WHERE alias_id = ?",
  ).get(aliasId);
  return row ? rowToAlias(row) : null;
}

export function listRenderArtifactAliases(artifactId: string): RenderArtifactAlias[] {
  return db().prepare(`
    SELECT * FROM render_artifact_id_aliases
    WHERE artifact_id = ?
    ORDER BY alias_id ASC
  `).all(artifactId).map(rowToAlias);
}

export function listRenderArtifactAliasesByGroup(groupId: string): RenderArtifactAlias[] {
  if (!groupId.trim()) return [];
  return db().prepare(`
    SELECT * FROM render_artifact_id_aliases
    WHERE group_id = ?
    ORDER BY alias_id ASC
  `).all(groupId).map(rowToAlias);
}

/** Explicitly moves a semantic ID to a new immutable version. General artifact
 * writes keep aliases immutable and cannot call this accidentally. */
export function repointRenderArtifactAlias(
  aliasId: string,
  artifactId: string,
  options: { sourceFingerprint: string; groupId: string; groupTitle: string },
): { previousArtifactId?: string; alias: RenderArtifactAlias } {
  const { sourceFingerprint, groupId, groupTitle } = options;
  if (!aliasId.trim() || !sourceFingerprint.trim()) throw new Error("Artifact alias and source fingerprint are required.");
  if (!groupId.trim() || !groupTitle.trim()) throw new Error("Artifact alias group metadata is required.");
  if (!directArtifact(artifactId)) throw new Error(`Artifact alias target does not exist: ${artifactId}`);
  const direct = directArtifact(aliasId);
  if (direct && direct.id !== artifactId) {
    throw new Error(`Artifact ID ${aliasId} is canonical and cannot be repointed as an alias.`);
  }
  const previous = getRenderArtifactAlias(aliasId);
  const now = new Date().toISOString();
  db().prepare(`
    INSERT INTO render_artifact_id_aliases (
      alias_id, artifact_id, source_fingerprint, group_id, group_title, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(alias_id) DO UPDATE SET
      artifact_id=excluded.artifact_id,
      source_fingerprint=excluded.source_fingerprint,
      group_id=excluded.group_id,
      group_title=excluded.group_title,
      updated_at=excluded.updated_at
    WHERE render_artifact_id_aliases.artifact_id IS NOT excluded.artifact_id
       OR render_artifact_id_aliases.source_fingerprint IS NOT excluded.source_fingerprint
       OR render_artifact_id_aliases.group_id IS NOT excluded.group_id
       OR render_artifact_id_aliases.group_title IS NOT excluded.group_title
  `).run(aliasId, artifactId, sourceFingerprint, groupId, groupTitle, now, now);
  const alias = getRenderArtifactAlias(aliasId);
  if (
    !alias || alias.artifactId !== artifactId || alias.sourceFingerprint !== sourceFingerprint ||
    alias.groupId !== groupId || alias.groupTitle !== groupTitle
  ) {
    throw new Error(`Artifact alias ${aliasId} did not persist its new target.`);
  }
  return { previousArtifactId: previous?.artifactId, alias };
}

export function withRenderArtifactTransaction<T>(callback: () => T): T {
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const result = callback();
    database.exec("COMMIT;");
    return result;
  } catch (error) {
    try { database.exec("ROLLBACK;"); } catch { /* Preserve the original write error. */ }
    throw error;
  }
}

export function upsertRenderArtifact(input: RenderArtifactWriteInput): RenderArtifact {
  const materialized = materializeInput(input);
  const existingAlias = aliasTarget(materialized.id);
  if (existingAlias) {
    const target = directArtifact(existingAlias);
    if (!target || target.filePath !== materialized.filePath) {
      throw new Error(`Artifact alias ${materialized.id} cannot be remapped to another file.`);
    }
  }
  const now = new Date().toISOString();
  db().prepare(`${ARTIFACT_INSERT_PREFIX}
    ON CONFLICT(id) DO UPDATE SET
      ${ARTIFACT_UPDATE_ASSIGNMENTS}
      WHERE ${ARTIFACT_CHANGED_PREDICATE}
    ON CONFLICT(file_path) DO UPDATE SET
      ${ARTIFACT_UPDATE_ASSIGNMENTS}
      WHERE ${ARTIFACT_CHANGED_PREDICATE}
  `).run(...artifactValues(materialized, now));
  const canonical = getRenderArtifactByFilePath(materialized.filePath);
  if (!canonical) throw new Error(`Render artifact write did not persist ${materialized.filePath}.`);
  registerArtifactAlias(materialized.id, canonical.id);
  return canonical;
}

export function insertRenderArtifactIfMissing(input: RenderArtifactWriteInput): {
  artifact: RenderArtifact;
  inserted: boolean;
} {
  const materialized = materializeInput(input);
  const existingByPath = getRenderArtifactByFilePath(materialized.filePath);
  if (existingByPath) {
    registerArtifactAlias(materialized.id, existingByPath.id);
    return { artifact: existingByPath, inserted: false };
  }
  const existingById = getRenderArtifact(materialized.id);
  if (existingById) {
    if (existingById.filePath !== materialized.filePath) {
      throw new Error(`Artifact ID ${materialized.id} already belongs to ${existingById.filePath}.`);
    }
    return { artifact: existingById, inserted: false };
  }
  const now = new Date().toISOString();
  db().prepare(`${ARTIFACT_INSERT_PREFIX}
    ON CONFLICT(id) DO NOTHING
    ON CONFLICT(file_path) DO NOTHING
  `).run(...artifactValues(materialized, now));
  const canonical = getRenderArtifactByFilePath(materialized.filePath);
  if (!canonical) throw new Error(`Render artifact insert conflicted without a matching file: ${materialized.filePath}.`);
  registerArtifactAlias(materialized.id, canonical.id);
  return { artifact: canonical, inserted: canonical.id === materialized.id };
}

export function recordArtifactGate(params: {
  artifactId: string;
  report: TwelveLabsGateReport | null | undefined;
  additionalReadyCondition?: boolean;
  additionalFailureStatus?: "repair" | "manual_review";
  metadata?: Record<string, unknown>;
}): RenderArtifact {
  const current = getRenderArtifact(params.artifactId);
  if (!current) throw new Error(`Render artifact not found: ${params.artifactId}`);
  const gate = evaluatePublishGate(params.report);
  const qaStatus = gate.status === "pass" && params.additionalReadyCondition === false
    ? (params.additionalFailureStatus ?? "manual_review")
    : gate.status;
  const extractionIssues = Array.isArray(current.metadata.extractionGateIssues)
    ? current.metadata.extractionGateIssues.filter((issue): issue is TwelveLabsGateIssue =>
        Boolean(issue) && typeof issue === "object" && typeof (issue as { type?: unknown }).type === "string")
    : [];
  const mergedIssues = [...extractionIssues, ...(params.report?.issues ?? [])].filter(
    (issue, index, issues) => issues.findIndex((candidate) =>
      candidate.type === issue.type &&
      candidate.startSec === issue.startSec &&
      candidate.endSec === issue.endSec &&
      candidate.evidence === issue.evidence) === index,
  );
  return upsertRenderArtifact({
    ...current,
    qaStatus,
    gateScore: gate.score ?? undefined,
    gateDecision: params.report?.decision,
    // Extraction QA and the semantic publish gate answer different questions.
    // Preserve both in the historical gate issue ledger.
    gateIssues: mergedIssues,
    readyToPost: qaStatus === "pass" && gate.readyToPost && params.additionalReadyCondition !== false,
    metadata: { ...current.metadata, ...params.metadata, publishGateReasons: gate.reasons },
  });
}

export function getRenderArtifact(id: string): RenderArtifact | null {
  const direct = directArtifact(id);
  if (direct) return direct;
  const target = aliasTarget(id);
  return target ? directArtifact(target) : null;
}

export function getRenderArtifactByFilePath(filePath: string): RenderArtifact | null {
  if (!filePath?.trim()) return null;
  const resolved = path.resolve(filePath);
  const row = db().prepare("SELECT * FROM render_artifacts WHERE file_path = ?").get(resolved) ??
    (resolved === filePath
      ? undefined
      : db().prepare("SELECT * FROM render_artifacts WHERE file_path = ?").get(filePath));
  return row ? rowToArtifact(row) : null;
}

/** Reusing a final path for a replacement render must revoke the previous
 * bytes' publish authority before the new MP4 appears at that path. Alias IDs
 * remain attached to the canonical row, but all of them immediately resolve
 * to the same non-ready authority until a new gate result is upserted. */
export function invalidateRenderArtifactAuthorityByFilePath(
  filePath: string,
): RenderArtifact[] {
  if (!filePath?.trim()) return [];
  const candidatePaths = Array.from(new Set([path.resolve(filePath), filePath]));
  return withRenderArtifactTransaction(() => {
    const database = db();
    const pathPlaceholders = candidatePaths.map(() => "?").join(", ");
    const rows = database.prepare(`
      SELECT id FROM render_artifacts
      WHERE file_path IN (${pathPlaceholders})
      ORDER BY id
    `).all(...candidatePaths);
    const ids = Array.from(new Set(rows.map((row) => String(row.id))));
    if (ids.length === 0) return [];

    const idPlaceholders = ids.map(() => "?").join(", ");
    database.prepare(`
      UPDATE render_artifacts
      SET qa_status='unscored', gate_score=NULL, gate_decision=NULL,
          gate_issues_json='[]', gate_report_path=NULL, ready_to_post=0,
          metadata_json=json_remove(
            metadata_json,
            '$.extractionGateIssues',
            '$.extractionGateReportPath',
            '$.extractionReleaseReady'
          ),
          updated_at=?
      WHERE id IN (${idPlaceholders})
        AND (
          qa_status <> 'unscored' OR gate_score IS NOT NULL OR
          gate_decision IS NOT NULL OR gate_issues_json <> '[]' OR
          gate_report_path IS NOT NULL OR ready_to_post <> 0
        )
    `).run(new Date().toISOString(), ...ids);
    return database.prepare(`
      SELECT * FROM render_artifacts
      WHERE id IN (${idPlaceholders})
      ORDER BY id
    `).all(...ids).map(rowToArtifact);
  });
}

/** Records one completed server-side transfer. Aliases are resolved to their
 * canonical immutable artifact before the transaction, and a bundle either
 * records every artifact or none of them. This deliberately does not touch
 * render_artifacts.updated_at, so a download cannot reorder Library pages. */
export function recordRenderArtifactDownload(params: {
  transferId: string;
  artifactIds: string[];
  kind: ArtifactDownloadKind;
  downloadedAt?: string;
}): RenderArtifactDownloadSummary[] {
  const transferId = params.transferId.trim();
  if (!transferId || transferId.length > 128) {
    throw new Error("A bounded download transfer ID is required.");
  }
  const downloadedAt = params.downloadedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(downloadedAt))) {
    throw new Error("A valid download completion timestamp is required.");
  }
  const canonicalIds = Array.from(new Set(params.artifactIds.map((id) => {
    const artifact = getRenderArtifact(id);
    if (!artifact) throw new Error(`Render artifact not found: ${id}`);
    return artifact.id;
  })));
  if (canonicalIds.length === 0) throw new Error("At least one render artifact is required.");

  withRenderArtifactTransaction(() => {
    const statement = db().prepare(`
      INSERT INTO render_artifact_download_receipts (
        transfer_id, artifact_id, download_kind, downloaded_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(transfer_id, artifact_id) DO NOTHING
    `);
    for (const artifactId of canonicalIds) {
      statement.run(transferId, artifactId, params.kind, downloadedAt);
    }
  });
  const summaries = getRenderArtifactDownloadSummaries(canonicalIds);
  return canonicalIds.flatMap((artifactId) => {
    const summary = summaries.get(artifactId);
    return summary ? [summary] : [];
  });
}

/** Returns receipt summaries in one bounded query. Callers should normally
 * pass canonical IDs; aliases are accepted and mapped to their canonical row. */
export function getRenderArtifactDownloadSummaries(
  artifactIds: string[],
): Map<string, RenderArtifactDownloadSummary> {
  const canonicalIds = Array.from(new Set(artifactIds.flatMap((id) => {
    const artifact = getRenderArtifact(id);
    return artifact ? [artifact.id] : [];
  })));
  const result = new Map<string, RenderArtifactDownloadSummary>();
  // Chunked so a large day-group (exclusive clients batch 100+ videos/day)
  // stays under sqlite's bound-variable limit instead of failing the caller.
  for (let start = 0; start < canonicalIds.length; start += 500) {
    const chunk = canonicalIds.slice(start, start + 500);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = db().prepare(`
      SELECT artifact_id, MAX(downloaded_at) AS downloaded_at,
        COUNT(DISTINCT transfer_id) AS download_count
      FROM render_artifact_download_receipts
      WHERE artifact_id IN (${placeholders})
      GROUP BY artifact_id
    `).all(...chunk);
    for (const row of rows) {
      const summary: RenderArtifactDownloadSummary = {
        artifactId: String(row.artifact_id),
        downloadedAt: String(row.downloaded_at),
        downloadCount: Number(row.download_count ?? 0),
      };
      result.set(summary.artifactId, summary);
    }
  }
  return result;
}

/** Keeps only artifacts that have never completed a download — the server-side
 * half of "download the remaining part of a partially delivered group".
 * Aliases are canonicalized before the receipt check so a remix job id and its
 * canonical artifact id never disagree about delivery state. */
export function filterUndownloadedArtifactIds(artifactIds: string[]): string[] {
  const downloaded = getRenderArtifactDownloadSummaries(artifactIds);
  return artifactIds.filter((id) => {
    const canonical = getRenderArtifact(id)?.id ?? id;
    return !downloaded.has(canonical);
  });
}

export type RenderArtifactCursor = { updatedAt: string; id?: string };

export function encodeRenderArtifactCursor(artifact: Pick<RenderArtifact, "updatedAt" | "id">): string {
  return `${artifact.updatedAt}|${encodeURIComponent(artifact.id)}`;
}

export function decodeRenderArtifactCursor(value?: string | null): RenderArtifactCursor | null {
  const cursor = value?.trim();
  if (!cursor) return null;
  const separator = cursor.indexOf("|");
  if (separator < 1) return { updatedAt: cursor };
  try {
    const id = decodeURIComponent(cursor.slice(separator + 1));
    return id ? { updatedAt: cursor.slice(0, separator), id } : { updatedAt: cursor.slice(0, separator) };
  } catch {
    return { updatedAt: cursor.slice(0, separator) };
  }
}

export function listRenderArtifacts(options: {
  pipeline?: ArtifactPipeline;
  companyId?: string;
  groupId?: string;
  batchId?: string | null;
  aliasGroupId?: string;
  qaStatus?: ArtifactQaStatus;
  availability?: ArtifactAvailability;
  lifecycle?: "active" | "archive";
  excludeSuperseded?: boolean;
  excludeMissing?: boolean;
  readyToPost?: boolean;
  query?: string;
  before?: string;
  beforeId?: string;
  limit?: number;
} = {}): RenderArtifact[] {
  const clauses: string[] = ["1=1"];
  const values: unknown[] = [];
  if (options.pipeline) { clauses.push("pipeline = ?"); values.push(options.pipeline); }
  if (options.companyId?.trim()) {
    clauses.push("company_id = ? COLLATE NOCASE");
    values.push(options.companyId.trim());
  }
  if (options.groupId) { clauses.push("group_id = ?"); values.push(options.groupId); }
  if (options.batchId === null) {
    clauses.push("batch_id IS NULL");
  } else if (options.batchId) {
    clauses.push("batch_id = ?");
    values.push(options.batchId);
  }
  if (options.aliasGroupId) {
    clauses.push("id IN (SELECT artifact_id FROM render_artifact_id_aliases WHERE group_id = ?)");
    values.push(options.aliasGroupId);
  }
  if (options.qaStatus) { clauses.push("qa_status = ?"); values.push(options.qaStatus); }
  if (options.availability) { clauses.push("availability = ?"); values.push(options.availability); }
  if (options.lifecycle === "active") {
    clauses.push("availability = 'available' AND qa_status != 'superseded'");
  } else if (options.lifecycle === "archive") {
    clauses.push("(availability = 'missing' OR qa_status = 'superseded')");
  }
  if (options.excludeSuperseded) clauses.push("qa_status != 'superseded'");
  if (options.excludeMissing) clauses.push("availability != 'missing'");
  if (options.readyToPost !== undefined) { clauses.push("ready_to_post = ?"); values.push(options.readyToPost ? 1 : 0); }
  if (options.query?.trim()) {
    const query = `%${options.query.trim().toLowerCase()}%`;
    clauses.push("(LOWER(title) LIKE ? OR LOWER(variant_id) LIKE ? OR LOWER(COALESCE(company_id, '')) LIKE ? OR LOWER(COALESCE(batch_id, '')) LIKE ? OR LOWER(group_id) LIKE ? OR LOWER(metadata_json) LIKE ?)");
    values.push(query, query, query, query, query, query);
  }
  if (options.before && options.beforeId) {
    clauses.push("(updated_at < ? OR (updated_at = ? AND id < ?))");
    values.push(options.before, options.before, options.beforeId);
  } else if (options.before) {
    clauses.push("updated_at < ?");
    values.push(options.before);
  }
  // 501 lets the API fetch one look-ahead row while keeping public pages capped at 500.
  values.push(Math.max(1, Math.min(501, options.limit ?? 100)));
  const artifacts = db().prepare(`
    SELECT * FROM render_artifacts
    WHERE ${clauses.join(" AND ")}
    ORDER BY updated_at DESC, id DESC
    LIMIT ?
  `).all(...values).map(rowToArtifact).map(projectAuthoritativeReadyState);
  return options.readyToPost === undefined
    ? artifacts
    : artifacts.filter((artifact) => artifact.readyToPost === options.readyToPost);
}

export type RenderArtifactFileProbe = {
  state: "available" | "missing" | "unknown";
  sizeBytes?: number;
  errorCode?: string;
};

/** `stat` deliberately follows the final symlink because production outputs
 * are links into the mounted artifact volume. Only definitive path absence is
 * classified missing; mount/I/O/permission failures remain unknown. */
export function probeRenderArtifactFile(artifact: Pick<RenderArtifact, "filePath">): RenderArtifactFileProbe {
  try {
    const info = statSync(artifact.filePath);
    return info.isFile() && info.size > 0
      ? { state: "available", sizeBytes: info.size }
      : { state: "missing" };
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
    return code === "ENOENT" || code === "ENOTDIR"
      ? { state: "missing", errorCode: code }
      : { state: "unknown", errorCode: code || undefined };
  }
}

export function probeRenderArtifactFiles(
  artifacts: RenderArtifact[],
): Map<string, RenderArtifactFileProbe> {
  return new Map(artifacts.map((artifact) => [artifact.id, probeRenderArtifactFile(artifact)]));
}

function hasMaterializedRenderBytes(artifact: RenderArtifact): boolean {
  return probeRenderArtifactFile(artifact).state === "available";
}

export type RenderArtifactAvailabilitySummary = {
  checked: number;
  missing: number;
  restored: number;
  pendingMissing: number;
  uncertain: number;
  unchanged: number;
};

/** Reconciles registry availability without deleting history. Missing bytes
 * are persisted only after two explicit consecutive misses. Availability is
 * orthogonal to QA/publish authority, so a restored mount cannot trigger paid
 * duplicate production. This function is for explicit operator maintenance;
 * ordinary Library GETs use the read-only probe helpers above. */
export function reconcileRenderArtifactAvailability(
  artifacts?: RenderArtifact[],
): RenderArtifactAvailabilitySummary {
  const candidates = artifacts ?? db().prepare(`
    SELECT * FROM render_artifacts ORDER BY updated_at DESC, id DESC
  `).all().map(rowToArtifact);
  const missing: Array<{ id: string; observations: number }> = [];
  const pendingMissing: Array<{ id: string; observations: number }> = [];
  const restored: Array<{ id: string; sizeBytes: number }> = [];
  const resetObservations: string[] = [];
  let uncertain = 0;
  for (const artifact of candidates) {
    const probe = probeRenderArtifactFile(artifact);
    if (probe.state === "unknown") {
      uncertain += 1;
      continue;
    }
    if (probe.state === "available") {
      if (artifact.availability === "missing") {
        restored.push({ id: artifact.id, sizeBytes: probe.sizeBytes! });
      } else if (artifact.missingObservations > 0) {
        resetObservations.push(artifact.id);
      }
      continue;
    }
    if (artifact.availability === "missing") continue;
    const observations = artifact.missingObservations + 1;
    if (observations >= 2) missing.push({ id: artifact.id, observations });
    else pendingMissing.push({ id: artifact.id, observations });
  }
  if (missing.length > 0 || pendingMissing.length > 0 || restored.length > 0 || resetObservations.length > 0) {
    withRenderArtifactTransaction(() => {
      const database = db();
      const now = new Date().toISOString();
      for (const item of pendingMissing) {
        database.prepare(`
          UPDATE render_artifacts SET missing_observations=? WHERE id=?
        `).run(item.observations, item.id);
      }
      for (const item of missing) {
        database.prepare(`
          UPDATE render_artifacts
          SET availability='missing', missing_since=COALESCE(missing_since, ?),
              missing_observations=?
          WHERE id=?
        `).run(now, item.observations, item.id);
      }
      for (const item of restored) {
        database.prepare(`
          UPDATE render_artifacts
          SET availability='available', missing_since=NULL, size_bytes=?,
              missing_observations=0
          WHERE id=?
        `).run(item.sizeBytes, item.id);
      }
      for (let offset = 0; offset < resetObservations.length; offset += 400) {
        const ids = resetObservations.slice(offset, offset + 400);
        database.prepare(`
          UPDATE render_artifacts SET missing_observations=0
          WHERE id IN (${ids.map(() => "?").join(", ")})
        `).run(...ids);
      }
    });
  }
  return {
    checked: candidates.length,
    missing: missing.length,
    restored: restored.length,
    pendingMissing: pendingMissing.length,
    uncertain,
    unchanged: candidates.length - missing.length - restored.length - pendingMissing.length - uncertain,
  };
}

function hasCanonicalExclusiveRenderPath(
  artifact: RenderArtifact,
  expectedOutputDir?: string,
): boolean {
  if (!requiresExclusiveContractDigestAuthority(artifact)) return true;
  if (
    artifact.variantId.length > MAX_EXCLUSIVE_VARIANT_ID_LENGTH ||
    !isSafeVariantId(artifact.variantId)
  ) return false;
  const companyId = artifact.companyId!.trim().toLowerCase();
  const configuredOutputDir = expectedOutputDir?.trim() ||
    (companyId === "dapital"
      ? process.env.DAPITAL_RENDER_DIR?.trim()
      : process.env.CLUELY_RENDER_DIR?.trim()) ||
    GENERATED_RENDERS_DIR;
  const canonicalPath = path.join(
    path.resolve(configuredOutputDir),
    `${companyId}-${artifact.variantId}.mp4`,
  );
  return path.resolve(artifact.filePath) === canonicalPath;
}

function contractDigest(artifact: RenderArtifact): string | undefined {
  const digest = artifact.metadata.contractDigest;
  return typeof digest === "string" && EXCLUSIVE_CONTRACT_DIGEST_PATTERN.test(digest)
    ? digest
    : undefined;
}

function isOwnedRepairDescendant(childVariantId: string, parentVariantId: string): boolean {
  if (
    childVariantId.length > MAX_EXCLUSIVE_VARIANT_ID_LENGTH ||
    parentVariantId.length > MAX_EXCLUSIVE_VARIANT_ID_LENGTH ||
    !isSafeVariantId(childVariantId) ||
    !isSafeVariantId(parentVariantId)
  ) return false;
  if (!childVariantId.startsWith(`${parentVariantId}-`)) return false;
  return /^(?:-repair[1-9]\d*)+$/.test(childVariantId.slice(parentVariantId.length));
}

/** Returns inventory variants consumed by a ready repair only after its whole
 * parent chain reaches a same-company Exclusive source render. The source MP4
 * itself may have been quarantined after repair; the final ready repair is the
 * one whose regular, non-empty bytes are verified by the caller. */
function validatedReadyRepairLineage(readyRepair: RenderArtifact): string[] {
  if (
    readyRepair.pipeline !== "exclusive" ||
    readyRepair.role !== "repair" ||
    !readyRepair.parentArtifactId
  ) return [];
  const companyId = readyRepair.companyId?.trim().toLowerCase();
  const authoritativeDigest = contractDigest(readyRepair);
  if (!companyId || !authoritativeDigest) return [];

  const lineage: string[] = [];
  const seenArtifactIds = new Set([readyRepair.id]);
  let child = readyRepair;
  for (let depth = 0; depth < 64; depth += 1) {
    if (!child.parentArtifactId) return [];
    const parent = getRenderArtifact(child.parentArtifactId);
    if (!parent || seenArtifactIds.has(parent.id)) return [];
    seenArtifactIds.add(parent.id);

    if (
      parent.pipeline !== "exclusive" ||
      parent.companyId?.trim().toLowerCase() !== companyId ||
      (parent.role !== "render" && parent.role !== "repair") ||
      contractDigest(parent) !== authoritativeDigest ||
      !isOwnedRepairDescendant(child.variantId, parent.variantId)
    ) {
      return [];
    }

    const acknowledgedSuccessor = parent.supersededBy
      ? getRenderArtifact(parent.supersededBy)
      : null;
    if (!acknowledgedSuccessor || acknowledgedSuccessor.id !== child.id) return [];
    lineage.push(parent.variantId);

    if (parent.role === "render") {
      return parent.parentArtifactId ? [] : lineage;
    }
    child = parent;
  }
  return [];
}

/** Canonical inventory ownership for one ready artifact. A repair is itself
 * authoritative only when its complete source lineage validates; callers can
 * then use the returned ancestors to consume the original workbook variant. */
export function authoritativeReadyArtifactVariantIds(
  artifact: RenderArtifact,
  expectedOutputDir?: string,
): string[] {
  if (
    !artifact.readyToPost ||
    !hasCanonicalExclusiveRenderPath(artifact, expectedOutputDir) ||
    !hasMaterializedRenderBytes(artifact)
  ) return [];
  if (artifact.role === "render") {
    return artifact.parentArtifactId ? [] : [artifact.variantId];
  }
  if (artifact.role !== "repair") return [];
  const lineage = validatedReadyRepairLineage(artifact);
  return lineage.length > 0 ? [artifact.variantId, ...lineage] : [];
}

function projectAuthoritativeReadyState(artifact: RenderArtifact): RenderArtifact {
  return artifact.pipeline === "exclusive" && artifact.readyToPost &&
      authoritativeReadyArtifactVariantIds(artifact).length === 0
    ? { ...artifact, readyToPost: false }
    : artifact;
}

/** Exact ready inventory for one Exclusive company. This deliberately has no
 * pagination because callers use it as a correctness set when reserving new
 * work; a page-sized approximation would eventually re-render old variants. */
export function listReadyRenderArtifactVariantIds(companyId: string): string[] {
  const normalizedCompanyId = companyId.trim();
  if (!normalizedCompanyId) return [];
  const rows = db().prepare(`
    SELECT *
    FROM render_artifacts
    WHERE pipeline = 'exclusive'
      AND company_id = ? COLLATE NOCASE
      AND ready_to_post = 1
      AND qa_status = 'pass'
      AND gate_score >= 85
      AND qa_status != 'superseded'
    ORDER BY updated_at DESC, id DESC
  `).all(normalizedCompanyId).map(rowToArtifact);
  const materialized = new Set<string>();
  for (const artifact of rows) {
    const ownedVariantIds = authoritativeReadyArtifactVariantIds(artifact);
    if (ownedVariantIds.length === 0) {
      // A stale DB receipt must not consume production inventory after its
      // MP4 or repair lineage was quarantined, removed, replaced, forged, or
      // lost during an interrupted run.
      continue;
    }
    for (const variantId of ownedVariantIds) materialized.add(variantId);
  }
  return [...materialized];
}

export function listReadyRenderArtifactsForCompany(
  companyId: string,
  expectedOutputDir?: string,
): RenderArtifact[] {
  const normalizedCompanyId = companyId.trim();
  if (!normalizedCompanyId) return [];
  return db().prepare(`
    SELECT *
    FROM render_artifacts
    WHERE pipeline = 'exclusive'
      AND company_id = ? COLLATE NOCASE
      AND ready_to_post = 1
      AND qa_status = 'pass'
      AND gate_score >= 85
    ORDER BY updated_at DESC, id DESC
  `).all(normalizedCompanyId)
    .map(rowToArtifact)
    .filter((artifact) => artifact.readyToPost)
    .filter((artifact) =>
      authoritativeReadyArtifactVariantIds(artifact, expectedOutputDir).length > 0);
}

/** Batch exact file lookup for render-host galleries. It avoids the old
 * "latest 500 globally" projection, which mislabeled older company files as
 * unscored once the registry grew. */
export function listRenderArtifactsByFilePaths(filePaths: string[]): RenderArtifact[] {
  const normalized = Array.from(new Set(filePaths
    .map((filePath) => filePath.trim())
    .filter(Boolean)
    .map((filePath) => path.resolve(filePath))));
  const artifacts: RenderArtifact[] = [];
  for (let offset = 0; offset < normalized.length; offset += 400) {
    const chunk = normalized.slice(offset, offset + 400);
    const placeholders = chunk.map(() => "?").join(", ");
    artifacts.push(...db().prepare(`
      SELECT * FROM render_artifacts
      WHERE file_path IN (${placeholders})
      ORDER BY updated_at DESC, id DESC
    `).all(...chunk).map(rowToArtifact).map(projectAuthoritativeReadyState));
  }
  return artifacts;
}

/** Exact, unbounded lineage lookup used by authoritative QA projections. */
export function listRenderArtifactsByVariant(
  companyId: string,
  variantId: string,
): RenderArtifact[] {
  if (!companyId.trim() || !variantId.trim()) return [];
  return db().prepare(`
    SELECT * FROM render_artifacts
    WHERE company_id = ? COLLATE NOCASE AND variant_id = ? COLLATE NOCASE
    ORDER BY updated_at DESC, id DESC
  `).all(companyId, variantId).map(rowToArtifact).map(projectAuthoritativeReadyState);
}

export function getRenderArtifactStats(): {
  total: number;
  byPipeline: Record<ArtifactPipeline, number>;
  byQaStatus: Partial<Record<ArtifactQaStatus, number>>;
  readyToPost: number;
  missing: number;
  superseded: number;
  archived: number;
} {
  const rows = db().prepare(`
    SELECT pipeline, qa_status, ready_to_post, COUNT(*) AS count
    FROM render_artifacts
    WHERE qa_status != 'superseded' AND availability = 'available'
    GROUP BY pipeline, qa_status, ready_to_post
  `).all();
  const result = {
    total: 0,
    byPipeline: { remix: 0, exclusive: 0, production: 0 } as Record<ArtifactPipeline, number>,
    byQaStatus: {} as Partial<Record<ArtifactQaStatus, number>>,
    readyToPost: 0,
    missing: 0,
    superseded: 0,
    archived: 0,
  };
  for (const row of rows) {
    const count = Number(row.count ?? 0);
    const pipeline = String(row.pipeline) as ArtifactPipeline;
    const qaStatus = String(row.qa_status) as ArtifactQaStatus;
    result.total += count;
    result.byPipeline[pipeline] = (result.byPipeline[pipeline] ?? 0) + count;
    result.byQaStatus[qaStatus] = (result.byQaStatus[qaStatus] ?? 0) + count;
  }
  result.readyToPost = db().prepare(`
    SELECT * FROM render_artifacts
    WHERE ready_to_post = 1 AND qa_status != 'superseded' AND availability = 'available'
  `).all().map(rowToArtifact).filter((artifact) => artifact.readyToPost).length;
  result.missing = Number(db().prepare(`
    SELECT COUNT(*) AS count FROM render_artifacts WHERE availability = 'missing'
  `).get()?.count ?? 0);
  result.superseded = Number(db().prepare(`
    SELECT COUNT(*) AS count FROM render_artifacts WHERE qa_status = 'superseded'
  `).get()?.count ?? 0);
  result.archived = Number(db().prepare(`
    SELECT COUNT(*) AS count FROM render_artifacts
    WHERE availability = 'missing' OR qa_status = 'superseded'
  `).get()?.count ?? 0);
  return result;
}

export function getRenderArtifactStoreHealth(): RenderArtifactStoreHealth {
  const database = db();
  const integrity = database.prepare("PRAGMA integrity_check").all().map((row) =>
    String(row.integrity_check ?? Object.values(row)[0] ?? "unknown"),
  );
  const foreignKeyViolations = database.prepare("PRAGMA foreign_key_check").all().length;
  const invalidArtifacts = Number(database.prepare(`
    SELECT COUNT(*) AS count
    FROM render_artifacts
    WHERE length(trim(id)) = 0
       OR length(trim(variant_id)) = 0
       OR length(trim(file_path)) = 0
       OR length(trim(group_id)) = 0
       OR length(trim(title)) = 0
       OR length(trim(created_at)) = 0
       OR length(trim(updated_at)) = 0
       OR pipeline NOT IN ('remix', 'exclusive', 'production')
       OR role NOT IN ('master', 'variant', 'render', 'repair')
       OR qa_status NOT IN (
         'generated', 'gate_running', 'unscored', 'pass', 'repair', 'fail',
         'manual_review', 'superseded'
       )
       OR size_bytes < 0
       OR (duration_sec IS NOT NULL AND duration_sec < 0)
       OR repair_round < 0
       OR (gate_score IS NOT NULL AND (gate_score < 0 OR gate_score > 100))
       OR (gate_decision IS NOT NULL AND gate_decision NOT IN ('pass', 'repair', 'fail'))
       OR ready_to_post NOT IN (0, 1)
       OR availability NOT IN ('available', 'missing')
       OR (availability = 'available' AND missing_since IS NOT NULL)
       OR (availability = 'missing' AND missing_since IS NULL)
       OR missing_observations < 0
       OR (ready_to_post = 1 AND (qa_status <> 'pass' OR gate_score IS NULL OR gate_score < 85))
       OR (qa_status = 'superseded' AND ready_to_post <> 0)
       OR parent_artifact_id = id
       OR superseded_by = id
       OR CASE WHEN json_valid(gate_issues_json) = 1
         THEN json_type(gate_issues_json) <> 'array' ELSE 1 END
       OR CASE WHEN json_valid(metadata_json) = 1
         THEN json_type(metadata_json) <> 'object' ELSE 1 END
  `).get()?.count ?? 0);
  const duplicateFilePaths = Number(database.prepare(`
    SELECT COUNT(*) AS count FROM (
      SELECT file_path FROM render_artifacts GROUP BY file_path HAVING COUNT(*) > 1
    )
  `).get()?.count ?? 0);
  const danglingAliases = Number(database.prepare(`
    SELECT COUNT(*) AS count
    FROM render_artifact_id_aliases aliases
    LEFT JOIN render_artifacts artifacts ON artifacts.id = aliases.artifact_id
    WHERE artifacts.id IS NULL
  `).get()?.count ?? 0);
  const invalidDownloadReceipts = Number(database.prepare(`
    SELECT COUNT(*) AS count
    FROM render_artifact_download_receipts
    WHERE length(trim(transfer_id)) = 0
       OR length(trim(artifact_id)) = 0
       OR length(trim(downloaded_at)) = 0
       OR download_kind NOT IN ('single', 'bundle')
  `).get()?.count ?? 0);
  const expectedSchemaObjects = [
    "render_artifacts",
    "render_artifact_id_aliases",
    "render_artifact_download_receipts",
    "render_deliveries",
    "render_cover_jobs",
    "idx_render_artifacts_file_path_unique",
    "idx_render_artifacts_company_variant",
    "idx_render_artifact_alias_source",
    "idx_render_artifact_alias_group",
    "idx_render_artifact_download_receipts_artifact_time",
    "idx_render_artifacts_availability",
    "trg_render_artifacts_validate_insert",
    "trg_render_artifacts_validate_update",
  ];
  const presentSchemaObjects = new Set(database.prepare(`
    SELECT name FROM sqlite_master
    WHERE name IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).all(...expectedSchemaObjects).map((row) => String(row.name)));
  const missingSchemaObjects = expectedSchemaObjects.filter((name) => !presentSchemaObjects.has(name));
  const aliasColumns = new Set(database.prepare(
    "PRAGMA table_info(render_artifact_id_aliases)",
  ).all().map((row) => String(row.name)));
  for (const [column] of ROLLBACK_COMPATIBLE_ALIAS_COLUMNS) {
    if (!aliasColumns.has(column)) missingSchemaObjects.push(`render_artifact_id_aliases.${column}`);
  }
  const artifactColumns = new Set(database.prepare(
    "PRAGMA table_info(render_artifacts)",
  ).all().map((row) => String(row.name)));
  for (const [column] of ROLLBACK_COMPATIBLE_ARTIFACT_COLUMNS) {
    if (!artifactColumns.has(column)) missingSchemaObjects.push(`render_artifacts.${column}`);
  }
  const currentVersion = schemaVersion(database);
  return {
    ok: currentVersion === RENDER_ARTIFACT_SCHEMA_VERSION &&
      integrity.length === 1 && integrity[0] === "ok" &&
      foreignKeyViolations === 0 && invalidArtifacts === 0 &&
      duplicateFilePaths === 0 && danglingAliases === 0 &&
      invalidDownloadReceipts === 0 && missingSchemaObjects.length === 0,
    schemaVersion: currentVersion,
    expectedSchemaVersion: RENDER_ARTIFACT_SCHEMA_VERSION,
    integrity,
    foreignKeyViolations,
    invalidArtifacts,
    duplicateFilePaths,
    danglingAliases,
    invalidDownloadReceipts,
    missingSchemaObjects,
  };
}

export function markArtifactSuperseded(id: string, supersededBy: string): RenderArtifact | null {
  const current = getRenderArtifact(id);
  if (!current) return null;
  const successor = getRenderArtifact(supersededBy);
  const canonicalSuccessorId = successor?.id ?? supersededBy;
  db().prepare(`
    UPDATE render_artifacts
    SET qa_status='superseded', ready_to_post=0, superseded_by=?, updated_at=?
    WHERE id=?
  `).run(canonicalSuccessorId, new Date().toISOString(), current.id);
  return getRenderArtifact(current.id);
}

export function closeRenderArtifactStoreForTests(): void {
  singleton?.close();
  singleton = null;
}

export type RenderCoverJob = {
  deliveryId: string;
  artifactId: string;
  status: "pending" | "running" | "done" | "failed";
  attempts: number;
  lastError?: string;
};

export type RenderDelivery = {
  deliveryId: string;
  pipeline: ArtifactPipeline;
  sourceKey?: string;
  coverPath?: string;
  coverArtifactId?: string;
};

/** Give up after this many failed extractions so one bad file cannot spin. */
export const RENDER_COVER_JOB_MAX_ATTEMPTS = 4;

/**
 * Register that a delivery needs a cover. Idempotent on the delivery id, so
 * indexing the 70th variant of a batch is a no-op rather than a 70th job.
 *
 * This runs inside the artifact index path and must stay a single cheap write:
 * extraction itself is deliberately somebody else's problem (the background
 * processor), because ffmpeg in the request path is what made the Library API
 * take a minute during a bulk backfill.
 */
export function enqueueRenderCoverJob(params: {
  deliveryId: string;
  artifactId: string;
  pipeline: ArtifactPipeline;
  sourceKey?: string;
}): void {
  const { deliveryId, artifactId, pipeline, sourceKey } = params;
  if (!deliveryId.trim() || !artifactId.trim()) return;
  const existingDelivery = getRenderDelivery(deliveryId);
  if (existingDelivery && (existingDelivery.pipeline !== pipeline ||
      (existingDelivery.sourceKey && sourceKey && existingDelivery.sourceKey !== sourceKey))) {
    throw new Error(`Delivery ${deliveryId} does not match the artifact source identity.`);
  }
  const now = new Date().toISOString();
  db().prepare(`
    INSERT INTO render_deliveries (delivery_id, pipeline, source_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(delivery_id) DO UPDATE SET
      source_key = COALESCE(render_deliveries.source_key, excluded.source_key),
      updated_at = excluded.updated_at
  `).run(deliveryId, pipeline, sourceKey ?? null, now, now);
  const delivery = getRenderDelivery(deliveryId);
  if (!delivery) throw new Error(`Delivery ${deliveryId} could not be registered.`);
  if (delivery.coverPath) return;
  db().prepare(`
    INSERT INTO render_cover_jobs (delivery_id, artifact_id, status, attempts, created_at, updated_at)
    VALUES (?, ?, 'pending', 0, ?, ?)
    ON CONFLICT(delivery_id) DO UPDATE SET
      artifact_id = CASE WHEN render_cover_jobs.status IN ('pending', 'failed') THEN excluded.artifact_id ELSE render_cover_jobs.artifact_id END,
      status = CASE WHEN render_cover_jobs.status = 'failed' AND render_cover_jobs.artifact_id <> excluded.artifact_id THEN 'pending' ELSE render_cover_jobs.status END,
      attempts = CASE WHEN render_cover_jobs.status = 'failed' AND render_cover_jobs.artifact_id <> excluded.artifact_id THEN 0 ELSE render_cover_jobs.attempts END,
      last_error = CASE WHEN render_cover_jobs.status = 'failed' AND render_cover_jobs.artifact_id <> excluded.artifact_id THEN NULL ELSE render_cover_jobs.last_error END,
      updated_at = excluded.updated_at
  `).run(deliveryId, artifactId, now, now);
}

function rowToCoverJob(row: Record<string, unknown>): RenderCoverJob {
  return {
    deliveryId: String(row.delivery_id),
    artifactId: String(row.artifact_id),
    status: String(row.status) as RenderCoverJob["status"],
    attempts: Number(row.attempts ?? 0),
    lastError: typeof row.last_error === "string" ? row.last_error : undefined,
  };
}

export function claimRenderCoverJob(leaseToken: string, leaseMs = 120_000): RenderCoverJob | null {
  if (!leaseToken.trim()) throw new Error("A cover worker lease token is required.");
  const now = new Date();
  const nowIso = now.toISOString();
  const expires = new Date(now.getTime() + Math.max(30_000, leaseMs)).toISOString();
  const row = db().prepare(`
    UPDATE render_cover_jobs
    SET status='running', attempts=attempts+1, lease_token=?, lease_expires_at=?, updated_at=?
    WHERE delivery_id = (
      SELECT delivery_id FROM render_cover_jobs
      WHERE attempts < ? AND (
        status='pending' OR (status='running' AND lease_expires_at <= ?)
      )
      ORDER BY attempts ASC, created_at ASC LIMIT 1
    )
    RETURNING delivery_id, artifact_id, status, attempts, last_error
  `).get(leaseToken, expires, nowIso, RENDER_COVER_JOB_MAX_ATTEMPTS, nowIso);
  return row ? rowToCoverJob(row) : null;
}

export function completeRenderCoverJob(params: { deliveryId: string; leaseToken: string; coverPath: string; artifactId: string }): void {
  withRenderArtifactTransaction(() => {
    const now = new Date().toISOString();
    const changed = db().prepare(`UPDATE render_cover_jobs SET status='done', last_error=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=? WHERE delivery_id=? AND status='running' AND lease_token=?`).run(now, params.deliveryId, params.leaseToken);
    if (Number((changed as { changes?: number }).changes ?? 0) !== 1) throw new Error(`Cover lease was lost for ${params.deliveryId}.`);
    db().prepare(`UPDATE render_deliveries SET cover_path=?, cover_artifact_id=?, updated_at=? WHERE delivery_id=?`).run(params.coverPath, params.artifactId, now, params.deliveryId);
  });
}

/**
 * Record a failed attempt. The job stays pending so it retries, and only
 * crosses into 'failed' once it is out of attempts — a transient unreadable
 * file should not permanently cost the batch its cover.
 */
export function failRenderCoverJob(deliveryId: string, leaseToken: string, message: string): void {
  db().prepare(`
    UPDATE render_cover_jobs
    SET last_error = ?,
        status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END,
        lease_token=NULL, lease_expires_at=NULL,
        updated_at = ?
    WHERE delivery_id = ? AND status='running' AND lease_token=?
  `).run(message.slice(0, 500), RENDER_COVER_JOB_MAX_ATTEMPTS, new Date().toISOString(), deliveryId, leaseToken);
}

export function getRenderDelivery(deliveryId: string): RenderDelivery | null {
  const row = db().prepare(`SELECT delivery_id,pipeline,source_key,cover_path,cover_artifact_id FROM render_deliveries WHERE delivery_id=?`).get(deliveryId);
  return row ? {
    deliveryId: String(row.delivery_id), pipeline: String(row.pipeline) as ArtifactPipeline,
    sourceKey: typeof row.source_key === "string" ? row.source_key : undefined,
    coverPath: typeof row.cover_path === "string" ? row.cover_path : undefined,
    coverArtifactId: typeof row.cover_artifact_id === "string" ? row.cover_artifact_id : undefined,
  } : null;
}

export function getRenderCoverJobStats(): { pending: number; running: number; done: number; failed: number } {
  const rows = db().prepare(
    "SELECT status, COUNT(*) n FROM render_cover_jobs GROUP BY status",
  ).all();
  const stats = { pending: 0, running: 0, done: 0, failed: 0 };
  for (const row of rows) {
    const key = String(row.status) as keyof typeof stats;
    if (key in stats) stats[key] = Number(row.n ?? 0);
  }
  return stats;
}

export function listRenderCoverJobs(): RenderCoverJob[] {
  return db().prepare(`SELECT delivery_id,artifact_id,status,attempts,last_error FROM render_cover_jobs ORDER BY created_at`).all().map(rowToCoverJob);
}
