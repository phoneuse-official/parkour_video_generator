import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import {
  buildWeightsCache,
  refreshGenerationWeightsCache,
  writeFileAtomic,
} from "../lib/forgeFeatureSync";

const target = { url: "https://supabase.example", serviceRoleKey: "svc-key" };
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "forge-weights-"));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("generation weights cache shape", () => {
  it("nests rows into {company: {dimension: {value: weight}}}", () => {
    const cache = buildWeightsCache([
      { company_id: "dapital", dimension: "script_angle", value: "g15", weight: 1.7 },
      { company_id: "dapital", dimension: "script_angle", value: "g2", weight: "0.8" },
      { company_id: "cluely", dimension: "pipeline", value: "exclusive", weight: 1.2 },
    ]);
    assert.deepEqual(cache, {
      dapital: { script_angle: { g15: 1.7, g2: 0.8 } },
      cluely: { pipeline: { exclusive: 1.2 } },
    });
  });

  it("drops malformed rows instead of poisoning the cache", () => {
    const cache = buildWeightsCache([
      { company_id: "dapital", dimension: "script_angle", value: "g15", weight: "not-a-number" },
      { company_id: null, dimension: "script_angle", value: "g15", weight: 1 },
    ]);
    assert.deepEqual(cache, {});
  });
});

describe("weights cache atomicity", () => {
  it("writes via tmp+rename and leaves no tmp file behind", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "nested", "generation-weights.json");
    await writeFileAtomic(cachePath, '{"ok":true}');
    assert.equal(await readFile(cachePath, "utf8"), '{"ok":true}');
    const leftovers = (await readdir(path.dirname(cachePath))).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  });

  it("refresh success replaces the cache with the fetched weights", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "generation-weights.json");
    await writeFile(cachePath, '{"stale":true}', "utf8");
    const fetchImpl = (async () =>
      new Response(JSON.stringify([
        { company_id: "dapital", dimension: "script_angle", value: "g15", weight: 1.5 },
      ]), { status: 200 })) as typeof fetch;
    const summary = await refreshGenerationWeightsCache({ ...target, fetchImpl }, cachePath);
    assert.deepEqual(summary, { rows: 1, wrote: cachePath });
    assert.deepEqual(JSON.parse(await readFile(cachePath, "utf8")), {
      dapital: { script_angle: { g15: 1.5 } },
    });
  });

  it("keeps the previous cache byte-for-byte on fetch failure", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "generation-weights.json");
    await writeFile(cachePath, '{"previous":"cache"}', "utf8");
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const summary = await refreshGenerationWeightsCache({ ...target, fetchImpl }, cachePath);
    assert.equal("kept_previous" in summary && summary.kept_previous, true);
    assert.match(("errors" in summary ? summary.errors : []).join(" "), /network down/);
    assert.equal(await readFile(cachePath, "utf8"), '{"previous":"cache"}');
  });

  it("keeps the previous cache on a non-2xx API response", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "generation-weights.json");
    await writeFile(cachePath, '{"previous":"cache"}', "utf8");
    const fetchImpl = (async () => new Response("nope", { status: 503 })) as typeof fetch;
    const summary = await refreshGenerationWeightsCache({ ...target, fetchImpl }, cachePath);
    assert.equal("kept_previous" in summary && summary.kept_previous, true);
    assert.equal(await readFile(cachePath, "utf8"), '{"previous":"cache"}');
  });

  it("creates no file at all when the very first pull fails", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "generation-weights.json");
    const fetchImpl = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    const summary = await refreshGenerationWeightsCache({ ...target, fetchImpl }, cachePath);
    assert.equal("kept_previous" in summary && summary.kept_previous, true);
    await assert.rejects(readFile(cachePath, "utf8"));
  });

  it("paginates the weights table until a short page", async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, "generation-weights.json");
    const pageSize = 1000;
    const page = (count: number, offset: number) =>
      Array.from({ length: count }, (_, index) => ({
        company_id: "dapital",
        dimension: "script_angle",
        value: `g${offset + index}`,
        weight: 1,
      }));
    let calls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls += 1;
      const offset = Number(new URL(String(input)).searchParams.get("offset"));
      return new Response(
        JSON.stringify(offset === 0 ? page(pageSize, 0) : page(5, pageSize)),
        { status: 200 },
      );
    }) as typeof fetch;
    const summary = await refreshGenerationWeightsCache({ ...target, fetchImpl }, cachePath);
    assert.equal(calls, 2);
    assert.deepEqual(summary, { rows: 1005, wrote: cachePath });
  });
});
