import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import { getRenderArtifact, listRenderArtifacts, type RenderArtifact } from "@/lib/renderArtifactStore";

export type PublishingPlatform = "tiktok" | "instagram" | "youtube";
export type PublishingAccountStatus = "active" | "paused" | "retired";
export type PublicationStatus = "queued" | "packaged" | "posting" | "posted" | "failed" | "cancelled";

export type PublishingAccount = {
  id: string;
  companyId: string;
  platform: PublishingPlatform;
  handle: string;
  deviceLabel: string;
  vertical: string;
  status: PublishingAccountStatus;
  dailyLimit: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type PublicationTask = {
  id: string;
  artifactId: string;
  accountId: string;
  companyId: string;
  platform: PublishingPlatform;
  status: PublicationStatus;
  caption: string;
  copyAssetId?: string;
  scheduledAt?: string;
  packagedAt?: string;
  publishedAt?: string;
  postedUrl?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  account?: PublishingAccount;
  artifact?: RenderArtifact;
};

export type PerformanceSnapshot = {
  id: string;
  taskId: string;
  artifactId: string;
  platform: PublishingPlatform;
  accountHandle: string;
  snapshotAt: string;
  views: number;
  avgWatchSec?: number;
  avgWatchPct?: number;
  completionRate?: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  profileVisits: number;
  linkClicks: number;
  conversions: number;
  createdAt: string;
};

export type AccountAvatarAsset = {
  id: string;
  accountId: string;
  companyId: string;
  status: "ready" | "rejected" | "superseded";
  filePath: string;
  href: string;
  prompt: string;
  promptVersion: string;
  promptHash: string;
  contentHash: string;
  provider: string;
  model: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type PublishingCopyAsset = {
  id: string;
  taskId: string;
  artifactId: string;
  accountId: string;
  companyId: string;
  platform: PublishingPlatform;
  vertical: string;
  language: string;
  captionBody: string;
  hashtags: string[];
  fullText: string;
  captionHash: string;
  hashtagSignature: string;
  generator: string;
  promptVersion: string;
  status: "reserved" | "used" | "rejected";
  metadata: Record<string, unknown>;
  generatedAt: string;
  usedAt?: string;
};

export type PublishingAssetProfile = {
  profileKey: string;
  profileLabel: string;
  companyId: string;
  platform: PublishingPlatform;
  vertical: string;
  language: string;
  createdAt: string;
  updatedAt: string;
};

export type PublishingAssetProfileInput = {
  profileKey: string;
  profileLabel: string;
  companyId: string;
  platform: PublishingPlatform;
  vertical: string;
  language?: string;
};

export type PublishingProfileAvatarAsset = {
  id: string;
  profileKey: string;
  companyId: string;
  status: "ready" | "rejected" | "superseded";
  filePath: string;
  href: string;
  prompt: string;
  promptVersion: string;
  promptHash: string;
  contentHash: string;
  provider: string;
  model: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type PublishingProfileCopyAsset = {
  id: string;
  profileKey: string;
  companyId: string;
  platform: PublishingPlatform;
  vertical: string;
  language: string;
  generationKey: string;
  sourceKey: string;
  sourceTextHash: string;
  captionBody: string;
  hashtags: string[];
  fullText: string;
  captionHash: string;
  hashtagSignature: string;
  generator: string;
  promptVersion: string;
  status: "ready" | "used" | "rejected";
  metadata: Record<string, unknown>;
  generatedAt: string;
  usedAt?: string;
};

export type PublishingProfileIdentityBundleStatus =
  | "reserved"
  | "generating"
  | "ready"
  | "failed";

export type PublishingProfileIdentityBundle = {
  id: string;
  batchKey: string;
  batchOrdinal: number;
  requestKey: string;
  generationKey: string;
  status: PublishingProfileIdentityBundleStatus;
  profileKey: string;
  avatarAssetId?: string;
  companyId: string;
  platform: PublishingPlatform;
  language: string;
  displayName: string;
  displayNameCanonical: string;
  displayNameHash: string;
  bio: string;
  bioHash: string;
  themeKey: string;
  themeLabel: string;
  visualSignature: string;
  visualSignatureHash: string;
  characterReferenceId: string;
  characterReferenceHash: string;
  attemptCount: number;
  leaseOwner?: string;
  leaseToken?: string;
  leaseExpiresAt?: string;
  error?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  readyAt?: string;
  failedAt?: string;
};

export type PublishingAssetGenerationBatchKind = "profile-bundle" | "copy";
export type PublishingAssetGenerationBatchStatus = "reserved" | "generating" | "completed";

export type PublishingAssetGenerationBatch = {
  batchKey: string;
  kind: PublishingAssetGenerationBatchKind;
  payloadHash: string;
  companyId: string;
  platform: PublishingPlatform;
  requestedCount: number;
  status: PublishingAssetGenerationBatchStatus;
  attemptCount: number;
  leaseOwner?: string;
  leaseToken?: string;
  leaseExpiresAt?: string;
  lastError?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  completedAt?: string;
};

export type LearningEventType =
  | "account.avatar_generated"
  | "profile.identity_bundle_generated"
  | "content.copy_generated"
  | "content.published";

export type LearningEvent = {
  id: string;
  schemaVersion: 1;
  sourceSystem: string;
  eventType: LearningEventType;
  occurredAt: string;
  companyId?: string;
  accountId?: string;
  projectId?: string;
  artifactId?: string;
  publicationTaskId?: string;
  decision: Record<string, unknown>;
  outcome: Record<string, unknown>;
  metadata: Record<string, unknown>;
  createdAt: string;
};

type Statement = {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  run: (...params: unknown[]) => unknown;
};
type Database = { exec: (sql: string) => void; prepare: (sql: string) => Statement; close: () => void };

function loadDatabase(): new (filename: string) => Database {
  const builtin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (builtin as { DatabaseSync?: new (filename: string) => Database } | undefined)?.DatabaseSync ??
    (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync?: new (filename: string) => Database }).DatabaseSync;
  if (!DatabaseSync) throw new Error("node:sqlite is required for publishing operations.");
  return DatabaseSync;
}

const DatabaseSync = loadDatabase();
export const PUBLISHING_DB_PATH = process.env.PUBLISHING_DB_PATH?.trim() ||
  path.join(GENERATED_HISTORY_DIR, "publishing.sqlite");
let singleton: Database | null = null;

function db(): Database {
  if (singleton) return singleton;
  mkdirSync(path.dirname(PUBLISHING_DB_PATH), { recursive: true });
  singleton = new DatabaseSync(PUBLISHING_DB_PATH);
  singleton.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  singleton.exec(`
    CREATE TABLE IF NOT EXISTS publishing_accounts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      handle TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      vertical TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      daily_limit INTEGER NOT NULL DEFAULT 3,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(platform, handle)
    );
    CREATE TABLE IF NOT EXISTS publication_tasks (
      id TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      status TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      scheduled_at TEXT,
      packaged_at TEXT,
      published_at TEXT,
      posted_url TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(artifact_id, platform)
    );
    CREATE INDEX IF NOT EXISTS idx_publication_tasks_status ON publication_tasks(status, scheduled_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_publication_tasks_account ON publication_tasks(account_id, status, published_at);
    CREATE TABLE IF NOT EXISTS performance_snapshots (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      account_handle TEXT NOT NULL,
      snapshot_at TEXT NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      avg_watch_sec REAL,
      avg_watch_pct REAL,
      completion_rate REAL,
      likes INTEGER NOT NULL DEFAULT 0,
      comments INTEGER NOT NULL DEFAULT 0,
      shares INTEGER NOT NULL DEFAULT 0,
      saves INTEGER NOT NULL DEFAULT 0,
      profile_visits INTEGER NOT NULL DEFAULT 0,
      link_clicks INTEGER NOT NULL DEFAULT 0,
      conversions INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(task_id, snapshot_at)
    );
    CREATE INDEX IF NOT EXISTS idx_performance_artifact ON performance_snapshots(artifact_id, snapshot_at DESC);
    CREATE TABLE IF NOT EXISTS account_avatar_assets (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      file_path TEXT NOT NULL,
      href TEXT NOT NULL,
      prompt TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(account_id, content_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_account_avatar_assets_account
      ON account_avatar_assets(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS publishing_copy_assets (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      vertical TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'en',
      caption_body TEXT NOT NULL,
      hashtags_json TEXT NOT NULL,
      full_text TEXT NOT NULL,
      caption_hash TEXT NOT NULL,
      hashtag_signature TEXT NOT NULL,
      generator TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reserved',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      generated_at TEXT NOT NULL,
      used_at TEXT,
      UNIQUE(task_id),
      UNIQUE(caption_hash),
      UNIQUE(account_id, hashtag_signature)
    );
    CREATE INDEX IF NOT EXISTS idx_publishing_copy_assets_account
      ON publishing_copy_assets(account_id, generated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publishing_copy_assets_artifact
      ON publishing_copy_assets(artifact_id, generated_at DESC);
    CREATE TABLE IF NOT EXISTS publishing_asset_profiles (
      profile_key TEXT PRIMARY KEY,
      profile_label TEXT NOT NULL,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('tiktok', 'instagram', 'youtube')),
      vertical TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publishing_profile_avatar_assets (
      id TEXT PRIMARY KEY,
      profile_key TEXT NOT NULL,
      company_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      file_path TEXT NOT NULL,
      href TEXT NOT NULL,
      prompt TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(profile_key, content_hash),
      FOREIGN KEY(profile_key) REFERENCES publishing_asset_profiles(profile_key)
    );
    CREATE INDEX IF NOT EXISTS idx_publishing_profile_avatar_assets_profile
      ON publishing_profile_avatar_assets(profile_key, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_avatar_one_ready
      ON publishing_profile_avatar_assets(profile_key) WHERE status='ready';
    CREATE TABLE IF NOT EXISTS publishing_profile_copy_assets (
      id TEXT PRIMARY KEY,
      profile_key TEXT NOT NULL,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('tiktok', 'instagram', 'youtube')),
      vertical TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      generation_key TEXT NOT NULL,
      source_key TEXT NOT NULL DEFAULT '',
      source_text_hash TEXT NOT NULL,
      caption_body TEXT NOT NULL,
      hashtags_json TEXT NOT NULL,
      full_text TEXT NOT NULL,
      caption_hash TEXT NOT NULL,
      hashtag_signature TEXT NOT NULL,
      generator TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      generated_at TEXT NOT NULL,
      used_at TEXT,
      UNIQUE(caption_hash),
      UNIQUE(profile_key, hashtag_signature),
      UNIQUE(profile_key, generation_key),
      FOREIGN KEY(profile_key) REFERENCES publishing_asset_profiles(profile_key)
    );
    CREATE INDEX IF NOT EXISTS idx_publishing_profile_copy_assets_profile
      ON publishing_profile_copy_assets(profile_key, generated_at DESC);
    CREATE TABLE IF NOT EXISTS publishing_asset_generation_batches (
      batch_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('profile-bundle', 'copy')),
      payload_hash TEXT NOT NULL,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('tiktok', 'instagram', 'youtube')),
      requested_count INTEGER NOT NULL CHECK(requested_count BETWEEN 1 AND 100),
      status TEXT NOT NULL DEFAULT 'reserved'
        CHECK(status IN ('reserved', 'generating', 'completed')),
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
      lease_owner TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      last_error TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      claimed_at TEXT,
      completed_at TEXT,
      CHECK(
        (status='reserved' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL) OR
        (status='generating' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND claimed_at IS NOT NULL AND completed_at IS NULL) OR
        (status='completed' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL AND completed_at IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_publishing_asset_generation_batches_claim
      ON publishing_asset_generation_batches(status, lease_expires_at, updated_at);
    CREATE TABLE IF NOT EXISTS publishing_profile_identity_bundles (
      id TEXT PRIMARY KEY,
      batch_key TEXT NOT NULL,
      batch_ordinal INTEGER NOT NULL CHECK(batch_ordinal >= 0),
      request_key TEXT NOT NULL,
      generation_key TEXT NOT NULL,
      reservation_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reserved'
        CHECK(status IN ('reserved', 'generating', 'ready', 'failed')),
      profile_key TEXT NOT NULL,
      avatar_asset_id TEXT,
      company_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('tiktok', 'instagram', 'youtube')),
      language TEXT NOT NULL DEFAULT 'en',
      display_name TEXT NOT NULL,
      display_name_canonical TEXT NOT NULL,
      display_name_hash TEXT NOT NULL,
      bio TEXT NOT NULL,
      bio_hash TEXT NOT NULL,
      theme_key TEXT NOT NULL,
      theme_label TEXT NOT NULL DEFAULT '',
      visual_signature TEXT NOT NULL,
      visual_signature_hash TEXT NOT NULL,
      character_reference_id TEXT NOT NULL,
      character_reference_hash TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
      lease_owner TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      error TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      claimed_at TEXT,
      ready_at TEXT,
      failed_at TEXT,
      CHECK(
        (status='reserved' AND avatar_asset_id IS NULL AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL AND ready_at IS NULL AND failed_at IS NULL) OR
        (status='generating' AND avatar_asset_id IS NULL AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND claimed_at IS NOT NULL AND ready_at IS NULL AND failed_at IS NULL) OR
        (status='ready' AND avatar_asset_id IS NOT NULL AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL AND ready_at IS NOT NULL AND failed_at IS NULL) OR
        (status='failed' AND avatar_asset_id IS NULL AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL AND TRIM(COALESCE(error, '')) != '' AND ready_at IS NULL AND failed_at IS NOT NULL)
      ),
      FOREIGN KEY(profile_key) REFERENCES publishing_asset_profiles(profile_key),
      FOREIGN KEY(avatar_asset_id) REFERENCES publishing_profile_avatar_assets(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_request_unique
      ON publishing_profile_identity_bundles(request_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_generation_unique
      ON publishing_profile_identity_bundles(company_id, platform, generation_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_batch_ordinal_unique
      ON publishing_profile_identity_bundles(batch_key, batch_ordinal);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_name_unique
      ON publishing_profile_identity_bundles(company_id, platform, display_name_hash)
      WHERE status != 'failed';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_bio_unique
      ON publishing_profile_identity_bundles(company_id, platform, bio_hash)
      WHERE status != 'failed';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_profile_identity_visual_unique
      ON publishing_profile_identity_bundles(company_id, platform, visual_signature_hash)
      WHERE status != 'failed';
    CREATE INDEX IF NOT EXISTS idx_publishing_profile_identity_profile
      ON publishing_profile_identity_bundles(profile_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publishing_profile_identity_claim
      ON publishing_profile_identity_bundles(status, lease_expires_at, created_at);
    CREATE TRIGGER IF NOT EXISTS trg_publishing_profile_identity_ready_insert
    BEFORE INSERT ON publishing_profile_identity_bundles
    WHEN NEW.status='ready'
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM publishing_profile_avatar_assets avatar
        WHERE avatar.id=NEW.avatar_asset_id
          AND avatar.profile_key=NEW.profile_key
          AND avatar.company_id=NEW.company_id
          AND avatar.status='ready'
      ) THEN RAISE(ABORT, 'ready identity bundle requires a matching ready profile avatar') END;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_publishing_profile_identity_ready_update
    BEFORE UPDATE OF status, avatar_asset_id, profile_key, company_id
      ON publishing_profile_identity_bundles
    WHEN NEW.status='ready'
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM publishing_profile_avatar_assets avatar
        WHERE avatar.id=NEW.avatar_asset_id
          AND avatar.profile_key=NEW.profile_key
          AND avatar.company_id=NEW.company_id
          AND avatar.status='ready'
      ) THEN RAISE(ABORT, 'ready identity bundle requires a matching ready profile avatar') END;
    END;
    CREATE TABLE IF NOT EXISTS learning_events (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL DEFAULT 1,
      source_system TEXT NOT NULL,
      event_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      company_id TEXT,
      account_id TEXT,
      project_id TEXT,
      artifact_id TEXT,
      publication_task_id TEXT,
      decision_json TEXT NOT NULL DEFAULT '{}',
      outcome_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_learning_events_type_time
      ON learning_events(event_type, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_learning_events_content
      ON learning_events(company_id, account_id, artifact_id, occurred_at DESC);
  `);
  const taskColumns = new Set(
    singleton.prepare("PRAGMA table_info(publication_tasks)").all().map((row) => String(row.name)),
  );
  if (!taskColumns.has("copy_asset_id")) {
    singleton.exec("ALTER TABLE publication_tasks ADD COLUMN copy_asset_id TEXT;");
  }
  const profileColumns = new Set(
    singleton.prepare("PRAGMA table_info(publishing_asset_profiles)").all().map((row) => String(row.name)),
  );
  if (!profileColumns.has("profile_label")) {
    singleton.exec("ALTER TABLE publishing_asset_profiles ADD COLUMN profile_label TEXT NOT NULL DEFAULT '';");
  }
  singleton.prepare(`
    UPDATE publishing_asset_profiles
    SET profile_label=profile_key
    WHERE TRIM(profile_label)=''
  `).run();
  return singleton;
}

function json(value: unknown): Record<string, unknown> {
  try { return typeof value === "string" ? JSON.parse(value) as Record<string, unknown> : {}; } catch { return {}; }
}

function accountFromRow(row: Record<string, unknown>): PublishingAccount {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    handle: String(row.handle),
    deviceLabel: String(row.device_label ?? ""),
    vertical: String(row.vertical ?? ""),
    status: String(row.status) as PublishingAccountStatus,
    dailyLimit: Number(row.daily_limit ?? 3),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function taskFromRow(row: Record<string, unknown>, hydrate = true): PublicationTask {
  const task: PublicationTask = {
    id: String(row.id),
    artifactId: String(row.artifact_id),
    accountId: String(row.account_id),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    status: String(row.status) as PublicationStatus,
    caption: String(row.caption ?? ""),
    copyAssetId: typeof row.copy_asset_id === "string" ? row.copy_asset_id : undefined,
    scheduledAt: typeof row.scheduled_at === "string" ? row.scheduled_at : undefined,
    packagedAt: typeof row.packaged_at === "string" ? row.packaged_at : undefined,
    publishedAt: typeof row.published_at === "string" ? row.published_at : undefined,
    postedUrl: typeof row.posted_url === "string" ? row.posted_url : undefined,
    error: typeof row.error === "string" ? row.error : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  if (hydrate) {
    const account = db().prepare("SELECT * FROM publishing_accounts WHERE id=?").get(task.accountId);
    task.account = account ? accountFromRow(account) : undefined;
    task.artifact = getRenderArtifact(task.artifactId) ?? undefined;
  }
  return task;
}

function safePlatform(value: unknown): PublishingPlatform | null {
  return value === "tiktok" || value === "instagram" || value === "youtube" ? value : null;
}

function safeStatus(value: unknown): PublishingAccountStatus {
  return value === "paused" || value === "retired" ? value : "active";
}

function canonicalPublishingProfileKey(value: unknown): string {
  const profileKey = String(value ?? "").normalize("NFKC").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9:_-]{2,199}$/.test(profileKey)) {
    throw new Error("profileKey must contain 3 to 200 lowercase letters, numbers, colons, underscores, or hyphens.");
  }
  return profileKey;
}

function normalizedPublishingProfileLabel(value: unknown): string {
  const profileLabel = typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/g, " ")
    : "";
  if (profileLabel.length < 1 || profileLabel.length > 80) {
    throw new Error("profileLabel must contain 1 to 80 characters.");
  }
  return profileLabel;
}

function canonicalPublishingProfileLabel(value: unknown): string {
  return normalizedPublishingProfileLabel(value).toLowerCase().replace(/^@+/, "");
}

function normalizedPublishingCompanyId(value: unknown): string {
  const companyId = typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(companyId)) {
    throw new Error("companyId is required and must contain only letters, numbers, underscores, or hyphens.");
  }
  return companyId;
}

function normalizedPublishingVertical(value: unknown): string {
  const vertical = typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/g, " ")
    : "";
  if (!vertical || vertical.length > 160) {
    throw new Error("vertical is required and must be at most 160 characters.");
  }
  return vertical;
}

function canonicalPublishingVertical(value: unknown): string {
  return normalizedPublishingVertical(value).toLowerCase();
}

function normalizedPublishingProfileInput(input: PublishingAssetProfileInput): {
  profileKey: string;
  profileLabel: string;
  canonicalProfileLabel: string;
  companyId: string;
  platform: PublishingPlatform;
  vertical: string;
  canonicalVertical: string;
  language: string;
} {
  const profileKey = canonicalPublishingProfileKey(input.profileKey);
  const profileLabel = normalizedPublishingProfileLabel(input.profileLabel);
  const canonicalProfileLabel = canonicalPublishingProfileLabel(profileLabel);
  const companyId = normalizedPublishingCompanyId(input.companyId);
  const platform = safePlatform(input.platform);
  if (!platform) throw new Error("A valid publishing platform is required.");
  const vertical = normalizedPublishingVertical(input.vertical);
  const canonicalVertical = canonicalPublishingVertical(vertical);
  const language = (input.language?.normalize("NFKC").trim().toLowerCase() || "en");
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(language)) {
    throw new Error("language must be a short BCP 47-style language tag.");
  }
  return {
    profileKey,
    profileLabel,
    canonicalProfileLabel,
    companyId,
    platform,
    vertical,
    canonicalVertical,
    language,
  };
}

function stringArray(value: unknown): string[] {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function avatarFromRow(row: Record<string, unknown>): AccountAvatarAsset {
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    companyId: String(row.company_id),
    status: String(row.status) as AccountAvatarAsset["status"],
    filePath: String(row.file_path),
    href: String(row.href),
    prompt: String(row.prompt),
    promptVersion: String(row.prompt_version),
    promptHash: String(row.prompt_hash),
    contentHash: String(row.content_hash),
    provider: String(row.provider),
    model: String(row.model),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
  };
}

function copyFromRow(row: Record<string, unknown>): PublishingCopyAsset {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    artifactId: String(row.artifact_id),
    accountId: String(row.account_id),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    vertical: String(row.vertical ?? ""),
    language: String(row.language ?? "en"),
    captionBody: String(row.caption_body),
    hashtags: stringArray(row.hashtags_json),
    fullText: String(row.full_text),
    captionHash: String(row.caption_hash),
    hashtagSignature: String(row.hashtag_signature),
    generator: String(row.generator),
    promptVersion: String(row.prompt_version),
    status: String(row.status) as PublishingCopyAsset["status"],
    metadata: json(row.metadata_json),
    generatedAt: String(row.generated_at),
    usedAt: typeof row.used_at === "string" ? row.used_at : undefined,
  };
}

function publishingAssetProfileFromRow(row: Record<string, unknown>): PublishingAssetProfile {
  return {
    profileKey: String(row.profile_key),
    profileLabel: String(row.profile_label || row.profile_key),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    vertical: String(row.vertical),
    language: String(row.language || "en"),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function publishingProfileAvatarFromRow(row: Record<string, unknown>): PublishingProfileAvatarAsset {
  return {
    id: String(row.id),
    profileKey: String(row.profile_key),
    companyId: String(row.company_id),
    status: String(row.status) as PublishingProfileAvatarAsset["status"],
    filePath: String(row.file_path),
    href: String(row.href),
    prompt: String(row.prompt),
    promptVersion: String(row.prompt_version),
    promptHash: String(row.prompt_hash),
    contentHash: String(row.content_hash),
    provider: String(row.provider),
    model: String(row.model),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
  };
}

function publishingProfileCopyFromRow(row: Record<string, unknown>): PublishingProfileCopyAsset {
  return {
    id: String(row.id),
    profileKey: String(row.profile_key),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    vertical: String(row.vertical),
    language: String(row.language || "en"),
    generationKey: String(row.generation_key),
    sourceKey: String(row.source_key || ""),
    sourceTextHash: String(row.source_text_hash),
    captionBody: String(row.caption_body),
    hashtags: stringArray(row.hashtags_json),
    fullText: String(row.full_text),
    captionHash: String(row.caption_hash),
    hashtagSignature: String(row.hashtag_signature),
    generator: String(row.generator),
    promptVersion: String(row.prompt_version),
    status: String(row.status) as PublishingProfileCopyAsset["status"],
    metadata: json(row.metadata_json),
    generatedAt: String(row.generated_at),
    usedAt: typeof row.used_at === "string" ? row.used_at : undefined,
  };
}

function publishingProfileIdentityBundleFromRow(
  row: Record<string, unknown>,
): PublishingProfileIdentityBundle {
  const optional = (key: string) => typeof row[key] === "string" && row[key]
    ? String(row[key])
    : undefined;
  return {
    id: String(row.id),
    batchKey: String(row.batch_key),
    batchOrdinal: Number(row.batch_ordinal),
    requestKey: String(row.request_key),
    generationKey: String(row.generation_key),
    status: String(row.status) as PublishingProfileIdentityBundleStatus,
    profileKey: String(row.profile_key),
    avatarAssetId: optional("avatar_asset_id"),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    language: String(row.language || "en"),
    displayName: String(row.display_name),
    displayNameCanonical: String(row.display_name_canonical),
    displayNameHash: String(row.display_name_hash),
    bio: String(row.bio),
    bioHash: String(row.bio_hash),
    themeKey: String(row.theme_key),
    themeLabel: String(row.theme_label || ""),
    visualSignature: String(row.visual_signature),
    visualSignatureHash: String(row.visual_signature_hash),
    characterReferenceId: String(row.character_reference_id),
    characterReferenceHash: String(row.character_reference_hash),
    attemptCount: Number(row.attempt_count || 0),
    leaseOwner: optional("lease_owner"),
    leaseToken: optional("lease_token"),
    leaseExpiresAt: optional("lease_expires_at"),
    error: optional("error"),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    claimedAt: optional("claimed_at"),
    readyAt: optional("ready_at"),
    failedAt: optional("failed_at"),
  };
}

function publishingAssetGenerationBatchFromRow(
  row: Record<string, unknown>,
): PublishingAssetGenerationBatch {
  const optional = (key: string) => typeof row[key] === "string" && row[key]
    ? String(row[key])
    : undefined;
  return {
    batchKey: String(row.batch_key),
    kind: String(row.kind) as PublishingAssetGenerationBatchKind,
    payloadHash: String(row.payload_hash),
    companyId: String(row.company_id),
    platform: String(row.platform) as PublishingPlatform,
    requestedCount: Number(row.requested_count),
    status: String(row.status) as PublishingAssetGenerationBatchStatus,
    attemptCount: Number(row.attempt_count || 0),
    leaseOwner: optional("lease_owner"),
    leaseToken: optional("lease_token"),
    leaseExpiresAt: optional("lease_expires_at"),
    lastError: optional("last_error"),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    claimedAt: optional("claimed_at"),
    completedAt: optional("completed_at"),
  };
}

function learningEventFromRow(row: Record<string, unknown>): LearningEvent {
  const optional = (key: string) => typeof row[key] === "string" && row[key] ? String(row[key]) : undefined;
  return {
    id: String(row.id),
    schemaVersion: 1,
    sourceSystem: String(row.source_system),
    eventType: String(row.event_type) as LearningEventType,
    occurredAt: String(row.occurred_at),
    companyId: optional("company_id"),
    accountId: optional("account_id"),
    projectId: optional("project_id"),
    artifactId: optional("artifact_id"),
    publicationTaskId: optional("publication_task_id"),
    decision: json(row.decision_json),
    outcome: json(row.outcome_json),
    metadata: json(row.metadata_json),
    createdAt: String(row.created_at),
  };
}

export function upsertPublishingAccounts(rows: Array<{
  id?: string;
  companyId: string;
  platform: PublishingPlatform;
  handle: string;
  deviceLabel?: string;
  vertical?: string;
  status?: PublishingAccountStatus;
  dailyLimit?: number;
  metadata?: Record<string, unknown>;
}>): { imported: number; errors: string[] } {
  const errors: string[] = [];
  let imported = 0;
  const timestamp = new Date().toISOString();
  for (const [index, row] of rows.entries()) {
    const platform = safePlatform(row.platform);
    const handle = row.handle?.trim();
    const companyId = row.companyId?.trim();
    if (!platform || !handle || !companyId) {
      errors.push(`Row ${index + 1}: companyId, platform, and handle are required.`);
      continue;
    }
    const id = row.id?.trim() || `${platform}:${handle.toLowerCase()}`;
    db().prepare(`
      INSERT INTO publishing_accounts (
        id, company_id, platform, handle, device_label, vertical, status,
        daily_limit, metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(platform, handle) DO UPDATE SET
        company_id=excluded.company_id, device_label=excluded.device_label,
        vertical=excluded.vertical, status=excluded.status, daily_limit=excluded.daily_limit,
        metadata_json=excluded.metadata_json, updated_at=excluded.updated_at
    `).run(
      id, companyId, platform, handle, row.deviceLabel?.trim() ?? "", row.vertical?.trim() ?? "",
      safeStatus(row.status), Math.max(1, Math.min(20, Math.trunc(row.dailyLimit ?? 3))),
      JSON.stringify(row.metadata ?? {}), timestamp, timestamp,
    );
    imported += 1;
  }
  return { imported, errors };
}

export function listPublishingAccounts(): PublishingAccount[] {
  return db().prepare("SELECT * FROM publishing_accounts ORDER BY company_id, platform, handle").all().map(accountFromRow);
}

export function getPublishingAccount(accountId: string): PublishingAccount | null {
  const row = db().prepare("SELECT * FROM publishing_accounts WHERE id=?").get(accountId);
  return row ? accountFromRow(row) : null;
}

function validateExistingPublishingAssetProfile(
  existing: PublishingAssetProfile,
  normalized: ReturnType<typeof normalizedPublishingProfileInput>,
): PublishingAssetProfile {
  if (canonicalPublishingProfileLabel(existing.profileLabel) !== normalized.canonicalProfileLabel) {
    throw new Error(
      `Publishing asset profile ${normalized.profileKey} is already bound to a different profileLabel. ` +
      "Use its original profileLabel or create a new profileKey.",
    );
  }
  const conflictingField = (["companyId", "platform", "language"] as const)
    .find((field) => existing[field] !== normalized[field]);
  const verticalConflicts = canonicalPublishingVertical(existing.vertical) !== normalized.canonicalVertical;
  if (conflictingField || verticalConflicts) {
    const field = conflictingField || "vertical";
    throw new Error(
      `Publishing asset profile ${normalized.profileKey} is already bound to a different ${field}. ` +
      "Use a new profileKey for a different company, platform, vertical, or language.",
    );
  }
  return existing;
}

export function assertPublishingAssetProfileBinding(
  input: PublishingAssetProfileInput,
): PublishingAssetProfile | null {
  const normalized = normalizedPublishingProfileInput(input);
  const existingRow = db().prepare("SELECT * FROM publishing_asset_profiles WHERE profile_key=?")
    .get(normalized.profileKey);
  return existingRow
    ? validateExistingPublishingAssetProfile(publishingAssetProfileFromRow(existingRow), normalized)
    : null;
}

function ensurePublishingAssetProfileInDatabase(
  database: Database,
  normalized: ReturnType<typeof normalizedPublishingProfileInput>,
): PublishingAssetProfile {
  const existingRow = database.prepare("SELECT * FROM publishing_asset_profiles WHERE profile_key=?")
    .get(normalized.profileKey);
  if (existingRow) {
    return validateExistingPublishingAssetProfile(
      publishingAssetProfileFromRow(existingRow),
      normalized,
    );
  }
  const timestamp = new Date().toISOString();
  database.prepare(`
    INSERT INTO publishing_asset_profiles (
      profile_key, profile_label, company_id, platform, vertical, language, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    normalized.profileKey,
    normalized.profileLabel,
    normalized.companyId,
    normalized.platform,
    normalized.vertical,
    normalized.language,
    timestamp,
    timestamp,
  );
  const created = database.prepare("SELECT * FROM publishing_asset_profiles WHERE profile_key=?")
    .get(normalized.profileKey);
  if (!created) throw new Error("Publishing asset profile could not be stored.");
  return publishingAssetProfileFromRow(created);
}

export function ensurePublishingAssetProfile(input: PublishingAssetProfileInput): PublishingAssetProfile {
  const normalized = normalizedPublishingProfileInput(input);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const profile = ensurePublishingAssetProfileInDatabase(database, normalized);
    database.exec("COMMIT;");
    return profile;
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function getPublishingAssetProfile(profileKey: string): PublishingAssetProfile | null {
  const canonical = canonicalPublishingProfileKey(profileKey);
  const row = db().prepare("SELECT * FROM publishing_asset_profiles WHERE profile_key=?").get(canonical);
  return row ? publishingAssetProfileFromRow(row) : null;
}

export function listPublishingAssetProfiles(options: {
  companyId?: string;
  platform?: PublishingPlatform;
  limit?: number;
} = {}): PublishingAssetProfile[] {
  const limit = Math.max(1, Math.min(1000, options.limit ?? 300));
  const companyId = options.companyId === undefined
    ? null
    : normalizedPublishingCompanyId(options.companyId);
  const resolvedPlatform = options.platform === undefined ? null : safePlatform(options.platform);
  if (options.platform !== undefined && !resolvedPlatform) {
    throw new Error("A valid publishing platform is required.");
  }
  const rows = companyId && resolvedPlatform
    ? db().prepare(`
        SELECT * FROM publishing_asset_profiles
        WHERE company_id=? AND platform=?
        ORDER BY created_at DESC, profile_label COLLATE NOCASE, profile_key LIMIT ?
      `).all(companyId, resolvedPlatform, limit)
    : companyId
      ? db().prepare(`
          SELECT * FROM publishing_asset_profiles
          WHERE company_id=?
          ORDER BY created_at DESC, profile_label COLLATE NOCASE, profile_key LIMIT ?
        `).all(companyId, limit)
      : resolvedPlatform
        ? db().prepare(`
            SELECT * FROM publishing_asset_profiles
            WHERE platform=?
            ORDER BY created_at DESC, profile_label COLLATE NOCASE, profile_key LIMIT ?
          `).all(resolvedPlatform, limit)
        : db().prepare(`
            SELECT * FROM publishing_asset_profiles
            ORDER BY created_at DESC, profile_label COLLATE NOCASE, profile_key LIMIT ?
          `).all(limit);
  return rows.map(publishingAssetProfileFromRow);
}

export function listPublicationTasks(options: { status?: PublicationStatus; limit?: number } = {}): PublicationTask[] {
  const rows = options.status
    ? db().prepare("SELECT * FROM publication_tasks WHERE status=? ORDER BY created_at DESC LIMIT ?")
      .all(options.status, Math.max(1, Math.min(500, options.limit ?? 200)))
    : db().prepare("SELECT * FROM publication_tasks ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(500, options.limit ?? 200)));
  return rows.map((row) => taskFromRow(row));
}

export function getPublicationTask(taskId: string): PublicationTask | null {
  const row = db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(taskId);
  return row ? taskFromRow(row) : null;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizePublishingCaption(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalizePublishingHashtags(values: string[]): string[] {
  const stopwords = new Set([
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have",
    "how", "in", "is", "it", "of", "on", "or", "that", "the", "this", "to", "was",
    "what", "when", "where", "which", "who", "why", "will", "with", "you", "your",
  ]);
  return Array.from(new Set(values.flatMap((value) => {
    const normalized = value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_#]/gu, "");
    const body = normalized.replace(/^#+/, "");
    return body && !stopwords.has(body) ? [`#${body}`] : [];
  })));
}

export function publishingHashtagOverlap(left: string[], right: string[]): number {
  const leftSet = new Set(normalizePublishingHashtags(left));
  const rightSet = new Set(normalizePublishingHashtags(right));
  const union = new Set([...leftSet, ...rightSet]);
  if (union.size === 0) return 0;
  let intersection = 0;
  for (const tag of leftSet) if (rightSet.has(tag)) intersection += 1;
  return intersection / union.size;
}

export function listAccountAvatars(options: { accountId?: string; limit?: number } = {}): AccountAvatarAsset[] {
  const limit = Math.max(1, Math.min(1000, options.limit ?? 300));
  const rows = options.accountId
    ? db().prepare("SELECT * FROM account_avatar_assets WHERE account_id=? ORDER BY created_at DESC LIMIT ?")
      .all(options.accountId, limit)
    : db().prepare("SELECT * FROM account_avatar_assets ORDER BY created_at DESC LIMIT ?").all(limit);
  return rows.map(avatarFromRow);
}

export function registerAccountAvatar(input: {
  accountId: string;
  filePath: string;
  href: string;
  prompt: string;
  promptVersion: string;
  content: Buffer;
  provider: string;
  model: string;
  metadata?: Record<string, unknown>;
}): AccountAvatarAsset {
  const account = getPublishingAccount(input.accountId);
  if (!account) throw new Error(`Publishing account not found: ${input.accountId}`);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const promptHash = sha256(input.prompt);
  const contentHash = sha256(input.content);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare("UPDATE account_avatar_assets SET status='superseded' WHERE account_id=? AND status='ready'")
      .run(account.id);
    database.prepare(`
      INSERT INTO account_avatar_assets (
        id, account_id, company_id, status, file_path, href, prompt, prompt_version,
        prompt_hash, content_hash, provider, model, metadata_json, created_at
      ) VALUES (?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, account.id, account.companyId, input.filePath, input.href, input.prompt,
      input.promptVersion, promptHash, contentHash, input.provider, input.model,
      JSON.stringify(input.metadata ?? {}), createdAt,
    );
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  createLearningEvent({
    sourceSystem: "parkourforge",
    eventType: "account.avatar_generated",
    occurredAt: createdAt,
    companyId: account.companyId,
    accountId: account.id,
    decision: {
      avatarAssetId: id,
      promptVersion: input.promptVersion,
      characterReferenceId: input.metadata?.characterReferenceId,
      characterKind: input.metadata?.characterKind,
      brandLockMode: input.metadata?.brandLockMode,
    },
    metadata: {
      provider: input.provider,
      model: input.model,
      promptHash,
      contentHash,
      characterReferenceHash: input.metadata?.characterReferenceHash,
    },
  });
  return avatarFromRow(database.prepare("SELECT * FROM account_avatar_assets WHERE id=?").get(id)!);
}

export function listPublishingCopyAssets(options: {
  accountId?: string;
  taskId?: string;
  limit?: number;
} = {}): PublishingCopyAsset[] {
  const limit = Math.max(1, Math.min(5000, options.limit ?? 500));
  const rows = options.taskId
    ? db().prepare("SELECT * FROM publishing_copy_assets WHERE task_id=? ORDER BY generated_at DESC LIMIT ?")
      .all(options.taskId, limit)
    : options.accountId
      ? db().prepare("SELECT * FROM publishing_copy_assets WHERE account_id=? ORDER BY generated_at DESC LIMIT ?")
        .all(options.accountId, limit)
      : db().prepare("SELECT * FROM publishing_copy_assets ORDER BY generated_at DESC LIMIT ?").all(limit);
  return rows.map(copyFromRow);
}

export function publishingCopyConflicts(input: {
  accountId: string;
  captionBody: string;
  hashtags: string[];
  recentLimit?: number;
}): {
  duplicateCaption: boolean;
  duplicateHashtagSet: boolean;
  maxRecentAccountOverlap: number;
} {
  const captionHash = sha256(normalizePublishingCaption(input.captionBody));
  const hashtags = normalizePublishingHashtags(input.hashtags);
  const hashtagSignature = sha256([...hashtags].sort().join(" "));
  const duplicateCaption = Boolean(
    db().prepare("SELECT 1 AS found FROM publishing_copy_assets WHERE caption_hash=? LIMIT 1").get(captionHash),
  );
  const duplicateHashtagSet = Boolean(
    db().prepare("SELECT 1 AS found FROM publishing_copy_assets WHERE account_id=? AND hashtag_signature=? LIMIT 1")
      .get(input.accountId, hashtagSignature),
  );
  const recent = listPublishingCopyAssets({ accountId: input.accountId, limit: input.recentLimit ?? 30 });
  const maxRecentAccountOverlap = recent.reduce(
    (maximum, asset) => Math.max(maximum, publishingHashtagOverlap(hashtags, asset.hashtags)),
    0,
  );
  return { duplicateCaption, duplicateHashtagSet, maxRecentAccountOverlap };
}

export function reservePublishingCopyAsset(input: {
  taskId: string;
  vertical: string;
  language?: string;
  captionBody: string;
  hashtags: string[];
  generator: string;
  promptVersion: string;
  metadata?: Record<string, unknown>;
}): PublishingCopyAsset {
  const task = getPublicationTask(input.taskId);
  if (!task) throw new Error(`Publication task not found: ${input.taskId}`);
  const existing = listPublishingCopyAssets({ taskId: task.id, limit: 1 })[0];
  if (existing) return existing;
  const captionBody = input.captionBody.trim().replace(/#[\p{L}\p{N}_]+/gu, "").trim();
  const normalizedCaption = normalizePublishingCaption(captionBody);
  if (normalizedCaption.length < 12) throw new Error("Generated caption is too short to reserve.");
  const hashtags = normalizePublishingHashtags(input.hashtags);
  if (hashtags.length < 3 || hashtags.length > 15) {
    throw new Error("Generated publishing copy must contain 3 to 15 unique hashtags.");
  }
  const conflicts = publishingCopyConflicts({ accountId: task.accountId, captionBody, hashtags });
  if (conflicts.duplicateCaption) throw new Error("Generated caption duplicates existing network history.");
  if (conflicts.duplicateHashtagSet) throw new Error("Generated hashtag set duplicates this account's history.");
  if (conflicts.maxRecentAccountOverlap > 0.7) {
    throw new Error("Generated hashtag set overlaps more than 70% with this account's recent history.");
  }
  const id = crypto.randomUUID();
  const generatedAt = new Date().toISOString();
  const captionHash = sha256(normalizedCaption);
  const hashtagSignature = sha256([...hashtags].sort().join(" "));
  const fullText = `${captionBody}\n\n${hashtags.join(" ")}`;
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`
      INSERT INTO publishing_copy_assets (
        id, task_id, artifact_id, account_id, company_id, platform, vertical, language,
        caption_body, hashtags_json, full_text, caption_hash, hashtag_signature,
        generator, prompt_version, status, metadata_json, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)
    `).run(
      id, task.id, task.artifactId, task.accountId, task.companyId, task.platform,
      input.vertical.trim(), input.language?.trim() || "en", captionBody, JSON.stringify(hashtags),
      fullText, captionHash, hashtagSignature, input.generator, input.promptVersion,
      JSON.stringify(input.metadata ?? {}), generatedAt,
    );
    database.prepare("UPDATE publication_tasks SET caption=?, copy_asset_id=?, updated_at=? WHERE id=?")
      .run(fullText, id, generatedAt, task.id);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  createLearningEvent({
    sourceSystem: "parkourforge",
    eventType: "content.copy_generated",
    occurredAt: generatedAt,
    companyId: task.companyId,
    accountId: task.accountId,
    artifactId: task.artifactId,
    publicationTaskId: task.id,
    decision: {
      copyAssetId: id,
      promptVersion: input.promptVersion,
      vertical: input.vertical,
      language: input.language?.trim() || "en",
      hashtags,
    },
    metadata: { generator: input.generator, captionHash, hashtagSignature },
  });
  return copyFromRow(database.prepare("SELECT * FROM publishing_copy_assets WHERE id=?").get(id)!);
}

export function listPublishingProfileAvatars(options: {
  profileKey?: string;
  limit?: number;
} = {}): PublishingProfileAvatarAsset[] {
  const limit = Math.max(1, Math.min(1000, options.limit ?? 300));
  const rows = options.profileKey
    ? db().prepare(`
        SELECT * FROM publishing_profile_avatar_assets
        WHERE profile_key=? ORDER BY created_at DESC LIMIT ?
      `).all(canonicalPublishingProfileKey(options.profileKey), limit)
    : db().prepare("SELECT * FROM publishing_profile_avatar_assets ORDER BY created_at DESC LIMIT ?")
      .all(limit);
  return rows.map(publishingProfileAvatarFromRow);
}

export function getPublishingProfileAvatar(avatarId: string): PublishingProfileAvatarAsset | null {
  const row = db().prepare("SELECT * FROM publishing_profile_avatar_assets WHERE id=?").get(avatarId);
  return row ? publishingProfileAvatarFromRow(row) : null;
}

export const getPublishingProfileAvatarAsset = getPublishingProfileAvatar;

export function registerPublishingProfileAvatar(input: PublishingAssetProfileInput & {
  filePath: string;
  href: string;
  prompt: string;
  promptVersion: string;
  content: Buffer;
  provider: string;
  model: string;
  metadata?: Record<string, unknown>;
}): PublishingProfileAvatarAsset {
  const profile = ensurePublishingAssetProfile(input);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const promptHash = sha256(input.prompt);
  const contentHash = sha256(input.content);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`
      UPDATE publishing_profile_avatar_assets
      SET status='superseded' WHERE profile_key=? AND status='ready'
    `).run(profile.profileKey);
    database.prepare(`
      INSERT INTO publishing_profile_avatar_assets (
        id, profile_key, company_id, status, file_path, href, prompt, prompt_version,
        prompt_hash, content_hash, provider, model, metadata_json, created_at
      ) VALUES (?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      profile.profileKey,
      profile.companyId,
      input.filePath,
      input.href,
      input.prompt,
      input.promptVersion,
      promptHash,
      contentHash,
      input.provider,
      input.model,
      JSON.stringify(input.metadata ?? {}),
      createdAt,
    );
    createLearningEvent({
      sourceSystem: "parkourforge",
      eventType: "account.avatar_generated",
      occurredAt: createdAt,
      companyId: profile.companyId,
      decision: {
        avatarAssetId: id,
        profileKey: profile.profileKey,
        promptVersion: input.promptVersion,
        characterReferenceId: input.metadata?.characterReferenceId,
        characterKind: input.metadata?.characterKind,
        brandLockMode: input.metadata?.brandLockMode,
      },
      metadata: {
        provider: input.provider,
        model: input.model,
        promptHash,
        contentHash,
        characterReferenceHash: input.metadata?.characterReferenceHash,
      },
    });
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  const row = database.prepare("SELECT * FROM publishing_profile_avatar_assets WHERE id=?").get(id);
  if (!row) throw new Error("Publishing profile avatar could not be stored.");
  return publishingProfileAvatarFromRow(row);
}

export type PublishingProfileIdentityBundleReservationInput = PublishingAssetProfileInput & {
  batchKey: string;
  batchOrdinal: number;
  requestKey: string;
  generationKey: string;
  displayName: string;
  bio: string;
  themeKey: string;
  themeLabel?: string;
  visualSignature: string;
  characterReferenceId: string;
  characterReferenceHash?: string;
  metadata?: Record<string, unknown>;
};

function normalizedIdentityText(
  value: unknown,
  label: string,
  maximumLength: number,
): string {
  const normalized = typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/gu, " ")
    : "";
  if (!normalized || normalized.length > maximumLength) {
    throw new Error(`${label} is required and must be at most ${maximumLength} characters.`);
  }
  return normalized;
}

function canonicalIdentityText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function normalizedIdentityKey(
  value: unknown,
  label: string,
  minimumLength = 8,
  maximumLength = 200,
): string {
  const key = typeof value === "string" ? value.normalize("NFKC").trim() : "";
  const pattern = /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/;
  if (key.length < minimumLength || key.length > maximumLength || !pattern.test(key)) {
    throw new Error(
      `${label} must contain ${minimumLength} to ${maximumLength} letters, numbers, colons, dots, underscores, or hyphens.`,
    );
  }
  return key;
}

function identityTimestamp(value: string | undefined): string {
  const parsed = value?.trim() || new Date().toISOString();
  if (!Number.isFinite(Date.parse(parsed))) throw new Error("now must be an ISO date-time.");
  return new Date(parsed).toISOString();
}

function identityMetadataJson(value: Record<string, unknown> | undefined): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(value ?? {});
  } catch {
    throw new Error("Identity bundle metadata must be JSON serializable.");
  }
  if (serialized.length > 50_000) {
    throw new Error("Identity bundle metadata must be at most 50,000 serialized characters.");
  }
  return serialized;
}

function identityReservation(input: PublishingProfileIdentityBundleReservationInput) {
  const profile = normalizedPublishingProfileInput(input);
  const batchKey = normalizedIdentityKey(input.batchKey, "batchKey");
  const requestKey = normalizedIdentityKey(input.requestKey, "requestKey");
  const generationKey = normalizedIdentityKey(input.generationKey, "generationKey");
  const batchOrdinal = Number(input.batchOrdinal);
  if (!Number.isSafeInteger(batchOrdinal) || batchOrdinal < 0 || batchOrdinal > 9999) {
    throw new Error("batchOrdinal must be an integer from 0 to 9999.");
  }
  const displayName = normalizedIdentityText(input.displayName, "displayName", 80);
  const displayNameCanonical = canonicalIdentityText(displayName);
  const bio = normalizedIdentityText(input.bio, "bio", 500);
  const themeKey = normalizedIdentityKey(input.themeKey, "themeKey", 1, 120).toLowerCase();
  const themeLabel = input.themeLabel === undefined
    ? themeKey
    : normalizedIdentityText(input.themeLabel, "themeLabel", 160);
  const visualSignature = normalizedIdentityText(input.visualSignature, "visualSignature", 2_000);
  const characterReferenceId = normalizedIdentityKey(
    input.characterReferenceId,
    "characterReferenceId",
    1,
    200,
  );
  const characterReferenceHash = input.characterReferenceHash === undefined
    ? sha256(characterReferenceId)
    : normalizedIdentityKey(input.characterReferenceHash, "characterReferenceHash", 8, 200)
      .toLowerCase();
  const displayNameHash = sha256(displayNameCanonical);
  const bioHash = sha256(canonicalIdentityText(bio));
  const visualSignatureHash = sha256(canonicalIdentityText(visualSignature));
  const reservationHash = sha256(JSON.stringify([
    batchKey,
    batchOrdinal,
    generationKey,
    profile.profileKey,
    profile.canonicalProfileLabel,
    profile.companyId,
    profile.platform,
    profile.canonicalVertical,
    profile.language,
    displayNameCanonical,
    bioHash,
    themeKey,
    canonicalIdentityText(themeLabel),
    visualSignatureHash,
    characterReferenceId,
    characterReferenceHash,
  ]));
  return {
    profile,
    batchKey,
    batchOrdinal,
    requestKey,
    generationKey,
    displayName,
    displayNameCanonical,
    displayNameHash,
    bio,
    bioHash,
    themeKey,
    themeLabel,
    visualSignature,
    visualSignatureHash,
    characterReferenceId,
    characterReferenceHash,
    reservationHash,
    metadataJson: identityMetadataJson(input.metadata),
  };
}

function existingIdentityRequest(
  database: Database,
  requestKey: string,
  reservationHash: string,
): PublishingProfileIdentityBundle | null {
  const row = database.prepare(`
    SELECT * FROM publishing_profile_identity_bundles WHERE request_key=? LIMIT 1
  `).get(requestKey);
  if (!row) return null;
  if (String(row.reservation_hash) !== reservationHash) {
    throw new Error("requestKey is already bound to a different identity bundle payload.");
  }
  return publishingProfileIdentityBundleFromRow(row);
}

/**
 * Atomically reserves one identity and visual slot. Model/image calls must happen
 * only after this function returns; no database transaction remains open.
 */
export function reservePublishingProfileIdentityBundle(
  input: PublishingProfileIdentityBundleReservationInput,
): PublishingProfileIdentityBundle {
  const normalized = identityReservation(input);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const repeated = existingIdentityRequest(
      database,
      normalized.requestKey,
      normalized.reservationHash,
    );
    if (repeated) {
      database.exec("COMMIT;");
      return repeated;
    }

    const profile = ensurePublishingAssetProfileInDatabase(database, normalized.profile);
    const batchConflict = database.prepare(`
      SELECT request_key FROM publishing_profile_identity_bundles
      WHERE batch_key=? AND batch_ordinal=? LIMIT 1
    `).get(normalized.batchKey, normalized.batchOrdinal);
    if (batchConflict) {
      throw new Error("batchKey and batchOrdinal are already reserved by another request.");
    }
    const generationConflict = database.prepare(`
      SELECT request_key FROM publishing_profile_identity_bundles
      WHERE company_id=? AND platform=? AND generation_key=? LIMIT 1
    `).get(profile.companyId, profile.platform, normalized.generationKey);
    if (generationConflict) {
      throw new Error("generationKey is already reserved by another request for this company and platform.");
    }
    const duplicateName = database.prepare(`
      SELECT request_key FROM publishing_profile_identity_bundles
      WHERE company_id=? AND platform=? AND display_name_hash=? AND status!='failed' LIMIT 1
    `).get(profile.companyId, profile.platform, normalized.displayNameHash);
    if (duplicateName) {
      throw new Error("displayName duplicates an active identity for this company and platform.");
    }
    const duplicateBio = database.prepare(`
      SELECT request_key FROM publishing_profile_identity_bundles
      WHERE company_id=? AND platform=? AND bio_hash=? AND status!='failed' LIMIT 1
    `).get(profile.companyId, profile.platform, normalized.bioHash);
    if (duplicateBio) {
      throw new Error("bio duplicates an active identity for this company and platform.");
    }
    const duplicateVisual = database.prepare(`
      SELECT request_key FROM publishing_profile_identity_bundles
      WHERE company_id=? AND platform=? AND visual_signature_hash=? AND status!='failed' LIMIT 1
    `).get(profile.companyId, profile.platform, normalized.visualSignatureHash);
    if (duplicateVisual) {
      throw new Error("visualSignature duplicates an active identity for this company and platform.");
    }

    const id = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    database.prepare(`
      INSERT INTO publishing_profile_identity_bundles (
        id, batch_key, batch_ordinal, request_key, generation_key, reservation_hash,
        status, profile_key, company_id, platform, language, display_name,
        display_name_canonical, display_name_hash, bio, bio_hash, theme_key,
        theme_label, visual_signature, visual_signature_hash,
        character_reference_id, character_reference_hash, metadata_json,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).run(
      id,
      normalized.batchKey,
      normalized.batchOrdinal,
      normalized.requestKey,
      normalized.generationKey,
      normalized.reservationHash,
      profile.profileKey,
      profile.companyId,
      profile.platform,
      profile.language,
      normalized.displayName,
      normalized.displayNameCanonical,
      normalized.displayNameHash,
      normalized.bio,
      normalized.bioHash,
      normalized.themeKey,
      normalized.themeLabel,
      normalized.visualSignature,
      normalized.visualSignatureHash,
      normalized.characterReferenceId,
      normalized.characterReferenceHash,
      normalized.metadataJson,
      timestamp,
      timestamp,
    );
    const stored = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(id);
    if (!stored) throw new Error("Publishing profile identity bundle could not be reserved.");
    database.exec("COMMIT;");
    return publishingProfileIdentityBundleFromRow(stored);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

function identityLeaseDuration(value: number | undefined): number {
  const leaseMs = value ?? 5 * 60 * 1_000;
  if (!Number.isFinite(leaseMs)) throw new Error("leaseMs must be a finite number.");
  return Math.max(1_000, Math.min(60 * 60 * 1_000, Math.trunc(leaseMs)));
}

export function reservePublishingAssetGenerationBatch(input: {
  batchKey: string;
  kind: PublishingAssetGenerationBatchKind;
  payloadHash: string;
  companyId: string;
  platform: PublishingPlatform;
  requestedCount: number;
  metadata?: Record<string, unknown>;
}): PublishingAssetGenerationBatch {
  const batchKey = normalizedIdentityKey(input.batchKey, "batchKey");
  if (input.kind !== "profile-bundle" && input.kind !== "copy") {
    throw new Error("A valid publishing asset generation batch kind is required.");
  }
  const payloadHash = input.payloadHash.normalize("NFKC").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(payloadHash)) {
    throw new Error("payloadHash must be a 64-character SHA-256 hex digest.");
  }
  const companyId = normalizedPublishingCompanyId(input.companyId);
  const platform = safePlatform(input.platform);
  if (!platform) throw new Error("A valid publishing platform is required.");
  const requestedCount = Number(input.requestedCount);
  if (!Number.isSafeInteger(requestedCount) || requestedCount < 1 || requestedCount > 100) {
    throw new Error("requestedCount must be an integer from 1 to 100.");
  }
  const metadataJson = identityMetadataJson(input.metadata);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const existingRow = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (existingRow) {
      const existing = publishingAssetGenerationBatchFromRow(existingRow);
      if (
        existing.kind !== input.kind ||
        existing.payloadHash !== payloadHash ||
        existing.companyId !== companyId ||
        existing.platform !== platform ||
        existing.requestedCount !== requestedCount
      ) {
        throw new Error("requestKey is already bound to a different publishing asset batch payload.");
      }
      database.exec("COMMIT;");
      return existing;
    }
    const timestamp = new Date().toISOString();
    database.prepare(`
      INSERT INTO publishing_asset_generation_batches (
        batch_key, kind, payload_hash, company_id, platform, requested_count,
        status, metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)
    `).run(
      batchKey,
      input.kind,
      payloadHash,
      companyId,
      platform,
      requestedCount,
      metadataJson,
      timestamp,
      timestamp,
    );
    const stored = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (!stored) throw new Error("Publishing asset generation batch reservation was lost.");
    database.exec("COMMIT;");
    return publishingAssetGenerationBatchFromRow(stored);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function claimPublishingAssetGenerationBatch(input: {
  batchKey: string;
  workerId: string;
  leaseMs?: number;
  now?: string;
}): PublishingAssetGenerationBatch | null {
  const batchKey = normalizedIdentityKey(input.batchKey, "batchKey");
  const workerId = normalizedIdentityKey(input.workerId, "workerId", 3, 200);
  const timestamp = identityTimestamp(input.now);
  const leaseExpiresAt = new Date(
    Date.parse(timestamp) + identityLeaseDuration(input.leaseMs),
  ).toISOString();
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const row = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (!row) throw new Error("Publishing asset generation batch was not found.");
    const current = publishingAssetGenerationBatchFromRow(row);
    if (current.status === "completed") {
      database.exec("COMMIT;");
      return null;
    }
    const activeLease = current.status === "generating" &&
      current.leaseExpiresAt !== undefined && current.leaseExpiresAt > timestamp;
    if (activeLease && current.leaseOwner !== workerId) {
      database.exec("COMMIT;");
      return null;
    }
    if (activeLease && current.leaseOwner === workerId && current.leaseToken) {
      database.prepare(`
        UPDATE publishing_asset_generation_batches
        SET lease_expires_at=?, updated_at=?
        WHERE batch_key=? AND status='generating' AND lease_owner=? AND lease_token=?
      `).run(leaseExpiresAt, timestamp, batchKey, workerId, current.leaseToken);
    } else {
      database.prepare(`
        UPDATE publishing_asset_generation_batches
        SET status='generating', attempt_count=attempt_count+1,
            lease_owner=?, lease_token=?, lease_expires_at=?, claimed_at=?,
            updated_at=?, last_error=NULL, completed_at=NULL
        WHERE batch_key=?
      `).run(workerId, crypto.randomUUID(), leaseExpiresAt, timestamp, timestamp, batchKey);
    }
    const claimed = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (!claimed) throw new Error("Publishing asset generation batch claim was lost.");
    database.exec("COMMIT;");
    return publishingAssetGenerationBatchFromRow(claimed);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function finishPublishingAssetGenerationBatch(input: {
  batchKey: string;
  workerId: string;
  leaseToken: string;
  completed: boolean;
  error?: string;
  metadata?: Record<string, unknown>;
  now?: string;
}): PublishingAssetGenerationBatch {
  const batchKey = normalizedIdentityKey(input.batchKey, "batchKey");
  const workerId = normalizedIdentityKey(input.workerId, "workerId", 3, 200);
  const leaseToken = normalizedIdentityKey(input.leaseToken, "leaseToken", 8, 200);
  const timestamp = identityTimestamp(input.now);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const row = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (!row) throw new Error("Publishing asset generation batch was not found.");
    const current = publishingAssetGenerationBatchFromRow(row);
    if (current.status === "completed") {
      if (!input.completed) throw new Error("Completed publishing asset generation batch cannot be reopened.");
      database.exec("COMMIT;");
      return current;
    }
    if (
      current.status !== "generating" ||
      current.leaseOwner !== workerId ||
      current.leaseToken !== leaseToken ||
      !current.leaseExpiresAt ||
      current.leaseExpiresAt <= timestamp
    ) {
      throw new Error("Publishing asset generation batch lease is invalid or expired.");
    }
    const finalMetadata = {
      ...current.metadata,
      ...(input.metadata ?? {}),
    };
    const lastError = input.error?.normalize("NFKC").trim().slice(0, 2_000) || null;
    database.prepare(`
      UPDATE publishing_asset_generation_batches
      SET status=?, lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL,
          last_error=?, metadata_json=?, updated_at=?, completed_at=?
      WHERE batch_key=?
    `).run(
      input.completed ? "completed" : "reserved",
      lastError,
      identityMetadataJson(finalMetadata),
      timestamp,
      input.completed ? timestamp : null,
      batchKey,
    );
    const finished = database.prepare(`
      SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
    `).get(batchKey);
    if (!finished) throw new Error("Publishing asset generation batch finish was lost.");
    database.exec("COMMIT;");
    return publishingAssetGenerationBatchFromRow(finished);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function getPublishingAssetGenerationBatch(
  batchKey: string,
): PublishingAssetGenerationBatch | null {
  const key = normalizedIdentityKey(batchKey, "batchKey");
  const row = db().prepare(`
    SELECT * FROM publishing_asset_generation_batches WHERE batch_key=?
  `).get(key);
  return row ? publishingAssetGenerationBatchFromRow(row) : null;
}

export function claimPublishingProfileIdentityBundle(input: {
  bundleId: string;
  workerId: string;
  leaseMs?: number;
  now?: string;
}): PublishingProfileIdentityBundle | null {
  const bundleId = normalizedIdentityKey(input.bundleId, "bundleId", 8, 200);
  const workerId = normalizedIdentityKey(input.workerId, "workerId", 3, 200);
  const timestamp = identityTimestamp(input.now);
  const leaseExpiresAt = new Date(
    Date.parse(timestamp) + identityLeaseDuration(input.leaseMs),
  ).toISOString();
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const row = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!row) {
      database.exec("COMMIT;");
      return null;
    }
    const current = publishingProfileIdentityBundleFromRow(row);
    if (current.status === "ready" || current.status === "failed") {
      database.exec("COMMIT;");
      return null;
    }
    const activeLease = current.status === "generating" &&
      current.leaseExpiresAt !== undefined && current.leaseExpiresAt > timestamp;
    if (activeLease && current.leaseOwner !== workerId) {
      database.exec("COMMIT;");
      return null;
    }
    if (activeLease && current.leaseOwner === workerId && current.leaseToken) {
      database.prepare(`
        UPDATE publishing_profile_identity_bundles
        SET lease_expires_at=?, updated_at=?
        WHERE id=? AND status='generating' AND lease_owner=? AND lease_token=?
      `).run(leaseExpiresAt, timestamp, bundleId, workerId, current.leaseToken);
    } else {
      const leaseToken = crypto.randomUUID();
      database.prepare(`
        UPDATE publishing_profile_identity_bundles
        SET status='generating', attempt_count=attempt_count+1,
            lease_owner=?, lease_token=?, lease_expires_at=?,
            claimed_at=?, updated_at=?, error=NULL
        WHERE id=?
      `).run(workerId, leaseToken, leaseExpiresAt, timestamp, timestamp, bundleId);
    }
    const claimed = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!claimed) throw new Error("Publishing profile identity bundle claim was lost.");
    database.exec("COMMIT;");
    return publishingProfileIdentityBundleFromRow(claimed);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

function assertIdentityLease(
  bundle: PublishingProfileIdentityBundle,
  input: { workerId: string; leaseToken: string; now?: string },
): string {
  const workerId = normalizedIdentityKey(input.workerId, "workerId", 3, 200);
  const leaseToken = normalizedIdentityKey(input.leaseToken, "leaseToken", 8, 200);
  const timestamp = identityTimestamp(input.now);
  if (bundle.status !== "generating") {
    throw new Error("Identity bundle must be generating before it can be completed.");
  }
  if (bundle.leaseOwner !== workerId || bundle.leaseToken !== leaseToken) {
    throw new Error("Identity bundle lease is owned by another worker or token.");
  }
  if (!bundle.leaseExpiresAt || bundle.leaseExpiresAt <= timestamp) {
    throw new Error("Identity bundle lease has expired; claim it again before completing it.");
  }
  return timestamp;
}

export function finalizePublishingProfileIdentityBundle(input: {
  bundleId: string;
  workerId: string;
  leaseToken: string;
  avatarAssetId: string;
  metadata?: Record<string, unknown>;
  now?: string;
}): PublishingProfileIdentityBundle {
  const bundleId = normalizedIdentityKey(input.bundleId, "bundleId", 8, 200);
  const avatarAssetId = normalizedIdentityKey(input.avatarAssetId, "avatarAssetId", 8, 200);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const row = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!row) throw new Error("Publishing profile identity bundle was not found.");
    const bundle = publishingProfileIdentityBundleFromRow(row);
    if (bundle.status === "ready") {
      if (bundle.avatarAssetId !== avatarAssetId) {
        throw new Error("Ready identity bundle is already bound to a different avatar asset.");
      }
      database.exec("COMMIT;");
      return bundle;
    }
    const timestamp = assertIdentityLease(bundle, input);
    const avatarRow = database.prepare(`
      SELECT * FROM publishing_profile_avatar_assets WHERE id=?
    `).get(avatarAssetId);
    if (!avatarRow) throw new Error("Avatar asset was not found for identity bundle finalization.");
    const avatar = publishingProfileAvatarFromRow(avatarRow);
    if (
      avatar.profileKey !== bundle.profileKey ||
      avatar.companyId !== bundle.companyId ||
      avatar.status !== "ready"
    ) {
      throw new Error("Avatar asset must be ready and belong to the identity bundle profile and company.");
    }
    if (
      avatar.metadata.characterReferenceId !== bundle.characterReferenceId ||
      avatar.metadata.characterReferenceHash !== bundle.characterReferenceHash
    ) {
      throw new Error("Avatar asset character reference id and hash must match the reserved identity bundle.");
    }
    const finalMetadata: Record<string, unknown> = {
      ...bundle.metadata,
      ...(input.metadata ?? {}),
    };
    const metadataJson = identityMetadataJson(finalMetadata);
    database.prepare(`
      UPDATE publishing_profile_identity_bundles
      SET status='ready', avatar_asset_id=?, lease_owner=NULL, lease_token=NULL,
          lease_expires_at=NULL, error=NULL, metadata_json=?, ready_at=?, updated_at=?
      WHERE id=?
    `).run(avatarAssetId, metadataJson, timestamp, timestamp, bundleId);
    const finalized = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!finalized) throw new Error("Publishing profile identity bundle finalization was lost.");
    createLearningEvent({
      id: `profile-bundle-generated:${bundle.id}`,
      sourceSystem: "parkourforge",
      eventType: "profile.identity_bundle_generated",
      occurredAt: timestamp,
      companyId: bundle.companyId,
      decision: {
        bundleId: bundle.id,
        profileKey: bundle.profileKey,
        batchKey: bundle.batchKey,
        batchOrdinal: bundle.batchOrdinal,
        avatarAssetId,
        themeKey: bundle.themeKey,
        visualSignature: bundle.visualSignature,
        characterReferenceId: bundle.characterReferenceId,
      },
      outcome: { status: "ready" },
      metadata: {
        platform: bundle.platform,
        language: bundle.language,
        characterReferenceHash: bundle.characterReferenceHash,
        identityModel: finalMetadata.identityModel,
        avatarModel: finalMetadata.avatarModel,
        visualQaModel: finalMetadata.visualQaModel,
        identityPromptVersion: bundle.metadata.identityPromptVersion,
        imagePromptVersion: bundle.metadata.imagePromptVersion,
      },
    });
    database.exec("COMMIT;");
    return publishingProfileIdentityBundleFromRow(finalized);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function failPublishingProfileIdentityBundle(input: {
  bundleId: string;
  error: string;
  workerId?: string;
  leaseToken?: string;
  metadata?: Record<string, unknown>;
  now?: string;
}): PublishingProfileIdentityBundle {
  const bundleId = normalizedIdentityKey(input.bundleId, "bundleId", 8, 200);
  const failure = normalizedIdentityText(input.error, "error", 2_000);
  const database = db();
  database.exec("BEGIN IMMEDIATE;");
  try {
    const row = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!row) throw new Error("Publishing profile identity bundle was not found.");
    const bundle = publishingProfileIdentityBundleFromRow(row);
    if (bundle.status === "failed") {
      database.exec("COMMIT;");
      return bundle;
    }
    if (bundle.status === "ready") {
      throw new Error("Ready identity bundle cannot be marked failed.");
    }
    const timestamp = bundle.status === "generating"
      ? assertIdentityLease(bundle, {
          workerId: input.workerId ?? "",
          leaseToken: input.leaseToken ?? "",
          now: input.now,
        })
      : identityTimestamp(input.now);
    const metadataJson = identityMetadataJson({
      ...bundle.metadata,
      ...(input.metadata ?? {}),
    });
    database.prepare(`
      UPDATE publishing_profile_identity_bundles
      SET status='failed', avatar_asset_id=NULL, lease_owner=NULL, lease_token=NULL,
          lease_expires_at=NULL, error=?, metadata_json=?, failed_at=?, updated_at=?
      WHERE id=?
    `).run(failure, metadataJson, timestamp, timestamp, bundleId);
    const failed = database.prepare(`
      SELECT * FROM publishing_profile_identity_bundles WHERE id=?
    `).get(bundleId);
    if (!failed) throw new Error("Publishing profile identity bundle failure was lost.");
    database.exec("COMMIT;");
    return publishingProfileIdentityBundleFromRow(failed);
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}

export function getPublishingProfileIdentityBundle(
  bundleId: string,
): PublishingProfileIdentityBundle | null {
  const id = normalizedIdentityKey(bundleId, "bundleId", 8, 200);
  const row = db().prepare(`
    SELECT * FROM publishing_profile_identity_bundles WHERE id=?
  `).get(id);
  return row ? publishingProfileIdentityBundleFromRow(row) : null;
}

export function listPublishingProfileIdentityBundles(options: {
  batchKey?: string;
  requestKey?: string;
  profileKey?: string;
  companyId?: string;
  platform?: PublishingPlatform;
  status?: PublishingProfileIdentityBundleStatus;
  limit?: number;
} = {}): PublishingProfileIdentityBundle[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.batchKey !== undefined) {
    clauses.push("batch_key=?");
    params.push(normalizedIdentityKey(options.batchKey, "batchKey"));
  }
  if (options.requestKey !== undefined) {
    clauses.push("request_key=?");
    params.push(normalizedIdentityKey(options.requestKey, "requestKey"));
  }
  if (options.profileKey !== undefined) {
    clauses.push("profile_key=?");
    params.push(canonicalPublishingProfileKey(options.profileKey));
  }
  if (options.companyId !== undefined) {
    clauses.push("company_id=?");
    params.push(normalizedPublishingCompanyId(options.companyId));
  }
  if (options.platform !== undefined) {
    const platform = safePlatform(options.platform);
    if (!platform) throw new Error("A valid publishing platform is required.");
    clauses.push("platform=?");
    params.push(platform);
  }
  if (options.status !== undefined) {
    if (!["reserved", "generating", "ready", "failed"].includes(options.status)) {
      throw new Error("A valid identity bundle status is required.");
    }
    clauses.push("status=?");
    params.push(options.status);
  }
  const limit = Math.max(1, Math.min(50_000, Math.trunc(options.limit ?? 500)));
  params.push(limit);
  const order = options.batchKey === undefined
    ? "created_at DESC, batch_key, batch_ordinal"
    : "batch_ordinal, created_at";
  const rows = db().prepare(`
    SELECT * FROM publishing_profile_identity_bundles
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY ${order} LIMIT ?
  `).all(...params);
  return rows.map(publishingProfileIdentityBundleFromRow);
}

export function listPublishingProfileCopyAssets(options: {
  profileKey?: string;
  limit?: number;
} = {}): PublishingProfileCopyAsset[] {
  const limit = Math.max(1, Math.min(5000, options.limit ?? 500));
  const rows = options.profileKey
    ? db().prepare(`
        SELECT * FROM publishing_profile_copy_assets
        WHERE profile_key=? ORDER BY generated_at DESC LIMIT ?
      `).all(canonicalPublishingProfileKey(options.profileKey), limit)
    : db().prepare("SELECT * FROM publishing_profile_copy_assets ORDER BY generated_at DESC LIMIT ?")
      .all(limit);
  return rows.map(publishingProfileCopyFromRow);
}

type PublishingProfileCopyConflictResult = {
  duplicateCaption: boolean;
  duplicateHashtagSet: boolean;
  maxRecentProfileOverlap: number;
  maxRecentAccountOverlap: number;
};

function publishingProfileCopyConflictsInDatabase(
  database: Database,
  input: {
    profileKey: string;
    captionBody: string;
    hashtags: string[];
    recentLimit?: number;
  },
): PublishingProfileCopyConflictResult {
  const profileKey = canonicalPublishingProfileKey(input.profileKey);
  const captionHash = sha256(normalizePublishingCaption(input.captionBody));
  const hashtags = normalizePublishingHashtags(input.hashtags);
  const hashtagSignature = sha256([...hashtags].sort().join(" "));
  const duplicateCaption = Boolean(
    database.prepare("SELECT 1 AS found FROM publishing_profile_copy_assets WHERE caption_hash=? LIMIT 1")
      .get(captionHash) ??
    database.prepare("SELECT 1 AS found FROM publishing_copy_assets WHERE caption_hash=? LIMIT 1")
      .get(captionHash),
  );
  const duplicateHashtagSet = Boolean(
    database.prepare(`
      SELECT 1 AS found FROM publishing_profile_copy_assets
      WHERE profile_key=? AND hashtag_signature=? LIMIT 1
    `).get(profileKey, hashtagSignature),
  );
  const recentLimit = Math.max(1, Math.min(500, input.recentLimit ?? 30));
  const recent = database.prepare(`
    SELECT * FROM publishing_profile_copy_assets
    WHERE profile_key=? ORDER BY generated_at DESC LIMIT ?
  `).all(profileKey, recentLimit).map(publishingProfileCopyFromRow);
  const maxRecentProfileOverlap = recent.reduce(
    (maximum, asset) => Math.max(maximum, publishingHashtagOverlap(hashtags, asset.hashtags)),
    0,
  );
  return {
    duplicateCaption,
    duplicateHashtagSet,
    maxRecentProfileOverlap,
    maxRecentAccountOverlap: maxRecentProfileOverlap,
  };
}

export function publishingProfileCopyConflicts(input: {
  profileKey: string;
  captionBody: string;
  hashtags: string[];
  recentLimit?: number;
}): PublishingProfileCopyConflictResult {
  return publishingProfileCopyConflictsInDatabase(db(), input);
}

function normalizedGenerationKey(value: string | undefined): string {
  const generationKey = value?.normalize("NFKC").trim() || crypto.randomUUID();
  if (!/^[a-zA-Z0-9:_-]{8,200}$/.test(generationKey)) {
    throw new Error("generationKey must contain 8 to 200 letters, numbers, colons, underscores, or hyphens.");
  }
  return generationKey;
}

export function getPublishingProfileCopyAssetByGenerationKey(input: {
  profileKey: string;
  generationKey: string;
}): PublishingProfileCopyAsset | null {
  const profileKey = canonicalPublishingProfileKey(input.profileKey);
  const generationKey = normalizedGenerationKey(input.generationKey);
  const row = db().prepare(`
    SELECT * FROM publishing_profile_copy_assets
    WHERE profile_key=? AND generation_key=? LIMIT 1
  `).get(profileKey, generationKey);
  return row ? publishingProfileCopyFromRow(row) : null;
}

export function reservePublishingProfileCopyAsset(input: PublishingAssetProfileInput & {
  generationKey?: string;
  sourceKey?: string;
  sourceText: string;
  captionBody: string;
  hashtags: string[];
  generator: string;
  promptVersion: string;
  metadata?: Record<string, unknown>;
}): PublishingProfileCopyAsset {
  const profile = ensurePublishingAssetProfile(input);
  const sourceText = input.sourceText.normalize("NFKC").trim();
  if (!sourceText || sourceText.length > 10_000) {
    throw new Error("sourceText is required and must be at most 10,000 characters.");
  }
  const sourceTextHash = sha256(sourceText);
  const sourceKey = input.sourceKey?.normalize("NFKC").trim() || `source:${sourceTextHash.slice(0, 24)}`;
  if (sourceKey.length > 200) throw new Error("sourceKey must be at most 200 characters.");
  const generationKey = normalizedGenerationKey(input.generationKey);
  const captionBody = input.captionBody.trim().replace(/#[\p{L}\p{N}_]+/gu, "").trim();
  const normalizedCaption = normalizePublishingCaption(captionBody);
  if (normalizedCaption.length < 12) throw new Error("Generated caption is too short to reserve.");
  const hashtags = normalizePublishingHashtags(input.hashtags);
  if (hashtags.length < 3 || hashtags.length > 15) {
    throw new Error("Generated publishing copy must contain 3 to 15 unique hashtags.");
  }

  const id = crypto.randomUUID();
  const generatedAt = new Date().toISOString();
  const captionHash = sha256(normalizedCaption);
  const hashtagSignature = sha256([...hashtags].sort().join(" "));
  const fullText = `${captionBody}\n\n${hashtags.join(" ")}`;
  const database = db();
  let stored: PublishingProfileCopyAsset | null = null;
  database.exec("BEGIN IMMEDIATE;");
  try {
    const existingRow = database.prepare(`
      SELECT * FROM publishing_profile_copy_assets
      WHERE profile_key=? AND generation_key=? LIMIT 1
    `).get(profile.profileKey, generationKey);
    if (existingRow) {
      const existing = publishingProfileCopyFromRow(existingRow);
      if (existing.sourceTextHash !== sourceTextHash) {
        throw new Error("generationKey is already bound to a different sourceText payload.");
      }
      database.exec("COMMIT;");
      return existing;
    }

    const conflicts = publishingProfileCopyConflictsInDatabase(database, {
      profileKey: profile.profileKey,
      captionBody,
      hashtags,
    });
    if (conflicts.duplicateCaption) throw new Error("Generated caption duplicates existing network history.");
    if (conflicts.duplicateHashtagSet) throw new Error("Generated hashtag set duplicates this profile's history.");
    if (conflicts.maxRecentProfileOverlap > 0.7) {
      throw new Error("Generated hashtag set overlaps more than 70% with this profile's recent history.");
    }

    database.prepare(`
      INSERT INTO publishing_profile_copy_assets (
        id, profile_key, company_id, platform, vertical, language, generation_key,
        source_key, source_text_hash, caption_body, hashtags_json, full_text,
        caption_hash, hashtag_signature, generator, prompt_version, status,
        metadata_json, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?)
    `).run(
      id,
      profile.profileKey,
      profile.companyId,
      profile.platform,
      profile.vertical,
      profile.language,
      generationKey,
      sourceKey,
      sourceTextHash,
      captionBody,
      JSON.stringify(hashtags),
      fullText,
      captionHash,
      hashtagSignature,
      input.generator,
      input.promptVersion,
      JSON.stringify(input.metadata ?? {}),
      generatedAt,
    );
    const row = database.prepare("SELECT * FROM publishing_profile_copy_assets WHERE id=?").get(id);
    if (!row) throw new Error("Publishing profile copy could not be stored.");
    stored = publishingProfileCopyFromRow(row);
    createLearningEvent({
      sourceSystem: "parkourforge",
      eventType: "content.copy_generated",
      occurredAt: generatedAt,
      companyId: profile.companyId,
      decision: {
        copyAssetId: id,
        profileKey: profile.profileKey,
        promptVersion: input.promptVersion,
        vertical: profile.vertical,
        language: profile.language,
        hashtags,
      },
      metadata: {
        generator: input.generator,
        captionHash,
        hashtagSignature,
        sourceKey,
        sourceTextHash,
      },
    });
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }

  if (!stored) throw new Error("Publishing profile copy could not be stored.");
  return stored;
}

function accountLoads(): Map<string, number> {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const rows = db().prepare(`
    SELECT account_id, COUNT(*) AS count FROM publication_tasks
    WHERE status IN ('queued','packaged','posting') OR (status='posted' AND published_at >= ?)
    GROUP BY account_id
  `).all(since.toISOString());
  return new Map(rows.map((row) => [String(row.account_id), Number(row.count ?? 0)]));
}

export function enqueueReadyArtifacts(options: {
  artifactIds?: string[];
  platforms?: PublishingPlatform[];
  limit?: number;
} = {}): { enqueued: PublicationTask[]; skipped: Array<{ artifactId: string; platform: string; reason: string }> } {
  const platforms = options.platforms?.filter((item) => safePlatform(item)) ?? ["tiktok", "instagram", "youtube"];
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const artifacts = options.artifactIds?.length
    ? options.artifactIds.map(getRenderArtifact).filter((item): item is RenderArtifact => Boolean(item))
    : listRenderArtifacts({ readyToPost: true, limit: 500 });
  const accounts = listPublishingAccounts().filter((account) => account.status === "active");
  const loads = accountLoads();
  const enqueued: PublicationTask[] = [];
  const skipped: Array<{ artifactId: string; platform: string; reason: string }> = [];
  const timestamp = new Date().toISOString();

  for (const artifact of artifacts) {
    if (!artifact.readyToPost || artifact.qaStatus !== "pass" || (artifact.gateScore ?? 0) < 85) {
      for (const platform of platforms) skipped.push({ artifactId: artifact.id, platform, reason: "Artifact is not strict QA pass." });
      continue;
    }
    for (const platform of platforms) {
      if (enqueued.length >= limit) break;
      const candidates = accounts
        .filter((account) => account.platform === platform && account.companyId === artifact.companyId)
        .filter((account) => (loads.get(account.id) ?? 0) < account.dailyLimit)
        .sort((left, right) => (loads.get(left.id) ?? 0) - (loads.get(right.id) ?? 0) || left.handle.localeCompare(right.handle));
      const account = candidates[0];
      if (!account) {
        skipped.push({ artifactId: artifact.id, platform, reason: `No active ${artifact.companyId ?? "unassigned"} ${platform} account has capacity.` });
        continue;
      }
      const existing = db().prepare("SELECT * FROM publication_tasks WHERE artifact_id=? AND platform=?").get(artifact.id, platform);
      if (existing) {
        skipped.push({ artifactId: artifact.id, platform, reason: "Already assigned." });
        continue;
      }
      const id = crypto.randomUUID();
      db().prepare(`
        INSERT INTO publication_tasks (
          id, artifact_id, account_id, company_id, platform, status, caption,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)
      `).run(
        id, artifact.id, account.id, artifact.companyId ?? "", platform,
        String(artifact.metadata.caption ?? artifact.title), timestamp, timestamp,
      );
      loads.set(account.id, (loads.get(account.id) ?? 0) + 1);
      enqueued.push(taskFromRow(db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(id)!));
    }
    if (enqueued.length >= limit) break;
  }
  return { enqueued, skipped };
}

export function updatePublicationTask(options: {
  taskId: string;
  status: PublicationStatus;
  postedUrl?: string;
  publishedAt?: string;
  error?: string;
}): PublicationTask {
  const existing = db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(options.taskId);
  if (!existing) throw new Error(`Publication task not found: ${options.taskId}`);
  if (options.status === "posted" && !String(options.postedUrl ?? existing.posted_url ?? "").trim()) {
    throw new Error("A published URL is required before marking a task posted.");
  }
  const now = new Date().toISOString();
  db().prepare(`
    UPDATE publication_tasks SET status=?, posted_url=?, published_at=?, error=?,
      packaged_at=CASE WHEN ?='packaged' THEN COALESCE(packaged_at, ?) ELSE packaged_at END,
      updated_at=? WHERE id=?
  `).run(
    options.status, options.postedUrl ?? existing.posted_url ?? null,
    options.status === "posted" ? options.publishedAt ?? existing.published_at ?? now : existing.published_at ?? null,
    options.error ?? null, options.status, now, now, options.taskId,
  );
  const task = taskFromRow(db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(options.taskId)!);
  if (options.status === "posted") {
    if (task.copyAssetId) {
      db().prepare("UPDATE publishing_copy_assets SET status='used', used_at=COALESCE(used_at, ?) WHERE id=?")
        .run(task.publishedAt ?? now, task.copyAssetId);
    }
    createLearningEvent({
      id: `published:${task.id}`,
      sourceSystem: "parkourforge",
      eventType: "content.published",
      occurredAt: task.publishedAt ?? now,
      companyId: task.companyId,
      accountId: task.accountId,
      artifactId: task.artifactId,
      publicationTaskId: task.id,
      decision: { platform: task.platform, copyAssetId: task.copyAssetId },
      outcome: { postedUrl: task.postedUrl },
    });
  }
  return task;
}

function nonNegative(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function importPerformanceSnapshots(entries: Array<{
  taskId?: string;
  artifactId?: string;
  platform?: PublishingPlatform;
  accountHandle?: string;
  snapshotAt?: string;
  views: number;
  avgWatchSec?: number;
  avgWatchPct?: number;
  completionRate?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  profileVisits?: number;
  linkClicks?: number;
  conversions?: number;
}>): { imported: PerformanceSnapshot[]; errors: string[] } {
  const imported: PerformanceSnapshot[] = [];
  const errors: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.avgWatchSec === undefined && entry.avgWatchPct === undefined) {
      errors.push(`Row ${index + 1}: avgWatchSec or avgWatchPct is required.`);
      continue;
    }
    let taskRow = entry.taskId
      ? db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(entry.taskId)
      : undefined;
    if (!taskRow && entry.artifactId && entry.platform) {
      taskRow = db().prepare("SELECT * FROM publication_tasks WHERE artifact_id=? AND platform=?").get(entry.artifactId, entry.platform);
    }
    if (!taskRow) {
      errors.push(`Row ${index + 1}: publication task could not be resolved.`);
      continue;
    }
    const task = taskFromRow(taskRow);
    const snapshotAt = entry.snapshotAt?.trim() || new Date().toISOString();
    const id = crypto.randomUUID();
    const values = {
      views: nonNegative(entry.views),
      likes: nonNegative(entry.likes),
      comments: nonNegative(entry.comments),
      shares: nonNegative(entry.shares),
      saves: nonNegative(entry.saves),
      profileVisits: nonNegative(entry.profileVisits),
      linkClicks: nonNegative(entry.linkClicks),
      conversions: nonNegative(entry.conversions),
    };
    db().prepare(`
      INSERT INTO performance_snapshots (
        id, task_id, artifact_id, platform, account_handle, snapshot_at, views,
        avg_watch_sec, avg_watch_pct, completion_rate, likes, comments, shares,
        saves, profile_visits, link_clicks, conversions, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id, snapshot_at) DO UPDATE SET
        views=excluded.views, avg_watch_sec=excluded.avg_watch_sec,
        avg_watch_pct=excluded.avg_watch_pct, completion_rate=excluded.completion_rate,
        likes=excluded.likes, comments=excluded.comments, shares=excluded.shares,
        saves=excluded.saves, profile_visits=excluded.profile_visits,
        link_clicks=excluded.link_clicks, conversions=excluded.conversions
    `).run(
      id, task.id, task.artifactId, task.platform, entry.accountHandle?.trim() || task.account?.handle || "",
      snapshotAt, values.views,
      entry.avgWatchSec === undefined ? null : nonNegative(entry.avgWatchSec),
      entry.avgWatchPct === undefined ? null : nonNegative(entry.avgWatchPct),
      entry.completionRate === undefined ? null : nonNegative(entry.completionRate),
      values.likes, values.comments, values.shares, values.saves, values.profileVisits,
      values.linkClicks, values.conversions, new Date().toISOString(),
    );
    const row = db().prepare("SELECT * FROM performance_snapshots WHERE task_id=? AND snapshot_at=?").get(task.id, snapshotAt)!;
    imported.push(snapshotFromRow(row));
  }
  return { imported, errors };
}

function snapshotFromRow(row: Record<string, unknown>): PerformanceSnapshot {
  const optional = (key: string) => typeof row[key] === "number" ? Number(row[key]) : undefined;
  return {
    id: String(row.id), taskId: String(row.task_id), artifactId: String(row.artifact_id),
    platform: String(row.platform) as PublishingPlatform, accountHandle: String(row.account_handle),
    snapshotAt: String(row.snapshot_at), views: Number(row.views ?? 0),
    avgWatchSec: optional("avg_watch_sec"), avgWatchPct: optional("avg_watch_pct"),
    completionRate: optional("completion_rate"), likes: Number(row.likes ?? 0),
    comments: Number(row.comments ?? 0), shares: Number(row.shares ?? 0), saves: Number(row.saves ?? 0),
    profileVisits: Number(row.profile_visits ?? 0), linkClicks: Number(row.link_clicks ?? 0),
    conversions: Number(row.conversions ?? 0), createdAt: String(row.created_at),
  };
}

export function listPerformanceSnapshots(limit = 500): PerformanceSnapshot[] {
  return db().prepare("SELECT * FROM performance_snapshots ORDER BY snapshot_at DESC LIMIT ?")
    .all(Math.max(1, Math.min(5000, limit))).map(snapshotFromRow);
}

const LEARNING_EVENT_TYPES = new Set<LearningEventType>([
  "account.avatar_generated",
  "profile.identity_bundle_generated",
  "content.copy_generated",
  "content.published",
]);

export function createLearningEvent(input: {
  id?: string;
  sourceSystem: string;
  eventType: LearningEventType;
  occurredAt?: string;
  companyId?: string;
  accountId?: string;
  projectId?: string;
  artifactId?: string;
  publicationTaskId?: string;
  decision?: Record<string, unknown>;
  outcome?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}): LearningEvent {
  const sourceSystem = input.sourceSystem.trim();
  if (!sourceSystem || sourceSystem.length > 80) throw new Error("sourceSystem is required and must be at most 80 characters.");
  if (!LEARNING_EVENT_TYPES.has(input.eventType)) throw new Error(`Unsupported learning event type: ${input.eventType}`);
  const occurredAt = input.occurredAt?.trim() || new Date().toISOString();
  if (!Number.isFinite(Date.parse(occurredAt))) throw new Error("occurredAt must be an ISO date-time.");
  const id = input.id?.trim() || crypto.randomUUID();
  if (!/^[a-zA-Z0-9:_-]{8,200}$/.test(id)) throw new Error("Learning event id contains unsupported characters.");
  const createdAt = new Date().toISOString();
  db().prepare(`
    INSERT INTO learning_events (
      id, schema_version, source_system, event_type, occurred_at, company_id, account_id,
      project_id, artifact_id, publication_task_id, decision_json, outcome_json,
      metadata_json, created_at
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(
    id, sourceSystem, input.eventType, occurredAt, input.companyId?.trim() || null,
    input.accountId?.trim() || null, input.projectId?.trim() || null,
    input.artifactId?.trim() || null, input.publicationTaskId?.trim() || null,
    JSON.stringify(input.decision ?? {}), JSON.stringify(input.outcome ?? {}),
    JSON.stringify(input.metadata ?? {}), createdAt,
  );
  const row = db().prepare("SELECT * FROM learning_events WHERE id=?").get(id);
  if (!row) throw new Error("Learning event could not be stored.");
  return learningEventFromRow(row);
}

export function listLearningEvents(options: {
  eventType?: LearningEventType;
  sourceSystem?: string;
  limit?: number;
} = {}): LearningEvent[] {
  const limit = Math.max(1, Math.min(5000, options.limit ?? 500));
  const rows = options.eventType
    ? db().prepare("SELECT * FROM learning_events WHERE event_type=? ORDER BY occurred_at DESC LIMIT ?")
      .all(options.eventType, limit)
    : options.sourceSystem
      ? db().prepare("SELECT * FROM learning_events WHERE source_system=? ORDER BY occurred_at DESC LIMIT ?")
        .all(options.sourceSystem, limit)
      : db().prepare("SELECT * FROM learning_events ORDER BY occurred_at DESC LIMIT ?").all(limit);
  return rows.map(learningEventFromRow);
}

export function publishingStats() {
  const taskRows = db().prepare("SELECT status, COUNT(*) AS count FROM publication_tasks GROUP BY status").all();
  const accountRows = db().prepare("SELECT status, COUNT(*) AS count FROM publishing_accounts GROUP BY status").all();
  const taskStatus = Object.fromEntries(taskRows.map((row) => [String(row.status), Number(row.count ?? 0)]));
  const accountStatus = Object.fromEntries(accountRows.map((row) => [String(row.status), Number(row.count ?? 0)]));
  const snapshots = Number(db().prepare("SELECT COUNT(*) AS count FROM performance_snapshots").get()?.count ?? 0);
  const avatars = Number(db().prepare("SELECT COUNT(*) AS count FROM account_avatar_assets WHERE status='ready'").get()?.count ?? 0);
  const copyAssets = Number(db().prepare("SELECT COUNT(*) AS count FROM publishing_copy_assets").get()?.count ?? 0);
  const learningEvents = Number(db().prepare("SELECT COUNT(*) AS count FROM learning_events").get()?.count ?? 0);
  return { taskStatus, accountStatus, snapshots, avatars, copyAssets, learningEvents };
}

export function closePublishingStoreForTests(): void {
  singleton?.close();
  singleton = null;
}
