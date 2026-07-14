/**
 * Script supply CLI: generates brand-safe Peter/Stewie scripts from the
 * company playbook + config, dedups against the cross-company ledger, and
 * writes a JSON workbook cli-render-batch accepts directly.
 *
 * Usage:
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/generate-scripts.ts --company=cluely --count=30 --out=.local/cluely-scripts-batch2.json
 */
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

import { isDirectExecution } from "@/lib/_node/directExecution";
import {
  serializeExclusiveScriptWorkbookAppend,
  type ExclusiveScriptRow,
} from "@/lib/exclusiveBatchWorkbook";
import { generateCompanyScripts } from "@/lib/scriptGeneration";
import { exclusiveScriptFingerprint } from "@/lib/exclusiveBatchQuality";
import {
  createExclusiveSupplyTransactionReceipt,
  exclusiveSupplySha256,
  readExclusiveSupplyRegularFile,
  writeExclusiveSupplyTextAtomic,
} from "@/lib/exclusiveSupplyTransaction";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

/** Keep a bounded recovery set: the newest high-frequency snapshots plus one
 * older snapshot per UTC day. Without retention, copying the whole growing
 * workbook every three supplied scripts grows disk usage quadratically. */
export async function pruneScriptWorkbookBackups(
  backupDir: string,
  workbookBasename: string,
  options: { recent?: number; daily?: number } = {},
): Promise<void> {
  const recentLimit = Math.max(1, Math.min(500, options.recent ?? 48));
  const dailyLimit = Math.max(0, Math.min(365, options.daily ?? 30));
  const prefix = `${workbookBasename}.`;
  const entries = (await readdir(backupDir).catch(() => []))
    .filter((name) => name.startsWith(prefix) && name.endsWith(".bak"));
  const snapshots = (await Promise.all(entries.map(async (name) => {
    const filePath = path.join(backupDir, name);
    const info = await stat(filePath).catch(() => null);
    return info?.isFile() ? { name, filePath, mtimeMs: info.mtimeMs } : null;
  })))
    .filter((entry): entry is { name: string; filePath: string; mtimeMs: number } => entry !== null)
    .sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name));
  const keep = new Set(snapshots.slice(0, recentLimit).map((entry) => entry.filePath));
  const keptDays = new Set<string>();
  for (const snapshot of snapshots.slice(recentLimit)) {
    const day = new Date(snapshot.mtimeMs).toISOString().slice(0, 10);
    if (keptDays.size < dailyLimit && !keptDays.has(day)) {
      keptDays.add(day);
      keep.add(snapshot.filePath);
    }
  }
  await Promise.all(snapshots
    .filter((snapshot) => !keep.has(snapshot.filePath))
    .map((snapshot) => rm(snapshot.filePath, { force: true })));
}

async function main(): Promise<number> {
  const companyId = argValue("company");
  if (!companyId) {
    console.error("--company=<id> is required.");
    return 1;
  }
  const count = Math.max(1, Math.min(200, Number.parseInt(argValue("count") ?? "30", 10) || 30));
  const maxAttemptsArg = argValue("max-attempts");
  const maxAttempts = maxAttemptsArg === undefined
    ? undefined
    : Math.max(1, Number.parseInt(maxAttemptsArg, 10) || 1);
  const appendTarget = argValue("append-to") ? path.resolve(argValue("append-to")!) : undefined;
  const supplyReceiptPath = argValue("supply-receipt")
    ? path.resolve(argValue("supply-receipt")!)
    : undefined;
  if (supplyReceiptPath && !appendTarget) {
    throw new Error("--supply-receipt requires --append-to.");
  }
  let targetDocument: { companyId?: string; scripts: ExclusiveScriptRow[] } | undefined;
  let workbookBefore: string | undefined;
  if (appendTarget) {
    workbookBefore = await readExclusiveSupplyRegularFile(appendTarget);
    const parsed = JSON.parse(workbookBefore) as typeof targetDocument | ExclusiveScriptRow[];
    targetDocument = Array.isArray(parsed) ? { companyId, scripts: parsed } : parsed;
    if (!targetDocument || !Array.isArray(targetDocument.scripts)) {
      throw new Error(`Append target is not a JSON script workbook: ${appendTarget}`);
    }
  }
  const requestedStart = argValue("start");
  const nextTargetNumber = Math.max(0, ...(targetDocument?.scripts ?? []).map((row) => Number(row.number) || 0)) + 1;
  const startNumber = Math.max(1, Number.parseInt(requestedStart ?? String(nextTargetNumber || 1), 10) || 1);
  const outPath = path.resolve(argValue("out") ?? `.local/${companyId}-scripts-${count}.json`);
  if (appendTarget && appendTarget === outPath) {
    throw new Error("--out must be a staging file when --append-to is used.");
  }
  const ledgerPath = path.resolve(
    process.env.SCRIPT_GENERATION_LEDGER_PATH?.trim() ||
      path.join(process.cwd(), ".local", "script-ledger.json"),
  );
  const ledgerBefore = supplyReceiptPath
    ? await readExclusiveSupplyRegularFile(ledgerPath)
    : undefined;

  console.log(`Generating ${count} scripts for ${companyId} (dedup vs cross-company ledger)...`);
  const { accepted, rejected } = await generateCompanyScripts({
    companyId,
    count,
    startNumber,
    existingScripts: targetDocument?.scripts.map((row) => row.script),
    maxAttempts,
    persistLedgerOnlyWhenComplete: Boolean(appendTarget),
  });

  const stageContents = JSON.stringify({ companyId, scripts: accepted }, null, 2);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeExclusiveSupplyTextAtomic(outPath, stageContents, {
    target: supplyReceiptPath ? "must-not-exist" : "regular-or-absent",
  });
  console.log(`\naccepted: ${accepted.length} -> ${outPath}`);
  if (rejected.length) {
    console.log(`rejected: ${rejected.length}`);
    const reasonCounts = new Map<string, number>();
    for (const item of rejected) {
      for (const reason of item.reasons) {
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      }
    }
    console.log("rejection reason totals:");
    for (const [reason, total] of [...reasonCounts].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${total}x ${reason}`);
    }
    console.log("first rejection examples:");
    for (const item of rejected.slice(0, 8)) {
      console.log(`  - [${item.angle}] ${item.reasons.join("; ")}`);
    }
    if (process.env.SCRIPT_GENERATION_DEBUG_REJECTIONS === "1") {
      const configuredDebugLimit = Number.parseInt(
        process.env.SCRIPT_GENERATION_DEBUG_REJECTION_LIMIT ?? "3",
        10,
      );
      const debugLimit = Number.isFinite(configuredDebugLimit)
        ? Math.max(0, Math.min(12, configuredDebugLimit))
        : 3;
      const debugExamples = rejected.filter((item) => item.script).slice(0, debugLimit);
      if (debugExamples.length > 0) {
        console.log(`debug rejected scripts (up to ${debugLimit} with candidate text):`);
      }
      for (const item of debugExamples) {
        console.log(`\n[${item.angle}]\n${item.script}`);
      }
    }
  }
  for (const script of accepted.slice(0, 3)) {
    console.log(`\n#${script.number} ${script.angle}\n${script.script.split("\n").slice(0, 3).join("\n")}\n  ...`);
  }
  if (appendTarget) {
    if (accepted.length !== count) {
      console.error(`Refusing to modify ${appendTarget}: generated ${accepted.length}/${count} required scripts.`);
      return 1;
    }
    const existingNumbers = new Set(targetDocument!.scripts.map((row) => Number(row.number)));
    const existingFingerprints = new Set(targetDocument!.scripts.map((row) => exclusiveScriptFingerprint(row.script)));
    for (const row of accepted) {
      const fingerprint = exclusiveScriptFingerprint(row.script);
      if (existingNumbers.has(row.number) || existingFingerprints.has(fingerprint)) {
        console.error(`Refusing to modify ${appendTarget}: duplicate script number or content at #${row.number}.`);
        return 1;
      }
      existingNumbers.add(row.number);
      existingFingerprints.add(fingerprint);
    }
    const workbookAfter = serializeExclusiveScriptWorkbookAppend({
      workbookBefore: workbookBefore!,
      companyId,
      rows: accepted,
    });
    if (supplyReceiptPath) {
      const ledgerAfter = await readExclusiveSupplyRegularFile(ledgerPath);
      const receipt = createExclusiveSupplyTransactionReceipt({
        companyId,
        count,
        stagePath: outPath,
        stageContents,
        rows: accepted,
        workbookPath: appendTarget,
        workbookBefore: workbookBefore!,
        workbookAfter,
        ledgerPath,
        ledgerBefore: ledgerBefore!,
        ledgerAfter,
      });
      await writeExclusiveSupplyTextAtomic(
        supplyReceiptPath,
        JSON.stringify(receipt, null, 2),
        { target: "must-not-exist" },
      );
    }
    const backupDir = path.join(path.dirname(appendTarget), "script-workbook-backups");
    await mkdir(backupDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(backupDir, `${path.basename(appendTarget)}.${timestamp}.bak`);
    await writeExclusiveSupplyTextAtomic(backupPath, workbookBefore!, {
      target: "must-not-exist",
    });
    await pruneScriptWorkbookBackups(backupDir, path.basename(appendTarget));
    await writeExclusiveSupplyTextAtomic(appendTarget, workbookAfter, {
      target: "must-exist-regular",
      expectedSha256: exclusiveSupplySha256(workbookBefore!),
    });
    console.log(`appended: ${accepted.length} -> ${appendTarget}`);
    console.log(`backup:   ${backupPath}`);
  }
  console.log(`\nRender: pnpm render:cli-batch --company=${companyId} --xlsx=${outPath} --limit=${accepted.length} --execute`);
  return accepted.length >= count ? 0 : 1;
}

if (isDirectExecution(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
