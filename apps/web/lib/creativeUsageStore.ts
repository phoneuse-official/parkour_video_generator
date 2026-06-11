import "server-only";

import { mkdirSync } from "node:fs";
import path from "node:path";

import type { CompanyId } from "@/config/brand";
import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import type { CreativeUsageRecord } from "@/lib/creativeDiversity";
import type { CreativeVisualStyle } from "@/lib/types";

type SqliteStatement = {
  all: (...params: unknown[]) => Record<string, unknown>[];
  run: (...params: unknown[]) => unknown;
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};

const PRODUCTION_SQLITE_PATH = path.join(GENERATED_HISTORY_DIR, "production.sqlite");
let dbSingleton: SqliteDatabase | null | "unavailable" = null;

function loadDatabaseSync(): (new (filename: string) => SqliteDatabase) | null {
  const sqliteModule = (process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  }).getBuiltinModule?.("node:sqlite");
  return (sqliteModule as { DatabaseSync?: new (filename: string) => SqliteDatabase } | undefined)
    ?.DatabaseSync ?? null;
}
function openDb(): SqliteDatabase | null {
  if (dbSingleton === "unavailable") return null;
  if (dbSingleton) return dbSingleton;
  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) {
    dbSingleton = "unavailable";
    return null;
  }
  mkdirSync(GENERATED_HISTORY_DIR, { recursive: true });
  const db = new DatabaseSync(PRODUCTION_SQLITE_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS creative_usage (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      profile_slot INTEGER NOT NULL,
      caption_preset TEXT NOT NULL,
      caption_animation TEXT,
      voice_variation TEXT,
      character_preset TEXT NOT NULL,
      caption_palette TEXT NOT NULL,
      broll_style TEXT NOT NULL,
      motion_preset TEXT NOT NULL,
      background_id TEXT,
      background_start_bucket INTEGER,
      background_tags_json TEXT,
      background_clip_ids_json TEXT,
      creative_fingerprint TEXT,
      duplicate_risk_level TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_creative_usage_company_time
      ON creative_usage(company_id, created_at);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_creative_usage_variant
      ON creative_usage(company_id, variant_id);
  `);
  try {
    db.exec("ALTER TABLE creative_usage ADD COLUMN background_clip_ids_json TEXT;");
  } catch {
  }
  try {
    db.exec("ALTER TABLE creative_usage ADD COLUMN caption_animation TEXT;");
  } catch {
  }
  try {
    db.exec("ALTER TABLE creative_usage ADD COLUMN voice_variation TEXT;");
  } catch {
  }
  dbSingleton = db;
  return db;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function jsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function readRecentCreativeUsage(params: {
  companyId?: CompanyId;
  limit?: number;
} = {}): CreativeUsageRecord[] {
  const db = openDb();
  if (!db) return [];
  const rows = params.companyId
    ? db.prepare(`
        SELECT * FROM creative_usage
        WHERE company_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(params.companyId, params.limit ?? 80)
    : db.prepare(`
        SELECT * FROM creative_usage
        ORDER BY created_at DESC
        LIMIT ?
      `).all(params.limit ?? 120);
  return rows.reverse().map((row) => ({
    companyId: String(row.company_id) as CompanyId,
    variantId: String(row.variant_id),
    profileSlot: Number(row.profile_slot ?? 0),
    captionAnimation: typeof row.caption_animation === "string"
      ? row.caption_animation as CreativeUsageRecord["captionAnimation"]
      : undefined,
    voiceVariation: typeof row.voice_variation === "string"
      ? row.voice_variation as CreativeUsageRecord["voiceVariation"]
      : undefined,
    backgroundId: typeof row.background_id === "string" ? row.background_id : null,
    backgroundStartBucket:
      typeof row.background_start_bucket === "number"
        ? row.background_start_bucket
        : null,
    backgroundTags: jsonParse<string[]>(row.background_tags_json, []),
    backgroundClipIds: jsonParse<string[]>(row.background_clip_ids_json, []),
    brollStyle: typeof row.broll_style === "string"
      ? row.broll_style as CreativeUsageRecord["brollStyle"]
      : undefined,
    creativeFingerprint:
      typeof row.creative_fingerprint === "string"
        ? row.creative_fingerprint
        : undefined,
    createdAt: typeof row.created_at === "string" ? row.created_at : undefined,
  }));
}

export function recordCreativeUsage(params: {
  companyId: CompanyId;
  variantId: string;
  visualStyle?: CreativeVisualStyle;
}): void {
  const db = openDb();
  if (!db || !params.visualStyle) return;
  const style = params.visualStyle;
  db.prepare(`
    INSERT OR REPLACE INTO creative_usage (
      id, company_id, variant_id, profile_slot, caption_preset,
      caption_animation, voice_variation, character_preset, caption_palette, broll_style, motion_preset,
      background_id, background_start_bucket, background_tags_json,
      background_clip_ids_json, creative_fingerprint, duplicate_risk_level, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    makeId("creative"),
    params.companyId,
    params.variantId,
    style.profileSlot,
    style.captionPreset,
    style.captionAnimation,
    style.voiceVariation,
    style.characterPreset,
    style.captionPalette,
    style.brollStyle,
    style.motionPreset,
    style.backgroundId ?? null,
    style.backgroundStartBucket ?? null,
    JSON.stringify(style.backgroundTags ?? []),
    JSON.stringify(style.backgroundClipIds ?? []),
    style.creativeFingerprint ?? null,
    style.duplicateRisk?.level ?? null,
    new Date().toISOString(),
  );
}
