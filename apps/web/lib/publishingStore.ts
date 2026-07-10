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
  singleton.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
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
  `);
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

export function listPublicationTasks(options: { status?: PublicationStatus; limit?: number } = {}): PublicationTask[] {
  const rows = options.status
    ? db().prepare("SELECT * FROM publication_tasks WHERE status=? ORDER BY created_at DESC LIMIT ?")
      .all(options.status, Math.max(1, Math.min(500, options.limit ?? 200)))
    : db().prepare("SELECT * FROM publication_tasks ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(500, options.limit ?? 200)));
  return rows.map((row) => taskFromRow(row));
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
  return taskFromRow(db().prepare("SELECT * FROM publication_tasks WHERE id=?").get(options.taskId)!);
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

export function publishingStats() {
  const taskRows = db().prepare("SELECT status, COUNT(*) AS count FROM publication_tasks GROUP BY status").all();
  const accountRows = db().prepare("SELECT status, COUNT(*) AS count FROM publishing_accounts GROUP BY status").all();
  const taskStatus = Object.fromEntries(taskRows.map((row) => [String(row.status), Number(row.count ?? 0)]));
  const accountStatus = Object.fromEntries(accountRows.map((row) => [String(row.status), Number(row.count ?? 0)]));
  const snapshots = Number(db().prepare("SELECT COUNT(*) AS count FROM performance_snapshots").get()?.count ?? 0);
  return { taskStatus, accountStatus, snapshots };
}

export function closePublishingStoreForTests(): void {
  singleton?.close();
  singleton = null;
}
