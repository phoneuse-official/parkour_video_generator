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

const VALID_DAPITAL_SCRIPT = `Peter: A noisy market timeline makes repeated confidence look like useful independent research.
Stewie: My confidence comes from volume before I remember to check the source.
Peter: The loudest market story usually arrives after the surrounding conversation already shifted.
Stewie: Great, I confuse repetition with proof and call that serious research.
Peter: A crowded timeline can turn repeated opinions into borrowed conviction without context.
Stewie: Fine, the loudest post wins before I compare context around the claim.
Peter: Dapital brings scattered market conversations together so research context becomes easier to compare.
Stewie: So I still verify each source before trusting the loudest market story.
Peter: Compare the surrounding context, check the source, then own the decision.
Stewie: That keeps my research honest instead of letting noise choose for me.
Peter: A disciplined research workflow slows the jump from noise to conviction.
Stewie: Comment ALPHA and I'll send you the TOPIC research checklist for calmer decisions.`;

const REJECTED_DAPITAL_SCRIPT = `Peter: The buy-hold-sell meme is a parade for whoever sells you the “!”.
Stewie: You just catch the green candle early and ride it today.
Peter: Your definition of early is watching the replay on fast-forward.
Stewie: Feeds always show the pump before the dump appears online.
Peter: The only thing you catch is someone else's bag on the “!”.
Stewie: So what, you just never trade because research feels boring.
Peter: Dapital brings scattered market conversations together so research context becomes easier to compare.
Stewie: That keeps my research honest instead of letting noise choose for me.
Peter: The viewer checks sources and decides what the surrounding conversation means.
Stewie: So I still verify the source before trusting the loudest market story.
Peter: A disciplined research workflow slows the jump from noise to conviction.
Stewie: Comment ALPHA and send me the signal checklist before loud posts distort research.`;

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
    const topics = ["energy", "semiconductor", "currency", "shipping", "healthcare", "macro"];
    const rows = topics.map((topic, index) => ({
      number: index + 1,
      angle: `${topic} signal workflow`,
      script: scriptFor(topic),
    })).concat({
      number: 7,
      angle: "unsafe trading prediction",
      script: REJECTED_DAPITAL_SCRIPT,
    });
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
      total: 7,
      rendered: 1,
      reserved: 4,
      available: 1,
      invalid: 1,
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
