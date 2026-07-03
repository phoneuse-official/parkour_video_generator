/**
 * Script supply CLI: generates brand-safe Peter/Stewie scripts from the
 * company playbook + config, dedups against the cross-company ledger, and
 * writes a JSON workbook cli-render-batch accepts directly.
 *
 * Usage:
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/generate-scripts.ts --company=cluely --count=30 --out=.local/cluely-scripts-batch2.json
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { generateCompanyScripts } from "@/lib/scriptGeneration";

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
  const startNumber = Math.max(1, Number.parseInt(argValue("start") ?? "1", 10) || 1);
  const outPath = path.resolve(argValue("out") ?? `.local/${companyId}-scripts-${count}.json`);

  console.log(`Generating ${count} scripts for ${companyId} (dedup vs cross-company ledger)...`);
  const { accepted, rejected } = await generateCompanyScripts({ companyId, count, startNumber });

  await writeFile(outPath, JSON.stringify({ companyId, scripts: accepted }, null, 2), "utf8");
  console.log(`\naccepted: ${accepted.length} -> ${outPath}`);
  if (rejected.length) {
    console.log(`rejected: ${rejected.length}`);
    for (const item of rejected.slice(0, 8)) {
      console.log(`  - [${item.angle}] ${item.reasons[0]}`);
    }
  }
  for (const script of accepted.slice(0, 3)) {
    console.log(`\n#${script.number} ${script.angle}\n${script.script.split("\n").slice(0, 3).join("\n")}\n  ...`);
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
