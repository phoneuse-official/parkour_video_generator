/**
 * Script supply CLI: generates brand-safe Peter/Stewie scripts from the
 * company playbook + config, dedups against the cross-company ledger, and
 * writes a JSON workbook cli-render-batch accepts directly.
 *
 * Usage:
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/generate-scripts.ts --company=cluely --count=30 --out=.local/cluely-scripts-batch2.json
 */
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { generateCompanyScripts } from "@/lib/scriptGeneration";
import { exclusiveScriptFingerprint } from "@/lib/exclusiveBatchQuality";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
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
  let targetDocument: { companyId?: string; scripts: Array<{ number: number; angle: string; script: string; variantId?: string }> } | undefined;
  if (appendTarget) {
    const parsed = JSON.parse(await readFile(appendTarget, "utf8")) as typeof targetDocument | Array<{ number: number; angle: string; script: string; variantId?: string }>;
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

  console.log(`Generating ${count} scripts for ${companyId} (dedup vs cross-company ledger)...`);
  const { accepted, rejected } = await generateCompanyScripts({
    companyId,
    count,
    startNumber,
    existingScripts: targetDocument?.scripts.map((row) => row.script),
    maxAttempts,
  });

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify({ companyId, scripts: accepted }, null, 2), "utf8");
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
      const debugExamples = rejected.filter((item) => item.script).slice(0, 3);
      if (debugExamples.length > 0) console.log("debug rejected scripts (first 3 with candidate text):");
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
    const backupDir = path.join(path.dirname(appendTarget), "script-workbook-backups");
    await mkdir(backupDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(backupDir, `${path.basename(appendTarget)}.${timestamp}.bak`);
    await copyFile(appendTarget, backupPath);
    const tempPath = `${appendTarget}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify({
      ...targetDocument,
      companyId,
      scripts: [...targetDocument!.scripts, ...accepted],
    }, null, 2), "utf8");
    await rename(tempPath, appendTarget);
    console.log(`appended: ${accepted.length} -> ${appendTarget}`);
    console.log(`backup:   ${backupPath}`);
  }
  console.log(`\nRender: pnpm render:cli-batch --company=${companyId} --xlsx=${outPath} --limit=${accepted.length} --execute`);
  return accepted.length >= count ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
