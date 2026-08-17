import "server-only";

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readRecentCreativeUsage } from "@/lib/creativeUsageStore";
import {
  getLatestProductionJob,
  PRODUCTION_SQLITE_PATH,
} from "@/lib/productionQueue";
import {
  listPublishingAccounts,
  PUBLISHING_DB_PATH,
} from "@/lib/publishingStore";
import {
  getRenderArtifactStoreHealth,
  RENDER_ARTIFACT_DB_PATH,
  RENDER_ARTIFACT_SCHEMA_VERSION,
} from "@/lib/renderArtifactStore";

type SqliteStatement = {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
};

type SqliteDatabase = {
  close: () => void;
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};

type SqliteDatabaseConstructor = new (
  filename: string,
  options?: { readOnly?: boolean },
) => SqliteDatabase;

export type ExpectedSchemaObject = {
  type: "index" | "table" | "trigger";
  name: string;
};

export type DatabaseSchemaSpec = {
  name: "production" | "publishing" | "render-artifacts" | "video-worker";
  path: string;
  expectedUserVersion?: number;
  objects: ExpectedSchemaObject[];
  columns?: Record<string, string[]>;
};

export type DatabaseSchemaHealth = {
  name: DatabaseSchemaSpec["name"];
  path: string;
  ok: boolean;
  exists: boolean;
  userVersion: number | null;
  expectedUserVersion?: number;
  integrity: string[];
  foreignKeyViolations: number | null;
  missingSchemaObjects: string[];
  migrationError?: string;
  details?: Record<string, unknown>;
};

export type AuthoritativeDatabaseSchemaReport = {
  ok: boolean;
  checkedAt: string;
  databases: DatabaseSchemaHealth[];
};

function databaseConstructor(): SqliteDatabaseConstructor {
  const builtin = (process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (builtin as { DatabaseSync?: SqliteDatabaseConstructor } | undefined)?.DatabaseSync ??
    (createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync?: SqliteDatabaseConstructor;
    }).DatabaseSync;
  if (!DatabaseSync) throw new Error("node:sqlite is required for database schema verification.");
  return DatabaseSync;
}

function safeIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Unsafe SQLite identifier: ${value}`);
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function inspectSqliteDatabaseSchema(
  spec: DatabaseSchemaSpec,
  migrationError?: string,
): DatabaseSchemaHealth {
  const base: DatabaseSchemaHealth = {
    name: spec.name,
    path: spec.path,
    ok: false,
    exists: existsSync(spec.path),
    userVersion: null,
    expectedUserVersion: spec.expectedUserVersion,
    integrity: [],
    foreignKeyViolations: null,
    missingSchemaObjects: [],
    ...(migrationError ? { migrationError } : {}),
  };
  if (!base.exists) {
    base.missingSchemaObjects = spec.objects.map((object) => `${object.type}:${object.name}`);
    return base;
  }

  let database: SqliteDatabase | null = null;
  try {
    const DatabaseSync = databaseConstructor();
    database = new DatabaseSync(spec.path, { readOnly: true });
    database.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON;");
    base.userVersion = Number(database.prepare("PRAGMA user_version").get()?.user_version ?? 0);
    base.integrity = database.prepare("PRAGMA integrity_check").all().map((row) =>
      String(row.integrity_check ?? Object.values(row)[0] ?? "unknown"),
    );
    base.foreignKeyViolations = database.prepare("PRAGMA foreign_key_check").all().length;

    const present = new Set(database.prepare(
      "SELECT type, name FROM sqlite_schema WHERE type IN ('table', 'index', 'trigger')",
    ).all().map((row) => `${String(row.type)}:${String(row.name)}`));
    for (const object of spec.objects) {
      const label = `${object.type}:${object.name}`;
      if (!present.has(label)) base.missingSchemaObjects.push(label);
    }

    for (const [table, expectedColumns] of Object.entries(spec.columns ?? {})) {
      const safeTable = safeIdentifier(table);
      const columns = new Set(database.prepare(`PRAGMA table_info(${safeTable})`).all().map((row) =>
        String(row.name),
      ));
      for (const column of expectedColumns) {
        if (!columns.has(column)) base.missingSchemaObjects.push(`column:${table}.${column}`);
      }
    }

    const versionOk = spec.expectedUserVersion === undefined ||
      base.userVersion === spec.expectedUserVersion;
    base.ok = !migrationError && versionOk &&
      base.integrity.length === 1 && base.integrity[0] === "ok" &&
      base.foreignKeyViolations === 0 && base.missingSchemaObjects.length === 0;
    return base;
  } catch (error) {
    base.migrationError = migrationError
      ? `${migrationError}; health check failed: ${errorMessage(error)}`
      : `health check failed: ${errorMessage(error)}`;
    return base;
  } finally {
    database?.close();
  }
}

const RENDER_ARTIFACT_SPEC: DatabaseSchemaSpec = {
  name: "render-artifacts",
  path: RENDER_ARTIFACT_DB_PATH,
  expectedUserVersion: RENDER_ARTIFACT_SCHEMA_VERSION,
  objects: [
    { type: "table", name: "render_artifacts" },
    { type: "table", name: "render_artifact_id_aliases" },
    { type: "table", name: "render_artifact_download_receipts" },
    { type: "table", name: "render_deliveries" },
    { type: "table", name: "render_cover_jobs" },
    { type: "index", name: "idx_render_artifacts_file_path_unique" },
    { type: "index", name: "idx_render_artifacts_pipeline_updated" },
    { type: "index", name: "idx_render_artifacts_group" },
    { type: "index", name: "idx_render_artifacts_publish" },
    { type: "index", name: "idx_render_artifacts_company_variant" },
    { type: "index", name: "idx_render_artifact_alias_target" },
    { type: "index", name: "idx_render_artifact_alias_source" },
    { type: "index", name: "idx_render_artifact_alias_group" },
    { type: "index", name: "idx_render_artifact_download_receipts_artifact_time" },
    { type: "trigger", name: "trg_render_artifacts_validate_insert" },
    { type: "trigger", name: "trg_render_artifacts_validate_update" },
  ],
  columns: {
    render_artifacts: [
      "id",
      "variant_id",
      "pipeline",
      "role",
      "group_id",
      "source_key",
      "delivery_root_id",
      "title",
      "file_path",
      "size_bytes",
      "qa_status",
      "gate_issues_json",
      "ready_to_post",
      "repair_round",
      "metadata_json",
      "created_at",
      "updated_at",
    ],
    render_artifact_id_aliases: [
      "alias_id",
      "artifact_id",
      "created_at",
      "source_fingerprint",
      "group_id",
      "group_title",
      "updated_at",
    ],
    render_artifact_download_receipts: [
      "transfer_id",
      "artifact_id",
      "download_kind",
      "downloaded_at",
    ],
    render_deliveries: ["delivery_id", "pipeline", "source_key", "cover_path", "cover_artifact_id", "created_at", "updated_at"],
    render_cover_jobs: ["delivery_id", "artifact_id", "status", "attempts", "lease_token", "lease_expires_at", "created_at", "updated_at"],
  },
};

const PRODUCTION_SPEC: DatabaseSchemaSpec = {
  name: "production",
  path: PRODUCTION_SQLITE_PATH,
  objects: [
    { type: "table", name: "production_jobs" },
    { type: "table", name: "production_tasks" },
    { type: "table", name: "production_events" },
    { type: "table", name: "creative_usage" },
    { type: "index", name: "idx_production_tasks_unique" },
    { type: "index", name: "idx_production_tasks_claim" },
    { type: "index", name: "idx_production_tasks_job_stage" },
    { type: "index", name: "idx_production_events_job_time" },
    { type: "index", name: "idx_creative_usage_company_time" },
    { type: "index", name: "idx_creative_usage_variant" },
  ],
  columns: {
    production_jobs: [
      "id",
      "kind",
      "status",
      "company_id",
      "production_mode",
      "render_quality",
      "target_videos",
      "batch_size",
      "max_batches",
      "scan_first",
      "stop_requested",
      "render_paused",
      "produced_count",
      "ready_to_post_count",
      "viral_candidate_count",
      "failed_batch_count",
      "current_batch",
      "started_at",
      "updated_at",
    ],
    production_tasks: [
      "id",
      "job_id",
      "stage",
      "status",
      "payload_json",
      "attempts",
      "max_attempts",
      "run_after",
      "created_at",
      "updated_at",
    ],
    production_events: ["id", "job_id", "timestamp", "stage", "message"],
    creative_usage: [
      "id",
      "company_id",
      "variant_id",
      "profile_slot",
      "caption_preset",
      "caption_animation",
      "voice_variation",
      "character_preset",
      "caption_palette",
      "broll_style",
      "motion_preset",
      "background_clip_ids_json",
      "created_at",
    ],
  },
};

const PUBLISHING_SPEC: DatabaseSchemaSpec = {
  name: "publishing",
  path: PUBLISHING_DB_PATH,
  objects: [
    { type: "table", name: "publishing_accounts" },
    { type: "table", name: "publication_tasks" },
    { type: "table", name: "performance_snapshots" },
    { type: "table", name: "account_avatar_assets" },
    { type: "table", name: "publishing_copy_assets" },
    { type: "table", name: "publishing_asset_profiles" },
    { type: "table", name: "publishing_profile_avatar_assets" },
    { type: "table", name: "publishing_profile_copy_assets" },
    { type: "table", name: "publishing_asset_generation_batches" },
    { type: "table", name: "publishing_profile_identity_bundles" },
    { type: "table", name: "learning_events" },
    { type: "index", name: "idx_publication_tasks_status" },
    { type: "index", name: "idx_publication_tasks_account" },
    { type: "index", name: "idx_performance_artifact" },
    { type: "index", name: "idx_account_avatar_assets_account" },
    { type: "index", name: "idx_publishing_copy_assets_account" },
    { type: "index", name: "idx_publishing_copy_assets_artifact" },
    { type: "index", name: "idx_publishing_profile_avatar_assets_profile" },
    { type: "index", name: "idx_publishing_profile_avatar_one_ready" },
    { type: "index", name: "idx_publishing_profile_copy_assets_profile" },
    { type: "index", name: "idx_publishing_asset_generation_batches_claim" },
    { type: "index", name: "idx_publishing_profile_identity_request_unique" },
    { type: "index", name: "idx_publishing_profile_identity_generation_unique" },
    { type: "index", name: "idx_publishing_profile_identity_batch_ordinal_unique" },
    { type: "index", name: "idx_publishing_profile_identity_name_unique" },
    { type: "index", name: "idx_publishing_profile_identity_bio_unique" },
    { type: "index", name: "idx_publishing_profile_identity_visual_unique" },
    { type: "index", name: "idx_publishing_profile_identity_profile" },
    { type: "index", name: "idx_publishing_profile_identity_claim" },
    { type: "trigger", name: "trg_publishing_profile_identity_ready_insert" },
    { type: "trigger", name: "trg_publishing_profile_identity_ready_update" },
    { type: "index", name: "idx_learning_events_type_time" },
    { type: "index", name: "idx_learning_events_content" },
  ],
  columns: {
    publishing_accounts: [
      "id",
      "company_id",
      "platform",
      "handle",
      "device_label",
      "vertical",
      "status",
      "daily_limit",
      "metadata_json",
      "created_at",
      "updated_at",
    ],
    publication_tasks: [
      "id",
      "artifact_id",
      "account_id",
      "company_id",
      "platform",
      "status",
      "caption",
      "copy_asset_id",
      "created_at",
      "updated_at",
    ],
    performance_snapshots: [
      "id",
      "task_id",
      "artifact_id",
      "platform",
      "account_handle",
      "snapshot_at",
      "views",
      "likes",
      "comments",
      "shares",
      "saves",
      "profile_visits",
      "link_clicks",
      "conversions",
      "created_at",
    ],
    account_avatar_assets: [
      "id",
      "account_id",
      "company_id",
      "status",
      "file_path",
      "href",
      "prompt",
      "prompt_version",
      "prompt_hash",
      "content_hash",
      "provider",
      "model",
      "metadata_json",
      "created_at",
    ],
    publishing_copy_assets: [
      "id",
      "task_id",
      "artifact_id",
      "account_id",
      "company_id",
      "platform",
      "vertical",
      "language",
      "caption_body",
      "hashtags_json",
      "full_text",
      "caption_hash",
      "hashtag_signature",
      "generator",
      "prompt_version",
      "status",
      "metadata_json",
      "generated_at",
      "used_at",
    ],
    publishing_asset_profiles: [
      "profile_key",
      "profile_label",
      "company_id",
      "platform",
      "vertical",
      "language",
      "created_at",
      "updated_at",
    ],
    publishing_profile_avatar_assets: [
      "id",
      "profile_key",
      "company_id",
      "status",
      "file_path",
      "href",
      "prompt",
      "prompt_version",
      "prompt_hash",
      "content_hash",
      "provider",
      "model",
      "metadata_json",
      "created_at",
    ],
    publishing_profile_copy_assets: [
      "id",
      "profile_key",
      "company_id",
      "platform",
      "vertical",
      "language",
      "generation_key",
      "source_key",
      "source_text_hash",
      "caption_body",
      "hashtags_json",
      "full_text",
      "caption_hash",
      "hashtag_signature",
      "generator",
      "prompt_version",
      "status",
      "metadata_json",
      "generated_at",
      "used_at",
    ],
    publishing_profile_identity_bundles: [
      "id",
      "batch_key",
      "batch_ordinal",
      "request_key",
      "generation_key",
      "reservation_hash",
      "status",
      "profile_key",
      "avatar_asset_id",
      "company_id",
      "platform",
      "language",
      "display_name",
      "display_name_canonical",
      "display_name_hash",
      "bio",
      "bio_hash",
      "theme_key",
      "theme_label",
      "visual_signature",
      "visual_signature_hash",
      "character_reference_id",
      "character_reference_hash",
      "attempt_count",
      "lease_owner",
      "lease_token",
      "lease_expires_at",
      "error",
      "metadata_json",
      "created_at",
      "updated_at",
      "claimed_at",
      "ready_at",
      "failed_at",
    ],
    publishing_asset_generation_batches: [
      "batch_key",
      "kind",
      "payload_hash",
      "company_id",
      "platform",
      "requested_count",
      "status",
      "attempt_count",
      "lease_owner",
      "lease_token",
      "lease_expires_at",
      "last_error",
      "metadata_json",
      "created_at",
      "updated_at",
      "claimed_at",
      "completed_at",
    ],
    learning_events: [
      "id",
      "schema_version",
      "source_system",
      "event_type",
      "occurred_at",
      "company_id",
      "account_id",
      "project_id",
      "artifact_id",
      "publication_task_id",
      "decision_json",
      "outcome_json",
      "metadata_json",
      "created_at",
    ],
  },
};

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
}

function videoWorkerRoot(): string {
  return process.env.PARKOURFORGE_SCHEMA_VIDEO_WORKER_ROOT?.trim() ||
    path.join(repoRoot(), "services", "video-worker");
}

function videoWorkerDatabasePath(): string {
  const explicit = process.env.VIDEO_WORKER_DB_PATH?.trim();
  if (explicit) return explicit;
  const runtime = process.env.VIDEO_WORKER_RUNTIME_DIR?.trim();
  return path.join(runtime || path.join(videoWorkerRoot(), ".runtime"), "codex_video.sqlite");
}

function videoWorkerSpec(): DatabaseSchemaSpec {
  return {
    name: "video-worker",
    path: videoWorkerDatabasePath(),
    objects: [
      { type: "table", name: "workspace_user" },
      { type: "table", name: "transactions" },
      { type: "table", name: "jobs" },
      { type: "table", name: "direct_upload_tickets" },
      { type: "table", name: "remix_source_catalog" },
      { type: "table", name: "remix_source_claims" },
      { type: "table", name: "remix_source_refresh_state" },
      { type: "index", name: "remix_source_catalog_rank_idx" },
      { type: "index", name: "remix_jobs_request_key_uidx" },
    ],
    columns: {
      workspace_user: [
        "id",
        "name",
        "email",
        "tier",
        "credits",
        "provider",
        "billing_status",
        "plan_name",
        "renewal_label",
      ],
      transactions: [
        "id",
        "kind",
        "label",
        "credits_delta",
        "amount_label",
        "created_at",
      ],
      jobs: [
        "id",
        "source_video_id",
        "title",
        "status",
        "phase",
        "progress",
        "created_at",
        "updated_at",
        "duration_label",
        "source_type",
        "source_label",
        "poster_seed",
        "credits_cost",
        "selected_character_ids",
        "subtitle_template_id",
        "subtitle_position",
        "resolution",
        "output_label",
        "credits_refunded",
        "project_mode",
        "video_style_id",
        "script_input_mode",
        "product_name",
        "product_summary",
        "product_url",
        "target_audience",
        "cta_text",
        "editor_state_json",
        "hard_ad_id",
        "parent_job_id",
        "variant_index",
        "fix_state_json",
        "resume_attempts",
        "remix_source_key",
        "source_identity_json",
        "contamination_manifest_path",
        "delivery_root_id",
      ],
      direct_upload_tickets: ["jti", "scope", "expires_at", "claimed_at", "file_bytes"],
      remix_source_catalog: [
        "source_key",
        "shortcode",
        "author_handle",
        "source_url",
        "preview_url",
        "video_url",
        "caption",
        "posted_at",
        "duration_sec",
        "plays",
        "views",
        "likes",
        "comments",
        "discovered_at",
        "updated_at",
        "raw_json",
      ],
      remix_source_claims: ["source_key", "root_job_id", "claimed_at"],
      remix_source_refresh_state: [
        "id",
        "last_started_at",
        "last_completed_at",
        "next_allowed_epoch",
        "attempt_day",
        "attempts_today",
        "last_error",
      ],
    },
  };
}

function migrateVideoWorkerSchema(): void {
  const workerRoot = videoWorkerRoot();
  const managedPython = path.join(repoRoot(), ".runtime", "python", "bin", "python");
  const python = process.env.PARKOURFORGE_PYTHON_BIN?.trim() ||
    process.env.PYTHON_BIN?.trim() || (existsSync(managedPython) ? managedPython : "python3");
  const existingPythonPath = process.env.PYTHONPATH?.trim();
  execFileSync(python, ["-c", "from app.db import init_db; init_db()"], {
    cwd: workerRoot,
    env: {
      ...process.env,
      VIDEO_WORKER_ROOT_DIR: workerRoot,
      PYTHONPATH: existingPythonPath
        ? `${workerRoot}${path.delimiter}${existingPythonPath}`
        : workerRoot,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function migrateAndCheckAuthoritativeDatabases(): AuthoritativeDatabaseSchemaReport {
  const migrationErrors = new Map<DatabaseSchemaSpec["name"], string>();
  let renderDetails: Record<string, unknown> | undefined;

  try {
    renderDetails = { ...getRenderArtifactStoreHealth() };
  } catch (error) {
    migrationErrors.set("render-artifacts", errorMessage(error));
  }
  try {
    getLatestProductionJob();
    readRecentCreativeUsage({ limit: 0 });
  } catch (error) {
    migrationErrors.set("production", errorMessage(error));
  }
  try {
    listPublishingAccounts();
  } catch (error) {
    migrationErrors.set("publishing", errorMessage(error));
  }
  try {
    migrateVideoWorkerSchema();
  } catch (error) {
    migrationErrors.set("video-worker", errorMessage(error));
  }

  const databases = [RENDER_ARTIFACT_SPEC, PRODUCTION_SPEC, PUBLISHING_SPEC, videoWorkerSpec()]
    .map((spec) => inspectSqliteDatabaseSchema(spec, migrationErrors.get(spec.name)));
  if (renderDetails) databases[0]!.details = renderDetails;
  return {
    ok: databases.every((database) => database.ok),
    checkedAt: new Date().toISOString(),
    databases,
  };
}

/** Read-only post-migration verification for smoke tests and reboot checks. */
export function checkAuthoritativeDatabases(): AuthoritativeDatabaseSchemaReport {
  const databases = [RENDER_ARTIFACT_SPEC, PRODUCTION_SPEC, PUBLISHING_SPEC, videoWorkerSpec()]
    .map((spec) => inspectSqliteDatabaseSchema(spec));
  return {
    ok: databases.every((database) => database.ok),
    checkedAt: new Date().toISOString(),
    databases,
  };
}
