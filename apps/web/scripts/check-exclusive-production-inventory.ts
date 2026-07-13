#!/usr/bin/env node

import path from "node:path";

import { readExclusiveScriptWorkbook } from "@/lib/exclusiveBatchWorkbook";
import { assessCurrentExclusiveProductionInventory } from "@/lib/exclusiveProductionInventory";

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const companyId = argument("company")?.trim();
  const workbookArgument = argument("workbook")?.trim();
  const format = argument("format") ?? "json";
  if (!companyId || !workbookArgument) {
    throw new Error("Usage: check-exclusive-production-inventory.ts --company=<id> --workbook=<path> [--format=json|tsv]");
  }
  if (format !== "json" && format !== "tsv") {
    throw new Error(`Unsupported output format: ${format}`);
  }

  const workbook = path.resolve(workbookArgument);
  const rows = await readExclusiveScriptWorkbook(workbook);
  // Deployment readiness must use the same current-server asset rebuild as
  // production reservation, not merely trust a historical contract shape.
  const assessment = await assessCurrentExclusiveProductionInventory(companyId, rows);
  const result = {
    companyId,
    workbook,
    total: assessment.total,
    producible: assessment.producible,
    excluded: assessment.invalid,
  };

  if (format === "tsv") {
    process.stdout.write(`${result.total}\t${result.producible}\t${result.excluded}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
