import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  exclusiveVariantId,
  readExclusiveScriptWorkbook,
  readJsonExclusiveScripts,
} from "../lib/exclusiveBatchWorkbook";
import { exclusiveScriptSha256 } from "../lib/exclusiveScriptProvenance";

describe("exclusive batch JSON workbooks", () => {
  it("preserves a safe server-reserved variantId exactly", () => {
    const rows = readJsonExclusiveScripts(JSON.stringify({
      scripts: [
        {
          number: 42,
          angle: "Late market signal",
          script: "Peter: Reserved script.",
          variantId: "reserved-042-stable-output-id",
        },
      ],
    }), { start: 1, limit: 10 });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.variantId, "reserved-042-stable-output-id");
    assert.equal(exclusiveVariantId(rows[0]!.number, rows[0]!.angle), "xlsx-042-late-market-signal");
  });

  it("drops unsafe variantIds instead of allowing them into output paths", () => {
    const rows = readJsonExclusiveScripts(JSON.stringify([
      {
        number: 1,
        angle: "Traversal",
        script: "Stewie: This row must not control a path.",
        variantId: "../../outside",
      },
    ]), { start: 1, limit: 10 });

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.variantId, undefined);
  });

  it("preserves only model provenance that is SHA-bound to the exact script", () => {
    const script = "Stewie: A model receipt must follow this exact text.";
    const scriptProvenance = {
      version: "exclusive-script-provenance-v1",
      scriptSha256: exclusiveScriptSha256(script),
      writer: {
        provider: "anthropic-messages",
        model: "claude-sonnet-5",
        endpointOrigin: "https://vectorengine.ai",
        attempt: 2,
        completedAt: "2026-07-13T01:02:03.000Z",
      },
      reviewer: {
        provider: "openai-responses",
        model: "gpt-5.6-luna",
        endpointOrigin: "https://vectorengine.ai",
        attempt: 1,
        completedAt: "2026-07-13T01:03:04.000Z",
        pass: true,
      },
    };
    const [bound, tampered] = readJsonExclusiveScripts(JSON.stringify({
      scripts: [
        { number: 1, angle: "bound", script, scriptProvenance },
        { number: 2, angle: "tampered", script: `${script} Changed.`, scriptProvenance },
      ],
    }), { start: 1, limit: 10 });

    assert.deepEqual(bound?.scriptProvenance, scriptProvenance);
    assert.equal(tampered?.scriptProvenance, undefined);
  });

  it("reads beyond 10,000 rows when authoritative inventory needs the next ID", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "exclusive-workbook-scale-"));
    const workbook = path.join(root, "scripts.json");
    try {
      await writeFile(workbook, JSON.stringify({
        scripts: Array.from({ length: 10_005 }, (_, index) => ({
          number: index + 1,
          angle: `angle ${index + 1}`,
          script: `Stewie: unique inventory row ${index + 1}.`,
        })),
      }));
      const rows = await readExclusiveScriptWorkbook(workbook);
      assert.equal(rows.length, 10_005);
      assert.equal(rows.at(-1)?.number, 10_005);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
