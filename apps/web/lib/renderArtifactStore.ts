import { mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import type { TwelveLabsGateIssue, TwelveLabsGateReport } from "@/lib/types";

export type ArtifactPipeline = "remix" | "exclusive" | "production";
export type ArtifactRole = "master" | "variant" | "render" | "repair";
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

function db(): SqliteDatabase {
  if (singleton) return singleton;
  mkdirSync(path.dirname(RENDER_ARTIFACT_DB_PATH), { recursive: true });
  singleton = new DatabaseSync(RENDER_ARTIFACT_DB_PATH);
  singleton.exec("PRAGMA journal_mode = WAL;");
  singleton.exec("PRAGMA busy_timeout = 5000;");
  singleton.exec(`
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
  `);
  return singleton;
}

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return typeof value === "string" ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}

function rowToArtifact(row: Record<string, unknown>): RenderArtifact {
  return {
    id: String(row.id),
    variantId: String(row.variant_id),
    companyId: typeof row.company_id === "string" ? row.company_id : undefined,
    pipeline: String(row.pipeline) as ArtifactPipeline,
    role: String(row.role) as ArtifactRole,
    sourceId: typeof row.source_id === "string" ? row.source_id : undefined,
    parentArtifactId: typeof row.parent_artifact_id === "string" ? row.parent_artifact_id : undefined,
    batchId: typeof row.batch_id === "string" ? row.batch_id : undefined,
    groupId: String(row.group_id),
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
    repairRound: Number(row.repair_round ?? 0),
    supersededBy: typeof row.superseded_by === "string" ? row.superseded_by : undefined,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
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

export function upsertRenderArtifact(input: Omit<RenderArtifact, "sizeBytes" | "gateIssues" | "metadata" | "createdAt" | "updatedAt"> & {
  sizeBytes?: number;
  gateIssues?: TwelveLabsGateIssue[];
  metadata?: Record<string, unknown>;
}): RenderArtifact {
  if (input.readyToPost && (input.qaStatus !== "pass" || (input.gateScore ?? 0) < 85)) {
    throw new Error("Invariant violation: readyToPost requires QA pass with score >= 85.");
  }
  const now = new Date().toISOString();
  let sizeBytes = input.sizeBytes ?? 0;
  if (sizeBytes <= 0) {
    try { sizeBytes = statSync(input.filePath).size; } catch { sizeBytes = 0; }
  }
  db().prepare(`
    INSERT INTO render_artifacts (
      id, variant_id, company_id, pipeline, role, source_id, parent_artifact_id,
      batch_id, group_id, title, file_path, href, cover_path, size_bytes,
      duration_sec, qa_status, gate_score, gate_decision, gate_issues_json,
      gate_report_path, ready_to_post, repair_round, superseded_by,
      metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      variant_id=excluded.variant_id, company_id=excluded.company_id,
      pipeline=excluded.pipeline, role=excluded.role, source_id=excluded.source_id,
      parent_artifact_id=excluded.parent_artifact_id, batch_id=excluded.batch_id,
      group_id=excluded.group_id, title=excluded.title, file_path=excluded.file_path,
      href=excluded.href, cover_path=excluded.cover_path, size_bytes=excluded.size_bytes,
      duration_sec=excluded.duration_sec, qa_status=excluded.qa_status,
      gate_score=excluded.gate_score, gate_decision=excluded.gate_decision,
      gate_issues_json=excluded.gate_issues_json, gate_report_path=excluded.gate_report_path,
      ready_to_post=excluded.ready_to_post, repair_round=excluded.repair_round,
      superseded_by=excluded.superseded_by, metadata_json=excluded.metadata_json,
      updated_at=excluded.updated_at
  `).run(
    input.id, input.variantId, input.companyId ?? null, input.pipeline, input.role,
    input.sourceId ?? null, input.parentArtifactId ?? null, input.batchId ?? null,
    input.groupId, input.title, input.filePath, input.href ?? null, input.coverPath ?? null,
    sizeBytes, input.durationSec ?? null, input.qaStatus, input.gateScore ?? null,
    input.gateDecision ?? null, JSON.stringify(input.gateIssues ?? []), input.gateReportPath ?? null,
    input.readyToPost ? 1 : 0, input.repairRound, input.supersededBy ?? null,
    JSON.stringify(input.metadata ?? {}), now, now,
  );
  return getRenderArtifact(input.id)!;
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
  return upsertRenderArtifact({
    ...current,
    qaStatus,
    gateScore: gate.score ?? undefined,
    gateDecision: params.report?.decision,
    gateIssues: params.report?.issues ?? [],
    readyToPost: qaStatus === "pass" && gate.readyToPost && params.additionalReadyCondition !== false,
    metadata: { ...current.metadata, ...params.metadata, publishGateReasons: gate.reasons },
  });
}

export function getRenderArtifact(id: string): RenderArtifact | null {
  const row = db().prepare("SELECT * FROM render_artifacts WHERE id = ?").get(id);
  return row ? rowToArtifact(row) : null;
}

export function listRenderArtifacts(options: {
  pipeline?: ArtifactPipeline;
  groupId?: string;
  qaStatus?: ArtifactQaStatus;
  readyToPost?: boolean;
  query?: string;
  before?: string;
  beforeId?: string;
  limit?: number;
} = {}): RenderArtifact[] {
  const clauses: string[] = ["1=1"];
  const values: unknown[] = [];
  if (options.pipeline) { clauses.push("pipeline = ?"); values.push(options.pipeline); }
  if (options.groupId) { clauses.push("group_id = ?"); values.push(options.groupId); }
  if (options.qaStatus) { clauses.push("qa_status = ?"); values.push(options.qaStatus); }
  if (options.readyToPost !== undefined) { clauses.push("ready_to_post = ?"); values.push(options.readyToPost ? 1 : 0); }
  if (options.query?.trim()) {
    const query = `%${options.query.trim().toLowerCase()}%`;
    clauses.push("(LOWER(title) LIKE ? OR LOWER(variant_id) LIKE ? OR LOWER(COALESCE(company_id, '')) LIKE ? OR LOWER(COALESCE(batch_id, '')) LIKE ? OR LOWER(group_id) LIKE ?)");
    values.push(query, query, query, query, query);
  }
  if (options.before && options.beforeId) {
    clauses.push("(updated_at < ? OR (updated_at = ? AND id < ?))");
    values.push(options.before, options.before, options.beforeId);
  } else if (options.before) {
    clauses.push("updated_at < ?");
    values.push(options.before);
  }
  values.push(Math.max(1, Math.min(500, options.limit ?? 100)));
  return db().prepare(`
    SELECT * FROM render_artifacts
    WHERE ${clauses.join(" AND ")}
    ORDER BY updated_at DESC, id DESC
    LIMIT ?
  `).all(...values).map(rowToArtifact);
}

export function getRenderArtifactStats(): {
  total: number;
  byPipeline: Record<ArtifactPipeline, number>;
  byQaStatus: Partial<Record<ArtifactQaStatus, number>>;
  readyToPost: number;
} {
  const rows = db().prepare(`
    SELECT pipeline, qa_status, ready_to_post, COUNT(*) AS count
    FROM render_artifacts
    WHERE qa_status != 'superseded'
    GROUP BY pipeline, qa_status, ready_to_post
  `).all();
  const result = {
    total: 0,
    byPipeline: { remix: 0, exclusive: 0, production: 0 } as Record<ArtifactPipeline, number>,
    byQaStatus: {} as Partial<Record<ArtifactQaStatus, number>>,
    readyToPost: 0,
  };
  for (const row of rows) {
    const count = Number(row.count ?? 0);
    const pipeline = String(row.pipeline) as ArtifactPipeline;
    const qaStatus = String(row.qa_status) as ArtifactQaStatus;
    result.total += count;
    result.byPipeline[pipeline] = (result.byPipeline[pipeline] ?? 0) + count;
    result.byQaStatus[qaStatus] = (result.byQaStatus[qaStatus] ?? 0) + count;
    if (row.ready_to_post === 1) result.readyToPost += count;
  }
  return result;
}

export function markArtifactSuperseded(id: string, supersededBy: string): RenderArtifact | null {
  db().prepare(`
    UPDATE render_artifacts
    SET qa_status='superseded', ready_to_post=0, superseded_by=?, updated_at=?
    WHERE id=?
  `).run(supersededBy, new Date().toISOString(), id);
  return getRenderArtifact(id);
}

export function closeRenderArtifactStoreForTests(): void {
  singleton?.close();
  singleton = null;
}
