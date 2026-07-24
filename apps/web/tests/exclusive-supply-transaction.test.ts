import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { serializeExclusiveScriptWorkbookAppend, type ExclusiveScriptRow } from "@/lib/exclusiveBatchWorkbook";
import {
  assertExclusiveSupplyProviderRetrySafe,
  createExclusiveSupplyTransactionReceipt,
  exclusiveSupplySha256,
  recoverExclusiveSupplyTransaction,
  writeExclusiveSupplyTextAtomic,
} from "@/lib/exclusiveSupplyTransaction";

let root = "";

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-supply-recovery-"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const existingRow: ExclusiveScriptRow = {
  number: 1,
  angle: "existing",
  script: "Stewie: Existing authoritative workbook row.",
};
const suppliedRows: ExclusiveScriptRow[] = [
  {
    number: 2,
    angle: "supplied two",
    script: "Stewie: First exact recovered supply row.",
  },
  {
    number: 3,
    angle: "supplied three",
    script: "Stewie: Second exact recovered supply row.",
  },
];

async function transactionFixture(name: string, workbookState: "before" | "after" | "partial") {
  const stagingDir = path.join(root, name);
  const transactionDir = path.join(stagingDir, "transaction-001-1720000000000");
  const stagePath = path.join(stagingDir, "chunk-001.json");
  const workbookPath = path.join(root, `${name}-workbook.json`);
  const ledgerPath = path.join(root, `${name}-ledger.json`);
  await mkdir(transactionDir, { recursive: true });
  const workbookBefore = JSON.stringify({ companyId: "dapital", scripts: [existingRow] }, null, 2);
  const stageContents = JSON.stringify({ companyId: "dapital", scripts: suppliedRows }, null, 2);
  const workbookAfter = serializeExclusiveScriptWorkbookAppend({
    workbookBefore,
    companyId: "dapital",
    rows: suppliedRows,
  });
  const partialWorkbook = serializeExclusiveScriptWorkbookAppend({
    workbookBefore,
    companyId: "dapital",
    rows: suppliedRows.slice(0, 1),
  });
  const ledgerBefore = JSON.stringify({ entries: [{ hook: "before" }] }, null, 2);
  const ledgerAfter = JSON.stringify({ entries: [{ hook: "before" }, { hook: "supplied" }] }, null, 2);
  const receipt = createExclusiveSupplyTransactionReceipt({
    companyId: "dapital",
    count: suppliedRows.length,
    createdAt: "2026-07-13T00:00:00.000Z",
    stagePath,
    stageContents,
    rows: suppliedRows,
    workbookPath,
    workbookBefore,
    workbookAfter,
    ledgerPath,
    ledgerBefore,
    ledgerAfter,
  });
  await Promise.all([
    writeFile(stagePath, stageContents),
    writeFile(workbookPath, workbookState === "before"
      ? workbookBefore
      : workbookState === "after" ? workbookAfter : partialWorkbook),
    writeFile(ledgerPath, ledgerAfter),
    writeFile(path.join(transactionDir, "workbook.before.json"), workbookBefore),
    writeFile(path.join(transactionDir, "ledger.before.json"), ledgerBefore),
    writeFile(path.join(transactionDir, "supply-receipt.json"), JSON.stringify(receipt, null, 2)),
    writeFile(
      path.join(transactionDir, "pre.sha256"),
      `${exclusiveSupplySha256(workbookBefore)}  ${workbookPath}\n` +
        `${exclusiveSupplySha256(ledgerBefore)}  ${ledgerPath}\n`,
    ),
  ]);
  return {
    transactionDir,
    stagePath,
    workbookPath,
    ledgerPath,
    workbookBefore,
    workbookAfter,
    partialWorkbook,
  };
}

function recoveryParams(fixture: Awaited<ReturnType<typeof transactionFixture>>) {
  return {
    transactionDir: fixture.transactionDir,
    clientId: "dapital",
    expectedCount: suppliedRows.length,
    stagePath: fixture.stagePath,
    workbookPath: fixture.workbookPath,
    ledgerPath: fixture.ledgerPath,
  };
}

describe("Exclusive auto-supply crash recovery", () => {
  it("commits a receipt-pinned stage after a crash before workbook append without a provider retry", async () => {
    const fixture = await transactionFixture("stage-before-append", "before");
    const result = await recoverExclusiveSupplyTransaction(recoveryParams(fixture));

    assert.equal(result.recovery, "stage_before_workbook_append");
    assert.deepEqual(result.rows.map((row) => row.number), [2, 3]);
    assert.equal(await readFile(fixture.workbookPath, "utf8"), fixture.workbookAfter);
    assert.equal(
      (await readFile(path.join(fixture.transactionDir, "status"), "utf8")).trim(),
      "COMMITTED_AUTOMATIC_VALIDATED recovered=stage_before_workbook_append",
    );
    assert.match(await readFile(path.join(fixture.transactionDir, "post.sha256"), "utf8"), /[a-f0-9]{64}/);

    const second = await recoverExclusiveSupplyTransaction(recoveryParams(fixture));
    assert.equal(second.recovery, "already_committed");
    assert.equal(await readFile(fixture.workbookPath, "utf8"), fixture.workbookAfter);
  });

  it("records a recovered commit after exact append but before wrapper status", async () => {
    const fixture = await transactionFixture("append-before-status", "after");
    const before = await readFile(fixture.workbookPath, "utf8");
    const result = await recoverExclusiveSupplyTransaction(recoveryParams(fixture));

    assert.equal(result.recovery, "workbook_append_before_status");
    assert.equal(await readFile(fixture.workbookPath, "utf8"), before);
    assert.equal(
      (await readFile(path.join(fixture.transactionDir, "status"), "utf8")).trim(),
      "COMMITTED_AUTOMATIC_VALIDATED recovered=workbook_append_before_status",
    );
  });

  it("matches a receipt through the deployed symlinked ledger parent", async () => {
    const fixture = await transactionFixture("symlinked-ledger-parent", "after");
    const linkedParent = path.join(root, "runtime-ledger-link");
    await symlink(root, linkedParent, "dir");
    const result = await recoverExclusiveSupplyTransaction({
      ...recoveryParams(fixture),
      ledgerPath: path.join(linkedParent, path.basename(fixture.ledgerPath)),
    });

    assert.equal(result.recovery, "workbook_append_before_status");
    assert.equal(
      (await readFile(path.join(fixture.transactionDir, "status"), "utf8")).trim(),
      "COMMITTED_AUTOMATIC_VALIDATED recovered=workbook_append_before_status",
    );
  });

  it("rejects both a partial workbook append and tampered stage while preserving evidence", async () => {
    const partial = await transactionFixture("partial-append", "partial");
    await assert.rejects(
      recoverExclusiveSupplyTransaction(recoveryParams(partial)),
      /neither the exact pre-state nor exact appended post-state/i,
    );
    assert.equal(await readFile(partial.workbookPath, "utf8"), partial.partialWorkbook);
    await assert.rejects(readFile(path.join(partial.transactionDir, "status"), "utf8"), /ENOENT/);

    const tampered = await transactionFixture("tampered-stage", "before");
    await writeFile(tampered.stagePath, `${await readFile(tampered.stagePath, "utf8")}\n `);
    await assert.rejects(
      recoverExclusiveSupplyTransaction(recoveryParams(tampered)),
      /snapshot or stage SHA does not match/i,
    );
    assert.equal(await readFile(tampered.workbookPath, "utf8"), tampered.workbookBefore);
    await assert.rejects(readFile(path.join(tampered.transactionDir, "status"), "utf8"), /ENOENT/);
  });

  it("blocks a new paid transaction when a pointer exists without stage evidence", async () => {
    const ambiguousDir = path.join(root, "missing-stage", "transaction-001-1720000000000");
    await mkdir(ambiguousDir, { recursive: true });
    await assert.rejects(
      assertExclusiveSupplyProviderRetrySafe(ambiguousDir),
      /may already have incurred paid generation/i,
    );

    await writeFile(
      path.join(ambiguousDir, "status"),
      "ABORTED_BEFORE_BACKUP signal=TERM exit=143 no_generation_started\n",
    );
    await assert.doesNotReject(assertExclusiveSupplyProviderRetrySafe(ambiguousDir));

    await writeFile(
      path.join(ambiguousDir, "status"),
      "ROLLED_BACK_AUTOMATIC_FAILURE exit=1\n",
    );
    await assert.rejects(
      assertExclusiveSupplyProviderRetrySafe(ambiguousDir),
      /may already have incurred paid generation/i,
    );
  });

  it("publishes authority as mode 0600 and rejects symlink targets without following them", async () => {
    const durableDir = path.join(root, "durable-authority");
    await mkdir(durableDir, { recursive: true });
    const authorityPath = path.join(durableDir, "authority.json");
    await writeFile(authorityPath, "before", { mode: 0o644 });
    await writeExclusiveSupplyTextAtomic(authorityPath, "after", {
      target: "must-exist-regular",
      expectedSha256: exclusiveSupplySha256("before"),
    });
    assert.equal(await readFile(authorityPath, "utf8"), "after");
    assert.equal((await stat(authorityPath)).mode & 0o777, 0o600);

    const outsidePath = path.join(durableDir, "outside.json");
    const linkPath = path.join(durableDir, "authority-link.json");
    await writeFile(outsidePath, "do-not-touch");
    await symlink(outsidePath, linkPath);
    await assert.rejects(
      writeExclusiveSupplyTextAtomic(linkPath, "tampered"),
      /not a regular file/i,
    );
    assert.equal(await readFile(outsidePath, "utf8"), "do-not-touch");
  });

  it("persists the receipt before append and executes recovery under the shared flock", async () => {
    const webRoot = path.resolve(import.meta.dirname, "..");
    const generator = await readFile(path.join(webRoot, "scripts/generate-scripts.ts"), "utf8");
    const batch = await readFile(path.join(webRoot, "lib/dapitalClientBatch.ts"), "utf8");
    const transaction = await readFile(path.join(webRoot, "lib/exclusiveSupplyTransaction.ts"), "utf8");
    const wrapper = await readFile(path.resolve(webRoot, "..", "..", "scripts/run-script-generation-transaction.sh"), "utf8");
    const stageWrite = generator.indexOf("await writeExclusiveSupplyTextAtomic(outPath, stageContents");
    const receiptWrite = generator.indexOf("supplyReceiptPath,\n        JSON.stringify(receipt", stageWrite);
    const workbookAppend = generator.indexOf("await writeExclusiveSupplyTextAtomic(appendTarget", receiptWrite);
    assert.ok(stageWrite > 0 && stageWrite < receiptWrite && receiptWrite < workbookAppend);

    const recoveryLock = batch.indexOf('process.env.PARKOURFORGE_FLOCK_COMMAND?.trim() || "flock"');
    const recoveryScript = batch.indexOf("recover-exclusive-supply-transaction.ts", recoveryLock - 500);
    const recoveryCall = batch.indexOf("await recoverSupplyChunkUnderGenerationLock", recoveryLock);
    assert.ok(recoveryScript > 0 && recoveryScript < recoveryLock);
    assert.ok(recoveryLock < recoveryCall);

    const atomicWrite = transaction.indexOf("export async function writeExclusiveSupplyTextAtomic");
    const fileSync = transaction.indexOf("await handle.sync()", atomicWrite);
    const atomicRename = transaction.indexOf("await rename(tempPath, filePath)", fileSync);
    const directorySync = transaction.indexOf("await fsyncDirectory(path.dirname(filePath))", atomicRename);
    assert.ok(atomicWrite > 0 && atomicWrite < fileSync && fileSync < atomicRename && atomicRename < directorySync);

    const flockHeld = wrapper.indexOf('"$FLOCK" -x 9');
    const snapshotPublish = wrapper.indexOf('durable_publish "$TXN/workbook.before.json.partial"', flockHeld);
    const childLaunch = wrapper.indexOf('"$NODE" "${GENERATOR_ARGS[@]}" &', snapshotPublish);
    const postPublish = wrapper.indexOf('durable_publish "$TXN/post.sha256.partial"', childLaunch);
    const statusPublish = wrapper.indexOf('write_status "PENDING_MANUAL_REVIEW"', postPublish);
    assert.ok(
      flockHeld > 0 && flockHeld < snapshotPublish && snapshotPublish < childLaunch &&
      childLaunch < postPublish && postPublish < statusPublish,
    );
    assert.match(wrapper, /os\.fsync\(source_fd\)[\s\S]+os\.replace\(source, target\)[\s\S]+os\.fsync\(directory_fd\)/);

    const safePrior = batch.indexOf("await priorSupplyTransactionForSafeRetry(paths)");
    const newTransaction = batch.indexOf("const transactionDir = path.join(", safePrior);
    const paidWrapper = batch.indexOf("await runInherited(generationTransactionPath", newTransaction);
    assert.ok(safePrior > 0 && safePrior < newTransaction && newTransaction < paidWrapper);

    const completedGate = batch.indexOf("async function completedSupplyChunkRows");
    const recoveredStageAssessment = batch.indexOf("await assessCurrentExclusiveSupplyRows(", completedGate);
    const recoveredStageCommit = batch.indexOf("await recoverSupplyChunkUnderGenerationLock", recoveredStageAssessment);
    assert.ok(
      completedGate > 0 && completedGate < recoveredStageAssessment &&
      recoveredStageAssessment < recoveredStageCommit,
    );
    const supplyLoop = batch.indexOf("export async function runExclusiveBatchSupply");
    const resumeGate = batch.indexOf("let chunkRows = await completedSupplyChunkRows", supplyLoop);
    const newPaidCall = batch.indexOf("await runInherited(generationTransactionPath", resumeGate);
    const freshStageAssessment = batch.indexOf("chunkRows = await assessCurrentExclusiveSupplyRows", newPaidCall);
    const freshStageCommit = batch.indexOf("await recoverSupplyChunkUnderGenerationLock", freshStageAssessment);
    const renderSelectionMerge = batch.indexOf("const selected = mergeSupplySelectionRows", freshStageCommit);
    assert.ok(
      supplyLoop > 0 && supplyLoop < resumeGate && resumeGate < newPaidCall &&
      newPaidCall < freshStageAssessment && freshStageAssessment < freshStageCommit &&
      freshStageCommit < renderSelectionMerge,
    );
  });
});
