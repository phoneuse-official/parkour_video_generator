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
    assert.match(openai, /signal\?: AbortSignal/);
    assert.match(openai, /options\.signal\?\.addEventListener\("abort"/);
    assert.match(openai, /options\.allowModelFallback !== false &&\s*model !== fallbackModel/);
    assert.match(openai, /params\.allowModelFallback !== false &&\s*model !== fallbackModel/);
    // Dapital retains its legacy path. Playbook speed mode is deliberately
    // bounded after the 2026-08-04 production trace proved the outer timeout
    // left its underlying moderation retries alive.
    assert.doesNotMatch(dapital, /requestAttempts: 1, allowModelFallback: false/);
    assert.match(playbook, /requestAttempts: 1/);
    assert.match(playbook, /allowModelFallback: false/);
    assert.match(playbook, /signal,/);
    assert.match(playbook, /if \(speedMode\) return null;/);
    assert.match(dapital, /const speedMode = process\.env\.PARKOURFORGE_SKIP_FINAL_GATE === "1"/);
    assert.match(dapital, /if \(speedMode\) return null;/);
    assert.match(brollLayer, /const kenBurnsZoom = isStillBroll/);
    assert.doesNotMatch(dapital, /stillOnly: true, singlePaidAttempt: true/);
    assert.match(dapital, /sourceFreeContract: true/);
    assert.match(dapital, /options\.sourceFreeContract \? \[\] : await dapitalAiReferenceImages\(\)/);
    assert.match(dapital, /const existingOk = await validateLocalImageFile\(filePath\)/);
    assert.match(playbook, /if \(await cachedGeneratedFileUsable\(outputPath, 1_000\)\)/);
    assert.match(brollLayer, /const isStillBroll = broll\.mediaType !== "video"/);
    assert.match(brollLayer, /const kenBurnsZoom = isStillBroll/);
  });

  it("does not run a paid Cluely span probe or retry a failed speed-mode contract line", async () => {
    const playbook = await readFile(path.join(root, "lib/playbookBeatBroll.ts"), "utf8");
    assert.match(playbook, /const spanCandidate = contractBound \? null : await brollForSegment/);
    assert.match(playbook, /contract AI line exhausted its one bounded speed-mode attempt/);
    assert.match(playbook, /const secondAttempt = await generatedBrollForSegment\([\s\S]*?contractBound: true/);
    assert.match(playbook, /if \(process\.env\.PARKOURFORGE_SKIP_FINAL_GATE === "1"\)[\s\S]*?speedModeAiLibraryFallback = true;[\s\S]*?else \{[\s\S]*?const secondAttempt/);
    // Outside operator speed mode the legacy second attempt remains the last
    // paid call; speed mode branches to an unpaid library search first.
    assert.match(playbook, /const secondAttempt = await generatedBrollForSegment\([\s\S]*?return secondAttempt;/);
    assert.match(playbook, /speedModeAiLibraryFallback = true/);
    assert.match(playbook, /aiBrollCircuitOpen\(\) && \(!params\.contractBound \|\| speedMode\)/);
  });

  it("allows several contract-selected AI lines without turning one line into several calls", async () => {
    const [dapital, playbook, runtimeEnv] = await Promise.all([
      readFile(path.join(root, "lib/dapitalBeatBroll.ts"), "utf8"),
      readFile(path.join(root, "lib/playbookBeatBroll.ts"), "utf8"),
      readFile(path.join(root, "../../deploy/systemd/parkourforge-runtime.env"), "utf8"),
    ]);
    assert.match(dapital, /const contractAiLineCount = \[\.\.\.contractLines\.values\(\)\]\.filter/);
    assert.match(dapital, /max: contractLines\.size > 0\s*\? contractAiLineCount/);
    assert.match(playbook, /if \(!params\.contractBound && params\.usedGeneratedCount >= beatConfig\.maxGeneratedImages\) return null/);
    assert.doesNotMatch(playbook, /\brequiredAiUsed\b/);
    assert.match(playbook, /panelCount = contractLine\.assetIds\.length === 0\s*\? 1/);
    // Production raises the whole-video cap, not the per-line attempt count:
    // eight one-shot stills plus approved stock reaches the winner coverage
    // band without turning one rejected prompt into several paid requests.
    assert.match(runtimeEnv, /^PLAYBOOK_AI_BROLL_MAX_PER_RENDER=8$/m);
  });
});
