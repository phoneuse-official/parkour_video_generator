import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, realpath, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  readJsonExclusiveScripts,
  serializeExclusiveScriptWorkbookAppend,
  type ExclusiveScriptRow,
} from "@/lib/exclusiveBatchWorkbook";
import { exclusiveScriptFingerprint } from "@/lib/exclusiveBatchQuality";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COMMITTED_STATUS_PATTERN = /^COMMITTED_AUTOMATIC_VALIDATED(?:\s+recovered=[a-z_]+)?$/;

export type ExclusiveSupplyTransactionReceipt = {
  version: 1;
  companyId: string;
  count: number;
  createdAt: string;
  stage: {
    path: string;
    sha256: string;
    rows: Array<{ number: number; fingerprint: string }>;
  };
  workbook: {
    path: string;
    beforeSha256: string;
    afterSha256: string;
  };
  ledger: {
    path: string;
    beforeSha256: string;
    afterSha256: string;
  };
};

export type ExclusiveSupplyRecoveryKind =
  | "stage_before_workbook_append"
  | "workbook_append_before_status"
  | "pending_validation"
  | "already_committed";

export function exclusiveSupplySha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function exclusiveSupplyRowFingerprint(script: string): string {
  return exclusiveSupplySha256(exclusiveScriptFingerprint(script));
}

export function createExclusiveSupplyTransactionReceipt(params: {
  companyId: string;
  count: number;
  createdAt?: string;
  stagePath: string;
  stageContents: string;
  rows: readonly ExclusiveScriptRow[];
  workbookPath: string;
  workbookBefore: string;
  workbookAfter: string;
  ledgerPath: string;
  ledgerBefore: string;
  ledgerAfter: string;
}): ExclusiveSupplyTransactionReceipt {
  const receipt: ExclusiveSupplyTransactionReceipt = {
    version: 1,
    companyId: params.companyId,
    count: params.count,
    createdAt: params.createdAt ?? new Date().toISOString(),
    stage: {
      path: path.resolve(params.stagePath),
      sha256: exclusiveSupplySha256(params.stageContents),
      rows: params.rows.map((row) => ({
        number: row.number,
        fingerprint: exclusiveSupplyRowFingerprint(row.script),
      })),
    },
    workbook: {
      path: path.resolve(params.workbookPath),
      beforeSha256: exclusiveSupplySha256(params.workbookBefore),
      afterSha256: exclusiveSupplySha256(params.workbookAfter),
    },
    ledger: {
      path: path.resolve(params.ledgerPath),
      beforeSha256: exclusiveSupplySha256(params.ledgerBefore),
      afterSha256: exclusiveSupplySha256(params.ledgerAfter),
    },
  };
  // Validate producer output with the same strict parser used by recovery so
  // a no-op ledger/workbook transition cannot be published as recoverable.
  parseExclusiveSupplyTransactionReceipt(JSON.stringify(receipt));
  return receipt;
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record).sort();
  return actual.length === keys.length && [...keys].sort().every((key, index) => key === actual[index]);
}

export function parseExclusiveSupplyTransactionReceipt(raw: string): ExclusiveSupplyTransactionReceipt {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error("Exclusive supply transaction receipt is not valid JSON.", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Exclusive supply transaction receipt is malformed.");
  }
  const record = value as Record<string, unknown>;
  if (!exactKeys(record, ["version", "companyId", "count", "createdAt", "stage", "workbook", "ledger"])) {
    throw new Error("Exclusive supply transaction receipt has unsupported or missing fields.");
  }
  const stage = record.stage;
  const workbook = record.workbook;
  const ledger = record.ledger;
  if (
    !stage || typeof stage !== "object" || Array.isArray(stage) ||
    !workbook || typeof workbook !== "object" || Array.isArray(workbook) ||
    !ledger || typeof ledger !== "object" || Array.isArray(ledger)
  ) {
    throw new Error("Exclusive supply transaction receipt is malformed.");
  }
  const stageRecord = stage as Record<string, unknown>;
  const workbookRecord = workbook as Record<string, unknown>;
  const ledgerRecord = ledger as Record<string, unknown>;
  const rows = stageRecord.rows;
  if (
    record.version !== 1 ||
    typeof record.companyId !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(record.companyId) ||
    !Number.isInteger(record.count) || (record.count as number) < 1 || (record.count as number) > 200 ||
    typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
    !exactKeys(stageRecord, ["path", "sha256", "rows"]) ||
    typeof stageRecord.path !== "string" || !path.isAbsolute(stageRecord.path) ||
    typeof stageRecord.sha256 !== "string" || !SHA256_PATTERN.test(stageRecord.sha256) ||
    !Array.isArray(rows) || rows.length !== record.count ||
    !rows.every((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return false;
      const item = row as Record<string, unknown>;
      return exactKeys(item, ["number", "fingerprint"]) &&
        Number.isInteger(item.number) && (item.number as number) >= 1 &&
        typeof item.fingerprint === "string" && SHA256_PATTERN.test(item.fingerprint);
    }) ||
    !exactKeys(workbookRecord, ["path", "beforeSha256", "afterSha256"]) ||
    typeof workbookRecord.path !== "string" || !path.isAbsolute(workbookRecord.path) ||
    typeof workbookRecord.beforeSha256 !== "string" || !SHA256_PATTERN.test(workbookRecord.beforeSha256) ||
    typeof workbookRecord.afterSha256 !== "string" || !SHA256_PATTERN.test(workbookRecord.afterSha256) ||
    workbookRecord.beforeSha256 === workbookRecord.afterSha256 ||
    !exactKeys(ledgerRecord, ["path", "beforeSha256", "afterSha256"]) ||
    typeof ledgerRecord.path !== "string" || !path.isAbsolute(ledgerRecord.path) ||
    typeof ledgerRecord.beforeSha256 !== "string" || !SHA256_PATTERN.test(ledgerRecord.beforeSha256) ||
    typeof ledgerRecord.afterSha256 !== "string" || !SHA256_PATTERN.test(ledgerRecord.afterSha256) ||
    ledgerRecord.beforeSha256 === ledgerRecord.afterSha256
  ) {
    throw new Error("Exclusive supply transaction receipt is malformed.");
  }
  return value as ExclusiveSupplyTransactionReceipt;
}

export async function readExclusiveSupplyRegularFile(filePath: string): Promise<string> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`Exclusive supply transaction evidence is not a regular file: ${filePath}`);
    }
    return await handle.readFile("utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ELOOP") {
      throw new Error(`Exclusive supply transaction evidence is not a regular file: ${filePath}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

async function readOptionalRegularFile(filePath: string): Promise<string | null> {
  try {
    return await readExclusiveSupplyRegularFile(filePath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Match the transaction wrapper's `canonical_file_path`: resolve symlinks in
 * the parent directory (the deployed `.local` directory intentionally points
 * at persistent runtime storage) without allowing the evidence file itself to
 * be a symlink. */
export async function canonicalExclusiveSupplyFilePath(filePath: string): Promise<string> {
  const absolutePath = path.resolve(filePath);
  const canonicalParent = await realpath(path.dirname(absolutePath));
  const canonicalPath = path.join(canonicalParent, path.basename(absolutePath));
  const info = await lstat(canonicalPath);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error(`Exclusive supply transaction evidence is not a regular file: ${filePath}`);
  }
  return canonicalPath;
}

async function canonicalExclusiveSupplyDirectoryPath(directoryPath: string): Promise<string> {
  const absolutePath = path.resolve(directoryPath);
  const canonicalParent = await realpath(path.dirname(absolutePath));
  const canonicalPath = path.join(canonicalParent, path.basename(absolutePath));
  const info = await lstat(canonicalPath);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`Exclusive supply transaction directory is not a regular directory: ${directoryPath}`);
  }
  return canonicalPath;
}

function exactShaManifest(params: {
  workbookPath: string;
  workbookSha256: string;
  ledgerPath: string;
  ledgerSha256: string;
}): string {
  return `${params.workbookSha256}  ${path.resolve(params.workbookPath)}\n` +
    `${params.ledgerSha256}  ${path.resolve(params.ledgerPath)}\n`;
}

export type ExclusiveSupplyAtomicTargetPolicy =
  | "must-not-exist"
  | "must-exist-regular"
  | "regular-or-absent";

type RegularTargetSnapshot = {
  dev: number;
  ino: number;
};

async function regularTargetSnapshot(filePath: string): Promise<RegularTargetSnapshot | null> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`Exclusive supply atomic target is not a regular file: ${filePath}`);
    }
    return { dev: info.dev, ino: info.ino };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function assertTargetPolicy(
  filePath: string,
  policy: ExclusiveSupplyAtomicTargetPolicy,
  initial: RegularTargetSnapshot | null,
  current: RegularTargetSnapshot | null,
): void {
  if (policy === "must-not-exist" && current !== null) {
    throw new Error(`Exclusive supply atomic target already exists: ${filePath}`);
  }
  if (policy === "must-exist-regular" && current === null) {
    throw new Error(`Exclusive supply atomic target disappeared: ${filePath}`);
  }
  if (
    (initial === null && current !== null) ||
    (initial !== null && (
      current === null || current.dev !== initial.dev || current.ino !== initial.ino
    ))
  ) {
    throw new Error(`Exclusive supply atomic target changed concurrently: ${filePath}`);
  }
}

async function fsyncDirectory(directoryPath: string): Promise<void> {
  const handle = await open(
    directoryPath,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | constants.O_NOFOLLOW,
  );
  try {
    const info = await handle.stat();
    if (!info.isDirectory()) {
      throw new Error(`Exclusive supply atomic parent is not a directory: ${directoryPath}`);
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Durable atomic publication for transaction authority/evidence. The caller
 * must hold the shared script-generation flock for workbook/status writes.
 * The file is fsynced before rename, the parent directory is fsynced after,
 * and any symlink/non-regular target or cooperative replacement race fails
 * closed instead of being followed or overwritten. */
export async function writeExclusiveSupplyTextAtomic(
  filePath: string,
  contents: string,
  options: {
    target?: ExclusiveSupplyAtomicTargetPolicy;
    expectedSha256?: string;
  } = {},
): Promise<void> {
  const targetPolicy = options.target ?? "regular-or-absent";
  const initial = await regularTargetSnapshot(filePath);
  if (targetPolicy === "must-not-exist" && initial !== null) {
    throw new Error(`Exclusive supply atomic target already exists: ${filePath}`);
  }
  if (targetPolicy === "must-exist-regular" && initial === null) {
    throw new Error(`Exclusive supply atomic target does not exist: ${filePath}`);
  }
  if (options.expectedSha256 !== undefined) {
    if (!SHA256_PATTERN.test(options.expectedSha256)) {
      throw new Error("Exclusive supply atomic expected SHA-256 is malformed.");
    }
    if (initial === null || exclusiveSupplySha256(await readExclusiveSupplyRegularFile(filePath)) !== options.expectedSha256) {
      throw new Error(`Exclusive supply atomic target does not match its expected SHA-256: ${filePath}`);
    }
  }
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.partial`;
  let handle: FileHandle | undefined;
  try {
    handle = await open(
      tempPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    const current = await regularTargetSnapshot(filePath);
    assertTargetPolicy(filePath, targetPolicy, initial, current);
    if (
      options.expectedSha256 !== undefined &&
      exclusiveSupplySha256(await readExclusiveSupplyRegularFile(filePath)) !== options.expectedSha256
    ) {
      throw new Error(`Exclusive supply atomic target changed after SHA verification: ${filePath}`);
    }
    if (initial === null) {
      // link(2) is create-if-absent, so a symlink or competing evidence file
      // appearing after the final lstat cannot be silently overwritten.
      await link(tempPath, filePath);
      await rm(tempPath);
    } else {
      await rename(tempPath, filePath);
    }
    const published = await readExclusiveSupplyRegularFile(filePath);
    if (exclusiveSupplySha256(published) !== exclusiveSupplySha256(contents)) {
      throw new Error(`Exclusive supply atomic publication changed unexpectedly: ${filePath}`);
    }
    await fsyncDirectory(path.dirname(filePath));
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export function isCommittedExclusiveSupplyStatus(status: string): boolean {
  return COMMITTED_STATUS_PATTERN.test(status.trim());
}

export async function recoverExclusiveSupplyTransaction(params: {
  transactionDir: string;
  clientId: string;
  expectedCount: number;
  stagePath: string;
  workbookPath: string;
  ledgerPath: string;
}): Promise<{
  rows: ExclusiveScriptRow[];
  recovery: ExclusiveSupplyRecoveryKind;
  status: string;
}> {
  const [transactionDir, stagePath, workbookPath, ledgerPath] = await Promise.all([
    canonicalExclusiveSupplyDirectoryPath(params.transactionDir),
    canonicalExclusiveSupplyFilePath(params.stagePath),
    canonicalExclusiveSupplyFilePath(params.workbookPath),
    canonicalExclusiveSupplyFilePath(params.ledgerPath),
  ]);
  if (
    path.dirname(transactionDir) !== path.dirname(stagePath) ||
    stagePath === workbookPath ||
    stagePath === ledgerPath ||
    workbookPath === ledgerPath ||
    path.extname(stagePath).toLowerCase() !== ".json" ||
    !/^transaction-\d{3}-\d+$/.test(path.basename(transactionDir))
  ) {
    throw new Error("Exclusive supply recovery transaction path is not server-scoped.");
  }
  const receipt = parseExclusiveSupplyTransactionReceipt(
    await readExclusiveSupplyRegularFile(path.join(transactionDir, "supply-receipt.json")),
  );
  const [receiptStagePath, receiptWorkbookPath, receiptLedgerPath] = await Promise.all([
    canonicalExclusiveSupplyFilePath(receipt.stage.path),
    canonicalExclusiveSupplyFilePath(receipt.workbook.path),
    canonicalExclusiveSupplyFilePath(receipt.ledger.path),
  ]);
  if (
    receipt.companyId !== params.clientId ||
    receipt.count !== params.expectedCount ||
    receiptStagePath !== stagePath ||
    receiptWorkbookPath !== workbookPath ||
    receiptLedgerPath !== ledgerPath
  ) {
    throw new Error("Exclusive supply transaction receipt does not match the requested chunk.");
  }

  const [stageContents, workbookBefore, ledgerBefore, preManifestRaw] = await Promise.all([
    readExclusiveSupplyRegularFile(stagePath),
    readExclusiveSupplyRegularFile(path.join(transactionDir, "workbook.before.json")),
    readExclusiveSupplyRegularFile(path.join(transactionDir, "ledger.before.json")),
    readExclusiveSupplyRegularFile(path.join(transactionDir, "pre.sha256")),
  ]);
  const expectedPreManifest = exactShaManifest({
    workbookPath: receipt.workbook.path,
    workbookSha256: receipt.workbook.beforeSha256,
    ledgerPath: receipt.ledger.path,
    ledgerSha256: receipt.ledger.beforeSha256,
  });
  if (
    exclusiveSupplySha256(stageContents) !== receipt.stage.sha256 ||
    exclusiveSupplySha256(workbookBefore) !== receipt.workbook.beforeSha256 ||
    exclusiveSupplySha256(ledgerBefore) !== receipt.ledger.beforeSha256 ||
    preManifestRaw !== expectedPreManifest
  ) {
    throw new Error("Exclusive supply transaction snapshot or stage SHA does not match its receipt.");
  }

  const rows = readJsonExclusiveScripts(stageContents, {
    start: 1,
    limit: params.expectedCount + 1,
  });
  const rowReceipts = rows.map((row) => ({
    number: row.number,
    fingerprint: exclusiveSupplyRowFingerprint(row.script),
  }));
  if (
    rows.length !== params.expectedCount ||
    JSON.stringify(rowReceipts) !== JSON.stringify(receipt.stage.rows)
  ) {
    throw new Error("Exclusive supply transaction stage rows do not match its exact receipt.");
  }
  const expectedWorkbook = serializeExclusiveScriptWorkbookAppend({
    workbookBefore,
    companyId: params.clientId,
    rows,
  });
  if (exclusiveSupplySha256(expectedWorkbook) !== receipt.workbook.afterSha256) {
    throw new Error("Exclusive supply transaction expected workbook SHA does not match its receipt.");
  }

  const [currentWorkbook, currentLedger, statusRaw, postManifestRaw] = await Promise.all([
    readExclusiveSupplyRegularFile(workbookPath),
    readExclusiveSupplyRegularFile(ledgerPath),
    readOptionalRegularFile(path.join(transactionDir, "status")),
    readOptionalRegularFile(path.join(transactionDir, "post.sha256")),
  ]);
  const workbookSha256 = exclusiveSupplySha256(currentWorkbook);
  const ledgerSha256 = exclusiveSupplySha256(currentLedger);
  if (ledgerSha256 !== receipt.ledger.afterSha256) {
    throw new Error("Exclusive supply ledger is not the exact post-generation authority; recovery is ambiguous.");
  }
  if (postManifestRaw !== null) {
    if (postManifestRaw !== exactShaManifest({
      workbookPath: receipt.workbook.path,
      workbookSha256: receipt.workbook.afterSha256,
      ledgerPath: receipt.ledger.path,
      ledgerSha256: receipt.ledger.afterSha256,
    })) {
      throw new Error("Exclusive supply post-transaction SHA manifest is inconsistent.");
    }
  }

  const status = statusRaw?.trim() ?? "";
  let recovery: ExclusiveSupplyRecoveryKind;
  if (workbookSha256 === receipt.workbook.beforeSha256) {
    if (status || postManifestRaw !== null) {
      throw new Error("Exclusive supply transaction claims completion before its workbook append.");
    }
    await writeExclusiveSupplyTextAtomic(workbookPath, expectedWorkbook, {
      target: "must-exist-regular",
      expectedSha256: receipt.workbook.beforeSha256,
    });
    if (exclusiveSupplySha256(await readExclusiveSupplyRegularFile(workbookPath)) !== receipt.workbook.afterSha256) {
      throw new Error("Exclusive supply workbook recovery write failed verification.");
    }
    recovery = "stage_before_workbook_append";
  } else if (workbookSha256 === receipt.workbook.afterSha256) {
    if (isCommittedExclusiveSupplyStatus(status)) {
      recovery = "already_committed";
    } else if (status === "PENDING_MANUAL_REVIEW") {
      if (postManifestRaw === null) {
        throw new Error("Exclusive supply pending status has no post-transaction SHA manifest.");
      }
      recovery = "pending_validation";
    } else if (!status) {
      recovery = "workbook_append_before_status";
    } else {
      throw new Error(`Exclusive supply transaction has unsafe status: ${status}`);
    }
  } else {
    throw new Error("Exclusive supply workbook is neither the exact pre-state nor exact appended post-state.");
  }

  const postManifestPath = path.join(transactionDir, "post.sha256");
  if (postManifestRaw === null) {
    await writeExclusiveSupplyTextAtomic(postManifestPath, exactShaManifest({
      workbookPath: receipt.workbook.path,
      workbookSha256: receipt.workbook.afterSha256,
      ledgerPath: receipt.ledger.path,
      ledgerSha256: receipt.ledger.afterSha256,
    }), { target: "must-not-exist" });
  }
  const recoveredStatus = recovery === "already_committed"
    ? status
    : `COMMITTED_AUTOMATIC_VALIDATED recovered=${recovery}`;
  if (recovery !== "already_committed") {
    await writeExclusiveSupplyTextAtomic(
      path.join(transactionDir, "status"),
      `${recoveredStatus}\n`,
      statusRaw === null
        ? { target: "must-not-exist" }
        : {
            target: "must-exist-regular",
            expectedSha256: exclusiveSupplySha256(statusRaw),
          },
    );
  }
  return { rows, recovery, status: recoveredStatus };
}

/** A pointer without stage bytes may represent a paid provider call whose
 * response was lost before persistence. Only the wrapper's explicit
 * pre-backup abort marker proves generation never began. */
export async function assertExclusiveSupplyProviderRetrySafe(
  transactionDir: string,
): Promise<void> {
  const status = (await readOptionalRegularFile(path.join(transactionDir, "status")))?.trim() ?? "";
  if (/^ABORTED_BEFORE_BACKUP\b.*\bno_generation_started$/.test(status)) return;
  throw new Error(
    "Exclusive supply transaction has no recoverable stage and may already have incurred paid generation; " +
    "refusing an automatic provider retry and preserving transaction evidence for manual recovery.",
  );
}
