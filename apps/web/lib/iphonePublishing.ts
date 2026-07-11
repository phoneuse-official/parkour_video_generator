import "server-only";

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { assertDeploymentWritesAllowed } from "@/lib/deploymentWriteGate";
import { google, type drive_v3, type sheets_v4 } from "googleapis";

import type { CompanyId } from "@/config/brand";
import { readQueue } from "@/lib/discovery/store";
import {
  ensureNamedFolder,
  getDriveRuntime,
  getGoogleWorkspaceAuth,
  moveFileToFolder,
  setAnyoneWithLink,
} from "@/lib/googleDrive";
import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";

export type PublishingPlatform = "instagram" | "tiktok" | "youtube";
export type PublishingStatus = "READY" | "POSTING" | "POSTED" | "FAILED" | "NEEDS_REVIEW";

type PublishingFolderName = "Ready" | "Posting" | "Posted" | "Failed" | "Needs Review";

export type PublishingTask = {
  taskId: string;
  driveFileId: string;
  fileName: string;
  platform: PublishingPlatform;
  caption: string;
  hashtags: string;
  status: PublishingStatus;
  priority: number;
  scheduledAt: string;
  postedUrl: string;
  error: string;
  updatedAt: string;
  companyId: string;
  variantId: string;
  sourceUrl: string;
  driveWebViewLink: string;
};

export type PublishingSetup = {
  spreadsheetId: string;
  spreadsheetUrl: string;
  folders: Record<PublishingFolderName, string>;
};

const STATE_PATH = path.join(
  /*turbopackIgnore: true*/ GENERATED_HISTORY_DIR,
  "iphone-publishing-state.json",
);
const SHEET_NAME = "Queue";
const SPREADSHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
const DEFAULT_PLATFORMS: PublishingPlatform[] = ["instagram", "tiktok", "youtube"];
const HEADER = [
  "task_id",
  "drive_file_id",
  "file_name",
  "platform",
  "caption",
  "hashtags",
  "status",
  "priority",
  "scheduled_at",
  "posted_url",
  "error",
  "updated_at",
  "company_id",
  "variant_id",
  "source_url",
  "drive_web_view_link",
] as const;

type StateFile = {
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  folders?: Partial<Record<PublishingFolderName, string>>;
};

function publishingErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function normalizeStatus(value: string): PublishingStatus | null {
  const normalized = value.trim().toUpperCase().replace(/\s+/g, "_");
  if (
    normalized === "READY" ||
    normalized === "POSTING" ||
    normalized === "POSTED" ||
    normalized === "FAILED" ||
    normalized === "NEEDS_REVIEW"
  ) {
    return normalized;
  }
  return null;
}

export function isPublishingPlatform(value: unknown): value is PublishingPlatform {
  return value === "instagram" || value === "tiktok" || value === "youtube";
}

function isDue(scheduledAt: string, now: Date): boolean {
  if (!scheduledAt.trim()) {
    return true;
  }
  const time = new Date(scheduledAt).getTime();
  return Number.isFinite(time) ? time <= now.getTime() : true;
}

function safeTaskId(companyId: CompanyId, variantId: string, platform: PublishingPlatform): string {
  return `${companyId}-${variantId}-${platform}`.replace(/[^a-zA-Z0-9._-]/g, "-");
}

function rowToTask(row: string[]): PublishingTask | null {
  const status = normalizeStatus(row[6] ?? "");
  const platform = row[3];
  if (!status || !isPublishingPlatform(platform) || !row[0] || !row[1]) {
    return null;
  }

  return {
    taskId: row[0] ?? "",
    driveFileId: row[1] ?? "",
    fileName: row[2] ?? "",
    platform,
    caption: row[4] ?? "",
    hashtags: row[5] ?? "",
    status,
    priority: Number(row[7] ?? 0) || 0,
    scheduledAt: row[8] ?? "",
    postedUrl: row[9] ?? "",
    error: row[10] ?? "",
    updatedAt: row[11] ?? "",
    companyId: row[12] ?? "",
    variantId: row[13] ?? "",
    sourceUrl: row[14] ?? "",
    driveWebViewLink: row[15] ?? "",
  };
}

function taskToRow(task: PublishingTask): string[] {
  return [
    task.taskId,
    task.driveFileId,
    task.fileName,
    task.platform,
    task.caption,
    task.hashtags,
    task.status,
    String(task.priority),
    task.scheduledAt,
    task.postedUrl,
    task.error,
    task.updatedAt,
    task.companyId,
    task.variantId,
    task.sourceUrl,
    task.driveWebViewLink,
  ];
}

function extractHashtags(caption: string): string {
  return Array.from(new Set(caption.match(/#[\p{L}\p{N}_]+/gu) ?? [])).join(" ");
}

async function readState(): Promise<StateFile> {
  try {
    const raw = await readFile(STATE_PATH, "utf8");
    return JSON.parse(raw) as StateFile;
  } catch {
    return {};
  }
}

async function writeState(state: StateFile): Promise<void> {
  await mkdir(path.dirname(STATE_PATH), { recursive: true });
  const tmpPath = `${STATE_PATH}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(state, null, 2));
  await rename(tmpPath, STATE_PATH);
}

async function getSheetsClient(): Promise<sheets_v4.Sheets> {
  const auth = await getGoogleWorkspaceAuth();
  return google.sheets({ version: "v4", auth });
}

async function createQueueSpreadsheet(params: {
  drive: drive_v3.Drive;
  rootFolderId: string;
  shareAnyoneWithLink: boolean;
}): Promise<{ id: string; url: string }> {
  const created = await params.drive.files.create({
    requestBody: {
      name: "Publishing Queue",
      mimeType: SPREADSHEET_MIME_TYPE,
      parents: [params.rootFolderId],
    },
    fields: "id, webViewLink",
    supportsAllDrives: true,
  });
  if (!created.data.id || !created.data.webViewLink) {
    throw new Error("Google Drive did not return spreadsheet metadata for Publishing Queue.");
  }
  if (params.shareAnyoneWithLink) {
    await setAnyoneWithLink(params.drive, created.data.id);
  }
  return {
    id: created.data.id,
    url: created.data.webViewLink,
  };
}

async function ensureQueueHeader(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
): Promise<void> {
  const spreadsheet = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: "sheets(properties(sheetId,title))",
  });
  const sheetsList = spreadsheet.data.sheets ?? [];
  const queueSheet = sheetsList.find((sheet) => sheet.properties?.title === SHEET_NAME);
  if (!queueSheet) {
    const firstSheet = sheetsList[0]?.properties;
    if (firstSheet?.sheetId !== undefined) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [
            {
              updateSheetProperties: {
                properties: {
                  sheetId: firstSheet.sheetId,
                  title: SHEET_NAME,
                },
                fields: "title",
              },
            },
          ],
        },
      });
    } else {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [{ addSheet: { properties: { title: SHEET_NAME } } }],
        },
      });
    }
  }

  const header = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_NAME}!A1:P1`,
  });
  const current = header.data.values?.[0] ?? [];
  if (HEADER.some((value, index) => current[index] !== value)) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SHEET_NAME}!A1:P1`,
      valueInputOption: "RAW",
      requestBody: { values: [Array.from(HEADER)] },
    });
  }
}

export async function ensureIphonePublishingSetup(): Promise<PublishingSetup> {
  // Setup can create Drive folders/Sheets and persist local state. Protect the
  // actual side-effect source as well as HTTP wrappers, including legacy GET
  // shortcuts and any future internal caller.
  assertDeploymentWritesAllowed();
  const [{ drive, rootFolderId, shareAnyoneWithLink }, sheets, state] = await Promise.all([
    getDriveRuntime(),
    getSheetsClient(),
    readState(),
  ]);

  const folderNames: PublishingFolderName[] = [
    "Ready",
    "Posting",
    "Posted",
    "Failed",
    "Needs Review",
  ];
  const folders = { ...(state.folders ?? {}) } as Record<PublishingFolderName, string>;
  for (const folderName of folderNames) {
    folders[folderName] = folders[folderName] || await ensureNamedFolder(drive, rootFolderId, folderName);
  }

  let spreadsheetId = process.env.IPHONE_PUBLISHING_SHEET_ID?.trim() || state.spreadsheetId;
  let spreadsheetUrl = state.spreadsheetUrl;
  if (!spreadsheetId) {
    const created = await createQueueSpreadsheet({ drive, rootFolderId, shareAnyoneWithLink });
    spreadsheetId = created.id;
    spreadsheetUrl = created.url;
  }
  spreadsheetUrl = spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  await ensureQueueHeader(sheets, spreadsheetId);

  await writeState({ spreadsheetId, spreadsheetUrl, folders });
  return { spreadsheetId, spreadsheetUrl, folders };
}

export async function readPublishingTasks(): Promise<PublishingTask[]> {
  const setup = await ensureIphonePublishingSetup();
  const sheets = await getSheetsClient();
  const rows = await sheets.spreadsheets.values.get({
    spreadsheetId: setup.spreadsheetId,
    range: `${SHEET_NAME}!A2:P10000`,
  });
  return (rows.data.values ?? [])
    .map((row) => row.map((cell) => String(cell ?? "")))
    .map(rowToTask)
    .filter((task): task is PublishingTask => Boolean(task));
}

async function updateTaskRow(params: {
  spreadsheetId: string;
  rowNumber: number;
  task: PublishingTask;
}): Promise<void> {
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId: params.spreadsheetId,
    range: `${SHEET_NAME}!A${params.rowNumber}:P${params.rowNumber}`,
    valueInputOption: "RAW",
    requestBody: { values: [taskToRow(params.task)] },
  });
}

async function readTaskRows(spreadsheetId: string): Promise<Array<{ task: PublishingTask; rowNumber: number }>> {
  const sheets = await getSheetsClient();
  const rows = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_NAME}!A2:P10000`,
  });
  return (rows.data.values ?? [])
    .map((row, index) => ({
      task: rowToTask(row.map((cell) => String(cell ?? ""))),
      rowNumber: index + 2,
    }))
    .filter((item): item is { task: PublishingTask; rowNumber: number } => Boolean(item.task));
}

export async function enqueueReadyRenderedVideos(options: {
  companyId?: CompanyId;
  platforms?: PublishingPlatform[];
  limit?: number;
} = {}): Promise<{ enqueued: PublishingTask[]; skippedExisting: number; setup: PublishingSetup }> {
  const setup = await ensureIphonePublishingSetup();
  const sheets = await getSheetsClient();
  const existing = await readTaskRows(setup.spreadsheetId);
  const existingTaskIds = new Set(existing.map((item) => item.task.taskId));
  const platforms = options.platforms?.length ? options.platforms : DEFAULT_PLATFORMS;
  const limit = Math.max(1, Math.min(200, options.limit ?? 30));
  const queue = await readQueue();
  const { artifactQaPublishBlockReason, resolveArtifactQaProjection } = await import(
    "@/lib/artifactQaProjection"
  );
  const now = new Date().toISOString();
  const tasks: PublishingTask[] = [];
  let skippedExisting = 0;

  for (const entry of queue) {
    for (const [companyId, variants] of Object.entries(entry.renderedMetadata ?? {}) as Array<
      [CompanyId, NonNullable<typeof entry.renderedMetadata>[CompanyId]]
    >) {
      if (options.companyId && companyId !== options.companyId) {
        continue;
      }
      for (const [variantId, metadata] of Object.entries(variants ?? {})) {
        const qa = resolveArtifactQaProjection(companyId, variantId);
        if (
          artifactQaPublishBlockReason(qa) ||
          metadata.driveUploadStatus !== "uploaded" ||
          !metadata.driveFileId
        ) {
          continue;
        }
        for (const platform of platforms) {
          const taskId = safeTaskId(companyId, variantId, platform);
          if (existingTaskIds.has(taskId)) {
            skippedExisting += 1;
            continue;
          }
          const caption = metadata.caption ?? metadata.title ?? "";
          tasks.push({
            taskId,
            driveFileId: metadata.driveFileId,
            fileName: `${companyId}-${variantId}.mp4`,
            platform,
            caption,
            hashtags: extractHashtags(caption),
            status: "READY",
            priority: qa.gateScore ?? 0,
            scheduledAt: "",
            postedUrl: "",
            error: "",
            updatedAt: now,
            companyId,
            variantId,
            sourceUrl: entry.candidate.url,
            driveWebViewLink: metadata.driveWebViewLink ?? "",
          });
          existingTaskIds.add(taskId);
          if (tasks.length >= limit) {
            break;
          }
        }
        if (tasks.length >= limit) {
          break;
        }
      }
      if (tasks.length >= limit) {
        break;
      }
    }
    if (tasks.length >= limit) {
      break;
    }
  }

  if (tasks.length) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: setup.spreadsheetId,
      range: `${SHEET_NAME}!A:P`,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: tasks.map(taskToRow) },
    });
  }

  return { enqueued: tasks, skippedExisting, setup };
}

export async function claimNextPublishingTask(options: {
  platform?: PublishingPlatform;
} = {}): Promise<{ task: PublishingTask | null; setup: PublishingSetup }> {
  const setup = await ensureIphonePublishingSetup();
  const rows = await readTaskRows(setup.spreadsheetId);
  const now = new Date();
  const candidates = rows
    .filter((item) => item.task.status === "READY")
    .filter((item) => !options.platform || item.task.platform === options.platform)
    .filter((item) => isDue(item.task.scheduledAt, now))
    .sort(
      (left, right) =>
        right.task.priority - left.task.priority ||
        left.task.updatedAt.localeCompare(right.task.updatedAt),
    );

  if (candidates.length === 0) {
    return { task: null, setup };
  }

  const { artifactQaPublishBlockReason, resolveArtifactQaProjection } = await import(
    "@/lib/artifactQaProjection"
  );
  const { drive } = await getDriveRuntime();
  for (const candidate of candidates) {
    const qa = resolveArtifactQaProjection(candidate.task.companyId, candidate.task.variantId);
    const blockedReason = artifactQaPublishBlockReason(qa);
    if (blockedReason) {
      const rejectedTask: PublishingTask = {
        ...candidate.task,
        status: "NEEDS_REVIEW",
        error: blockedReason,
        updatedAt: now.toISOString(),
      };
      await updateTaskRow({
        spreadsheetId: setup.spreadsheetId,
        rowNumber: candidate.rowNumber,
        task: rejectedTask,
      });
      await moveFileToFolder(
        drive,
        rejectedTask.driveFileId,
        setup.folders["Needs Review"],
      ).catch(() => undefined);
      continue;
    }

    const task: PublishingTask = {
      ...candidate.task,
      status: "POSTING",
      error: "",
      updatedAt: now.toISOString(),
    };
    await updateTaskRow({ spreadsheetId: setup.spreadsheetId, rowNumber: candidate.rowNumber, task });
    await moveFileToFolder(drive, task.driveFileId, setup.folders.Posting).catch(() => undefined);
    return { task, setup };
  }

  return { task: null, setup };
}

export async function updatePublishingTaskStatus(options: {
  taskId: string;
  status: PublishingStatus;
  postedUrl?: string;
  error?: string;
}): Promise<{ task: PublishingTask; setup: PublishingSetup }> {
  const setup = await ensureIphonePublishingSetup();
  const rows = await readTaskRows(setup.spreadsheetId);
  const match = rows.find((item) => item.task.taskId === options.taskId);
  if (!match) {
    throw new Error(`Publishing task ${options.taskId} was not found.`);
  }

  const task: PublishingTask = {
    ...match.task,
    status: options.status,
    postedUrl: options.postedUrl ?? match.task.postedUrl,
    error: options.error ?? "",
    updatedAt: new Date().toISOString(),
  };
  await updateTaskRow({ spreadsheetId: setup.spreadsheetId, rowNumber: match.rowNumber, task });

  const folderByStatus: Partial<Record<PublishingStatus, PublishingFolderName>> = {
    POSTED: "Posted",
    FAILED: "Failed",
    NEEDS_REVIEW: "Needs Review",
    READY: "Ready",
    POSTING: "Posting",
  };
  const folderName = folderByStatus[task.status];
  if (folderName) {
    const { drive } = await getDriveRuntime();
    await moveFileToFolder(drive, task.driveFileId, setup.folders[folderName]).catch(() => undefined);
  }

  return { task, setup };
}

export function shortcutAuthorized(req: Request): boolean {
  const configured = process.env.IPHONE_PUBLISHING_SHORTCUT_TOKEN?.trim();
  if (!configured) {
    return true;
  }

  const auth = req.headers.get("authorization") ?? "";
  if (auth === `Bearer ${configured}`) {
    return true;
  }

  const token = new URL(req.url).searchParams.get("token");
  return token === configured;
}

export function toShortcutText(task: PublishingTask): string {
  return [
    `Platform: ${task.platform}`,
    `Task: ${task.taskId}`,
    `Video: https://drive.google.com/uc?export=download&id=${encodeURIComponent(task.driveFileId)}`,
    `Drive: ${task.driveWebViewLink || `https://drive.google.com/file/d/${task.driveFileId}/view`}`,
    "",
    task.caption,
    task.hashtags && !task.caption.includes(task.hashtags) ? task.hashtags : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function publishingErrorResponse(error: unknown): { error: string } {
  return { error: publishingErrorMessage(error) };
}
