import { pathToFileURL } from "node:url";

import { recoverExclusiveSupplyTransaction } from "@/lib/exclusiveSupplyTransaction";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const clientId = argValue("client");
  const countRaw = argValue("count");
  const transactionDir = argValue("transaction-dir");
  const stagePath = argValue("stage");
  const workbookPath = argValue("workbook");
  const ledgerPath = argValue("ledger");
  const expectedCount = Number(countRaw);
  if (!clientId || !/^[a-z0-9][a-z0-9_-]*$/.test(clientId)) {
    throw new Error("A safe --client is required for Exclusive supply recovery.");
  }
  if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > 200) {
    throw new Error("--count must be an integer between 1 and 200.");
  }
  if (!transactionDir || !stagePath || !workbookPath || !ledgerPath) {
    throw new Error("--transaction-dir, --stage, --workbook, and --ledger are required.");
  }
  const result = await recoverExclusiveSupplyTransaction({
    transactionDir,
    clientId,
    expectedCount,
    stagePath,
    workbookPath,
    ledgerPath,
  });
  console.log(
    `Exclusive supply recovery verified ${result.rows.length} rows (${result.recovery}); no provider call was made.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
