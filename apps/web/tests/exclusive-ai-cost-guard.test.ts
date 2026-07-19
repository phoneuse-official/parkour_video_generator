import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(process.cwd());

describe("Exclusive contract AI cost guard", () => {
  it("uses one still-image transport attempt with no automatic model fallback", async () => {
    const [openai, dapital, playbook, brollLayer] = await Promise.all([
      readFile(path.join(root, "lib/_node/openaiClient.ts"), "utf8"),
      readFile(path.join(root, "lib/dapitalBeatBroll.ts"), "utf8"),
      readFile(path.join(root, "lib/playbookBeatBroll.ts"), "utf8"),
      readFile(path.join(root, "remotion/BRollLayer.tsx"), "utf8"),
    ]);
    assert.match(openai, /requestAttempts\?: number/);
    assert.match(openai, /allowModelFallback\?: boolean/);
    assert.match(openai, /options\.allowModelFallback !== false &&\s*model !== fallbackModel/);
    assert.match(openai, /params\.allowModelFallback !== false &&\s*model !== fallbackModel/);
    // Operator rule: contract AI stills go through the same image-to-video
    // animation step as every other dapital AI broll (stillOnly must NOT be
    // forced); the single-paid-attempt and source-free discipline stay.
    assert.match(dapital, /\{ singlePaidAttempt: true, sourceFreeContract: true \}/);
    assert.doesNotMatch(dapital, /stillOnly: true, singlePaidAttempt: true/);
    assert.match(dapital, /sourceFreeContract: true/);
    assert.match(dapital, /options\.sourceFreeContract \? \[\] : await dapitalAiReferenceImages\(\)/);
    assert.match(dapital, /requestAttempts: 1, allowModelFallback: false/);
    assert.match(dapital, /const existingOk = await validateLocalImageFile\(filePath\)/);
    assert.match(playbook, /singlePaidAttempt[\s\S]*requestAttempts: 1, allowModelFallback: false/);
    assert.match(playbook, /if \(await cachedGeneratedFileUsable\(outputPath, 1_000\)\)/);
    assert.match(brollLayer, /const isStillBroll = broll\.mediaType !== "video"/);
    assert.match(brollLayer, /const kenBurnsZoom = isStillBroll/);
  });

  it("does not run a paid Cluely span probe or retry a failed contract line", async () => {
    const playbook = await readFile(path.join(root, "lib/playbookBeatBroll.ts"), "utf8");
    assert.match(playbook, /const spanCandidate = contractBound \? null : await brollForSegment/);
    assert.match(playbook, /Each contract-selected AI line owns one paid still attempt/);
    assert.match(playbook, /const secondAttempt = await generatedBrollForSegment\([\s\S]*?contractBound: true/);
    // The second paid attempt remains the LAST paid call for a contract line:
    // outside operator speed mode its outcome (including failure) is returned
    // as-is, and the speed-mode branch only unlocks an unpaid library search.
    assert.match(playbook, /if \(secondAttempt \|\| process\.env\.PARKOURFORGE_SKIP_FINAL_GATE !== "1"\) \{\s*return secondAttempt;/);
    assert.match(playbook, /speedModeAiLibraryFallback = true/);
  });

  it("allows several contract-selected AI lines without turning one line into several calls", async () => {
    const [dapital, playbook] = await Promise.all([
      readFile(path.join(root, "lib/dapitalBeatBroll.ts"), "utf8"),
      readFile(path.join(root, "lib/playbookBeatBroll.ts"), "utf8"),
    ]);
    assert.match(dapital, /const contractAiLineCount = \[\.\.\.contractLines\.values\(\)\]\.filter/);
    assert.match(dapital, /max: contractLines\.size > 0\s*\? contractAiLineCount/);
    assert.match(playbook, /if \(!params\.contractBound && params\.usedGeneratedCount >= beatConfig\.maxGeneratedImages\) return null/);
    assert.doesNotMatch(playbook, /\brequiredAiUsed\b/);
    assert.match(playbook, /panelCount = contractLine\.assetIds\.length === 0\s*\? 1/);
  });
});
