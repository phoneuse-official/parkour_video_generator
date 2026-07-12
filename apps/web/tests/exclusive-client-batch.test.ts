import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

let generatedDir = "";
let batchModule: typeof import("../lib/dapitalClientBatch");
let exclusiveVariantId: typeof import("../lib/exclusiveBatchWorkbook")["exclusiveVariantId"];
const originalBatchEnvironment = {
  DAPITAL_SCRIPT_XLSX: process.env.DAPITAL_SCRIPT_XLSX,
  DAPITAL_RENDER_DIR: process.env.DAPITAL_RENDER_DIR,
  GENERATED_DIR: process.env.GENERATED_DIR,
  VPS_RENDER_SCHEDULER_STATE_PATH: process.env.VPS_RENDER_SCHEDULER_STATE_PATH,
};

before(async () => {
  generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-exclusive-batch-"));
  process.env.GENERATED_DIR = generatedDir;
  process.env.DAPITAL_SCRIPT_XLSX = path.join(generatedDir, "dapital-workbook.json");
  process.env.DAPITAL_RENDER_DIR = path.join(generatedDir, "renders");
  process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(
    generatedDir,
    "history",
    "scheduler-test.json",
  );
  batchModule = await import(`../lib/dapitalClientBatch.ts?exclusive-batch-test=${Date.now()}`);
  ({ exclusiveVariantId } = await import("../lib/exclusiveBatchWorkbook"));
});

after(async () => {
  await rm(generatedDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalBatchEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const VALID_DAPITAL_SCRIPT = `Peter: Why does every trader discover the biggest market story after the move is already crowded?
Stewie: Because the loudest timeline usually repeats a signal after everyone has already seen it.
Peter: So the real trap is arriving late, chasing noise, and mistaking popularity for useful context.
Stewie: Exactly, a better workflow starts by comparing regional discussion, source pages, and the market reaction.
Peter: That sounds less exciting than copying a screenshot from a creator who deletes every losing post.
Stewie: Dapital organizes a global trading feed so you can inspect ideas and context in one place.
Peter: So I still verify the source and decide for myself instead of treating the feed as advice.
Stewie: Correct, the useful part is seeing the conversation earlier while keeping the evidence attached.
Peter: That gives me a research workflow, not a magic promise that every idea will work.
Stewie: Comment ALPHA and I will send the TOPIC market research watchlist.`;

function scriptFor(topic: string): string {
  return VALID_DAPITAL_SCRIPT.replace("TOPIC", topic);
}

describe("exclusive client auto-resume selection", () => {
  it("skips rendered work, reserves concurrent runs without overlap, and never partially starts a shortage", async () => {
    const {
      ExclusiveBatchInventoryError,
      getClientBatchInventory,
      startClientBatchRun,
    } = batchModule;
    const outputDir = path.join(generatedDir, "renders");
    const workbookPath = path.join(generatedDir, "dapital-workbook.json");
    await mkdir(outputDir, { recursive: true });
    const topics = ["energy", "semiconductor", "currency", "shipping", "healthcare", "software"];
    const rows = topics.map((topic, index) => ({
      number: index + 1,
      angle: `${topic} signal workflow`,
      script: scriptFor(topic),
    }));
    await writeFile(workbookPath, JSON.stringify({ scripts: rows }, null, 2));

    const alreadyRenderedVariant = exclusiveVariantId(rows[0]!.number, rows[0]!.angle);
    await writeFile(path.join(outputDir, `dapital-${alreadyRenderedVariant}.mp4`), "existing-video");

    const params = {
      clientId: "dapital",
      start: 60,
      limit: 2,
      renderConcurrency: 1,
      xlsxPath: workbookPath,
      coverImagePath: "",
      outputDir,
      baseUrl: "http://127.0.0.1:3000",
    };
    const [first, second] = await Promise.all([
      startClientBatchRun(params),
      startClientBatchRun(params),
    ]);

    const firstIds = new Set(first.items?.map((item) => item.variantId) ?? []);
    const secondIds = new Set(second.items?.map((item) => item.variantId) ?? []);
    assert.equal(firstIds.size, 2);
    assert.equal(secondIds.size, 2);
    assert.equal([...firstIds].some((variantId) => secondIds.has(variantId)), false);
    assert.equal(firstIds.has(alreadyRenderedVariant), false);
    assert.equal(secondIds.has(alreadyRenderedVariant), false);
    assert.deepEqual(
      [...first.items ?? [], ...second.items ?? []].map((item) => item.number).sort((a, b) => a - b),
      [2, 3, 4, 5],
    );

    const inventory = await getClientBatchInventory("dapital", params);
    assert.deepEqual(inventory, {
      total: 6,
      rendered: 1,
      reserved: 4,
      available: 1,
      invalid: 0,
    });

    await assert.rejects(
      () => startClientBatchRun(params),
      (error: unknown) => {
        assert.ok(error instanceof ExclusiveBatchInventoryError);
        assert.equal(error.requested, 2);
        assert.equal(error.inventory.available, 1);
        return true;
      },
    );

    const inventoryAfterRejection = await getClientBatchInventory("dapital", params);
    assert.deepEqual(inventoryAfterRejection, inventory);
    const scheduler = JSON.parse(await readFile(process.env.VPS_RENDER_SCHEDULER_STATE_PATH!, "utf8")) as {
      tasks?: unknown[];
    };
    assert.equal(scheduler.tasks?.length, 2);
  });
});
