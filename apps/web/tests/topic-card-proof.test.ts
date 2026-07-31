import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { manifestsBySlotFor } from "../lib/dapitalBrollLibrary";

import {
  PROOF_MIN_BYTES,
  PROOF_MIN_WIDTH,
  appendProofManifestBlock,
  ingestProofScreenshot,
  pngDimensions,
  proofAssetRelativePath,
  proofManifestRelativePath,
  proofPageSupportsFact,
  renderProofManifestBlock,
  topicProofAssetId,
  validateProofScreenshot,
} from "../lib/topicCards/topicProofAssets";

/** Minimal PNG: real signature + IHDR (uncheckd CRC) + inert padding. */
function pngFixture(width: number, height: number, totalBytes: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; // bit depth
  ihdr[17] = 6; // color type RGBA
  const padding = Buffer.alloc(Math.max(0, totalBytes - signature.length - ihdr.length));
  return Buffer.concat([signature, ihdr, padding]);
}

describe("proof screenshots: deterministic validation", () => {
  it("reads PNG dimensions from the IHDR chunk", () => {
    assert.deepEqual(pngDimensions(pngFixture(1440, 2200, 100)), { width: 1440, height: 2200 });
    assert.equal(pngDimensions(Buffer.from("not a png at all")), null);
    assert.equal(pngDimensions(Buffer.alloc(10)), null);
  });

  it("auto-passes only real PNGs above the size and width floors", () => {
    const good = validateProofScreenshot(pngFixture(1440, 2200, PROOF_MIN_BYTES + 1000));
    assert.deepEqual(good, { ok: true, width: 1440, height: 2200, bytes: PROOF_MIN_BYTES + 1000 });
    const tooSmall = validateProofScreenshot(pngFixture(1440, 2200, 4096));
    assert.equal(tooSmall.ok, false);
    const tooNarrow = validateProofScreenshot(pngFixture(PROOF_MIN_WIDTH - 1, 2200, PROOF_MIN_BYTES + 1000));
    assert.equal(tooNarrow.ok, false);
    const notPng = validateProofScreenshot(Buffer.alloc(PROOF_MIN_BYTES + 1000));
    assert.equal(notPng.ok, false);
  });

  it("derives deterministic asset ids and paths", () => {
    const id = topicProofAssetId("dapital", "f-aaaaaaaaaa");
    assert.equal(id, topicProofAssetId("dapital", "f-aaaaaaaaaa"));
    assert.match(id, /^topicproof-dapital-[0-9a-f]{12}$/);
    assert.notEqual(id, topicProofAssetId("cluely", "f-aaaaaaaaaa"));
    assert.equal(proofAssetRelativePath("dapital", "2026-07-31", id), `topic-proof/dapital/2026-07-31/${id}.png`);
    assert.equal(proofManifestRelativePath("cluely"), "manifests/topic-proof-cluely.yaml");
  });

  it("does not mistake a large block/error screenshot for factual proof", () => {
    assert.equal(proofPageSupportsFact({
      pageText: "Coinbase reports weak quarterly revenue of $1.2 billion and Wall Street debates recovery timing.",
      headline: "Coinbase's weak quarter leaves Wall Street split",
      claim: "Coinbase reported quarterly revenue of $1.2 billion",
      excerpt: "quarterly revenue was $1.2 billion",
    }), true);
    assert.equal(proofPageSupportsFact({
      pageText: "Checking your browser before accessing this website. Enable cookies to continue.",
      headline: "Coinbase's weak quarter leaves Wall Street split",
      claim: "Coinbase reported quarterly revenue of $1.2 billion",
      excerpt: "quarterly revenue was $1.2 billion",
    }), false);
    assert.equal(proofPageSupportsFact({
      pageText: "Coinbase reports weak quarterly revenue of $900 million.",
      headline: "Coinbase's weak quarter leaves Wall Street split",
      claim: "Coinbase reported quarterly revenue of $1.2 billion",
      excerpt: "quarterly revenue was $1.2 billion",
    }), false);
    assert.equal(proofPageSupportsFact({
      pageText: "GRVT fell 9% during the last 24h.",
      headline: "GRVT fell 16.1% in 24h",
      claim: "GRVT fell 16.1% in 24h",
      excerpt: "price change percentage 24h: -16.1%",
    }), false, "a generic 24h token must not hide the wrong percentage");
  });
});

describe("proof screenshots: manifest block compatibility", () => {
  it("registers each generated proof manifest in its brand playbook", () => {
    assert.ok(
      manifestsBySlotFor("dapital").proof_source.includes("manifests/topic-proof-dapital.yaml"),
    );
    assert.ok(
      manifestsBySlotFor("cluely").proof_source.includes("manifests/topic-proof-cluely.yaml"),
    );
  });

  // These regexes are copied from dapitalBrollLibrary.ts's manifest parser —
  // the block must keep parsing there (registration in the playbook's
  // manifestsBySlot for slot proof_source is the rollout config step).
  const scalar = (block: string, key: string) =>
    new RegExp(`^\\s{2}${key}:\\s*(.+?)\\s*$`, "m").exec(block)?.[1];
  const nestedScalar = (block: string, section: string, key: string) => {
    const sectionMatch = new RegExp(`^  ${section}:\\s*$([\\s\\S]*?)(?=^  [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m").exec(block);
    if (!sectionMatch?.[1]) return undefined;
    return new RegExp(`^    ${key}:\\s*(.+?)\\s*$`, "m").exec(sectionMatch[1])?.[1];
  };
  const nestedSequence = (block: string, section: string, key: string) => {
    const sectionMatch = new RegExp(`^  ${section}:\\s*$([\\s\\S]*?)(?=^  [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m").exec(block);
    if (!sectionMatch?.[1]) return [];
    const keyMatch = new RegExp(`^    ${key}:\\s*(?:&[a-zA-Z0-9_]+)?\\s*$([\\s\\S]*?)(?=^    [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m").exec(sectionMatch[1]);
    if (!keyMatch?.[1]) return [];
    return [...keyMatch[1].matchAll(/^      -\s*(.+?)\s*$/gm)].map((match) => match[1]);
  };
  const sequence = (block: string, key: string) => {
    const lines = block.split("\n");
    const startIndex = lines.findIndex((line) => new RegExp(`^\\s{2}${key}:\\s*$`).test(line));
    if (startIndex < 0) return [];
    const values: string[] = [];
    for (const line of lines.slice(startIndex + 1)) {
      if (/^\s{2}[a-zA-Z0-9_]+:/.test(line) || /^-\s+clip_id:/.test(line)) break;
      const value = /^\s{2,}-\s*(.+?)\s*$/.exec(line)?.[1];
      if (value) values.push(value);
    }
    return values;
  };

  const block = renderProofManifestBlock({
    clipId: "topicproof-dapital-abc123def456",
    localPath: "topic-proof/dapital/2026-07-31/topicproof-dapital-abc123def456.png",
    sourceUrl: "https://www.coindesk.com/markets/2026/07/30/etf-inflows/",
    sourceName: "CoinDesk",
    headline: 'ETFs just "ate" $1.2B\nof bitcoin',
    retrievedAt: "2026-07-31T12:00:00.000Z",
    width: 1440,
    height: 2200,
  });

  it("parses under the library's block regexes with production approval", () => {
    assert.match(block, /^- clip_id: topicproof-dapital-abc123def456$/m);
    assert.equal(scalar(block, "local_path"), "topic-proof/dapital/2026-07-31/topicproof-dapital-abc123def456.png");
    assert.equal(scalar(block, "creator_handle"), "parkourforge_harvester");
    assert.equal(nestedScalar(block, "qa", "status"), "pass");
    assert.equal(nestedScalar(block, "rights", "rights_status"), "user_supplied_approved");
    assert.deepEqual(nestedSequence(block, "rights", "allowed_use"), ["production"]);
    assert.deepEqual(sequence(block, "slot_types"), ["proof_source"]);
    assert.deepEqual(sequence(block, "asset_intents"), ["source_screenshot"]);
    // isLiteralProofCandidate's intent regex (exclusiveVisualContract.ts).
    assert.ok(/source_screenshot|source_video|public_web_screenshot|data_screenshot|screen_recording|official_page/i.test("source_screenshot"));
    assert.ok(!/\bproduction_blockers\s*:/i.test(block));
    // Multiline/quoted headlines must not break block splitting.
    assert.equal(block.split(/\n(?=-\s+clip_id:)/g).length, 1);
    assert.equal(scalar(block, "width"), "1440");
  });

  it("appends idempotently by clip_id and adds the header once", () => {
    const first = appendProofManifestBlock(null, "dapital", block);
    assert.match(first, /^manifest: topic-proof-dapital$/m);
    assert.match(first, /^clips:$/m);
    const second = appendProofManifestBlock(first, "dapital", block);
    assert.equal(second, first, "same clip_id must not append twice");
    const otherBlock = block.replaceAll("abc123def456", "fedcba654321");
    const third = appendProofManifestBlock(second, "dapital", otherBlock);
    assert.equal([...third.matchAll(/^- clip_id:/gm)].length, 2);
  });
});

describe("proof screenshots: ingest to disk", () => {
  it("writes the PNG + manifest and stays idempotent on re-run", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "topic-proof-"));
    const params = {
      brollRoot: root,
      companyId: "dapital" as const,
      dateKey: "2026-07-31",
      factId: "f-aaaaaaaaaa",
      sourceUrl: "https://www.coindesk.com/markets/2026/07/30/etf-inflows/",
      sourceName: "CoinDesk",
      headline: "ETFs just ate $1.2B of bitcoin",
      retrievedAt: "2026-07-31T12:00:00.000Z",
      png: pngFixture(1440, 2200, PROOF_MIN_BYTES + 1000),
    };
    const result = await ingestProofScreenshot(params);
    assert.ok(result.ok);
    if (!result.ok) return;
    const pngInfo = await stat(path.join(root, result.localPath));
    assert.ok(pngInfo.isFile());
    const manifest = await readFile(path.join(root, proofManifestRelativePath("dapital")), "utf8");
    assert.match(manifest, new RegExp(`^- clip_id: ${result.proofAssetId}$`, "m"));

    const rerun = await ingestProofScreenshot(params);
    assert.ok(rerun.ok);
    const manifestAfter = await readFile(path.join(root, proofManifestRelativePath("dapital")), "utf8");
    assert.equal(manifestAfter, manifest, "re-ingest must not duplicate the manifest block");
  });

  it("refuses screenshots that fail the deterministic check", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "topic-proof-"));
    const result = await ingestProofScreenshot({
      brollRoot: root,
      companyId: "cluely",
      dateKey: "2026-07-31",
      factId: "f-bbbbbbbbbb",
      sourceUrl: "https://example.com",
      sourceName: "Example",
      headline: "h",
      retrievedAt: "2026-07-31T12:00:00.000Z",
      png: pngFixture(640, 480, 10_000),
    });
    assert.equal(result.ok, false);
  });
});
