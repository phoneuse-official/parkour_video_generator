import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  boundExclusiveScriptLedgerEntries,
  bindExclusiveGoldenCandidateAssignment,
  companyScriptsSchema,
  ensureExclusiveScriptLedgerEntries,
  exclusiveScriptReviewMaxAttempts,
  finalizeCompanyScriptWriterPrompt,
  formatInventoryAngleAssignment,
  generateCompanyScripts,
  historicalHookExclusionPrompt,
  inventoryDialogueReviewPrompt,
  inventoryDialogueReviewSchema,
  inventoryBrandBridgeTemplates,
  inventoryCtaTemplates,
  inventoryScriptFromLines,
  normalizeContentOnlyTopicBookends,
  normalizeInventoryBrandBridge,
  normalizeInventoryScriptLine,
  normalizeInventoryScriptProviderEnvelope,
  normalizeStrictCompanyScriptsAnthropicResponse,
  normalizeStrictSourceFreeCanonicalSlots,
  normalizeSourceFreeInventoryCopy,
  partitionInventoryScriptResponse,
  isSourceFreeInventoryTerritory,
  isCompanyScriptsTransportRejectionReason,
  isRecoverableCompanyScriptsOutputError,
  normalizeInventoryScriptCta,
  productPlacementLineWindow,
  partitionContiguousGeneratedScripts,
  pendingExclusiveGoldenAssignments,
  recoverableCompanyScriptsOutputReason,
  reviewSourceFreeInventoryDialogue,
  scriptGenerationAngleRotation,
  scriptGenerationAttemptSize,
  scriptGenerationMaxAttempts,
  sourceFreeInventoryMaxAttempts,
  sourceFreeInventoryAttemptBudget,
  sourceFreeInventoryMaxTokenFallback,
  sourceFreeInventoryRequestBatchSize,
  sourceFreeInventoryWriterMaxTokens,
  sourceFreeInventoryWriterTimeoutMs,
  sourceFreeInventoryWriterSystemPrompt,
  sourceFreeInventoryWriterThinking,
  strictCompanyScriptsAnthropicOutputPrompt,
  strictCompanyScriptsAnthropicSchema,
  strictSourceFreeProductTimingGuidance,
  scriptGenerationTemperature,
  scriptSimilarity,
  shouldRetryInventoryDialogueReview,
  shouldContinueSourceFreeInventoryGeneration,
  shouldPersistExclusiveScriptLedger,
  sourceFreeInventoryPlacementLineWindow,
  sourceFreeInventoryAngles,
  sourceFreeInventoryBrandGuidance,
  sourceFreeInventoryCanonicalCopyGuidance,
  sourceFreeInventoryContentOnlyGuidance,
  sourceFreeInventoryCtaVocabularyGuidance,
  sourceFreeInventoryDialogueBlueprint,
  sourceFreeInventoryFinalCheck,
  sourceFreeInventoryGenerationProvider,
  sourceFreeInventoryHookStyles,
  sourceFreeInventoryHardChecklist,
  sourceFreeInventoryNaturalnessGuidance,
  sourceFreeInventoryPersonas,
  sourceFreeInventoryRetryGuidance,
  sourceFreeInventoryRetryGuidanceByAngle,
  sourceFreeInventoryModel,
  sourceFreeInventoryReviewModel,
  sourceFreeInventoryTerritory,
  sourceFreeInventoryVisualTurnBlueprint,
  sourceFreeInventoryWriterChecklist,
  sourceFreeHookStyle,
  validateInventoryScriptShape,
  validateInventoryScriptResponse,
  validateInventoryDialogueReviewResponse,
  validateGeneratedScript,
  validateProductionInventoryScript,
  validateSourceFreeInventoryClaims,
  validateStrictSourceFreeCanonicalCopy,
  validateStrictSourceFreeWriterSlots,
} from "../lib/scriptGeneration";
import { anthropicStructuredOutputTransportSchema } from "../lib/_node/anthropicClient";
import {
  exclusiveGoldenProductionAssignments,
  exclusiveGoldenStructurePrompt,
} from "../lib/exclusiveGoldenCorpus";
import { validateExclusiveBatchScript } from "../lib/exclusiveBatchQuality";
import { sourceFreeInventoryLexicalIssues } from "../lib/exclusiveSourceFreeLexical";
import { readJsonScripts } from "../scripts/cli-render-batch";

function shingles(text: string): string[] {
  const words = text.toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 1);
  const out: string[] = [];
  for (let i = 0; i + 4 <= words.length; i += 1) out.push(words.slice(i, i + 4).join(" "));
  return out;
}

const GOOD_SCRIPT = [
  "Peter: Most sales reps lose the deal in the first ten seconds of silence.",
  "Stewie: Bro I just freeze. Total blue-screen.",
  "Peter: Because you treat the pause like a threat instead of a setup.",
  "Stewie: So what am I supposed to do, monologue at them?",
  "Peter: You anchor the number, then you shut up and let it land.",
  "Stewie: I physically cannot shut up. It's a medical condition.",
  "Peter: That's why closers run Cluely on the call.",
  "Stewie: Wait, it feeds you the next line live?",
  "Peter: It reads the moment and hands you the anchor before you ramble.",
  "Stewie: So the silence becomes a weapon.",
  "Peter: Exactly. The prospect fills it, you close it.",
  "Stewie: Okay drop the checklist, I need this before Monday's call.",
  "Peter: Comment CLOSER and I'll send the silence playbook.",
].join("\n");

const DAPITAL_CTAS = ["ALPHA", "FEED", "CREATOR", "PRIVATE"];
const CLUELY_CTAS = ["CALL", "INTERVIEW", "MEETING", "NEGOTIATE", "cluelypeter20"];

const INVENTORY_SHAPE_SCRIPT = [
  "Stewie: Your best answer disappears when a difficult live question creates pressure.",
  "Peter: My brain simply leaves before I embarrass it in public.",
  "Stewie: Preparation gives notes, but notes cannot reorganize around the question.",
  "Peter: So I have a document and no idea which paragraph helps while the client watches me scroll through six useless pages in silence under the bright office lights.",
  "Stewie: The problem begins when the room goes quiet and your practiced opening fails.",
  "Peter: That silence feels like a spotlight controlled by someone cruel while my hand keeps clicking the wrong note beside the camera.",
  "Stewie: A safer workflow keeps useful context nearby during the actual moment.",
  "Peter: I still answer, but I stop searching scattered notes while people stare.",
  "Stewie: Cluely keeps live context visible so each response stays focused.",
  "Peter: Good, because improvising from panic creates problems and solves nothing.",
  "Stewie: Comment CALL and I'll send you the checklist for difficult calls.",
].join("\n");

const NATURAL_DAPITAL_SCRIPT = [
  "Stewie: A saved market claim feels convincing when its original link disappears from the phone screen beside my open notebook.",
  "Peter: So I copied the bold sentence into my notebook while my browser tabs hid behind the phone.",
  "Stewie: That highlight preserved the wording, but it did not preserve the context surrounding the cropped sentence on my screen.",
  "Peter: Yeah, I opened more tabs because panic apparently needed office space beside my coffee and scattered handwritten notes.",
  "Stewie: You rush your conclusion, which makes your notes harder to verify when the link and comments sit in different windows.",
  "Peter: Fair, I copied the bold sentence because careful reading felt inconvenient while the original paragraph waited underneath it.",
  "Stewie: I use Dapital to organize global market conversations before comparing their context on the official product screen.",
  "Peter: I check the original post and compare its wording with my saved notes before closing the crowded browser window.",
  "Stewie: You separate the claim from the comments before making your final choice about what belongs in the notebook.",
  "Peter: I write the link beside my notes and mark what changed between the headline and the original paragraph.",
  "Stewie: Comment ALPHA and I'll send you the best way to hop on.",
].join("\n");

const G11_CANARY_SCRIPT = [
  "Stewie: I'm sitting in this hallway chair with the translated post open right next to my original saved page again.",
  "Peter: You keep glancing at the saved page because the translation skipped a detail.",
  "Stewie: Wait, so my confident answer skipped straight past the missing detail?",
  "Peter: Restate the original question calmly before you act so confident about the answer you gave.",
  "Stewie: Fair, my original question was simply what the post actually claimed first.",
  "Peter: Good, now compare that exact question with the translated line you rushed through so fast.",
  "Stewie: My two saved pages did not match once I lined up the actual wording.",
  "Peter: That's the gap, confidence filled in the sentence your translation actually left out completely.",
  "Stewie: Dapital helps me keep market posts together while I compare what they say.",
  "Peter: So the translated post and your original page sit side by side on your hallway chair now.",
  "Stewie: I stopped acting so sure the moment my eyes stopped skipping past the missing detail.",
  "Peter: Comment ALPHA and I'll send you the best way to hop on.",
].join("\n");

const PARAPHRASE_CANARY_SCRIPT = [
  "Stewie: I texted my buddy's take on the trade to three friends and got three totally different summaries back.",
  "Peter: Three summaries of one post means at least two of your friends are guessing.",
  "Stewie: They read it fast and told me what it meant, that's not guessing, that's efficient.",
  "Peter: Fast isn't the same as accurate, you just got three quick opinions wearing one quote.",
  "Stewie: Fine, so which paraphrase was actually closest to what the original guy typed?",
  "Peter: No idea, nobody kept the original message, they just kept their own version of it.",
  "Stewie: So I basically built a trade on a paraphrase of a paraphrase of a paraphrase.",
  "Peter: Right, and none of you slowed down long enough to notice the wording didn't match.",
  "Stewie: That is why I use Dapital to keep market posts together while comparing them.",
  "Peter: Good, now you're checking wording instead of trusting whoever texted you first.",
  "Stewie: Turns out my friends' three summaries all missed the same one line.",
  "Peter: Comment ALPHA and I'll send you the best way to hop on.",
].join("\n");

const CONFIDENCE_JOURNAL_CANARY_SCRIPT = [
  "Stewie: My trade journal just says 'felt right' for the last four entries in a row, no reasons at all.",
  "Peter: Four entries and zero reasons, that's not a journal, that's just a confidence streak talking.",
  "Stewie: I was confident because the setup looked exactly like the last winning one.",
  "Peter: Looked like isn't a reason, what was the actual question you were even answering?",
  "Stewie: The question was whether to buy, and my gut said obviously yes.",
  "Peter: Your gut really isn't the question, the question needed you to check what the post actually claimed.",
  "Stewie: I never actually reread the claim, I just remembered feeling sure about it.",
  "Peter: That's the whole journal, Stewie, four entries of confidence and zero comparison.",
  "Stewie: Dapital helps me keep market posts together while I compare what they say.",
  "Peter: Better, now write down the actual question before you write down how you felt.",
  "Stewie: Fine, new entry: question first, feelings second, comparison before confidence this time.",
  "Peter: Comment ALPHA and I'll send you the best way to hop on.",
].join("\n");

describe("script generation screening", () => {
  it("requests only the remaining scripts and maps SOP percentages without an off-by-one", () => {
    assert.equal(inventoryScriptFromLines(INVENTORY_SHAPE_SCRIPT.split("\n")), INVENTORY_SHAPE_SCRIPT);
    assert.equal(
      normalizeContentOnlyTopicBookends(
        INVENTORY_SHAPE_SCRIPT,
        "Rules that make AI chatbots easier to identify are now in effect",
        "Are AI labels helpful transparency or bureaucratic overkill?",
      ).split("\n")[0],
      "Stewie: Rules that make AI chatbots easier to identify are now in effect.",
    );
    assert.equal(
      normalizeContentOnlyTopicBookends(
        INVENTORY_SHAPE_SCRIPT,
        "Rules that make AI chatbots easier to identify are now in effect",
        "Are AI labels helpful transparency or bureaucratic overkill?",
        "The rules aim to make chatbots and deepfakes easier to identify",
      ).split("\n").at(-1),
      "Stewie: Are AI labels helpful transparency or bureaucratic overkill?",
    );
    assert.equal(
      normalizeContentOnlyTopicBookends(
        INVENTORY_SHAPE_SCRIPT,
        "Rules that make AI chatbots easier to identify are now in effect",
        "Are AI labels helpful transparency or bureaucratic overkill?",
        "The rules aim to make chatbots and deepfakes easier to identify",
      ).split("\n")[8],
      "Stewie: The rules aim to make chatbots and deepfakes easier to identify.",
    );
    assert.equal(
      normalizeInventoryScriptLine("Peter:  Your heart runs  𝘧𝘢𝘴𝘵𝘦𝘳  𝘵𝘩𝘢𝘯  𝘵𝘩𝘦  𝘤𝘢𝘯𝘥𝘭𝘦𝘴."),
      "Peter: Your heart runs faster than the candles.",
    );
    assert.equal(
      normalizeInventoryScriptLine("Stewie: Comment CALL and I’ll send you the calm checklist for calls."),
      "Stewie: Comment CALL and I'll send you the calm checklist for calls.",
    );
    assert.equal(scriptGenerationAttemptSize(52, 0), 5);
    assert.equal(scriptGenerationAttemptSize(52, 50), 2);
    assert.equal(scriptGenerationAttemptSize(1, 0), 1);
    assert.equal(scriptGenerationMaxAttempts(1), 12);
    assert.equal(scriptGenerationMaxAttempts(60), 96);
    assert.equal(sourceFreeInventoryRequestBatchSize("dapital"), 3);
    assert.equal(sourceFreeInventoryRequestBatchSize("cluely"), 3);
    assert.equal(sourceFreeInventoryRequestBatchSize("future-brand"), 5);
    const originalBatchSize = process.env.EXCLUSIVE_SCRIPT_REQUEST_BATCH_SIZE;
    try {
      process.env.EXCLUSIVE_SCRIPT_REQUEST_BATCH_SIZE = "5";
      assert.equal(
        sourceFreeInventoryRequestBatchSize("dapital"),
        3,
        "the operator override cannot exceed the fixed Anthropic script slots",
      );
    } finally {
      if (originalBatchSize === undefined) delete process.env.EXCLUSIVE_SCRIPT_REQUEST_BATCH_SIZE;
      else process.env.EXCLUSIVE_SCRIPT_REQUEST_BATCH_SIZE = originalBatchSize;
    }
    assert.equal(
      scriptGenerationAttemptSize(4, 0, sourceFreeInventoryRequestBatchSize("dapital")),
      3,
    );
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 1), 2);
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 3), 2);
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 4), 4);
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 60), 40);
    assert.equal(sourceFreeInventoryMaxAttempts("future-brand", 60), 96);
    assert.equal(sourceFreeInventoryWriterTimeoutMs({}), 210_000);
    assert.equal(
      sourceFreeInventoryWriterTimeoutMs({ EXCLUSIVE_SCRIPT_WRITER_TIMEOUT_MS: "120000" }),
      180_000,
    );
    assert.equal(
      sourceFreeInventoryWriterTimeoutMs({ EXCLUSIVE_SCRIPT_WRITER_TIMEOUT_MS: "420000" }),
      300_000,
    );
    assert.equal(sourceFreeInventoryAttemptBudget(2, undefined, false), 2);
    assert.equal(sourceFreeInventoryAttemptBudget(2, undefined, true), 4);
    assert.equal(sourceFreeInventoryAttemptBudget(2, 2, true), 2);
    assert.equal(sourceFreeInventoryAttemptBudget(2, 3, true), 3);
    assert.equal(sourceFreeInventoryAttemptBudget(2, 4, true), 4);
    assert.equal(sourceFreeInventoryAttemptBudget(2, 99, false), 2);
    const continuation = (overrides: Partial<Parameters<typeof shouldContinueSourceFreeInventoryGeneration>[0]> = {}) =>
      shouldContinueSourceFreeInventoryGeneration({
        companyId: "dapital",
        requestedCount: 3,
        acceptedCount: 0,
        attempts: 0,
        baseMaxAttempts: 2,
        allowPartialTopUp: true,
        ...overrides,
      });
    assert.equal(continuation(), true);
    assert.equal(continuation({ attempts: 1 }), true);
    assert.equal(continuation({ attempts: 2 }), false, "zero accepted scripts do not buy a top-up");
    assert.equal(continuation({ attempts: 2, acceptedCount: 1 }), true);
    assert.equal(continuation({ attempts: 2, acceptedCount: 2, companyId: "cluely" }), true);
    assert.equal(continuation({ attempts: 3, acceptedCount: 1 }), false, "the top-up cannot repeat");
    assert.equal(continuation({ attempts: 2, acceptedCount: 3 }), false, "a complete chunk stops");
    assert.equal(continuation({ attempts: 2, acceptedCount: 1, allowPartialTopUp: false }), false);
    assert.equal(continuation({ attempts: 2, acceptedCount: 1, companyId: "future-brand" }), false);
    assert.equal(sourceFreeInventoryWriterMaxTokens(1), 8_000);
    assert.equal(sourceFreeInventoryWriterMaxTokens(2), 12_000);
    assert.equal(
      sourceFreeInventoryWriterMaxTokens(sourceFreeInventoryRequestBatchSize("dapital")),
      16_000,
      "the strict ceiling must clear worst-case anchor-bearing JSON (16.7KB staged for 2 scripts)",
    );
    assert.equal(sourceFreeInventoryWriterMaxTokens(4), 16_000);
    assert.equal(sourceFreeInventoryWriterMaxTokens(5), 16_000);
    assert.deepEqual(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 3,
      acceptedCount: 0,
      attempts: 1,
      baseMaxAttempts: 2,
      expectedCandidateCount: 3,
      allowFallback: true,
      fallbackAlreadyUsed: false,
    }), { requestBatchSize: 1, baseMaxAttempts: 4 });
    assert.equal(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 3,
      acceptedCount: 0,
      attempts: 1,
      baseMaxAttempts: 2,
      expectedCandidateCount: 1,
      allowFallback: true,
      fallbackAlreadyUsed: false,
    }), null, "a one-candidate truncation must fail instead of retrying blindly");
    assert.equal(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 3,
      acceptedCount: 0,
      attempts: 1,
      baseMaxAttempts: 2,
      expectedCandidateCount: 3,
      allowFallback: false,
      fallbackAlreadyUsed: false,
    }), null, "an explicit maxAttempts cap must remain authoritative");
    assert.equal(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 3,
      acceptedCount: 0,
      attempts: 1,
      baseMaxAttempts: 2,
      expectedCandidateCount: 3,
      allowFallback: true,
      fallbackAlreadyUsed: true,
    }), null, "the transport fallback is one-shot");
    assert.equal(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 60,
      acceptedCount: 0,
      attempts: 1,
      baseMaxAttempts: 40,
      expectedCandidateCount: 3,
      allowFallback: true,
      fallbackAlreadyUsed: false,
    }), null, "a large generation job cannot expand into one request per script");
    assert.equal(sourceFreeInventoryMaxTokenFallback({
      requestedCount: 3,
      acceptedCount: 1,
      attempts: 2,
      baseMaxAttempts: 2,
      expectedCandidateCount: 2,
      allowFallback: true,
      fallbackAlreadyUsed: false,
    }), null, "a later base or top-up request cannot reopen the attempt budget");
    assert.deepEqual(
      sourceFreeInventoryWriterThinking(true, sourceFreeInventoryModel("dapital")),
      { type: "disabled" },
    );
    assert.equal(
      sourceFreeInventoryWriterThinking(false, sourceFreeInventoryModel("dapital")),
      undefined,
    );
    assert.equal(
      sourceFreeInventoryWriterThinking(
        true,
        sourceFreeInventoryModel("dapital", "claude-sonnet-5-custom"),
      ),
      undefined,
    );
    assert.equal(scriptGenerationTemperature(1, 1), 0.65);
    assert.equal(scriptGenerationTemperature(2, 1), 0.65);
    assert.equal(scriptGenerationTemperature(3, 1), 0.8);
    assert.equal(scriptGenerationTemperature(22, 51), 0.65);
    assert.equal(scriptGenerationTemperature(23, 51), 0.8);
    assert.equal(sourceFreeInventoryModel("dapital"), "claude-sonnet-5");
    assert.equal(sourceFreeInventoryModel("cluely"), "claude-sonnet-5");
    assert.equal(sourceFreeInventoryModel("cluely", " claude-sonnet-5-custom "), "claude-sonnet-5-custom");
    assert.equal(sourceFreeInventoryModel("future-brand"), undefined);
    assert.equal(sourceFreeInventoryModel("future-brand", "claude-sonnet-5"), undefined);
    assert.throws(
      () => sourceFreeInventoryModel("dapital", "gpt-5.6-luna"),
      /requires a Claude model/,
    );
    assert.equal(sourceFreeInventoryGenerationProvider("dapital"), "anthropic");
    assert.equal(sourceFreeInventoryGenerationProvider("cluely"), "anthropic");
    assert.equal(sourceFreeInventoryGenerationProvider("future-brand"), undefined);
    assert.equal(sourceFreeInventoryReviewModel("dapital"), "gpt-5.6-luna");
    assert.equal(sourceFreeInventoryReviewModel("future-brand"), undefined);
    assert.equal(sourceFreeInventoryReviewModel("future-brand", "gpt-5.6-luna"), undefined);
    const oneSchema = companyScriptsSchema(1) as {
      properties: { scripts: { minItems: number; maxItems: number; description: string } };
    };
    assert.equal(oneSchema.properties.scripts.minItems, 1);
    assert.equal(oneSchema.properties.scripts.maxItems, 1);
    assert.match(oneSchema.properties.scripts.description, /exactly 1 scripts/i);
    const fiveSchema = companyScriptsSchema(5) as typeof oneSchema;
    assert.equal(fiveSchema.properties.scripts.minItems, 5);
    assert.equal(fiveSchema.properties.scripts.maxItems, 5);
    assert.match(fiveSchema.properties.scripts.description, /exactly 5 scripts/i);
    const defaultLineEnvelope = companyScriptsSchema(1) as {
      properties: { scripts: { items: { properties: { lines: { minItems: number; maxItems: number } } } } };
    };
    assert.equal(defaultLineEnvelope.properties.scripts.items.properties.lines.minItems, 10);
    assert.equal(defaultLineEnvelope.properties.scripts.items.properties.lines.maxItems, 12);
    const strictLineEnvelope = companyScriptsSchema(1, { strictSourceFreeCompany: true }) as typeof defaultLineEnvelope;
    assert.equal(strictLineEnvelope.properties.scripts.items.properties.lines.minItems, 12);
    assert.equal(strictLineEnvelope.properties.scripts.items.properties.lines.maxItems, 12);
    const linePattern = new RegExp((companyScriptsSchema(1) as {
      properties: { scripts: { items: { properties: { lines: { items: { pattern: string } } } } } };
    }).properties.scripts.items.properties.lines.items.pattern, "u");
    for (const separator of ["\r", "\n", "\u2028", "\u2029"]) {
      const embedded = `Peter: One two three four five${separator}six seven eight nine ten`;
      assert.equal(linePattern.test(embedded), false);
      assert.throws(() => normalizeInventoryScriptLine(embedded), /line separator/);
    }
    assert.equal(
      linePattern.test("Peter: One two three four five six seven eight nine ten.”"),
      true,
    );
    assert.equal(
      linePattern.test("Peter: I’ll check the source before I trust a loud repeated market story."),
      true,
    );
    assert.deepEqual(
      Array.from({ length: 7 }, (_, index) => scriptGenerationAngleRotation(127, index + 1, 7)),
      [0, 1, 2, 3, 4, 5, 6],
    );
    assert.deepEqual(
      Array.from({ length: 6 }, (_, index) => scriptGenerationAngleRotation(61, index + 1, 14)),
      [4, 5, 6, 7, 8, 9],
    );
    assert.deepEqual(productPlacementLineWindow(12, { min: 45, max: 80 }), {
      minLine: 7,
      maxLine: 10,
    });
    assert.deepEqual(productPlacementLineWindow(16, { min: 45, max: 80 }), {
      minLine: 9,
      maxLine: 13,
    });
    assert.deepEqual(productPlacementLineWindow(12, { min: 65, max: 80 }), {
      minLine: 9,
      maxLine: 10,
    });
    assert.deepEqual(sourceFreeInventoryPlacementLineWindow("dapital", 12, { min: 45, max: 80 }), {
      minLine: 7,
      maxLine: 10,
    });
    assert.deepEqual(sourceFreeInventoryPlacementLineWindow("cluely", 12, { min: 65, max: 80 }), {
      minLine: 9,
      maxLine: 10,
    });
    assert.match(sourceFreeHookStyle("a specific number/statistic that creates a gap"), /no statistics/i);
    assert.match(sourceFreeHookStyle("my last three offers came from an overlay"), /no statistics/i);
    assert.match(sourceFreeHookStyle("you think proctoring catches it on screen share"), /named-policy claims/i);
    assert.equal(sourceFreeHookStyle("a concrete panic scene"), "a concrete panic scene");
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "trading stress before better signal discovery"),
      "trading stress before calmer source-comparison workflow",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "language_arbitrage: global alpha across languages"),
      "cross_language_context: a cross-language claim loses context during translation; compare the original source conversation and keep the dialogue focused on what the speaker notices",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "buy_hold_sell_meme_timing: retail timing meme"),
      "source_check_habit_meme: a fictional meme contrasts noisy repetition with checking the original source; keep the dialogue focused on a concrete personal realization",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "trading_stress_meme: better signal discovery"),
      "source_check_overload_meme: a fictional stress meme about information overload and repeated opinions; end with a concrete observation about the original wording",
    );
    for (const safeTerritory of [
      sourceFreeInventoryTerritory("dapital", "language_arbitrage: global alpha"),
      sourceFreeInventoryTerritory("dapital", "buy_hold_sell_meme_timing: retail timing"),
      sourceFreeInventoryTerritory("dapital", "trading_stress_meme: signal discovery"),
    ]) {
      assert.doesNotMatch(safeTerritory.split(":")[0] ?? "", /arbitrage|buy|sell|timing|trading|signal/i);
    }
    const safeDapitalHookStyles = sourceFreeInventoryHookStyles("dapital", [
      "the algo wants engagement",
      "you were delivered there on schedule",
    ]);
    assert.equal(safeDapitalHookStyles.length, 6);
    assert.ok(safeDapitalHookStyles.every((style) =>
      !/paid|algo|before English|delivered there|opposite outcomes|informed side/i.test(style)
    ));
    const safeCluelyHookStyles = sourceFreeInventoryHookStyles("cluely", [
      "the screen already has the answer",
      "I read my corner overlay",
    ]);
    assert.equal(safeCluelyHookStyles.length, 6);
    assert.ok(safeCluelyHookStyles.every((style) =>
      !/screen|answer(?:s|ed)? faster|overlay|listen|record|invisible|bypass/i.test(style)
    ));
    const safeCluelyAngles = sourceFreeInventoryAngles("cluely", [
      "live interview answer prompts",
      "real-time overlay support",
      "keeping next answer visible",
    ]);
    assert.equal(safeCluelyAngles.length, 60);
    assert.equal(new Set(safeCluelyAngles.map((angle) => angle.split(":")[0])).size, 60);
    assert.ok(safeCluelyAngles.every((angle) => /^G\d{2}:/.test(angle)));
    const safeDapitalAngles = sourceFreeInventoryAngles("dapital", ["legacy unsafe angle"]);
    assert.equal(safeDapitalAngles.length, 60);
    assert.equal(new Set(safeDapitalAngles.map((angle) => angle.split(":")[0])).size, 60);
    assert.ok(safeDapitalAngles.every((angle) => /^G\d{2}:/.test(angle)));
    const firstDapitalCycle = sourceFreeInventoryAngles("dapital", [], 1);
    const secondDapitalCycle = sourceFreeInventoryAngles("dapital", [], 61);
    assert.equal(firstDapitalCycle[0]?.split(":")[0], "G01");
    assert.equal(secondDapitalCycle[0]?.split(":")[0], "G01");
    assert.notEqual(firstDapitalCycle[0], secondDapitalCycle[0]);
    assert.deepEqual(secondDapitalCycle, sourceFreeInventoryAngles("dapital", [], 61));
    for (const angle of [...firstDapitalCycle, ...secondDapitalCycle]) {
      assert.match(angle, /optional setting inspiration:/i);
      assert.match(angle, /SCRIPT THESIS/i);
      assert.match(angle, /EXPLANATORY ANGLE:/i);
      assert.match(angle, /PRODUCT ROLE IN THIS STORY:/i);
      assert.match(angle, /natural dialogue priority:/i);
      assert.match(angle, /setting is optional/i);
      assert.match(angle, /Never add a prop, physical action, or analogy merely to satisfy this brief/i);
      assert.doesNotMatch(angle, /visible object:|physical reaction and comic escalation:/i);
      assert.doesNotMatch(angle, /opening object|object Stewie trusted|visible behavior|visible interpretations/i);
      assert.doesNotMatch(angle, /\b(?:percent|percentage|price|profit|guaranteed|secret recording|screen-share bypass)\b/i);
    }
    assert.deepEqual(sourceFreeInventoryAngles("future-brand", ["configured angle"]), ["configured angle"]);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "solana_native_feed multi-chain token feed"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "copy_trade_feed copying trades"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "seoul_caught_move regional traders"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "tokyo_trade_signal regional signal"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "english_twitter_late timeline lag"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "viral_trader_noise loud accounts"), false);
    assert.equal(isSourceFreeInventoryTerritory("dapital", "research_context global research context"), true);
    assert.equal(isSourceFreeInventoryTerritory("cluely", "salary negotiation statistic"), false);
    assert.equal(isSourceFreeInventoryTerritory("cluely", "live_call_brain_freeze response support"), true);
  });

  it("does not reject the canary's ordinary filled phrase or missing-detail tension", () => {
    assert.deepEqual(validateProductionInventoryScript("dapital", G11_CANARY_SCRIPT), []);
    const exclusiveReport = validateExclusiveBatchScript("dapital", G11_CANARY_SCRIPT);
    assert.equal(exclusiveReport.ok, true, exclusiveReport.errors.join("\n"));
    assert.ok(!exclusiveReport.errors.some((error) => /before an inferred tension/i.test(error)));
  });

  it("lets bounded paraphrase and confidence-journal canaries reach semantic review", () => {
    for (const script of [PARAPHRASE_CANARY_SCRIPT, CONFIDENCE_JOURNAL_CANARY_SCRIPT]) {
      assert.deepEqual(validateProductionInventoryScript("dapital", script), []);
      const exclusiveReport = validateExclusiveBatchScript("dapital", script);
      assert.equal(exclusiveReport.ok, true, exclusiveReport.errors.join("\n"));
      assert.ok(!exclusiveReport.errors.some((error) => /before an inferred tension/i.test(error)));
    }
    assert.ok(
      validateExclusiveBatchScript("dapital", CONFIDENCE_JOURNAL_CANARY_SCRIPT).warnings
        .some((warning) => /before an inferred tension/i.test(warning)),
    );
    for (const capabilityLine of [
      "It tracks my journal entries.",
      "It stores my journal entries.",
      "It logs my journal entries.",
      "It records my journal entries.",
      "Seriously, it stores my journal entries.",
      `It stores ${"a very long chain of ordinary filler words ".repeat(10)}before my journal entries.`,
    ]) {
      const pronounCapabilityBypass = CONFIDENCE_JOURNAL_CANARY_SCRIPT.replace(
        "Better, now write down the actual question before you write down how you felt.",
        capabilityLine,
      );
      assert.ok(
        validateProductionInventoryScript("dapital", pronounCapabilityBypass)
          .some((issue) => /product capabilities on fixed line 9|pronoun-based product capability/i.test(issue)),
        capabilityLine,
      );
    }
  });

  it("keeps golden references, briefs, and final numbers bound through disorder and retry", () => {
    for (const companyId of ["dapital", "cluely"] as const) {
      assert.deepEqual(
        exclusiveGoldenProductionAssignments(companyId, 59, 5).map(({ number, referenceId }) => ({
          number,
          referenceId,
        })),
        [
          { number: 59, referenceId: "G59" },
          { number: 60, referenceId: "G60" },
          { number: 61, referenceId: "G01" },
          { number: 62, referenceId: "G02" },
          { number: 63, referenceId: "G03" },
        ],
      );
      assert.deepEqual(
        exclusiveGoldenProductionAssignments(companyId, 61, 3).map((assignment) => assignment.referenceId),
        ["G01", "G02", "G03"],
      );
      assert.deepEqual(
        exclusiveGoldenProductionAssignments(companyId, 62, 3).map((assignment) => assignment.referenceId),
        ["G02", "G03", "G04"],
      );
    }
    assert.deepEqual(
      sourceFreeInventoryAngles("dapital", [], 59).slice(0, 4).map((brief) => brief.split(":")[0]),
      ["G59", "G60", "G01", "G02"],
    );

    const assignments = exclusiveGoldenProductionAssignments("dapital", 59, 5);
    assert.ok(assignments.every((assignment) =>
      assignment.brief.startsWith(`${assignment.referenceId}: `)
    ));
    const firstWindow = assignments.slice(0, 3);
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [
          { angle: "G59 — only one", lines: INVENTORY_SHAPE_SCRIPT.split("\n") },
        ],
      }, firstWindow.length),
      /exactly 3 items/i,
    );
    assert.deepEqual(
      pendingExclusiveGoldenAssignments(assignments, [], 3),
      firstWindow,
      "a short provider envelope must retry the identical reserved slots",
    );
    const disorderedProviderAngles = [
      "G01 — missing-link payoff",
      "G59 — notebook panic",
      "G60 — cropped screenshot",
    ];
    const disorderedBindings = disorderedProviderAngles.map((angle) =>
      bindExclusiveGoldenCandidateAssignment(angle, firstWindow)
    );
    assert.deepEqual(
      disorderedBindings.map((assignment) => assignment?.number),
      [61, 59, 60],
      "provider response order must not allocate final numbers",
    );

    // Simulate G60 being rejected while G59/G01 pass. The retry keeps G60's
    // original #60 brief and does not spend on later slots until the gap closes.
    const acceptedNumbers = [59, 61];
    const retryWindow = pendingExclusiveGoldenAssignments(firstWindow, acceptedNumbers, 3);
    assert.deepEqual(
      retryWindow.map(({ number, referenceId }) => ({ number, referenceId })),
      [
        { number: 60, referenceId: "G60" },
      ],
    );
    const retryBindings = ["G60 — retry"].map((angle) =>
      bindExclusiveGoldenCandidateAssignment(angle, retryWindow)
    );
    const nextWindow = pendingExclusiveGoldenAssignments(assignments, [59, 60, 61], 3);
    assert.deepEqual(nextWindow.map((assignment) => assignment.number), [62, 63]);
    const nextBindings = ["G03 — next", "G02 — next"].map((angle) =>
      bindExclusiveGoldenCandidateAssignment(angle, nextWindow)
    );
    const completed = partitionContiguousGeneratedScripts([
      { number: 61, angle: "G01" },
      { number: 59, angle: "G59" },
      ...[...retryBindings, ...nextBindings].map((assignment) => ({
        number: assignment!.number,
        angle: assignment!.referenceId,
      })),
    ], 59);
    assert.deepEqual(completed.accepted.map((row) => row.number), [59, 60, 61, 62, 63]);
    assert.deepEqual(completed.discarded, []);

    const incomplete = partitionContiguousGeneratedScripts([
      { number: 62 },
      { number: 59 },
      { number: 61 },
    ], 59);
    assert.deepEqual(incomplete.accepted.map((row) => row.number), [59]);
    assert.deepEqual(incomplete.discarded.map((row) => row.number), [61, 62]);
    assert.doesNotMatch(
      formatInventoryAngleAssignment("G01", assignments[2]!.brief),
      /^G01:\s*G01:/,
    );
  });

  it("keeps strict supply hook history bounded and does not burn partial chunks into the ledger", () => {
    assert.deepEqual(
      boundExclusiveScriptLedgerEntries(["oldest", "middle", "newest"], 2),
      ["middle", "newest"],
    );
    assert.equal(shouldPersistExclusiveScriptLedger(2, 3, true), false);
    assert.equal(shouldPersistExclusiveScriptLedger(3, 3, true), true);
    assert.equal(shouldPersistExclusiveScriptLedger(2, 3, false), true);
    assert.equal(shouldPersistExclusiveScriptLedger(0, 3, false), false);

    const historical = Array.from({ length: 95 }, (_, index) => `Stewie: shipped hook ${index + 1}.`);
    const prompt = historicalHookExclusionPrompt(historical);
    assert.match(prompt, /HISTORICAL HOOK EXCLUSION/);
    assert.match(prompt, /different concrete situation, point of tension, and sentence shape/i);
    assert.doesNotMatch(prompt, /opening image, object, action/i);
    assert.doesNotMatch(prompt, /shipped hook 5\./);
    assert.match(prompt, /shipped hook 6\./);
    assert.match(prompt, /shipped hook 95\./);
    assert.equal(prompt.split("\n").length, 91);
    const compactPrompt = historicalHookExclusionPrompt(historical, 12);
    assert.doesNotMatch(compactPrompt, /shipped hook 83\./);
    assert.match(compactPrompt, /shipped hook 84\./);
    assert.match(compactPrompt, /shipped hook 95\./);
    assert.equal(compactPrompt.split("\n").length, 13);
    assert.equal(historicalHookExclusionPrompt(["", "   "]), "");
  });

  it("locally enforces the exact company_scripts response shape", () => {
    const lines = INVENTORY_SHAPE_SCRIPT.split("\n");
    const singleCandidate = { angle: "A01 — pressure", lines };
    assert.deepEqual(
      validateInventoryScriptResponse(normalizeInventoryScriptProviderEnvelope(singleCandidate, 1), 1),
      { scripts: [singleCandidate] },
    );
    assert.deepEqual(
      validateInventoryScriptResponse(normalizeInventoryScriptProviderEnvelope({
        company_scripts: { scripts: [singleCandidate] },
      }, 1), 1),
      { scripts: [singleCandidate] },
    );
    assert.throws(
      () => validateInventoryScriptResponse(normalizeInventoryScriptProviderEnvelope({
        ...singleCandidate,
        extra: true,
      }, 1), 1),
      /only a "scripts" array/,
    );
    assert.throws(
      () => validateInventoryScriptResponse(normalizeInventoryScriptProviderEnvelope(singleCandidate, 2), 2),
      /only a "scripts" array/,
    );
    assert.deepEqual(validateInventoryScriptResponse({
      scripts: [{ angle: "A01 — pressure", lines }],
    }, 1), {
      scripts: [{ angle: "A01 — pressure", lines }],
    });
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines }],
      }, 2),
      /exactly 2 items/,
    );
    const twelveLines = [...lines.slice(0, -1), "Peter: Exactly, the notes stay visible while the answer remains mine.", lines.at(-1) ?? ""];
    for (const flexibleLines of [lines.slice(0, -1), lines, twelveLines]) {
      assert.doesNotThrow(() => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: flexibleLines }],
      }));
    }
    assert.doesNotThrow(() => validateInventoryScriptResponse({
      scripts: [{ angle: "G09 — strict writer", lines: twelveLines }],
    }, 1, { expectedLineCount: 12 }));
    assert.throws(() => validateInventoryScriptResponse({
      scripts: [{ angle: "G09 — strict writer", lines }],
    }, 1, { expectedLineCount: 12 }), /must contain exactly 12 items/);
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: lines.slice(0, -2) }],
      }),
      /10-12 items/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines, extra: true }],
      }),
      /only angle and lines/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: lines.map((line, index) => index === 2 ? `${line}\nextra` : line) }],
      }),
      /single-line Peter\/Stewie utterances/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{
          angle: "A01 — escaped punctuation",
          lines: lines.map((line, index) => index === 1 ? line.replace(/\.$/, " \\!") : line),
        }],
      }),
      /backslash escape artifacts/,
    );
    for (const separator of ["\r", "\n", "\u2028", "\u2029"]) {
      assert.throws(
        () => validateInventoryScriptResponse({
          scripts: [{
            angle: "A01 — embedded separator",
            lines: lines.map((line, index) => index === 2
              ? line.replace("notes, but", `notes,${separator}but`)
              : line),
          }],
        }),
        /single-line Peter\/Stewie utterances/,
      );
    }
    assert.throws(
      () => validateInventoryScriptResponse({ scripts: [], extra: true }),
      (error: unknown) => {
        assert.match(String(error), /only a "scripts" array/);
        assert.match(String(error), /root=object\(keys=extra,scripts\)/);
        assert.match(String(error), /scripts=array\(length=0\)/);
        return true;
      },
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "", lines }],
      }),
      /non-empty string/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: [...lines, lines[0], lines[1]] }],
      }),
      /10-12 items/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{
          angle: "A01 — pressure",
          lines: lines.map((line, index) => index === 1 ? "Brian: Wrong speaker." : line),
        }],
      }),
      /single-line Peter\/Stewie utterances/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{
          angle: "A01 — pressure",
          lines: lines.map((line, index) => index === 1 ? 42 : line),
        }],
      }),
      /single-line Peter\/Stewie utterances/,
    );
    assert.doesNotThrow(() => validateInventoryScriptResponse({
      scripts: [{
        angle: "A01 — pressure",
        lines: lines.map((line, index) => index === 1
          ? "Stewie: This line has exactly eight spoken words today."
          : line),
      }],
    }));
    assert.doesNotThrow(() => validateInventoryScriptResponse({
      scripts: [{
        angle: "A01 — pressure",
        lines: lines.map((line, index) => index === 1 ? "Stewie: Wait!" : line),
      }],
    }));
    const unicodeWordBudgetBypass = [
      `Peter: ${"plain ".repeat(20)}${"𝘦𝘹𝘵𝘳𝘢 ".repeat(13).trim()}.`,
      ...lines.slice(1),
    ];
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — unicode bypass", lines: unicodeWordBudgetBypass }],
      }),
      /1-32 spoken words/,
    );
    const oversizedLines = lines.map((line, index) => index === 1
      ? `Stewie: ${"oversized ".repeat(33).trim()}.`
      : line);
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: oversizedLines }],
      }),
      /1-32 spoken words/,
    );
    const partitioned = partitionInventoryScriptResponse({
      scripts: [
        { angle: "G09 — overlong candidate", lines: oversizedLines },
        { angle: "G10 — valid sibling", lines },
      ],
    }, 2);
    assert.deepEqual(partitioned.scripts, [
      { angle: "G10 — valid sibling", lines },
    ]);
    assert.deepEqual(partitioned.rejected, [{
      index: 0,
      angle: "G09 — overlong candidate",
      reason: "company_scripts scripts[0].lines[1] must contain 1-32 spoken words (got 33)",
      script: oversizedLines.join("\n"),
    }]);
    const controlAnglePartitioned = partitionInventoryScriptResponse({
      scripts: [
        { angle: "G09 — injected\r\nforged \u001b[31m", lines },
        { angle: "G10 — valid sibling", lines },
      ],
    }, 2);
    assert.deepEqual(controlAnglePartitioned.scripts, [
      { angle: "G10 — valid sibling", lines },
    ]);
    assert.deepEqual(controlAnglePartitioned.rejected, [{
      index: 0,
      angle: "candidate 1",
      reason: "company_scripts scripts[0].angle must be a single line without control characters",
    }]);
    assert.doesNotMatch(
      JSON.stringify(controlAnglePartitioned.rejected),
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u,
      "provider-controlled candidate labels remain safe for journal and CLI logs",
    );
    assert.throws(
      () => partitionInventoryScriptResponse({
        scripts: [{ angle: "G10 — valid sibling", lines }],
      }, 2),
      /exactly 2 items/,
      "root exact-count authority remains fail-closed before candidate salvage",
    );
    assert.equal(isRecoverableCompanyScriptsOutputError(new SyntaxError("bad json")), true);
    assert.equal(
      isRecoverableCompanyScriptsOutputError(new Error("company_scripts scripts must contain exactly 1 items")),
      true,
    );
    assert.equal(
      recoverableCompanyScriptsOutputReason(
        new Error("company_scripts scripts[0].lines[8] must contain 1-32 spoken words"),
      ),
      "company_scripts scripts[0].lines[8] must contain 1-32 spoken words",
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("OpenAI Responses API timed out after 90s using gpt-4.1 for company_scripts."),
      ),
      false,
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("Anthropic Messages API timed out using claude-sonnet-5 for company_scripts."),
      ),
      false,
    );
    const maxTokensError = new Error(
      "Anthropic structured output for company_scripts reached max_tokens.",
    );
    assert.equal(isRecoverableCompanyScriptsOutputError(maxTokensError), true);
    assert.equal(
      recoverableCompanyScriptsOutputReason(maxTokensError),
      "provider exhausted the structured multi-script output ceiling",
    );
    const transientReason = recoverableCompanyScriptsOutputReason(
      new Error("Anthropic Messages API failed (503): upstream unavailable"),
    );
    const emptyReason = recoverableCompanyScriptsOutputReason(
      new Error("Anthropic Messages API returned no text output."),
    );
    assert.equal(transientReason, "provider temporarily failed while returning company_scripts");
    assert.equal(emptyReason, "provider returned no company_scripts text output");
    assert.equal(isCompanyScriptsTransportRejectionReason(transientReason), true);
    assert.equal(isCompanyScriptsTransportRejectionReason(emptyReason), true);
    assert.equal(
      isCompanyScriptsTransportRejectionReason("company_scripts scripts[0].lines[3] must contain 1-32 spoken words"),
      false,
      "copy/schema corrections still reach the next writer prompt",
    );
    assert.equal(
      recoverableCompanyScriptsOutputReason(
        new Error("Anthropic Messages API timed out using claude-sonnet-5 for company_scripts."),
      ),
      "provider timeout left company_scripts completion and billing ambiguous; automatic retry is forbidden",
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("Anthropic Messages API failed (503): upstream unavailable"),
      ),
      true,
      "an explicit upstream 5xx remains bounded by the outer attempt budget",
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(new Error("OpenAI Responses API failed (429)")),
      false,
    );
  });

  it("uses a bounded fixed-slot Anthropic contract and preserves every local gate", () => {
    const asRecord = (value: unknown): Record<string, unknown> => {
      assert.ok(value && typeof value === "object" && !Array.isArray(value));
      return value as Record<string, unknown>;
    };
    const schema = strictCompanyScriptsAnthropicSchema(3);
    const transport = anthropicStructuredOutputTransportSchema(schema);
    const serialized = JSON.stringify(transport);
    assert.doesNotMatch(serialized, /"type":"array"/u);
    assert.doesNotMatch(serialized, /"(?:minItems|maxItems|pattern|prefixItems)"/u);

    const root = asRecord(transport);
    assert.equal(root.additionalProperties, false);
    const scripts = asRecord(asRecord(root.properties).scripts);
    assert.equal(scripts.additionalProperties, false);
    assert.deepEqual(scripts.required, ["script_01", "script_02", "script_03"]);
    assert.deepEqual(Object.keys(asRecord(scripts.properties)), ["script_01", "script_02", "script_03"]);
    const definitions = asRecord(root.$defs);
    const strictScript = asRecord(definitions.strictScript);
    assert.equal(strictScript.additionalProperties, false);
    assert.deepEqual(strictScript.required, [
      "angle",
      "turn_01_stewie",
      "turn_02_peter",
      "turn_03_stewie",
      "turn_04_peter",
      "turn_05_stewie",
      "turn_06_peter",
      "turn_07_stewie",
      "turn_08_peter",
      "turn_09_stewie",
      "turn_10_peter",
      "turn_11_stewie",
      "turn_12_peter",
    ]);
    const stewieTurn = asRecord(definitions.stewieTurn);
    const peterTurn = asRecord(definitions.peterTurn);
    assert.equal(stewieTurn.additionalProperties, false);
    assert.equal(peterTurn.additionalProperties, false);
    assert.equal(asRecord(asRecord(stewieTurn.properties).speaker).const, "Stewie");
    assert.equal(asRecord(asRecord(peterTurn.properties).speaker).const, "Peter");

    const canonicalSchema = strictCompanyScriptsAnthropicSchema(3, {
      companyId: "dapital",
      allowedCtas: DAPITAL_CTAS,
    });
    const canonicalTransport = anthropicStructuredOutputTransportSchema(canonicalSchema);
    const canonicalDefinitions = asRecord(asRecord(canonicalTransport).$defs);
    const canonicalScript = asRecord(canonicalDefinitions.strictScript);
    const canonicalProperties = asRecord(canonicalScript.properties);
    assert.equal(
      asRecord(canonicalProperties.turn_09_stewie).$ref,
      "#/$defs/canonicalBrandTurn",
    );
    assert.equal(
      asRecord(canonicalProperties.turn_12_peter).$ref,
      "#/$defs/canonicalCtaTurn",
    );
    assert.equal(
      asRecord(canonicalProperties.turn_10_peter).$ref,
      "#/$defs/postBrandPeterTurn",
    );
    assert.equal(
      asRecord(canonicalProperties.turn_11_stewie).$ref,
      "#/$defs/postBrandStewieTurn",
    );
    const brandText = asRecord(asRecord(asRecord(canonicalDefinitions.canonicalBrandTurn).properties).text);
    const ctaText = asRecord(asRecord(asRecord(canonicalDefinitions.canonicalCtaTurn).properties).text);
    assert.equal(
      asRecord(asRecord(asRecord(canonicalDefinitions.canonicalBrandTurn).properties).speaker).const,
      "Stewie",
    );
    assert.equal(
      asRecord(asRecord(asRecord(canonicalDefinitions.canonicalCtaTurn).properties).speaker).const,
      "Peter",
    );
    assert.deepEqual(brandText.enum, inventoryBrandBridgeTemplates("dapital"));
    assert.deepEqual(
      ctaText.enum,
      inventoryCtaTemplates("dapital", DAPITAL_CTAS[0] ?? "", "Stewie")
        .map((line) => line.replace(/^Stewie:\s*/i, "")),
    );
    assert.match(
      String(asRecord(asRecord(asRecord(canonicalDefinitions.postBrandPeterTurn).properties).text).description),
      /never add product behavior, capability, or a pronoun that implies one/i,
    );
    assert.match(
      String(asRecord(asRecord(asRecord(canonicalDefinitions.postBrandStewieTurn).properties).text).description),
      /never add product behavior, capability, or a pronoun that implies one/i,
    );
    const cluelyTransport = anthropicStructuredOutputTransportSchema(
      strictCompanyScriptsAnthropicSchema(1, {
        companyId: "cluely",
        allowedCtas: CLUELY_CTAS,
      }),
    );
    const cluelyDefinitions = asRecord(asRecord(cluelyTransport).$defs);
    assert.deepEqual(
      asRecord(asRecord(asRecord(cluelyDefinitions.canonicalBrandTurn).properties).text).enum,
      inventoryBrandBridgeTemplates("cluely"),
    );
    assert.deepEqual(
      asRecord(asRecord(asRecord(cluelyDefinitions.canonicalCtaTurn).properties).text).enum,
      inventoryCtaTemplates("cluely", CLUELY_CTAS[0] ?? "", "Stewie")
        .map((line) => line.replace(/^Stewie:\s*/i, "")),
    );
    assert.doesNotMatch(JSON.stringify(canonicalTransport), /"type":"array"/u);
    assert.throws(
      () => strictCompanyScriptsAnthropicSchema(3, { companyId: "dapital", allowedCtas: [] }),
      /No canonical CTA body/i,
    );
    assert.throws(
      () => strictCompanyScriptsAnthropicSchema(3, {
        companyId: "dapital",
        allowedCtas: ["", "SECONDARY"],
      }),
      /No canonical CTA body/i,
    );

    const forcedPair = {
      stewie: "I flexed so hard my dignity pulled a hamstring before I finished talking.",
      peter: "That wasn't swagger, it was insecurity wearing fake abs.",
    };
    const forcedTransport = anthropicStructuredOutputTransportSchema(
      strictCompanyScriptsAnthropicSchema(2, {
        companyId: "cluely",
        allowedCtas: CLUELY_CTAS,
        forcedHookPairsByIndex: [forcedPair, undefined],
      }),
    );
    const forcedRoot = asRecord(forcedTransport);
    const forcedScripts = asRecord(asRecord(forcedRoot.properties).scripts);
    assert.equal(
      asRecord(asRecord(forcedScripts.properties).script_01).$ref,
      "#/$defs/forcedHookScript_script_01",
    );
    assert.equal(
      asRecord(asRecord(forcedScripts.properties).script_02).$ref,
      "#/$defs/strictScript",
    );
    const forcedDefinitions = asRecord(forcedRoot.$defs);
    const forcedScript = asRecord(forcedDefinitions.forcedHookScript_script_01);
    const forcedProperties = asRecord(forcedScript.properties);
    assert.deepEqual(
      asRecord(asRecord(asRecord(forcedProperties.turn_01_stewie).properties).text).enum,
      [forcedPair.stewie],
    );
    assert.deepEqual(
      asRecord(asRecord(asRecord(forcedProperties.turn_02_peter).properties).text).enum,
      [forcedPair.peter],
    );
    assert.equal(
      asRecord(forcedProperties.turn_09_stewie).$ref,
      "#/$defs/canonicalBrandTurn",
    );
    assert.equal(
      asRecord(forcedProperties.turn_12_peter).$ref,
      "#/$defs/canonicalCtaTurn",
    );

    const makeScript = (angle: string): Record<string, unknown> => ({
      angle,
      ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => {
        const turn = index + 1;
        const speaker = turn % 2 === 1 ? "Stewie" : "Peter";
        const key = `turn_${String(turn).padStart(2, "0")}_${speaker.toLowerCase()}`;
        return [key, { speaker, text: `Turn ${turn} keeps this complete sentence concise.` }];
      })),
    });
    const wire = {
      scripts: {
        script_02: makeScript("G10 — second assignment"),
        script_01: makeScript("G09 — first assignment"),
      },
    };
    const normalized = normalizeStrictCompanyScriptsAnthropicResponse(wire, 2) as {
      scripts: Array<{ angle: string; lines: string[] }>;
    };
    assert.deepEqual(normalized.scripts.map((script) => script.angle), [
      "G09 — first assignment",
      "G10 — second assignment",
    ]);
    assert.deepEqual(
      normalized.scripts[0]?.lines.map((line) => line.split(":", 1)[0]),
      ["Stewie", "Peter", "Stewie", "Peter", "Stewie", "Peter", "Stewie", "Peter", "Stewie", "Peter", "Stewie", "Peter"],
    );
    assert.doesNotThrow(() => validateInventoryScriptResponse(
      normalized,
      2,
      { expectedLineCount: 12 },
    ));
    const wrapped = normalizeStrictCompanyScriptsAnthropicResponse(
      { company_scripts: wire },
      2,
    ) as typeof normalized;
    assert.deepEqual(wrapped, normalized, "the exact production-observed schema-name envelope is accepted");
    assert.throws(
      () => normalizeStrictCompanyScriptsAnthropicResponse(
        { company_scripts: wire, extra: true },
        2,
      ),
      /output envelope must contain exactly company_scripts/i,
    );

    assert.throws(
      () => normalizeStrictCompanyScriptsAnthropicResponse({ scripts: [] }, 2),
      /company_scripts scripts must be an object/i,
    );
    const missingScript = structuredClone(wire);
    Reflect.deleteProperty(missingScript.scripts, "script_02");
    assert.throws(
      () => normalizeStrictCompanyScriptsAnthropicResponse(missingScript, 2),
      /must contain exactly script_01, script_02/i,
    );
    const extraTurn = structuredClone(wire);
    Object.assign(extraTurn.scripts.script_01, { turn_13_stewie: { speaker: "Stewie", text: "No." } });
    assert.throws(
      () => normalizeStrictCompanyScriptsAnthropicResponse(extraTurn, 2),
      /scripts\.script_01 must contain exactly/i,
    );
    const wrongSpeaker = structuredClone(wire);
    const wrongTurn = wrongSpeaker.scripts.script_01.turn_02_peter as { speaker: string };
    wrongTurn.speaker = "Stewie";
    assert.throws(
      () => normalizeStrictCompanyScriptsAnthropicResponse(wrongSpeaker, 2),
      /turn_02_peter\.speaker must identify Peter/i,
    );
    const lowerCaseSpeaker = structuredClone(wire);
    const lowerCaseTurn = lowerCaseSpeaker.scripts.script_01.turn_02_peter as { speaker: string };
    lowerCaseTurn.speaker = "peter";
    const lowerCaseNormalized = normalizeStrictCompanyScriptsAnthropicResponse(
      lowerCaseSpeaker,
      2,
    ) as typeof normalized;
    assert.match(lowerCaseNormalized.scripts[0]?.lines[1] ?? "", /^Peter: /u);
    for (const unsafeText of [
      "Peter: embedded label.",
      "He wrote (Peter: embedded label).",
      "He wrote（Ｓｔｅｗｉｅ：embedded full-width label).",
      "Embedded\nnewline.",
      "Embedded \\! escape.",
      "Embedded ＼! full-width escape.",
      "Embedded \u202Eformat control.",
    ]) {
      const unsafe = structuredClone(wire);
      const unsafeTurn = unsafe.scripts.script_01.turn_01_stewie as { text: string };
      unsafeTurn.text = unsafeText;
      assert.throws(
        () => normalizeStrictCompanyScriptsAnthropicResponse(unsafe, 2),
        /must not contain an embedded speaker label|single line without control characters|backslash escape artifacts/i,
      );
    }

    const outputPrompt = strictCompanyScriptsAnthropicOutputPrompt(3);
    assert.match(outputPrompt, /script_01, script_02, script_03/i);
    assert.match(outputPrompt, /turn_01_stewie[\s\S]*turn_12_peter/i);
    assert.match(outputPrompt, /schema fixes speaker/i);
    assert.match(outputPrompt, /utterance body/i);
    assert.doesNotMatch(outputPrompt, /scripts is an array|lines array/i);
    assert.throws(() => strictCompanyScriptsAnthropicSchema(4), /requires 1-3 fixed script slots/i);
  });

  it("requires a strict ordered semantic dialogue review", () => {
    const schema = inventoryDialogueReviewSchema(2) as {
      properties: {
        reviews: {
          minItems: number;
          maxItems: number;
          items: {
            properties: {
              pass: { description: string };
              issues: { description: string };
            };
          };
        };
      };
    };
    assert.equal(schema.properties.reviews.minItems, 2);
    assert.equal(schema.properties.reviews.maxItems, 2);
    assert.match(schema.properties.reviews.items.properties.pass.description, /material.*minor colloquial/i);
    assert.match(schema.properties.reviews.items.properties.issues.description, /material.*never list style preferences/i);
    assert.deepEqual(validateInventoryDialogueReviewResponse({
      reviews: [
        { index: 0, pass: true, issues: [] },
        { index: 1, pass: false, issues: ["Line 8 uses a nonsensical metaphor."] },
      ],
    }, 2), [
      { index: 0, pass: true, issues: [] },
      { index: 1, pass: false, issues: ["Line 8 uses a nonsensical metaphor."] },
    ]);
    assert.throws(() => validateInventoryDialogueReviewResponse({
      reviews: [{ index: 1, pass: true, issues: [] }],
    }, 1), /must use index 0/);
    assert.throws(() => validateInventoryDialogueReviewResponse({
      reviews: [{ index: 0, pass: true, issues: ["contradiction"] }],
    }, 1), /pass and issues disagree/);
    assert.throws(() => validateInventoryDialogueReviewResponse({
      reviews: [{ index: 0, pass: false, issues: [] }],
    }, 1), /pass and issues disagree/);
    const prompt = inventoryDialogueReviewPrompt("dapital", [INVENTORY_SHAPE_SCRIPT]);
    assert.match(prompt, /final senior short-form dialogue editor/i);
    assert.match(prompt, /comic images make literal sense/i);
    assert.match(prompt, /material-blocker threshold/i);
    assert.match(prompt, /mildly personified/i);
    assert.match(prompt, /already passed deterministic canonical-copy checks/i);
    assert.match(prompt, /Never report either as noncanonical/i);
    assert.match(prompt, /same established source-comparison problem/i);
    assert.match(prompt, /which sources are being compared/i);
    assert.match(prompt, /Do not fail clear colloquial shorthand/i);
    assert.match(prompt, /one debatable collocation/i);
    assert.match(prompt, /production-level material-blocker threshold/i);
    assert.match(prompt, /one small imperfection/i);
    assert.match(prompt, /repeated nonidiomatic phrasing/i);
    assert.match(prompt, /robotic exposition across multiple turns/i);
    assert.match(prompt, /conspicuously forced comparison/i);
    assert.match(prompt, /machine-written fails/i);
    assert.match(prompt, /three or more turns merely restate process steps/i);
    assert.match(prompt, /sharp pain-first rhythm of the approved golden series/i);
    assert.match(prompt, /Allow invented coins, moves, prices, percentages, rumors, and consequences/i);
    assert.match(prompt, /clearly character-owned details inside the closed fictional scene/i);
    assert.match(prompt, /never fail those details merely for lacking external support/i);
    assert.match(prompt, /claims framed as research or verified real-world reporting/i);
    assert.doesNotMatch(prompt, /unsupported market facts/i);
    assert.doesNotMatch(prompt, /implausible verb-object pairings|actual spoken wording, not a charitable paraphrase|nonidiomatic verb-object/i);
    assert.match(prompt, /Track ownership and continuity of people, posts, tabs, summaries, and versions/i);
    assert.match(prompt, /normal speaker change with a clear I\/my reference is allowed/i);
    assert.match(prompt, /naming three friends but accounting for only two/i);
    assert.match(prompt, /Explained changes are allowed/i);
    assert.match(prompt, /grounded discovery.*own understanding, summary, notes, or response was wrong/i);
    assert.match(prompt, /Do not demand fabricated financial loss, public harm/i);
    assert.match(prompt, /ordinary speaker-owned note, page, or object is not by itself a failure/i);
    assert.match(prompt, /material ambiguity, contradiction, or broken scene/i);
    assert.match(prompt, /product reveal that changes the subject instead of resolving the opening scene/i);
    assert.match(prompt, /exactly 12 alternating dialogue turns/i);
    assert.match(prompt, /protect the conversation first/i);
    assert.match(prompt, /short natural reaction may simply answer the previous turn and continue its visual/i);
    assert.doesNotMatch(prompt, /every turn must give an editor/i);
    assert.match(prompt, /generic responsibility slogan instead of resolving the opening scene/i);
    assert.doesNotMatch(prompt, /confidence felt faster than reading/i);
    assert.match(prompt, /\[SCRIPT 0\]/);
    assert.match(prompt, /\[END SCRIPT 0\]/);
  });

  it("limits one Luna semantic review to one paid transport attempt", async () => {
    let seenModel: string | undefined;
    let seenRequestAttempts: number | undefined;
    const reviews = await reviewSourceFreeInventoryDialogue(
      "dapital",
      [INVENTORY_SHAPE_SCRIPT],
      "gpt-5.6-luna",
      async (options) => {
        seenModel = options.model;
        seenRequestAttempts = options.requestAttempts;
        return { reviews: [{ index: 0, pass: true, issues: [] }] };
      },
    );
    assert.equal(seenModel, "gpt-5.6-luna");
    assert.equal(seenRequestAttempts, 1);
    assert.deepEqual(reviews, [{ index: 0, pass: true, issues: [] }]);
  });

  it("bounds semantic review recovery to one retry by default", () => {
    assert.equal(exclusiveScriptReviewMaxAttempts({}), 2);
    assert.equal(exclusiveScriptReviewMaxAttempts({ EXCLUSIVE_SCRIPT_REVIEW_ATTEMPTS: "1" }), 1);
    assert.equal(exclusiveScriptReviewMaxAttempts({ EXCLUSIVE_SCRIPT_REVIEW_ATTEMPTS: "99" }), 4);
    assert.equal(exclusiveScriptReviewMaxAttempts({ EXCLUSIVE_SCRIPT_REVIEW_ATTEMPTS: "bad" }), 2);
  });

  it("retries only transient semantic review failures", () => {
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API timed out after 90s using gpt-5.4 for exclusive_script_reviews.")), true);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API failed (500): upstream")), true);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API returned no structured text output.")), true);
    assert.equal(shouldRetryInventoryDialogueReview(new SyntaxError("Unexpected token at position 0")), true);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("exclusive_script_reviews output must contain only a reviews array")), true);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API failed (400): invalid request")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API failed (404): model not found")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API failed (405): method not allowed")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("OpenAI Responses API failed (429): quota exceeded")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("missing OPENAI API key")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("model gpt-5.4 unavailable")), false);
    assert.equal(shouldRetryInventoryDialogueReview(new Error("unknown provider failure")), false);
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("Anthropic Messages API timed out using claude-sonnet-5 for company_scripts."),
      ),
      false,
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("Anthropic Messages API failed (503): upstream unavailable"),
      ),
      true,
    );
  });

  it("keeps source-free inventory guidance and CTA shape deterministic", () => {
    const dapital = sourceFreeInventoryBrandGuidance("dapital", "Dapital");
    assert.doesNotMatch(dapital, /50x|SpaceX|Neuralink|Anduril|PnL|467\.69/i);
    assert.match(dapital, /PRODUCT BACKGROUND — DAPITAL/i);
    assert.match(dapital, /WHY IT BELONGS IN THE STORY/i);
    assert.match(dapital, /ANGLE-TO-PRODUCT MAP/i);
    assert.match(dapital, /Before turn 9, establish the market post, source wording, or conversation/i);
    assert.match(dapital, /journals are where that context became fragmented/i);
    assert.match(dapital, /not a separate product problem/i);
    assert.match(dapital, /STORY JOB/i);
    assert.match(dapital, /answers only that already-established comparison problem/i);
    assert.match(dapital, /write Dapital exactly once/i);
    assert.match(dapital, /approved Dapital truth/i);
    assert.match(dapital, /only this broad, visually demonstrable capability/i);
    assert.match(dapital, /after the pain is clear/i);
    assert.doesNotMatch(dapital, /\bIt does not predict/i);
    const dapitalNaturalness = sourceFreeInventoryNaturalnessGuidance("dapital");
    assert.match(dapitalNaturalness, /each turn directly answers/i);
    assert.match(dapitalNaturalness, /a coherent scene/i);
    assert.match(dapitalNaturalness, /recognizable behavior/i);
    assert.match(dapitalNaturalness, /concrete market-information failure/i);
    assert.match(dapitalNaturalness, /may name coins, traded companies or tickers, cities, market moves, prices, percentages, rumors, and hot takes/i);
    assert.match(dapitalNaturalness, /real platform such as Coinbase or Binance/i);
    assert.match(dapitalNaturalness, /tell the viewer to buy, sell, enter, exit, hold, long, or short/i);
    assert.match(dapitalNaturalness, /guarantee profit or returns/i);
    assert.match(dapitalNaturalness, /sharp reactions/i);
    const dapitalFinalCheck = sourceFreeInventoryFinalCheck("dapital");
    assert.match(dapitalFinalCheck, /finish each line with a period/i);
    assert.match(dapitalFinalCheck, /direct declarative Stewie failure or direct second-person callout/i);
    assert.match(dapitalFinalCheck, /never a question/i);
    assert.match(dapitalFinalCheck, /mention Dapital exactly once after the pain is clear/i);
    assert.match(dapitalFinalCheck, /natural dialogue and story clarity first/i);
    assert.match(dapitalFinalCheck, /short reaction may continue the previous visual/i);
    assert.doesNotMatch(dapitalFinalCheck, /every non-product turn must be visually specific/i);
    assert.match(dapitalFinalCheck, /do not give the viewer buy, sell, enter, exit, hold, long, short/i);
    assert.match(dapitalFinalCheck, /do not state personal or product performance outcomes/i);
    assert.match(dapitalFinalCheck, /guarantee profit or returns/i);
    assert.match(dapitalFinalCheck, /name a real platform/i);
    const dapitalBlueprint = sourceFreeInventoryDialogueBlueprint("dapital");
    assert.match(dapitalBlueprint, /concrete direct declarative failure or direct second-person callout/i);
    assert.match(dapitalBlueprint, /never a question/i);
    assert.match(dapitalBlueprint, /50-80% progress/i);
    assert.match(dapitalBlueprint, /exactly 12 alternating turns/i);
    assert.match(dapitalBlueprint, /Every turn uses clear referents and advances the same recognizable scene or idea/i);
    assert.match(dapitalBlueprint, /visual selection happens after the copy passes/i);
    const canonicalCopy = sourceFreeInventoryCanonicalCopyGuidance("dapital", DAPITAL_CTAS);
    for (const body of inventoryBrandBridgeTemplates("dapital")) {
      assert.match(canonicalCopy, new RegExp(body.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.deepEqual(sourceFreeInventoryLexicalIssues("dapital", body), []);
    }
    for (const cta of inventoryCtaTemplates("dapital", DAPITAL_CTAS[0] ?? "")) {
      assert.match(canonicalCopy, new RegExp(cta.replace(/^Stewie:\s*/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.deepEqual(
        sourceFreeInventoryLexicalIssues("dapital", cta.replace(/Comment ALPHA/i, " ")),
        [],
      );
    }
    assert.deepEqual(
      inventoryCtaTemplates("dapital", "ALPHA"),
      [
        "Stewie: Comment ALPHA and I'll send you the best way to hop on.",
        "Stewie: Comment ALPHA and I'll send you the best way to hop on today.",
        "Stewie: Comment ALPHA and I'll send you the best way to hop on right now.",
        "Stewie: Comment ALPHA and I'll send you the best way to hop on early.",
      ],
    );
    assert.doesNotMatch(canonicalCopy, /checklist|workflow for checking|link to see it yourself/i);
    assert.doesNotMatch(canonicalCopy, /Comment FEED/i, "only allowedCtas[0] is canonical writer authority");
    const noPrimaryCanonicalCopy = sourceFreeInventoryCanonicalCopyGuidance(
      "dapital",
      ["", "FEED"],
    );
    assert.match(noPrimaryCanonicalCopy, /NO APPROVED CTA BODY IS CONFIGURED/i);
    assert.doesNotMatch(noPrimaryCanonicalCopy, /Comment FEED/i);
    const strictCtaPrompt = sourceFreeInventoryCtaVocabularyGuidance(DAPITAL_CTAS, true);
    assert.match(strictCtaPrompt, /final line: ALPHA\b/i);
    assert.doesNotMatch(strictCtaPrompt, /\bFEED\b/i);
    const nonStrictCtaPrompt = sourceFreeInventoryCtaVocabularyGuidance(DAPITAL_CTAS, false);
    assert.match(nonStrictCtaPrompt, /ALPHA, FEED/i);
    assert.equal(sourceFreeInventoryCtaVocabularyGuidance(["", "FEED"], true), "");
    assert.match(canonicalCopy, /Count these exact canonical bodies/i);
    const dapitalHardChecklist = sourceFreeInventoryHardChecklist("dapital", DAPITAL_CTAS);
    const dapitalWriterChecklist = sourceFreeInventoryWriterChecklist("dapital", DAPITAL_CTAS);
    const cluelyWriterChecklist = sourceFreeInventoryWriterChecklist("cluely", CLUELY_CTAS);
    const dapitalPersonas = sourceFreeInventoryPersonas("dapital");
    const visualTurnBlueprint = sourceFreeInventoryVisualTurnBlueprint();
    assert.match(dapitalPersonas.stewie, /repeats whatever the feed/i);
    assert.doesNotMatch(dapitalPersonas.stewie, /\btrader\b/i);
    // The voice layer now asks for fictional market gossip, while spelling out
    // the same syntax boundaries enforced by the local lexical gate.
    const dapitalVoiceStrings = [
      dapitalPersonas.peter,
      dapitalPersonas.stewie,
      sourceFreeInventoryNaturalnessGuidance("dapital"),
      ...sourceFreeInventoryHookStyles("dapital", []),
    ].join("  ");
    assert.match(dapitalVoiceStrings, /market moves, prices, percentages, rumors, and hot takes/i);
    assert.match(dapitalVoiceStrings, /viewer trading instructions/i);
    assert.match(dapitalVoiceStrings, /guaranteed performance/i);
    assert.match(dapitalWriterChecklist, /prioritize a coherent, funny conversation/i);
    assert.match(dapitalWriterChecklist, /approved canonical brand bridge listed in this prompt/i);
    assert.match(dapitalWriterChecklist, /advance the assigned thesis/i);
    assert.match(dapitalWriterChecklist, /closed fictional story/i);
    assert.match(dapitalWriterChecklist, /observable consequence.*summary proves wrong.*redo a comparison.*conclusion changes.*before turn 9/i);
    assert.match(dapitalWriterChecklist, /Each turn adds a new beat/i);
    assert.match(dapitalWriterChecklist, /same people and source material consistent.*silently add, drop, or rename.*person, post, summary, or version/i);
    assert.match(dapitalWriterChecklist, /ordinary terminal punctuation, never ellipses/i);
    assert.match(dapitalWriterChecklist, /Cite no research/i);
    assert.match(dapitalWriterChecklist, /Avoid buy, sell, long, short, enter, exit, hold, position/i);
    assert.match(dapitalWriterChecklist, /Do not pad with stage directions.*random objects.*forced analogies/i);
    assert.match(dapitalWriterChecklist, /full fact, lexical, timing, deduplication, and visual-safety gates after writing/i);
    assert.doesNotMatch(dapitalWriterChecklist, /HARD PRE-SUBMISSION CHECKLIST|CANONICAL COPY ENVELOPE|12-TURN COPY PLAN|Exact lexical scan/i);
    assert.ok(dapitalWriterChecklist.length < 2_000, "the writer-facing checklist stays compact");
    assert.match(cluelyWriterChecklist, /closed fictional live-conversation chain/i);
    assert.match(cluelyWriterChecklist, /establish the question, notes, participants, and pressure/i);
    assert.match(cluelyWriterChecklist, /observable personal consequence.*prepared response no longer fits.*preparation must be redone.*response changes/i);
    assert.match(cluelyWriterChecklist, /same participants, question, and notes consistent.*silently add, drop, or rename.*person, note, page, or response/i);
    assert.match(cluelyWriterChecklist, /same scene/i);
    assert.doesNotMatch(cluelyWriterChecklist, /market-post reader|source chain|person, post, summary/i);
    assert.match(visualTurnBlueprint, /12-TURN COPY PLAN/i);
    assert.match(visualTurnBlueprint, /visual selection happens only after the dialogue passes its copy gates/i);
    assert.match(visualTurnBlueprint, /Turns 1-8: develop one connected pre-brand scene/i);
    assert.match(visualTurnBlueprint, /Write natural, concrete dialogue from the assigned brief/i);
    assert.match(visualTurnBlueprint, /never copy stock-footage tags or distort a line to force a gallery match/i);
    assert.match(visualTurnBlueprint, /there is no starter-word quota or fixed reaction turn/i);
    assert.match(visualTurnBlueprint, /Wait, Fair, Exactly, Right, So, or Yeah/i);
    assert.doesNotMatch(visualTurnBlueprint, /missing from my note|my two summaries disagreed/i);
    assert.match(visualTurnBlueprint, /Turn 9: STEWIE — CANONICAL BRAND BRIDGE/i);
    assert.match(visualTurnBlueprint, /Turns 10-11: stay in the same scene/i);
    assert.match(visualTurnBlueprint, /Turn 12: PETER — CANONICAL CTA/i);
    assert.match(visualTurnBlueprint, /server later uses a strong approved gallery match when one exists and otherwise uses AI for a semantic line/i);
    assert.match(visualTurnBlueprint, /Product, proof, and CTA visuals remain real\/official only/i);
    assert.doesNotMatch(
      visualTurnBlueprint,
      /REQUIRED .*GALLERY ANCHOR|mandatory_exact_words|at least two.*\bAI\b|3-5|Between every pair of AI scenes|gallery quota|AI quota|alternation puzzle/i,
    );
    assert.match(dapitalHardChecklist, /12-TURN COPY PLAN/i);
    assert.match(dapitalHardChecklist, /visual selection happens only after the dialogue passes its copy gates/i);
    assert.match(dapitalHardChecklist, /strong approved gallery match when one exists and otherwise uses AI for a semantic line/i);
    assert.doesNotMatch(
      dapitalHardChecklist,
      /SIGNED DYNAMIC|mandatory_exact_words|REQUIRED .*GALLERY ANCHOR|gallery turn between every pair|non-adjacent AI/i,
    );
    assert.match(dapitalHardChecklist, /Every reply must directly answer the prior line/i);
    assert.match(dapitalHardChecklist, /without a starter-word quota or fixed line number/i);
    assert.doesNotMatch(dapitalHardChecklist, /at least two replies/i);
    assert.match(dapitalHardChecklist, /never add a new note, page, prop, or second summary just to pass this gate/i);
    assert.doesNotMatch(dapitalHardChecklist, /missing from my note|my two summaries disagreed/i);
    assert.match(dapitalHardChecklist, /at most 24 spoken words/i);
    assert.match(dapitalHardChecklist, /exactly 12 alternating turns and 165-190 spoken words total/i);
    assert.match(dapitalHardChecklist, /turn 1 Stewie, turn 2 Peter[\s\S]*turn 12 Peter/i);
    assert.match(dapitalHardChecklist, /A concrete line-1 pain hook may establish it/i);
    assert.match(dapitalHardChecklist, /one first-person unresolved problem clear/i);
    assert.match(dapitalHardChecklist, /Reuse nouns already established in the scene/i);
    assert.match(dapitalHardChecklist, /do not begin a line with It/i);
    assert.match(dapitalHardChecklist, /Object pronouns are allowed/i);
    assert.match(dapitalHardChecklist, /single brand bridge only/i);
    assert.match(dapitalHardChecklist, /No buy or sell to the viewer/i);
    assert.match(dapitalHardChecklist, /buy, sell, long, short, enter, exit, hold, open, close/i);
    assert.match(dapitalHardChecklist, /No guaranteed profit or returns/i);
    assert.match(dapitalHardChecklist, /No real platform name such as Coinbase or Binance/i);
    assert.match(dapitalHardChecklist, /Traded companies and tickers may appear as gossip/i);
    assert.match(dapitalHardChecklist, /Cite no research, report, study, survey, article, or data/i);
    assert.match(dapitalHardChecklist, /Named assets, tickers, cities, prices, percentages, dated claims, broad market chatter, hype, tips, casino jokes, and personified feeds are allowed/i);
    assert.match(dapitalHardChecklist, /CANONICAL COPY ENVELOPE/i);
    const retryCorrection = sourceFreeInventoryRetryGuidance("dapital", [
      "source-free Dapital inventory contains a deterministic guarantee, incentive, or product market-authority claim",
      "source-free inventory adds an unsupported pronoun-based product capability after the brand bridge",
      "inventory dialogue lines must end with terminal punctuation and a complete grammatical thought",
    ], DAPITAL_CTAS);
    assert.match(retryCorrection, /GLOBAL RETRY INVARIANTS/i);
    assert.match(retryCorrection, /exactly 12 alternating turns/i);
    assert.match(retryCorrection, /schema-fixed immutable speaker sequence/i);
    assert.match(retryCorrection, /165-190 spoken words/i);
    assert.match(retryCorrection, /personal and bounded/i);
    assert.match(retryCorrection, /complete sentence with terminal punctuation/i);
    assert.match(retryCorrection, /line-opening It/i);
    assert.match(retryCorrection, /Remove always knows, never misses, sees the future, knows what is next, personal or product performance outcomes, guaranteed profit or returns/i);
    assert.match(retryCorrection, /That question/i);
    const retiredReactiveTurnRetry = sourceFreeInventoryRetryGuidance(
      "dapital",
      ["inventory dialogue needs at least two explicit reactive turns in lines 2-6"],
    );
    assert.match(retiredReactiveTurnRetry, /Natural reactions need no fixed starter word or quota/i);
    assert.doesNotMatch(retiredReactiveTurnRetry, /rewrite at least two replies/i);
    assert.doesNotMatch(
      retiredReactiveTurnRetry,
      /Restore every speaker field to the schema-fixed immutable sequence/i,
      "speaker-specific issue guidance must only appear for a speaker rejection",
    );
    assert.match(
      sourceFreeInventoryRetryGuidance("dapital", ["inventory script must alternate Peter and Stewie on every turn"]),
      /Restore every speaker field to the schema-fixed immutable sequence/i,
    );
    const productionFailureRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "source-free inventory contains an external fact, measured claim, or named source that requires a receipt",
      "source-free Dapital inventory contains trading advice or action language",
      "Line 8: Product appears before an inferred tension line.",
      "company_scripts scripts[0].lines[3] must contain 1-32 spoken words (got 33)",
    ], DAPITAL_CTAS);
    assert.match(productionFailureRetry, /real platform names such as Coinbase or Binance/i);
    assert.match(productionFailureRetry, /Named assets, traded companies, tickers, market prices, percentages, dated moves, broad group chatter, and rumors may stay/i);
    assert.match(productionFailureRetry, /Remove buy, sell, long, short/i);
    assert.match(productionFailureRetry, /at most 24 spoken words/i);
    assert.match(productionFailureRetry, /product or personal performance outcomes/i);
    assert.match(productionFailureRetry, /do not introduce a new note, page, or prop solely to pass the tension gate/i);
    assert.match(productionFailureRetry, /A concrete line-1 pain hook may establish the problem/i);
    assert.match(productionFailureRetry, /otherwise state what the speaker still cannot determine or compare before the bridge/i);
    assert.match(productionFailureRetry, /never introduce the product before the problem/i);
    const shortTotalRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "inventory script must have 145-220 spoken words (got 138)",
    ], DAPITAL_CTAS);
    assert.match(shortTotalRetry, /exact 12-turn script reaches 165-190 spoken words/i);
    assert.match(shortTotalRetry, /Expand scene-relevant reasoning, observations, or reactions/i);
    assert.match(shortTotalRetry, /Unverified character market gossip may be added/i);
    assert.match(shortTotalRetry, /do not add cited research, third-party platform claims, product claims, or decorative actions/i);
    assert.doesNotMatch(shortTotalRetry, /Rewrite every overlong dialogue line/i);
    const cluelyShortTotalRetry = sourceFreeInventoryRetryGuidance("cluely", [
      "inventory script must have 145-220 spoken words (got 138)",
    ]);
    assert.match(cluelyShortTotalRetry, /165-200 spoken words/i);
    assert.match(cluelyShortTotalRetry, /avoid a line-opening It/i);
    assert.doesNotMatch(
      cluelyShortTotalRetry,
      /yesterday, last night, last week, last month, earlier today, every, all, most, or many/i,
    );
    const dapitalOnlyIssueCorrections = [
      {
        reason: "deterministic guarantee, incentive, or product market-authority claim",
        correction: /Remove always knows, never misses, sees the future, knows what is next/i,
      },
      {
        reason: "personal or product performance outcome",
        correction: /Remove always knows.*personal or product performance outcomes/i,
      },
      {
        reason: "trading advice or action language",
        correction: /Remove buy, sell, long, short, enter, exit, hold, position/i,
      },
      {
        reason: "unsupported capability",
        correction: /Remove capability-loaded words such as verified, receipt, performance, ranking/i,
      },
    ] as const;
    for (const { reason, correction } of dapitalOnlyIssueCorrections) {
      assert.doesNotMatch(
        sourceFreeInventoryRetryGuidance("cluely", [reason], CLUELY_CTAS),
        correction,
      );
      assert.match(
        sourceFreeInventoryRetryGuidance("dapital", [reason], DAPITAL_CTAS),
        correction,
      );
    }
    const dapitalGoldenOverRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "Dapital golden production shape allows at most 205 spoken words (got 210)",
    ], DAPITAL_CTAS);
    assert.match(dapitalGoldenOverRetry, /Reduce this exact 12-turn script to 165-190 spoken words total/i);
    const genericOverRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "inventory script must have 145-220 spoken words (got 225)",
    ], DAPITAL_CTAS);
    assert.match(genericOverRetry, /Reduce this exact 12-turn script to 165-190 spoken words total/i);
    const perAngleRetry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [
      { angle: "G09 — short", reasons: ["inventory script must have 145-220 spoken words (got 138)"] },
      { angle: "G10 — fact", reasons: ["source-free inventory contains an external fact, measured claim, or named source that requires a receipt"] },
      { angle: "G11 — timing", reasons: ["Line 6: Product appears before an inferred tension line."] },
    ], ["G09", "G10", "G11"], DAPITAL_CTAS);
    assert.match(perAngleRetry, /GLOBAL RETRY INVARIANTS/i);
    assert.match(perAngleRetry, /G09:.*165-190 spoken words/i);
    assert.match(perAngleRetry, /G10:.*Remove research, reports, studies, surveys, articles/i);
    assert.match(perAngleRetry, /G10:.*Named assets, traded companies, tickers, market prices, percentages, dated moves.*may stay/i);
    assert.match(perAngleRetry, /G11:.*A concrete line-1 pain hook may establish the problem/i);
    assert.doesNotMatch(perAngleRetry.match(/^G09:.*$/m)?.[0] ?? "", /Remove research, reports, studies/i);
    const compoundProviderRetry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "G09, G10, G11",
      reasons: ["provider returned a company_scripts object that failed the local schema"],
    }], ["G09", "G10", "G11"], DAPITAL_CTAS);
    assert.match(compoundProviderRetry, /^ALL ASSIGNED GXX:.*complete sentence with terminal punctuation/im);
    assert.doesNotMatch(compoundProviderRetry, /^G09:/m);
    const unboundProviderRetry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "candidate 1",
      reasons: ["provider returned a company_scripts object that failed the local schema"],
    }], ["G09", "G10", "G11"], DAPITAL_CTAS);
    assert.match(unboundProviderRetry, /^ALL ASSIGNED GXX:/m);
    const semanticVisualPlanRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "current exclusive visual authoring plan version is required",
    ], DAPITAL_CTAS);
    assert.match(semanticVisualPlanRetry, /Keep exactly 12 turns/i);
    assert.match(semanticVisualPlanRetry, /canonical brand body on line 9/i);
    assert.match(semanticVisualPlanRetry, /canonical CTA body on line 12/i);
    assert.match(semanticVisualPlanRetry, /server owns gallery-versus-AI selection after copy acceptance/i);
    assert.match(semanticVisualPlanRetry, /Write for dialogue quality/i);

    const retiredVisualRulesRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "visual contract: Line 1 does not strongly bind the required hook authoring anchor.",
      "visual contract: The script needs at least 2 concrete semantic concept lines eligible for tailored AI stills.",
      "visual contract: Mandatory AI lines 5 and 6 cannot satisfy the non-adjacent AI/gallery mix because no strongly matched gallery line exists between them.",
    ], DAPITAL_CTAS);
    assert.match(
      retiredVisualRulesRetry,
      /server chooses strong approved gallery matches and otherwise uses semantic AI after the copy passes/i,
    );
    assert.doesNotMatch(
      retiredVisualRulesRetry,
      /same-Gxx|mandatory_exact_words|separator blocker|3-5|at least two concrete AI|all three .*anchors/i,
    );
    assert.match(
      sourceFreeInventoryRetryGuidance("dapital", ["angle exposes internal visual planner metadata"]),
      /Remove every visual-palette label, planner identifier, and asset-like token/i,
    );
    assert.match(
      sourceFreeInventoryRetryGuidance("dapital", ["semantic dialogue review failed: unclear referent"]),
      /clear cast and source chain.*counts consistent.*if something changes, explain it.*redoing a comparison.*sufficient consequence.*same scene/i,
    );
    const cluely = sourceFreeInventoryBrandGuidance("cluely", "Cluely");
    assert.match(cluely, /PRODUCT BACKGROUND — CLUELY/i);
    assert.match(cluely, /WHY IT BELONGS IN THE STORY/i);
    assert.match(cluely, /STORY JOB/i);
    assert.match(cluely, /live on-screen assistant that reads the call or interview in real time/i);
    assert.match(cluely, /Write the brand name Cluely exactly once/i);
    assert.match(cluely, /approved Cluely truth/i);
    assert.match(cluely, /do NOT give a literal step-by-step for defeating a named proctoring or anti-cheat system/i);
    assert.doesNotMatch(cluely, /ownership/i);
    assert.match(sourceFreeInventoryNaturalnessGuidance("cluely"), /each turn directly answers/i);
    assert.match(sourceFreeInventoryNaturalnessGuidance("cluely"), /not a workflow or generic moral slogan/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /senior short-form editorial dialogue writer/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /FACTS block as the exhaustive boundary/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /fixed information layout/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /turns 2-8 are one escalating Peter\/Stewie-owned hypothetical comedy bit/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /turn 9 is the only mechanism explanation/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /I, you, Peter, or Stewie/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /counterfactuals only for I, you, Peter, or Stewie/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /every analogy or comedy line.*Peter, Stewie, I, or you must be the grammatical subject/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /never put a real participant's name or pronoun inside the analogy/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /I'd, imagine if, or if Peter tried/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /aims to make easier is not must, illegal, flagged, enforced, fined, prevented, or guaranteed/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /Never generalize invented filler to people, users, companies, platforms, regulators, bad actors, the internet, the industry/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(true), /Write no product bridge, brand mention, or audience-action CTA/i);
    assert.match(sourceFreeInventoryWriterSystemPrompt(false), /fixed product bridge/i);
    assert.doesNotMatch(
      `${sourceFreeInventoryDialogueBlueprint("dapital")} ${sourceFreeInventoryDialogueBlueprint("cluely")}`,
      /hidden mechanism|visual example|physical behavior/i,
    );
    assert.doesNotMatch(sourceFreeInventoryDialogueBlueprint("cluely"), /personal ownership/i);
    assert.match(sourceFreeInventoryFinalCheck("cluely"), /after the Cluely line/i);
    assert.match(sourceFreeInventoryFinalCheck("cluely"), /clear human or concrete subject near the start/i);
    assert.doesNotMatch(sourceFreeInventoryFinalCheck("cluely"), /first spoken word.*I or You/i);
    const cluelyRetry = sourceFreeInventoryRetryGuidance("cluely", [
      "source-free inventory adds an unsupported pronoun-based product capability after the brand bridge",
      "semantic dialogue review failed: unclear referent",
    ]);
    assert.match(cluelyRetry, /official bridge/i);
    assert.match(cluelyRetry, /line-opening It/i);
    assert.match(cluelyRetry, /remaining post-brand turn or turns genuine replies/i);
    assert.doesNotMatch(cluelyRetry, /lines 8-11|at least two post-brand/i);
    const topicNumericRetry = sourceFreeInventoryRetryGuidance("cluely", [
      "topic-bound script names numbers absent from its FACTS receipts: 5",
    ]);
    assert.match(topicNumericRetry, /\$5\.8 billion does not authorize 5/i);
    assert.match(topicNumericRetry, /Scan every digit and number word/i);
    assert.match(topicNumericRetry, /Never use it as a duration either/i);
    const cluelyNumberFumbleRetry = sourceFreeInventoryRetryGuidanceByAngle("cluely", [{
      angle: "G30 — Fumbled Numbers",
      reasons: [
        "semantic dialogue review failed: Turn 8 introduces an unexplained prior number. Turn 12 ends on a rhetorical blame question and the immediate consequence remains unresolved.",
      ],
    }], ["G30"], CLUELY_CTAS, { contentOnlyAngleIds: ["G30"] });
    assert.match(cluelyNumberFumbleRetry, /exactly two character-owned values in order/i);
    assert.match(cluelyNumberFumbleRetry, /Never make a note, interviewer, panel, report, or other outside source assert either value/i);
    assert.match(cluelyNumberFumbleRetry, /choice between rechecking the answer and bluffing/i);
    const dapitalPostBridgeRetry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "G34 — Handles Now, Wallet Later",
      reasons: [
        "source-free inventory adds an unsupported pronoun-based product capability after the brand bridge",
        "source-free Dapital inventory contains a deterministic guarantee, incentive, or product market-authority claim",
      ],
    }], ["G34"], DAPITAL_CTAS, { topicBoundAngleIds: ["G34"] });
    assert.match(dapitalPostBridgeRetry, /line-9 bridge is the final product statement/i);
    assert.match(dapitalPostBridgeRetry, /Peter or Stewie as the explicit grammatical subject/i);
    assert.match(dapitalPostBridgeRetry, /Do not use It, This, That, They, Its/i);
    const cluelyReviewPrompt = inventoryDialogueReviewPrompt("cluely", [INVENTORY_SHAPE_SCRIPT]);
    assert.match(cluelyReviewPrompt, /already passed deterministic canonical-copy checks/i);
    assert.match(cluelyReviewPrompt, /material-blocker threshold/i);
    assert.match(cluelyReviewPrompt, /Do not fail clear colloquial shorthand/i);
    assert.match(cluelyReviewPrompt, /track ownership and continuity of participants, questions, notes, pages, and responses/i);
    assert.match(cluelyReviewPrompt, /normal speaker change with a clear I\/my reference is allowed/i);
    assert.match(cluelyReviewPrompt, /same established live-question or conversational-context problem/i);
    assert.match(cluelyReviewPrompt, /which question, notes, or conversational context matters/i);
    assert.doesNotMatch(cluelyReviewPrompt, /source-comparison problem|which sources are being compared/i);
    assert.match(cluelyReviewPrompt, /naming three friends but accounting for only two/i);
    assert.match(cluelyReviewPrompt, /Explained changes are allowed/i);
    assert.doesNotMatch(cluelyReviewPrompt, /people, posts, tabs, summaries, and versions/i);
    assert.doesNotMatch(cluelyReviewPrompt, /Line 7 is fixed safety copy/i);
    assert.doesNotMatch(cluelyReviewPrompt, /sharp pain-first rhythm of the approved golden series/i);
    assert.doesNotMatch(cluelyReviewPrompt, /object personification|decorative abstraction|poetic or figurative mood imagery/i);
    assert.deepEqual(validateInventoryScriptShape(INVENTORY_SHAPE_SCRIPT, CLUELY_CTAS), []);
    assert.ok(!validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT
        .replace("difficult live question", "difficult \"live\" question")
        .replace("notes cannot", "notes can't"),
      CLUELY_CTAS,
    ).some((issue) => /empty quoted phrase/i.test(issue)));
    assert.ok(!validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("difficult live question", "traders' 'research' question"),
      CLUELY_CTAS,
    ).some((issue) => /punctuation-only quoted phrase/i.test(issue)));
    assert.ok(validateInventoryScriptShape(INVENTORY_SHAPE_SCRIPT.replace("Comment CALL", "Try it"), CLUELY_CTAS)
      .some((issue) => /approved action-plus-token CTA/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("I'll send you", "send me"),
      CLUELY_CTAS,
    ).some((issue) => /offer the resource to the viewer/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("The problem begins", "The viewer problem begins"),
      CLUELY_CTAS,
    ).some((issue) => /audience placeholder/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace(
        "Stewie: Your best answer disappears",
        "Peter: Ever notice how your best answer disappears",
      ),
      CLUELY_CTAS,
    ).some((issue) => /direct declarative punch/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace(
        "Stewie: Your best answer disappears",
        "Stewie: Ever notice how your best answer disappears",
      ),
      CLUELY_CTAS,
    ).some((issue) => /direct declarative punch/i.test(issue)));
    const nonReactiveDialogue = INVENTORY_SHAPE_SCRIPT
      .replace("So I have a document", "I have a document")
      .replace("That silence feels", "The silence feels");
    assert.ok(!validateInventoryScriptShape(nonReactiveDialogue, CLUELY_CTAS)
      .some((issue) => /explicit reactive turns/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("creates problems", "creates ... problems"),
      CLUELY_CTAS,
    ).some((issue) => /ellipses or incomplete trailing thoughts/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("creates problems and solves nothing.", "creates problems and solves nothing,"),
      CLUELY_CTAS,
    ).some((issue) => /terminal punctuation and a complete grammatical thought/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("creates problems and solves nothing.", "creates problems and solves nothing because."),
      CLUELY_CTAS,
    ).some((issue) => /terminal punctuation and a complete grammatical thought/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("creates problems and solves nothing.", "creates problems and solves \\!"),
      CLUELY_CTAS,
    ).some((issue) => /backslashes or escaped punctuation artifacts/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace("creates problems and solves nothing.", "The answer ends with the research's."),
      CLUELY_CTAS,
    ).some((issue) => /terminal punctuation and a complete grammatical thought/i.test(issue)));
    for (const completeEnding of [
      "That is what I came for.",
      "This is where the note came from.",
      "That is what the research is about.",
      "You know who.",
    ]) {
      assert.ok(!validateInventoryScriptShape(
        INVENTORY_SHAPE_SCRIPT.replace("Good, because improvising from panic creates problems and solves nothing.", completeEnding),
        CLUELY_CTAS,
      ).some((issue) => /terminal punctuation and a complete grammatical thought/i.test(issue)), completeEnding);
    }
    assert.ok(validateInventoryScriptShape(`${INVENTORY_SHAPE_SCRIPT}\nPeter: Extra line.\nStewie: Another extra line.`, CLUELY_CTAS)
      .some((issue) => /10-12 lines/i.test(issue)));
    const tooLong = INVENTORY_SHAPE_SCRIPT.replace(
      "Your best answer disappears",
      `${"extra ".repeat(80)}Your best answer disappears`,
    );
    assert.ok(validateInventoryScriptShape(tooLong, CLUELY_CTAS)
      .some((issue) => /145-220 spoken words/i.test(issue)));

    const missingCta = INVENTORY_SHAPE_SCRIPT.replace(
      "Stewie: Comment CALL and I'll send you the checklist for difficult calls.",
      "Stewie: Fine, I understand the safer workflow now.",
    );
    const normalized = normalizeInventoryScriptCta("cluely", missingCta, CLUELY_CTAS);
    assert.match(normalized.split("\n").at(-1) ?? "", /^Stewie: Comment CALL\b/);
    assert.deepEqual(validateInventoryScriptShape(normalized, CLUELY_CTAS), []);
    const invertedCta = INVENTORY_SHAPE_SCRIPT.replace("I'll send you", "send me");
    const normalizedInvertedCta = normalizeInventoryScriptCta("cluely", invertedCta, CLUELY_CTAS);
    assert.match(normalizedInvertedCta.split("\n").at(-1) ?? "", /I'll send you/i);
    assert.doesNotMatch(normalizedInvertedCta.split("\n").at(-1) ?? "", /send me/i);
    assert.equal(
      normalizeInventoryScriptCta("cluely", INVENTORY_SHAPE_SCRIPT, CLUELY_CTAS),
      INVENTORY_SHAPE_SCRIPT,
    );
    for (const template of inventoryCtaTemplates("cluely", "CALL")) {
      const withTemplate = INVENTORY_SHAPE_SCRIPT.split("\n").slice(0, -1).concat(template).join("\n");
      assert.ok(!validateInventoryScriptShape(withTemplate, CLUELY_CTAS)
        .some((issue) => /approved action-plus-token CTA/i.test(issue)), template);
      const words = template.replace(/^Stewie:\s*/, "").match(/[A-Za-z0-9']+/g)?.length ?? 0;
      assert.ok(words >= 10 && words <= 14, `${words}: ${template}`);
      assert.match(template, /I'll send you/i);
      assert.doesNotMatch(template, /send me/i);
    }
    for (const template of inventoryCtaTemplates("dapital", "ALPHA")) {
      const withTemplate = INVENTORY_SHAPE_SCRIPT.split("\n").slice(0, -1).concat(template).join("\n");
      assert.ok(!validateInventoryScriptShape(withTemplate, DAPITAL_CTAS)
        .some((issue) => /approved action-plus-token CTA/i.test(issue)), template);
      const words = template.replace(/^Stewie:\s*/, "").match(/[A-Za-z0-9']+/g)?.length ?? 0;
      assert.ok(words >= 10 && words <= 14, `${words}: ${template}`);
      assert.match(template, /I'll send you/i);
      assert.doesNotMatch(template, /send me/i);
      assert.doesNotMatch(template, /for market noise/i);
    }
    for (const legacyCta of [
      "Peter: Comment ALPHA and I'll send you my checklist for reviewing market claims.",
      "Peter: Comment ALPHA and I'll send you my workflow for checking original posts.",
      "Peter: Comment ALPHA and I'll send you my checklist for comparing source notes.",
      "Peter: Comment ALPHA and I'll send you the link to see it yourself.",
    ]) {
      const legacyScript = G11_CANARY_SCRIPT.split("\n").slice(0, -1).concat(legacyCta).join("\n");
      assert.ok(
        validateStrictSourceFreeCanonicalCopy("dapital", legacyScript, DAPITAL_CTAS, true)
          .some((issue) => /complete canonical CTA body/i.test(issue)),
        legacyCta,
      );
    }
    for (const fixture of [
      { companyId: "dapital", brand: "Dapital", allowedCtas: DAPITAL_CTAS },
      { companyId: "cluely", brand: "Cluely", allowedCtas: CLUELY_CTAS },
    ]) {
      const brandPattern = new RegExp(`\\b${fixture.brand}\\b`, "i");
      const base = fixture.brand === "Cluely"
        ? INVENTORY_SHAPE_SCRIPT
        : (() => {
          const lines = INVENTORY_SHAPE_SCRIPT
            .replace(/Cluely/g, fixture.brand)
            .replace(/Comment CALL/g, "Comment ALPHA")
            .replace("the room goes quiet", "pressure builds")
            .replace("actual moment", "difficult moment")
            .replace("creates problems and solves nothing", "creates confusion and resolves little")
            .split("\n");
          lines[6] = lines[8] ?? "";
          lines[4] = "Peter: You lose your place when your saved claim has no link nearby.";
          lines[5] = "Stewie: Fair, I copied the wording and ignored where it came from.";
          lines[8] = "Peter: You separate the claim from the comments before making your final choice.";
          lines[9] = "Stewie: I slow down because guessing from panic creates confusion and resolves little.";
          return lines.join("\n");
        })();
      for (const bridge of inventoryBrandBridgeTemplates(fixture.companyId)) {
        const bridgeWords = bridge.match(/[A-Za-z0-9']+/g)?.length ?? 0;
        assert.ok(bridgeWords >= 10 && bridgeWords <= 14, `${bridgeWords}: ${bridge}`);
        for (const cta of inventoryCtaTemplates(fixture.companyId, fixture.allowedCtas[0] ?? "")) {
          const lines = base.split("\n");
          const bridgeIndex = lines.findIndex((line) => brandPattern.test(line));
          lines[bridgeIndex] = `${lines[bridgeIndex]?.startsWith("Stewie:") ? "Stewie" : "Peter"}: ${bridge}`;
          lines[lines.length - 1] = cta;
          assert.deepEqual(
            validateSourceFreeInventoryClaims(
              fixture.companyId,
              lines.join("\n"),
              brandPattern,
              fixture.allowedCtas,
            ),
            [],
            `${fixture.companyId}: ${bridge} | ${cta}`,
          );
        }
      }
    }

    const normalizedBridge = normalizeInventoryBrandBridge("cluely", INVENTORY_SHAPE_SCRIPT, /\bCluely\b/i);
    assert.equal(normalizedBridge.match(/\bCluely\b/gi)?.length, 1);
    assert.deepEqual(validateSourceFreeInventoryClaims("cluely", normalizedBridge, /\bCluely\b/i, CLUELY_CTAS), []);
    const naturalDapital = NATURAL_DAPITAL_SCRIPT;
    const bridgedNaturalDapital = normalizeInventoryBrandBridge(
      "dapital",
      naturalDapital,
      /\bDapital\b/i,
    );
    const safeDapital = normalizeSourceFreeInventoryCopy(
      "dapital",
      bridgedNaturalDapital,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    const canonicalWordCount = safeDapital
      .replace(/^(?:Peter|Stewie):\s*/gmi, "")
      .match(/[A-Za-z0-9']+/g)?.length ?? 0;
    assert.deepEqual(
      validateStrictSourceFreeCanonicalCopy("dapital", safeDapital, DAPITAL_CTAS),
      [],
      "strict raw copy already uses one exact canonical brand body and primary-token CTA body",
    );
    const movedBrandLines = safeDapital.split("\n");
    [movedBrandLines[7], movedBrandLines[8]] = [movedBrandLines[8] ?? "", movedBrandLines[7] ?? ""];
    assert.ok(validateStrictSourceFreeCanonicalCopy(
      "dapital",
      movedBrandLines.join("\n"),
      DAPITAL_CTAS,
      true,
    ).some((issue) => /fixed line 9/i.test(issue)));
    const unsafeBrandLines = safeDapital.split("\n");
    const unsafeBrandIndex = unsafeBrandLines.findIndex((line) => /\bDapital\b/i.test(line));
    const unsafeBrandSpeaker = /^(Peter|Stewie):/u.exec(unsafeBrandLines[unsafeBrandIndex] ?? "")?.[1] ?? "Peter";
    unsafeBrandLines[unsafeBrandIndex] =
      `${unsafeBrandSpeaker}: Dapital guarantees profit and predicts the next move.`;
    const unsafeRawBrand = unsafeBrandLines.join("\n");
    assert.ok(validateStrictSourceFreeCanonicalCopy("dapital", unsafeRawBrand, DAPITAL_CTAS)
      .some((issue) => /complete canonical brand body/i.test(issue)));

    const unsafeCtaLines = safeDapital.split("\n");
    const unsafeCtaSpeaker = /^(Peter|Stewie):/u.exec(unsafeCtaLines.at(-1) ?? "")?.[1] ?? "Stewie";
    unsafeCtaLines[unsafeCtaLines.length - 1] =
      `${unsafeCtaSpeaker}: Comment ALPHA and I guarantee profit from every post.`;
    const unsafeRawCta = unsafeCtaLines.join("\n");
    assert.ok(validateStrictSourceFreeCanonicalCopy("dapital", unsafeRawCta, DAPITAL_CTAS)
      .some((issue) => /complete canonical CTA body.*allowedCtas\[0\]/i.test(issue)));
    const unsafeBothLines = [...unsafeBrandLines];
    unsafeBothLines[unsafeBothLines.length - 1] = unsafeCtaLines.at(-1) ?? "";
    const unsafeRawBrandAndCta = unsafeBothLines.join("\n");
    const unsafeRawGateReasons = validateStrictSourceFreeCanonicalCopy(
      "dapital",
      unsafeRawBrandAndCta,
      DAPITAL_CTAS,
    );
    assert.equal(unsafeRawGateReasons.length, 2);
    const unsafeRawGateRetry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "G09 — unsafe raw copy",
      reasons: unsafeRawGateReasons,
      script: unsafeRawBrandAndCta,
    }], ["G09"], DAPITAL_CTAS);
    assert.match(unsafeRawGateRetry, /Prior provider drafts are deliberately omitted/i);
    assert.doesNotMatch(unsafeRawGateRetry, /UNTRUSTED REJECTED DRAFT JSON/i);
    assert.doesNotMatch(unsafeRawGateRetry, /Dapital guarantees profit and predicts the next move/i);
    assert.doesNotMatch(unsafeRawGateRetry, /I guarantee profit from every post/i);
    const unsafeRawGateCorrection = unsafeRawGateRetry.match(/^G09:.*$/m)?.[0] ?? "";
    assert.match(unsafeRawGateCorrection, /^G09: Use exactly one approved canonical brand body listed in the prompt/i);
    assert.match(unsafeRawGateCorrection, /fixed line 9.*delete every extra word/i);
    assert.match(unsafeRawGateCorrection, /approved canonical CTA body listed in the prompt.*primary allowedCtas\[0\].*delete every extra word/i);
    assert.ok(validateStrictSourceFreeCanonicalCopy(
      "dapital",
      safeDapital.replace(/Comment ALPHA/i, "Comment FEED"),
      DAPITAL_CTAS,
    ).some((issue) => /complete canonical CTA body/i.test(issue)));
    assert.ok(validateStrictSourceFreeCanonicalCopy(
      "dapital",
      safeDapital.replace(/Comment ALPHA/i, "Comment FEED"),
      ["", "FEED"],
    ).some((issue) => /complete canonical CTA body/i.test(issue)));
    assert.deepEqual(
      validateStrictSourceFreeCanonicalCopy("future-brand", unsafeRawBrand, DAPITAL_CTAS),
      [],
      "the raw canonical gate is exclusive to strict Dapital/Cluely inventory",
    );
    assert.equal(
      normalizeInventoryBrandBridge("dapital", safeDapital, /\bDapital\b/i),
      safeDapital,
      "an exact canonical brand body is idempotent",
    );
    assert.equal(
      normalizeSourceFreeInventoryCopy("dapital", safeDapital, /\bDapital\b/i, DAPITAL_CTAS),
      safeDapital,
      "an exact primary-token canonical CTA is idempotent",
    );
    assert.equal(
      (normalizeSourceFreeInventoryCopy("dapital", safeDapital, /\bDapital\b/i, DAPITAL_CTAS)
        .replace(/^(?:Peter|Stewie):\s*/gmi, "")
        .match(/[A-Za-z0-9']+/g)?.length ?? 0),
      canonicalWordCount,
      "canonical normalization cannot shrink the writer's counted script",
    );
    const secondaryTokenCta = safeDapital.replace(/Comment ALPHA/i, "Comment FEED");
    const canonicalizedSecondary = normalizeSourceFreeInventoryCopy(
      "dapital",
      secondaryTokenCta,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.match(canonicalizedSecondary.split("\n").at(-1) ?? "", /Comment ALPHA/i);
    assert.doesNotMatch(canonicalizedSecondary.split("\n").at(-1) ?? "", /Comment FEED/i);
    assert.deepEqual(
      safeDapital.split("\n").slice(0, -1),
      bridgedNaturalDapital.split("\n").slice(0, -1),
      "normalization must preserve every creative dialogue line",
    );
    assert.deepEqual(
      validateSourceFreeInventoryClaims("dapital", safeDapital, /\bDapital\b/i, DAPITAL_CTAS),
      [],
    );
    assert.deepEqual(validateInventoryScriptShape(safeDapital, DAPITAL_CTAS), []);
    assert.deepEqual(validateExclusiveBatchScript("dapital", safeDapital).errors, []);
    assert.deepEqual(validateProductionInventoryScript("dapital", safeDapital), []);
    assert.ok(validateProductionInventoryScript(
      "dapital",
      safeDapital.replace(/^Stewie:/, "Peter:"),
    ).some((issue) => /golden production scripts must start with Stewie/i.test(issue)));
    assert.equal(safeDapital.match(/\bDapital\b/gi)?.length, 1);
    const flexibleLineFiveActor = safeDapital.replace(
      "Peter: You rush your conclusion, which makes your notes harder to verify.",
      "Peter: The rushed wording makes your notes harder to verify.",
    );
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      flexibleLineFiveActor,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /line 5 must start with You/i.test(issue)));
    const flexibleLineSixActor = safeDapital.replace(
      "Stewie: Fair, I copied the bold sentence because careful reading felt inconvenient.",
      "Stewie: Fair, my shortcut copied the bold sentence before I checked it.",
    );
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      flexibleLineSixActor,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /line 6 must start with I/i.test(issue)));
    assert.ok(!validateSourceFreeInventoryClaims(
      "cluely",
      flexibleLineFiveActor.replace(/Dapital/g, "Cluely"),
      /\bCluely\b/i,
      CLUELY_CTAS,
    ).some((issue) => /line [56] must start/i.test(issue)));
    for (const line of safeDapital.split("\n")) {
      const words = line.replace(/^(Peter|Stewie):\s*/, "").match(/[A-Za-z0-9']+/g)?.length ?? 0;
      assert.ok(words >= 1 && words <= 32, `${words}: ${line}`);
    }
    const riskyDapital = safeDapital.replace(
      "So I copied the bold sentence into my notebook while my browser tabs hid behind the phone.",
      "A published report measured a 20 percent increase across three teams.",
    );
    const refusedLaundering = normalizeSourceFreeInventoryCopy(
      "dapital",
      riskyDapital,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.match(refusedLaundering, /20 percent increase/);
    assert.ok(validateProductionInventoryScript("dapital", refusedLaundering)
      .some((issue) => /external fact, measured claim, or named source/i.test(issue)));
    for (const externalClaim of [
      "Research says people changed their behavior.",
      "Research clearly shows people changed their behavior.",
      "Research on saved posts found a pattern.",
      "Researchers found a pattern.",
      "Studies show people changed their behavior.",
      "The data indicates a pattern.",
      "Reuters says the market changed.",
      "The SEC says the policy changed.",
    ]) {
      const unsafeClaim = safeDapital.replace(
        "So I copied the bold sentence into my notebook while my browser tabs hid behind the phone.",
        externalClaim,
      );
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsafeClaim,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /external fact, measured claim, or named source/i.test(issue)), externalClaim);
    }
    const personalSceneCount = safeDapital.replace(
      "A saved market claim feels convincing when its original link disappears from the phone screen beside my open notebook.",
      "Three saved tabs feel convincing when I cannot find the original link.",
    );
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      personalSceneCount,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /numerical claim|number word/i.test(issue)));
    for (const unscopedEvidence of ["trend", "facts", "data", "fresh insight", "over time"]) {
      const gossipEvidence = safeDapital.replace(
        "So I copied the bold sentence into my notebook while my browser tabs hid behind the phone.",
        `So my notes treated ${unscopedEvidence} as a shortcut for careful source comparison.`,
      );
      assert.ok(!validateSourceFreeInventoryClaims(
        "dapital",
        gossipEvidence,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /deterministic guarantee|trading advice|third-party brand/i.test(issue)), unscopedEvidence);
    }
    const unnaturalCopy = safeDapital.replace(
      "So I copied the bold sentence into my notebook while my browser tabs hid behind the phone.",
      "So I skipped the source, made a quick guess, and call it confident.",
    );
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      unnaturalCopy,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /deterministic guarantee|trading advice|third-party brand/i.test(issue)));
    const repetitiveDapital = safeDapital
      .replace("saved market claim", "saved source claim")
      .replace("copied the bold sentence", "copied the source sentence")
      .replace("preserved the wording", "preserved the source wording")
      .replace("opened more tabs", "opened more source tabs");
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      repetitiveDapital,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /overuses the word source/i.test(issue)));
    const threeSourceLines = safeDapital
      .replace("saved market claim", "saved source claim")
      .replace("copied the bold sentence", "copied the source sentence")
      .replace("preserved the wording", "preserved the source wording")
      .replace("checklist for comparing source notes", "checklist for reviewing market claims");
    assert.equal(
      threeSourceLines.split("\n").filter((line) => /\bsources?\b/i.test(line)).length,
      3,
      "the boundary fixture must contain exactly three source-bearing lines, including any normalized CTA",
    );
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      threeSourceLines,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /overuses the word source/i.test(issue)));

    const lateBrandLines = safeDapital.split("\n");
    lateBrandLines[6] = "Peter: The notes stay scattered until I compare the original post carefully.";
    lateBrandLines[7] = `Stewie: ${inventoryBrandBridgeTemplates("dapital")[0]}`;
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      lateBrandLines.join("\n"),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /brand bridge must be line 7/i.test(issue)));

    // Cluely's real-time on-screen surveillance/answer framing is intentionally
    // allowed now (operator decision): the brand voice ("cheat on everything",
    // undetectable, feeds you the answer live) must NOT trip the lexical gate.
    const surveillanceCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "An invisible overlay reads the call and feeds you the answer live on screen.",
    );
    const allowedCluelySurveillance = normalizeSourceFreeInventoryCopy(
      "cluely",
      surveillanceCluely,
      /\bCluely\b/i,
      CLUELY_CTAS,
    );
    assert.match(allowedCluelySurveillance, /reads the call and feeds you the answer live/);
    assert.ok(!validateProductionInventoryScript("cluely", allowedCluelySurveillance)
      .some((issue) => /surveillance, UI, or bypass claim/i.test(issue)));

    // The residual hard floor still rejects a guaranteed outcome...
    const guaranteedCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "With Cluely you are guaranteed to pass and you literally cannot fail.",
    );
    assert.ok(validateProductionInventoryScript("cluely", guaranteedCluely)
      .some((issue) => /guaranteed outcome or a literal proctoring-defeat how-to/i.test(issue)));

    // ...and a literal step-by-step for defeating a named proctoring system.
    const proctoringCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "Here is how to disable Proctorio and bypass the lockdown browser mid-exam.",
    );
    assert.ok(validateProductionInventoryScript("cluely", proctoringCluely)
      .some((issue) => /guaranteed outcome or a literal proctoring-defeat how-to/i.test(issue)));
    const repeatedDialogue = INVENTORY_SHAPE_SCRIPT.replace(
      "Stewie: Preparation gives notes, but notes cannot reorganize around the question.",
      "Stewie: Your best answer disappears when a difficult live question creates pressure.",
    );
    assert.ok(validateInventoryScriptShape(repeatedDialogue, CLUELY_CTAS)
      .some((issue) => /repeat an identical dialogue line/i.test(issue)));
    assert.equal(
      normalizeSourceFreeInventoryCopy("future-brand", INVENTORY_SHAPE_SCRIPT, /future-brand/gi, ["FUTURE"]),
      INVENTORY_SHAPE_SCRIPT,
    );
    const unsafeDapital = [
      "Peter: I can name three loud accounts that printed green last week.",
      "Stewie: The feed shows every verified timestamp and actual trade history.",
      "Peter: Dapital is the only place where language becomes a bridge to alpha.",
      "Stewie: It feels like a Marvel movie promoted by TikTok.",
      "Peter: Dapital shows what got filled.",
      "Stewie: Comment ALPHA and send me the checklist.",
    ].join("\n");
    const dapitalIssues = validateSourceFreeInventoryClaims("dapital", unsafeDapital, /\bDapital\b/i, DAPITAL_CTAS);
    assert.ok(dapitalIssues.some((issue) => /exactly once/i.test(issue)));
    assert.ok(dapitalIssues.some((issue) => /external fact, measured claim, or named source/i.test(issue)));
    assert.ok(dapitalIssues.some((issue) => /third-party brand/i.test(issue)));
    assert.ok(dapitalIssues.some((issue) => /unsupported capability/i.test(issue)));
    const manuallyRejectedCanary = [
      "Peter: The algo doesn’t want you rich, it wants you lost in translation, Stewie.",
      "Stewie: Please, I follow all the big English accounts. They post every real move first.",
      "Peter: Seoul traders post their setups hours before your feed even starts buzzing, genius.",
      "Stewie: Bro, I catch the move only after another market conversation already changes.",
      "Peter: By the time you decode their post, the price runs laps around your research.",
      "Stewie: You are saying my language bubble keeps the surrounding market context incomplete.",
      "Peter: Dapital puts global market conversations into an organized feed for a clearer research workflow.",
      "Stewie: Fine, my timeline gets context before my confidence starts writing checks.",
      "Peter: Loud posts become less persuasive when you compare context before acting.",
      "Stewie: Great, I own the final call and the consequences that follow.",
      "Peter: Compare the surrounding context, check the source, then own the decision.",
      "Stewie: Comment ALPHA and send me the workflow before my timeline causes another late move.",
    ].join("\n");
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      manuallyRejectedCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /trading advice or action language/i.test(issue)));
    const cannotLaunderBadHook = normalizeSourceFreeInventoryCopy(
      "dapital",
      normalizeInventoryBrandBridge("dapital", manuallyRejectedCanary, /\bDapital\b/i),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      cannotLaunderBadHook,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /trading advice or action language/i.test(issue)));
    const previouslyAcceptedNowRejectedCanary = [
      "Peter: Nothing funnier than the classic buy high, sell low meme; the timeline writes the punchline.",
      "Stewie: Real traders just know when to sprint because timing feels like everything.",
      "Peter: Every timing meme ends with someone holding the bag after the party moved on.",
      "Stewie: I trust the vibes because the crowd always sounds completely certain.",
      "Peter: That crowd claimed the exit before you noticed another green candle.",
      "Stewie: So my fear cycle keeps turning market noise into accidental comedy.",
      "Peter: The smart move is comparing research context instead of chasing loud posts.",
      "Stewie: How do I sort useful context from a timeline full of noise?",
      "Peter: Dapital puts global market conversations into an organized feed for a clearer research workflow.",
      "Stewie: Great, I still read the context and make the decision myself.",
      "Peter: Responsible research means you own the decision instead of following meme timing.",
      "Stewie: Comment ALPHA and send me the workflow before another late move.",
    ].join("\n");
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      previouslyAcceptedNowRejectedCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /trading advice or action language/i.test(issue)));
    const paidPredictionCanary = [
      "Peter: The loudest guy in your trading chat is paid every time you react.",
      "Stewie: The momentum keeps my feed interesting even when the context stays unclear.",
      "Peter: Every chart and hot take eventually blends into a wall of noise.",
      "Stewie: Someone always knows the next big empty move before everyone else does.",
      "Peter: Chasing whichever voice yells first rarely reveals the surrounding research context.",
      "Stewie: The crowd sounds convincing when every account repeats the same market story.",
      "Peter: Dapital brings scattered market conversations together so research context becomes easier to compare.",
      "Stewie: Fine, my timeline gets context before my confidence starts writing checks.",
      "Peter: Loud posts become less persuasive when you compare context before acting.",
      "Stewie: Great, I own the final call and the consequences that follow.",
      "Peter: Compare the surrounding context, check the source, then own the decision.",
      "Stewie: Comment ALPHA and send me the workflow before my timeline causes another late move.",
    ].join("\n");
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      paidPredictionCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /deterministic guarantee, incentive, or product market-authority claim/i.test(issue)));
    for (const unsupportedClaim of [
      "Peter: That account gets paid whenever traders react to the post.",
      "Peter: Someone always knows the next market move before the crowd.",
      "Peter: A sponsor pays that account to repeat the same market story.",
      "Peter: Sponsoring the loudest creator makes every reaction financially useful.",
      "Peter: That sponsorship rewards the creator for repeating market hype.",
      "Peter: An incentive keeps that account promoting the same market story.",
      "Peter: Incentivizing reactions makes the creator repeat that market story.",
      "Peter: The loudest account is compensated for pushing that market story.",
      "Peter: That account earns whenever traders react to a market post.",
      "Peter: That creator gets a cut from every market reaction.",
      "Peter: That voice is financially rewarded for repeating market hype.",
      "Peter: That creator makes money whenever traders react to market hype.",
      "Peter: That creator makes money from every reaction to market hype.",
      "Peter: That account earns revenue from engagement with market posts.",
      "Peter: That account receives money every time someone reacts online.",
      "Peter: That loud creator profits from every market reaction online.",
      "Peter: The loudest account knows what comes next in the market.",
      "Peter: That creator sees the future before the rest of the market.",
      "Peter: Guaranteed profit is waiting behind that market rumor.",
      "Peter: Those returns are guaranteed.",
      "Peter: Dapital predicts the next Bitcoin pump.",
      "Peter: Dapital knows BTC will pump.",
      "Peter: This app tells you which asset to buy.",
    ]) {
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsupportedClaim,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /deterministic guarantee, incentive, or product market-authority claim/i.test(issue)), unsupportedClaim);
    }
    for (const realThirdParty of [
      "Peter: Coinbase posted the rumor first.",
      "Peter: Binance made that timeline panic.",
      "Peter: OpenAI called the next market move.",
      "Peter: TikTok pushed the hot take all night.",
    ]) {
      assert.ok(
        sourceFreeInventoryLexicalIssues("dapital", realThirdParty)
          .some((issue) => /third-party brand or named company/i.test(issue)),
        realThirdParty,
      );
    }
    for (const performanceOutcome of [
      "Peter: I made a profit on that move.",
      "Peter: Stewie booked gains from the rumor.",
      "Peter: Dapital delivered returns for me.",
      "Peter: She gained 25 percent.",
    ]) {
      assert.ok(
        sourceFreeInventoryLexicalIssues("dapital", performanceOutcome)
          .some((issue) => /personal or product performance outcome/i.test(issue)),
        performanceOutcome,
      );
    }
    for (const unsafeMarketLanguage of [
      "Peter: The timeline tells you when to buy during a noisy market session.",
      "Peter: This feed gives traders the next winning move without any source.",
      "Peter: Someone knows where the market goes before you do today.",
      "Peter: Grab the breakout before the crowd notices the market move.",
      "Peter: Buy the dip and sell the rally before everyone else reacts.",
      "Peter: Never miss the next market move again with this workflow.",
      "Peter: Buy now before the market wakes up and the crowd reacts.",
      "Peter: Sell now before everyone else reacts to the market move.",
      "Peter: Buy low and sell high before the crowd changes direction.",
      "Peter: Take the trade before the rally starts moving today.",
      "Peter: Get in before the pump begins and the crowd notices.",
      "Peter: This account never misses the next market move online.",
      "Peter: The timeline tells you what to buy next without a source.",
      "Peter: Buy Bitcoin now before everyone else notices the market move.",
      "Peter: Enter Ethereum before the rumor spreads.",
      "Peter: Exit SOL before the crowd reacts.",
      "Peter: Short Tesla while the hot take is loud.",
      "Peter: A breakout is coming and traders should enter early today.",
      "Peter: Traders should be buying the dip before the rally.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        unsafeMarketLanguage,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(issues.some((issue) => /deterministic guarantee|product market-authority|trading advice or action language/i.test(issue)), unsafeMarketLanguage);
    }
    for (const safeMarketLanguage of [
      "Peter: A short market summary strips away the useful source context.",
      "Peter: Protect source quality instead of rushing careful market research.",
      "Peter: Hold the market story against its original source before forming an opinion.",
      "Peter: BTC is about to pump before the crowd reacts online.",
      "Peter: Ethereum will rally before every account loses its mind.",
      "Peter: The next market move is up, says Stewie's unverified hot take.",
      "Peter: The market will go up before the crowd notices today.",
      "Peter: The price is going to go higher, or so that loud account claims.",
      "Peter: This coin is about to moon before the Tokyo casino crowd reacts.",
      "Peter: Tesla dumped 12 percent yesterday and the timeline shredded Stewie's confidence.",
      "Peter: That creator publishes predictions about the next market move.",
      "Peter: The account posted a predictive market signal without a source.",
      "Peter: The loudest creator predicted what the market would do next.",
      "Peter: That account claims the market is predictable from timeline noise.",
      "Peter: That timeline publishes a forecast for the next market move.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        safeMarketLanguage,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(!issues.some((issue) => /deterministic guarantee|product market-authority|trading advice or action language|named market asset/i.test(issue)), safeMarketLanguage);
    }
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      "Peter: Careful traders paid close attention to source context before forming an opinion.",
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /deterministic guarantee|product market-authority|trading advice/i.test(issue)));
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      normalizeSourceFreeInventoryCopy(
        "dapital",
        normalizeInventoryBrandBridge("dapital", paidPredictionCanary, /\bDapital\b/i),
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /deterministic guarantee, incentive, or product market-authority claim/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      paidPredictionCanary.replace("next big empty move", "next big “”"),
      DAPITAL_CTAS,
    ).some((issue) => /empty quoted phrase/i.test(issue)));
    const punctuationTradingCanary = [
      "Peter: The buy-hold-sell meme is a parade for whoever sells you the “!”.",
      "Stewie: You just catch the green candle early and ride it today.",
      "Peter: Your definition of early is watching the replay on fast-forward.",
      "Stewie: Feeds always show the pump before the dump appears online.",
      "Peter: The only thing you catch is someone else's bag on the “!”.",
      "Stewie: So what, you just never trade because research feels boring.",
      "Peter: Dapital brings scattered market conversations together so research context becomes easier to compare.",
      "Stewie: That keeps my research honest instead of letting noise choose for me.",
      "Peter: The viewer checks sources and decides what the surrounding conversation means.",
      "Stewie: So I still verify the source before trusting the loudest market story.",
      "Peter: A disciplined research workflow slows the jump from noise to conviction.",
      "Stewie: Comment ALPHA and send me the signal checklist before loud posts distort research.",
    ].join("\n");
    assert.ok(validateInventoryScriptShape(punctuationTradingCanary, DAPITAL_CTAS)
      .some((issue) => /punctuation-only quoted phrase/i.test(issue)));
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      punctuationTradingCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /trading advice or action language/i.test(issue)));
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      punctuationTradingCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /deterministic guarantee, incentive, or product market-authority claim/i.test(issue)));
    const normalizedPunctuationTradingCanary = normalizeSourceFreeInventoryCopy(
      "dapital",
      normalizeInventoryBrandBridge("dapital", punctuationTradingCanary, /\bDapital\b/i),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.ok(validateProductionInventoryScript("dapital", normalizedPunctuationTradingCanary).length > 0);
    const structuralLabelCanary = [
      "Peter: hook: You missed the room because yesterday's translation arrived first.",
      "Stewie: My brain loves subtitles while delayed context ruins the conversation.",
      "Peter: The real trap is mistaking repeated opinions for independent market research.",
      "Stewie: Great, my shortcut brain cheers while the useful facts arrive late.",
      "Peter: tension: The translated argument already picked a winner before you arrived.",
      "Stewie: So my genius becomes a muffled megaphone inside a tunnel.",
      "Peter: Dapital organizes global trading conversations and research context in a social feed.",
      "Stewie: So I still verify the source before trusting the loudest market story.",
      "Peter: A disciplined research workflow slows the jump from noise to conviction.",
      "Stewie: That keeps my research honest instead of letting noise choose for me.",
      "Peter: The viewer checks sources and decides what the surrounding conversation means.",
      "Stewie: Comment ALPHA and send me the source checklist before I chase market noise.",
    ].join("\n");
    assert.ok(validateInventoryScriptShape(structuralLabelCanary, DAPITAL_CTAS)
      .some((issue) => /structural labels/i.test(issue)));
    assert.ok(validateProductionInventoryScript("dapital", structuralLabelCanary)
      .some((issue) => /structural labels/i.test(issue)));
    for (const leakedLine of [
      "Peter: hook: The translation arrived after the useful argument already moved.",
      "Peter: tension: The translation arrived after the useful argument already moved.",
      "Peter: product_bridge: Dapital organizes global conversations into clearer research context.",
      "Peter: cta: Comment ALPHA and send me the source research checklist.",
      "Peter: call_to_action: Comment ALPHA and send me the source research checklist.",
      "Peter: **Hook:** The translation arrived after the useful argument already moved.",
      "Peter: [Hook] The translation arrived after the useful argument already moved.",
      "Peter: Hook — The translation arrived after the useful argument already moved.",
      "Peter: HOOK/TENSION: The translation arrived after the useful argument already moved.",
    ]) {
      const leakedScript = structuralLabelCanary.replace(structuralLabelCanary.split("\n")[0] ?? "", leakedLine);
      assert.ok(validateInventoryScriptShape(leakedScript, DAPITAL_CTAS)
        .some((issue) => /structural labels/i.test(issue)), leakedLine);
    }
    const normalizedStructuralLabelCanary = normalizeSourceFreeInventoryCopy(
      "dapital",
      normalizeInventoryBrandBridge("dapital", structuralLabelCanary, /\bDapital\b/i),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.ok(validateProductionInventoryScript("dapital", normalizedStructuralLabelCanary)
      .some((issue) => /structural labels/i.test(issue)));
    const regionalTimingCanary = [
      "Peter: You did not buy the top by accident because you were delivered there on schedule.",
      "Stewie: I followed a loud thread because the timing looked perfectly fresh.",
      "Peter: The person who posted that market call made it several days ago.",
      "Stewie: The trade still looked fresh in English, so my confidence followed.",
      "Peter: By the time you read it, Tokyo had already closed the books.",
      "Stewie: So everyone runs on delay while my timeline catches up.",
      "Peter: Dapital puts global market conversations into an organized feed for a clearer research workflow.",
      "Stewie: Fine, my timeline gets context before my confidence starts writing checks.",
      "Peter: Loud posts become less persuasive when you compare context before acting.",
      "Stewie: Great, I own the final call and the consequences that follow.",
      "Peter: Compare the surrounding context, check the source, then own the decision.",
      "Stewie: Comment ALPHA and send me the workflow before another loud post distorts research.",
    ].join("\n");
    const regionalTimingIssues = validateProductionInventoryScript("dapital", regionalTimingCanary);
    assert.ok(!regionalTimingIssues.some((issue) => /named market asset|qualitative market claim|deterministic guarantee/i.test(issue)));
    const normalizedRegionalTimingCanary = normalizeSourceFreeInventoryCopy(
      "dapital",
      normalizeInventoryBrandBridge("dapital", regionalTimingCanary, /\bDapital\b/i),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.ok(validateProductionInventoryScript("dapital", normalizedRegionalTimingCanary).length > 0);
    const rejectedNaturalnessCanary = [
      "Peter: Ever notice how a translated trading tip turns into a wild game of telephone?",
      "Stewie: Yeah, I read a hot tip in my language, got all hyped before checking.",
      "Peter: The original conversation had nuance every translation just shredded to pieces.",
      "Stewie: So I missed half the context, then doubled down on shaky info like a ...",
      "Peter: Like a gambler who never saw the dealer shuffle properly, just the final card.",
      "Stewie: Exactly, the feed's noise got louder when the real meaning was quietly fading.",
      "Peter: That's why I started cross-checking original posts and their sources before reacting.",
      "Stewie: Dapital puts global market conversations into an organized feed for a clearer research workflow.",
      "Peter: Now I slow down, compare context, and own the final decision without jumping in.",
      "Stewie: Much better than blindly copying my usual hype-driven moves and meme chatter.",
      "Peter: Cross-language chaos is real; better research workflow beats rushed assumptions.",
      "Stewie: Comment ALPHA and I'll send you the research checklist for calmer decisions.",
    ].join("\n");
    const rejectedNaturalnessIssues = validateProductionInventoryScript("dapital", rejectedNaturalnessCanary);
    assert.ok(rejectedNaturalnessIssues.some((issue) => /direct declarative punch/i.test(issue)));
    assert.ok(rejectedNaturalnessIssues.some((issue) => /ellipses or incomplete trailing thoughts/i.test(issue)));
    assert.ok(!rejectedNaturalnessIssues.some((issue) => /qualitative market claim|deterministic guarantee/i.test(issue)));
    for (const globalTimingClaim of [
      "Peter: London had already closed before the timeline found the discussion.",
      "Peter: New York posted earlier while the loud timeline stayed quiet.",
      "Peter: Singapore shared the market call before your feed noticed.",
      "Peter: The United States market conversation moved before this timeline reacted.",
      "Peter: He wrote this several days ago and the post still looks fresh.",
      "Peter: That account shared the same claim earlier than your feed.",
      "Peter: That market call was posted yesterday.",
      "Peter: The same thread appeared last week.",
      "Peter: The account repeated the claim earlier today.",
      "Peter: The post said it was bullish last week.",
      "Peter: That account was right yesterday.",
      "Peter: Last week, that post said bullish.",
      "Peter: Those posts were bearish last week.",
      "Peter: That account told me it was right yesterday.",
      "Peter: Posts were bearish last week.",
      "Peter: The algorithm pushed you into buying the top on schedule.",
      "Peter: The timeline steered traders into the exit.",
      "Peter: The feed herded the crowd into holding the bag.",
      "Peter: Feeds made the research context look certain without any source.",
      "Peter: Timelines pushed the claim until skepticism disappeared completely.",
      "Peter: Algorithms hid the context while confidence grew louder.",
      "Peter: Platforms caused the market story to feel artificially urgent.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        globalTimingClaim,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(!issues.some((issue) => /named market asset|qualitative market claim|external fact, measured claim, or named source|deterministic guarantee/i.test(issue)), globalTimingClaim);
    }
    for (const personalTimeAnchor of [
      "My trade journal from last week has no source or reasoning next to it.",
      "The post I shared in my notes last week has no link.",
    ]) {
      assert.ok(!sourceFreeInventoryLexicalIssues("dapital", personalTimeAnchor)
        .some((issue) => /deterministic guarantee|trading advice|third-party brand/i.test(issue)), personalTimeAnchor);
    }
    // Named-Cluely surveillance/overlay framing is intentionally allowed now: it
    // must not trip a surveillance/bypass issue (the residual floor is only
    // guaranteed outcomes and named-proctoring-defeat how-tos).
    const overlayCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Cluely keeps live context visible so each response stays focused.",
      "Cluely runs an on-screen overlay that reads the call and feeds you the answer live.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", overlayCluely, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /surveillance, UI, or bypass claim/i.test(issue)));

    // But a guaranteed outcome in the final line is still rejected.
    const guaranteedFinalCluely = normalizedBridge.replace(
      /Stewie: Comment CALL.*$/,
      "Stewie: With Cluely you are guaranteed to pass and you cannot fail. Comment CALL for the checklist.",
    );
    assert.ok(validateSourceFreeInventoryClaims("cluely", guaranteedFinalCluely, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /guaranteed outcome or a literal proctoring-defeat how-to/i.test(issue)));
    const unsafeFinalDapital = normalizeInventoryBrandBridge(
      "dapital",
      normalizedBridge
        .replace(/Cluely/g, "Dapital")
        .replace(/Comment CALL.*$/, "Comment ALPHA and send me verified trade history with private-market access."),
      /\bDapital\b/i,
    );
    assert.ok(validateSourceFreeInventoryClaims("dapital", unsafeFinalDapital, /\bDapital\b/i, DAPITAL_CTAS)
      .some((issue) => /unsupported capability/i.test(issue)));

    const pronounCapability = normalizedBridge.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "It hears the meeting and tells me what to say next while I answer.",
    );
    assert.ok(validateSourceFreeInventoryClaims("cluely", pronounCapability, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /pronoun-based product capability/i.test(issue)));
    for (const unsafeLine of [
      "This app reads the meeting and writes my response.",
      "That organizes my notes before I answer the question.",
      "Right, this helps me compose the entire response.",
      "That writes my response whenever the question changes.",
      "That tells me what to say during the difficult interview.",
      "This tells me how to answer the client immediately.",
      "That tells me which response will work under pressure.",
      "It'll show me what to say.",
      "It helps me answer every question.",
      "It simplifies my workflow whenever market claims get confusing during research.",
      "It filters the noise while I review market claims before answering.",
      "It's showing me what to say.",
      "Its app reads the meeting and writes my response.",
      "Our app reads the meeting and writes my response.",
      "It is able to show me what to say.",
      "Fine. It writes my answer before I can think.",
      "Actually, it writes my conclusion for me.",
      "But it writes my answer before I can think.",
      "Well, it writes my answer before I can think.",
      "I let it write my answer before I can think.",
      "I ask it to choose the answer before I can think.",
    ]) {
      const unsafeVariant = normalizedBridge.replace(
        "Good, because improvising from panic creates problems and solves nothing.",
        unsafeLine,
      );
      assert.ok(validateSourceFreeInventoryClaims("cluely", unsafeVariant, /\bCluely\b/i, CLUELY_CTAS)
        .some((issue) => /pronoun-based product capability/i.test(issue)), unsafeLine);
    }
    const safeReaction = normalizedBridge.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "That admission tells me my own process needs work before the next difficult call.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", safeReaction, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /pronoun-based product capability/i.test(issue)));
    const clearPostPronoun = normalizedBridge.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "I name the original post, then check it against my notes before answering.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", clearPostPronoun, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /pronoun-based product capability/i.test(issue)));
    const clearPostSubject = normalizedBridge.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "It was the post I saved, not the headline.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", clearPostSubject, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /pronoun-based product capability/i.test(issue)));
    for (const naturalCluelyReply of [
      "Right, my notes answer a different version of that question.",
      "That question sounds clearer after I reread my opening note.",
      "My notes finally match the point you just asked about.",
    ]) {
      const naturalCluelyPostBrand = normalizedBridge.replace(
        "Good, because improvising from panic creates problems and solves nothing.",
        naturalCluelyReply,
      );
      assert.ok(!validateSourceFreeInventoryClaims(
        "cluely",
        naturalCluelyPostBrand,
        /\bCluely\b/i,
        CLUELY_CTAS,
      ).some((issue) => /pronoun-based product capability/i.test(issue)), naturalCluelyReply);
    }
    const invalidDapitalPostBrandSubject = safeDapital.replace(
      "Peter: I check the original post and compare its wording with my saved notes before closing the crowded browser window.",
      "Stewie: It simplifies my workflow whenever market claims get confusing during research.",
    );
    for (const naturalStart of [
      "Stewie: Right, I compared the original wording with my saved notes.",
      "Stewie: Now I can see where my own summary changed the wording.",
      "Stewie: Fair, I noticed that my notes skipped the earlier sentence.",
      "Stewie: Okay, I copied the headline but skipped its important qualifier.",
      "Stewie: Honestly, I can see where my summary changed the wording.",
      "Stewie: Yeah, you wrote the louder sentence in your margin instead.",
    ]) {
      const naturalPostBrandSubject = safeDapital.replace(
        "Peter: I check the original post and compare its wording with my saved notes before closing the crowded browser window.",
        naturalStart,
      );
      assert.ok(!validateSourceFreeInventoryClaims(
        "dapital",
        naturalPostBrandSubject,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /lines 8-11 must put/i.test(issue)), naturalStart);
    }
    for (const objectSubjectStart of [
      "Stewie: Fair, my notes skipped the sentence before that claim.",
      "Stewie: Okay, my notes copied the headline but skipped its qualifier.",
      "Stewie: Yeah, your margin note kept the louder sentence instead.",
    ]) {
      const objectSubjectPostBrand = safeDapital.replace(
        "Peter: I check the original post and compare its wording with my saved notes before closing the crowded browser window.",
        objectSubjectStart,
      );
      assert.ok(!validateSourceFreeInventoryClaims(
        "dapital",
        objectSubjectPostBrand,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /must start with I or You as the human grammatical subject/i.test(issue)), objectSubjectStart);
    }
    for (const unsafeNaturalStart of [
      "Stewie: Honestly, I use it to organize every answer for me.",
      "Stewie: Okay, my app reads the post and writes my notes.",
      "Stewie: Wait, I let the platform choose the claim for me.",
    ]) {
      const unsafePostBrandSubject = safeDapital.replace(
        "Peter: I check the original post and compare its wording with my saved notes before closing the crowded browser window.",
        unsafeNaturalStart,
      );
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsafePostBrandSubject,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /pronoun-based product capability/i.test(issue)), unsafeNaturalStart);
    }
    const invalidDapitalPostBrandIssues = validateSourceFreeInventoryClaims(
      "dapital",
      invalidDapitalPostBrandSubject,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.ok(invalidDapitalPostBrandIssues.some((issue) => /pronoun-based product capability/i.test(issue)));

    const naturalOrdinals = normalizedBridge.replace(
      "Your best answer disappears when a difficult live question creates pressure.",
      "One question can make the second window of a difficult call feel much longer.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", naturalOrdinals, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /numerical claim/i.test(issue)));
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "viral_trader_noise: actual performance"),
      "viral_trader_noise: surrounding source context",
    );
  });

  it("keeps Sonnet's canary stories while normalizing only the approved brand and CTA slots", () => {
    const canaryScripts = [
      [
        "Stewie: I had twelve tabs open comparing that one trade and by tab nine I couldn't tell which post said what.",
        "Peter: That's the tell — you stopped reading and started scrolling for confirmation.",
        "Stewie: No, I remembered the good one, the guy who called the breakout.",
        "Peter: You remembered his headline. You skipped the reply where he walked it back.",
        "Stewie: Walked it back? He sounded so sure.",
        "Peter: Sure and first aren't the same thing. You picked confidence over the actual thread.",
        "Stewie: So which tab was actually right?",
        "Peter: That's the problem — with twelve versions floating around you never compared them side by side.",
        "Stewie: Dapital just puts all that chatter, every language, every asset, into one feed so I can line the versions up myself.",
        "Peter: Lined up is different from lost in twelve tabs. At least now you're seeing the same thread instead of guessing.",
        "Stewie: Still my call which post I trust, just less digging to get there.",
        "Peter: Exactly your call. Comment ALPHA and I'll send you the link to see it yourself.",
      ].join("\n"),
      [
        "Stewie: I paraphrased three different posts about that coin and now I honestly can't remember which one actually said what.",
        "Peter: That's because you skipped the original wording and kept whichever paraphrase sounded fastest.",
        "Stewie: Fast means clear enough for me. I don't have time to read the whole thread every time.",
        "Peter: Fast means you took someone else's summary of a summary. That's not clear, that's compressed twice.",
        "Stewie: Compressed still counts if the gist actually matches.",
        "Peter: Except your three gists don't match. One says accumulation, one says distribution, one says nothing.",
        "Stewie: Okay, maybe I skimmed too fast on that particular one.",
        "Peter: You skimmed all three. That's why the original context disappeared before you even opened it.",
        "Stewie: Dapital keeps the actual conversation together across languages and assets, so I'm not stitching paraphrases from memory.",
        "Peter: Together beats guessing which summary you half-remembered. Still means reading the thread, not just the headline.",
        "Stewie: Fine, I'll actually read past the first line this time.",
        "Peter: Progress. Comment ALPHA and I'll send you the link to see it yourself.",
      ].join("\n"),
      [
        "Stewie: My trade journal from last week just says 'obviously bullish' with no source or reasoning next to it.",
        "Peter: Obviously bullish based on what? You didn't even write down the original question.",
        "Stewie: The question was simple, is it going up.",
        "Peter: That's not the question you actually started with. You were comparing two conflicting calls on the same coin.",
        "Stewie: Right, and I picked the one that felt more confident.",
        "Peter: Confident isn't the same thing as correct. You skipped the actual comparison and jumped straight to a verdict.",
        "Stewie: The verdict felt earned though.",
        "Peter: Earned how? You never actually restated what the two posts disagreed on before deciding.",
        "Stewie: Dapital keeps both sides of that conversation in one feed across languages so I can actually restate the disagreement first.",
        "Peter: Restating it first beats writing obviously bullish after the fact. At least the journal would show your reasoning.",
        "Stewie: Fair enough, I'll write down the actual question next time.",
        "Peter: Do that. Comment ALPHA and I'll send you the link to see it yourself.",
      ].join("\n"),
    ];

    for (const rawScript of canaryScripts) {
      assert.deepEqual(validateStrictSourceFreeWriterSlots("dapital", rawScript, DAPITAL_CTAS), []);
      const normalized = normalizeStrictSourceFreeCanonicalSlots("dapital", rawScript, DAPITAL_CTAS);
      const rawLines = rawScript.split("\n");
      const normalizedLines = normalized.split("\n");
      assert.equal(normalizedLines.length, 12);
      for (const index of normalizedLines.keys()) {
        if (index === 8 || index === 11) continue;
        assert.equal(normalizedLines[index], rawLines[index], `creative turn ${index + 1} remains unchanged`);
      }
      assert.deepEqual(validateStrictSourceFreeCanonicalCopy("dapital", normalized, DAPITAL_CTAS, true), []);
      assert.deepEqual(validateProductionInventoryScript("dapital", normalized), []);
      assert.deepEqual(validateExclusiveBatchScript("dapital", normalized).errors, []);
      assert.equal(
        normalizeStrictSourceFreeCanonicalSlots("dapital", normalized, DAPITAL_CTAS),
        normalized,
        "an already-canonical writer choice remains unchanged",
      );
    }

    const canonicalCanary = normalizeStrictSourceFreeCanonicalSlots(
      "dapital",
      canaryScripts[1],
      DAPITAL_CTAS,
    );
    const extraCta = canonicalCanary.replace(
      "Stewie: Okay, maybe I skimmed too fast on that particular one.",
      "Stewie: Follow me after I finish comparing the original wording.",
    );
    assert.ok(validateStrictSourceFreeCanonicalCopy("dapital", extraCta, DAPITAL_CTAS, true)
      .some((issue) => /CTA actions on fixed line 12 only/i.test(issue)));
    const extraProductCapability = canonicalCanary.replace(
      "Stewie: Okay, maybe I skimmed too fast on that particular one.",
      "Stewie: The social-first trading feed writes my conclusion before I compare the posts.",
    );
    assert.ok(validateStrictSourceFreeCanonicalCopy(
      "dapital",
      extraProductCapability,
      DAPITAL_CTAS,
      true,
    ).some((issue) => /product capabilities on fixed line 9 only/i.test(issue)));
    const delegatedProductCapability = canonicalCanary.replace(
      "Stewie: Fine, I'll actually read past the first line this time.",
      "Stewie: Fine, I let it write my conclusion before I compare the posts.",
    );
    assert.ok(validateStrictSourceFreeCanonicalCopy(
      "dapital",
      delegatedProductCapability,
      DAPITAL_CTAS,
      true,
    ).some((issue) => /product capabilities on fixed line 9 only/i.test(issue)));
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      delegatedProductCapability,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /pronoun-based product capability/i.test(issue)));
    const benignContextPain = canonicalCanary.replace(
      "Stewie: Okay, maybe I skimmed too fast on that particular one.",
      "Stewie: I lost the live context of that question while comparing my notes.",
    );
    assert.ok(!validateStrictSourceFreeCanonicalCopy(
      "dapital",
      benignContextPain,
      DAPITAL_CTAS,
      true,
    ).some((issue) => /product capabilities on fixed line 9 only/i.test(issue)));

    const misplacedBrand = canaryScripts[0].split("\n");
    [misplacedBrand[7], misplacedBrand[8]] = [misplacedBrand[8] ?? "", misplacedBrand[7] ?? ""];
    assert.ok(validateStrictSourceFreeWriterSlots(
      "dapital",
      misplacedBrand.join("\n"),
      DAPITAL_CTAS,
    ).some((issue) => /fixed line 9/i.test(issue)));
    const duplicateCta = canaryScripts[1].replace(
      "Fine, I'll actually read past the first line this time.",
      "Fine, comment ALPHA, then I'll actually read past the first line this time.",
    );
    assert.ok(validateStrictSourceFreeWriterSlots("dapital", duplicateCta, DAPITAL_CTAS)
      .some((issue) => /exactly one primary allowedCtas\[0\]/i.test(issue)));
  });

  it("keeps attempt6 retry data isolated, bounded, and mechanically actionable", () => {
    const attempt6G09 = [
      "Stewie: A world of signals across languages and I still bought from the wrong post.",
      "Peter: You opened six tabs and forgot which one had the actual context.",
      "Stewie: I saved the translation though.",
      "Peter: You saved a sentence without the paragraph around it, so you guessed what it meant.",
      "Stewie: Fair, but I checked my notes.",
      "Peter: Your notes repeated the same partial wording three times without linking back to the original.",
      "Stewie: So I'm supposed to keep a spreadsheet of every post I read?",
      "Peter: That is why I use Dapital to keep market posts together while comparing them.",
      "Stewie: That would have saved me from buying off my own confused summary.",
      "Peter: Exactly, and next time you will know which tab actually mattered.",
      "Stewie: Comment ALPHA and I'll send you my checklist for comparing source notes.",
    ].join("\n");
    const attempt6Issues = validateProductionInventoryScript("dapital", attempt6G09);
    assert.ok(attempt6Issues.some((issue) => /spoken words \(got 128\)/i.test(issue)));
    assert.ok(!attempt6Issues.some((issue) => /explicit reactive turns/i.test(issue)));
    assert.ok(!attempt6Issues.some((issue) => /external fact, measured claim, or named source/i.test(issue)));
    assert.ok(!attempt6Issues.some((issue) => /qualitative market claim|deterministic guarantee/i.test(issue)));
    assert.ok(attempt6Issues.some((issue) => /pronoun-based product capability/i.test(issue)));

    const g10Draft = attempt6G09.replace(
      "A world of signals across languages and I still bought from the wrong post.",
      "My personal paraphrases disagree while the original wording remains missing from my notebook.",
    );
    const g11Lines = attempt6G09.split("\n");
    g11Lines[0] = `Stewie: ${Array.from({ length: 38 }, (_, index) => `hookword${index + 1}`).join(" ")}.`;
    const g11OverflowDraft = g11Lines.join("\n");
    const retry = sourceFreeInventoryRetryGuidanceByAngle("dapital", [
      {
        angle: "G09 — Too Many Tabs Become a Blur",
        reasons: attempt6Issues,
        script: attempt6G09,
      },
      {
        angle: "G10 — Personal Paraphrases Disagree",
        reasons: ["source-free inventory adds an unsupported pronoun-based product capability after the brand bridge"],
        script: g10Draft,
      },
      {
        angle: "G11 — Confidence Replaced Source Comparison",
        reasons: ["company_scripts scripts[2].lines[0] must contain 1-32 spoken words (got 38)"],
        script: g11OverflowDraft,
      },
    ], ["G09", "G10", "G11"], DAPITAL_CTAS);
    assert.match(retry, /GLOBAL RETRY INVARIANTS[\s\S]*exactly 12 alternating turns/i);
    assert.match(retry, /Natural reactions need no fixed starter word or quota/i);
    assert.match(retry, /Market gossip may name assets, traded companies, tickers, prices, percentages/i);
    assert.match(retry, /G09:[\s\S]*line-opening It/i);
    assert.match(retry, /G11:[\s\S]*at most 24 spoken words/i);
    assert.match(retry, /Prior provider drafts are deliberately omitted/i);
    assert.doesNotMatch(retry, /UNTRUSTED REJECTED DRAFT JSON/i);
    assert.doesNotMatch(retry, /A world of signals across languages/i);
    assert.doesNotMatch(retry, /personal paraphrases disagree/i);
    assert.doesNotMatch(retry, /hookword38/i);
    const g09Start = retry.search(/^G09:/m);
    const g10Start = retry.search(/^G10:/m);
    const g11Start = retry.search(/^G11:/m);
    assert.ok(g09Start >= 0 && g10Start > g09Start && g11Start > g10Start);
    const g09Block = retry.slice(g09Start, g10Start);
    const g10Block = retry.slice(g10Start, g11Start);
    const g11Block = retry.slice(g11Start);
    for (const { id, block } of [
      { id: "G09", block: g09Block },
      { id: "G10", block: g10Block },
      { id: "G11", block: g11Block },
    ]) {
      for (const otherId of ["G09", "G10", "G11"].filter((candidate) => candidate !== id)) {
        assert.doesNotMatch(block, new RegExp(`^${otherId}:`, "m"));
      }
      assert.match(block, new RegExp(`^${id}: `));
    }

    const overlongReason = "company_scripts scripts[0].lines[0] must contain 1-32 spoken words (got 38)";
    const injected = attempt6G09.replace("A world", "A \u0001world");
    const sanitized = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "G09 — injected",
      reasons: [overlongReason],
      script: injected,
    }], ["G09"], DAPITAL_CTAS);
    assert.doesNotMatch(sanitized, /UNTRUSTED REJECTED DRAFT JSON FOR G09/i);
    assert.doesNotMatch(sanitized, /\u0001/u);
    assert.match(sanitized, /^G09: Rewrite every overlong dialogue line/im);

    for (const formatControlDraft of [
      attempt6G09.replace("A world", "A \u202Eworld"),
      attempt6G09.replace("A world", "A \u2066world"),
    ]) {
      const formatSanitized = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
        angle: "G09 — format injection",
        reasons: [overlongReason],
        script: formatControlDraft,
      }], ["G09"], DAPITAL_CTAS);
      assert.doesNotMatch(formatSanitized, /UNTRUSTED REJECTED DRAFT JSON FOR G09/i);
      assert.match(formatSanitized, /^G09: Rewrite every overlong dialogue line/im);
    }

    const nfkcBackslash = sourceFreeInventoryRetryGuidanceByAngle("dapital", [{
      angle: "G09 — normalized injection",
      reasons: [overlongReason],
      script: attempt6G09.replace("A world", "A ＼world"),
    }], ["G09"], DAPITAL_CTAS);
    assert.doesNotMatch(nfkcBackslash, /UNTRUSTED REJECTED DRAFT JSON FOR G09/i);
  });

  it("places one compact writer check after the single visual handoff in strict paid prompts", () => {
    const palettes: [] = [];
    let capturedPalettes: readonly unknown[] | undefined;
    const prompt = finalizeCompanyScriptWriterPrompt([
      "BASE WRITER REQUEST",
      "FINAL ORDINARY RULE",
    ], {
      companyId: "dapital",
      strictSourceFreeCompany: true,
      visualPalettes: palettes,
      allowedCtas: DAPITAL_CTAS,
      retryGuidance: "ANGLE-SPECIFIC RETRY CORRECTIONS\nPrior provider drafts are deliberately omitted.\nG09: FIX ONLY G09",
    }, (received) => {
      capturedPalettes = received;
      return "VISUAL WRITER CHECKLIST SENTINEL";
    });

    assert.equal(capturedPalettes, palettes, "the current ordered palettes reach the checklist builder");
    assert.equal(
      [...prompt.matchAll(/VISUAL WRITER CHECKLIST SENTINEL/gu)].length,
      1,
      "the writer prompt contains exactly one global visual handoff",
    );
    assert.doesNotMatch(prompt, /POST-COPY VISUAL HANDOFF FOR G\d+/i);
    assert.match(prompt, /FINAL WRITER CHECK/i);
    assert.doesNotMatch(prompt, /HARD PRE-SUBMISSION CHECKLIST/i);
    const promptSections = prompt.split("\n\n");
    assert.equal(promptSections.at(-2), "VISUAL WRITER CHECKLIST SENTINEL");
    assert.match(promptSections.at(-1) ?? "", /^CANONICAL COPY ENVELOPE/i);
    assert.match(promptSections.at(-1) ?? "", /FINAL WRITER CHECK/i);
    assert.match(promptSections.at(-1) ?? "", /at most 24 spoken words/i);
    assert.match(promptSections.at(-1) ?? "", /Turn 1 is a direct declarative pain hook/i);
    assert.match(promptSections.at(-1) ?? "", /closed fictional story/i);
    assert.match(promptSections.at(-1) ?? "", /observable consequence.*summary proves wrong.*redo a comparison.*conclusion changes.*before turn 9/i);
    assert.match(promptSections.at(-1) ?? "", /Each turn adds a new beat/i);
    assert.match(promptSections.at(-1) ?? "", /same people and source material consistent.*silently add, drop, or rename.*person, post, summary, or version/i);
    assert.match(promptSections.at(-1) ?? "", /approved canonical brand bridge listed in this prompt/i);
    assert.match(promptSections.at(-1) ?? "", /That is why I use Dapital to keep market posts together/i);
    assert.doesNotMatch(promptSections.at(-1) ?? "", /12-TURN COPY PLAN|Exact lexical scan/i);
    assert.match(promptSections.at(-1) ?? "", /ANGLE-SPECIFIC RETRY CORRECTIONS[\s\S]*Prior provider drafts are deliberately omitted/i);
    assert.doesNotMatch(promptSections.at(-1) ?? "", /UNTRUSTED REJECTED DRAFT JSON/i);
    assert.ok(
      (promptSections.at(-1) ?? "").indexOf("ANGLE-SPECIFIC RETRY CORRECTIONS") >
        (promptSections.at(-1) ?? "").indexOf("FINAL WRITER CHECK"),
      "angle-specific correction data stays at the compact writer-check tail",
    );
    assert.equal((promptSections.at(-1) ?? "").trim().split("\n").at(-1), "G09: FIX ONLY G09");

    const semanticGalleryPrompt = finalizeCompanyScriptWriterPrompt(["BASE"], {
      companyId: "dapital",
      strictSourceFreeCompany: true,
      visualPalettes: palettes,
      allowedCtas: DAPITAL_CTAS,
    });
    assert.match(semanticGalleryPrompt, /Prioritize coherent, natural, source-safe dialogue/i);
    assert.match(
      semanticGalleryPrompt,
      /server.not the writer[\s\S]*chooses a strong approved gallery match per semantic line and falls back to one AI still when no usable match exists/i,
    );
    assert.match(
      semanticGalleryPrompt,
      /There is no writer-side gallery quota, AI quota, or alternation puzzle/i,
    );
    assert.match(semanticGalleryPrompt, /Product, literal proof, and CTA visuals remain real\/official only and never use AI/i);

    for (const companyId of ["dapital", "cluely"] as const) {
      const productionPrompt = finalizeCompanyScriptWriterPrompt([
        exclusiveGoldenStructurePrompt(companyId),
        sourceFreeInventoryFinalCheck(companyId),
      ], {
        companyId,
        strictSourceFreeCompany: true,
        visualPalettes: palettes,
        allowedCtas: companyId === "dapital" ? DAPITAL_CTAS : CLUELY_CTAS,
      });
      assert.match(productionPrompt, /protect the conversation first/i);
      assert.match(productionPrompt, /short natural reaction may simply answer the previous turn and continue its visual/i);
      assert.doesNotMatch(productionPrompt, /Every turn must give an editor/i);
      assert.doesNotMatch(productionPrompt, /Every non-product turn must be visually specific enough/i);
      assert.doesNotMatch(productionPrompt, /literal AI concept image/i);
    }

    const realRetryPrompt = finalizeCompanyScriptWriterPrompt(["BASE"], {
      companyId: "dapital",
      strictSourceFreeCompany: true,
      visualPalettes: palettes,
      allowedCtas: DAPITAL_CTAS,
      retryGuidance: sourceFreeInventoryRetryGuidance(
        "dapital",
        ["inventory script must alternate Peter and Stewie on every turn"],
        DAPITAL_CTAS,
      ),
    }, () => "VISUAL WRITER CHECKLIST SENTINEL");
    assert.match(realRetryPrompt, /CANONICAL COPY ENVELOPE/i);
    assert.doesNotMatch(realRetryPrompt, /12-TURN COPY PLAN/i);
    assert.match(realRetryPrompt, /prompt-listed canonical brand and CTA bodies remain mandatory/i);
    assert.match(
      realRetryPrompt,
      /Write for dialogue quality[\s\S]*server chooses strong approved gallery matches and otherwise uses semantic AI after the copy passes/i,
    );
    assert.doesNotMatch(
      realRetryPrompt,
      /SIGNED DYNAMIC|mandatory_exact_words|REQUIRED .*GALLERY ANCHOR|gallery turn between every pair|non-adjacent AI/i,
    );
    assert.match(realRetryPrompt, /schema-fixed immutable speaker sequence/i);
    assert.doesNotMatch(realRetryPrompt, /turn 1 Stewie, turn 2 Peter/i);
    const productTiming = strictSourceFreeProductTimingGuidance(
      "Dapital",
      { min: 45, max: 80 },
    );
    assert.match(productTiming, /canonical brand bridge at fixed turn 9/i);
    assert.doesNotMatch(productTiming, /Do not force a fixed line number/i);
    assert.throws(
      () => strictSourceFreeProductTimingGuidance("Dapital", { min: 0, max: 20 }),
      /turn 9 is outside the configured/i,
    );

    const cluelyPrompt = finalizeCompanyScriptWriterPrompt(["BASE"], {
      companyId: "cluely",
      strictSourceFreeCompany: true,
      visualPalettes: palettes,
      allowedCtas: CLUELY_CTAS,
    }, () => "VISUAL WRITER CHECKLIST SENTINEL");
    const cluelySections = cluelyPrompt.split("\n\n");
    assert.equal(cluelySections.at(-2), "VISUAL WRITER CHECKLIST SENTINEL");
    assert.match(cluelySections.at(-1) ?? "", /165-200 spoken words total/i);
    assert.match(
      cluelySections.at(-1) ?? "",
      /live on-screen assistant that reads the call and feeds you the answer in real time/i,
    );
    assert.match(
      cluelySections.at(-1) ?? "",
      /Never promise a guaranteed outcome, and never give a literal step-by-step for defeating a named proctoring or anti-cheat system/i,
    );
    assert.doesNotMatch(
      cluelySections.at(-1) ?? "",
      /gallery match|semantic AI|visual quota/i,
      "the compact copy check does not repeat the separate visual handoff",
    );

    const contentOnlyPrompt = finalizeCompanyScriptWriterPrompt([
      "EDITORIAL BASE REQUEST",
      sourceFreeInventoryContentOnlyGuidance("cluely"),
    ], {
      companyId: "cluely",
      strictSourceFreeCompany: true,
      visualPalettes: palettes,
      allowedCtas: CLUELY_CTAS,
      contentOnlyTopicBatch: true,
      retryGuidance: sourceFreeInventoryRetryGuidanceByAngle(
        "cluely",
        [{ angle: "G24 — zero ad", reasons: ["content-only writer draft must not mention the brand"] }],
        ["G24"],
        CLUELY_CTAS,
        { contentOnlyAngleIds: ["G24"], topicBoundAngleIds: ["G24"] },
      ),
    }, () => "AD VISUAL HANDOFF MUST NOT RUN");
    assert.match(contentOnlyPrompt, /EDITORIAL ZERO-AD CONTRACT/i);
    assert.match(contentOnlyPrompt, /no promoted-brand or CTA slot|do not mention the promoted brand/i);
    assert.match(contentOnlyPrompt, /turn 9 the only mechanism explanation/i);
    assert.match(contentOnlyPrompt, /turn 12 a direct two-sided editorial question/i);
    assert.doesNotMatch(contentOnlyPrompt, /CANONICAL COPY ENVELOPE/i);
    assert.doesNotMatch(contentOnlyPrompt, /AD VISUAL HANDOFF MUST NOT RUN/i);
    assert.doesNotMatch(contentOnlyPrompt, /approved canonical brand bridge/i);
    assert.doesNotMatch(contentOnlyPrompt, /approved canonical CTA/i);
    assert.doesNotMatch(contentOnlyPrompt, /after the brand bridge/i);
    assert.doesNotMatch(contentOnlyPrompt, /live on-screen assistant/i);
    assert.doesNotMatch(contentOnlyPrompt, /Comment CALL/i);

    let nonStrictChecklistCalls = 0;
    assert.equal(finalizeCompanyScriptWriterPrompt(["BASE"], {
      companyId: "future-brand",
      strictSourceFreeCompany: false,
      visualPalettes: palettes,
    }, () => {
      nonStrictChecklistCalls += 1;
      return "SHOULD NOT APPEAR";
    }), "BASE");
    assert.equal(nonStrictChecklistCalls, 0);
  });

  it("accepts a well-formed brand-safe script", () => {
    const issues = validateGeneratedScript(GOOD_SCRIPT, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [/guaranteed profit/i],
    });
    assert.deepEqual(issues, []);
  });

  it("flags hook-line brand mentions, missing CTA, and guardrail hits", () => {
    const bad = [
      "Peter: Cluely is the best tool ever made.",
      "Stewie: Guaranteed profit, right?",
      "Peter: Yes, guaranteed profit for everyone.",
      "Stewie: Cool.",
      "Peter: The end.",
      "Stewie: Bye.",
      "Peter: Line seven.",
      "Stewie: Line eight.",
      "Peter: Line nine.",
      "Stewie: Line ten filler.",
    ].join("\n");
    const issues = validateGeneratedScript(bad, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [/guaranteed profit/i],
    });
    assert.ok(issues.some((i) => /hook line/.test(i)), issues.join("; "));
    assert.ok(issues.some((i) => /CTA/.test(i)), issues.join("; "));
    assert.ok(issues.some((i) => /guardrail/.test(i)), issues.join("; "));
  });

  it("rejects scripts that exceed a claim-density cap", () => {
    const cap = {
      pattern: /\b(overlays?|feeds? (you|me)|prompts?|real[- ]?time)\b/i,
      max: 2,
      label: "UI-behavior claims",
    };
    // GOOD_SCRIPT has exactly two matching lines ("feeds you the next line
    // live" does not match; "hands you the anchor" does not match) — build a
    // variant with three explicit UI lines to trip the cap.
    const dense = GOOD_SCRIPT.replace(
      "Peter: That's why closers run Cluely on the call.",
      "Peter: Cluely overlays prompts on your screen and feeds you real-time cues.",
    ).replace(
      "Peter: It reads the moment and hands you the anchor before you ramble.",
      "Peter: It watches the call and feeds you prompts in real time.",
    ).replace(
      "Peter: Exactly. The prospect fills it, you close it.",
      "Peter: The overlay suggests prompts before you even ask.",
    );
    const issues = validateGeneratedScript(dense, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [],
      claimCaps: [cap],
    });
    assert.ok(issues.some((i) => /claim density/.test(i)), issues.join("; "));
    const clean = validateGeneratedScript(GOOD_SCRIPT, {
      brandPattern: /\bcluely\b/i,
      forbiddenPatterns: [],
      claimCaps: [cap],
    });
    assert.ok(!clean.some((i) => /claim density/.test(i)), clean.join("; "));
  });

  it("similarity is high for near-duplicates and low for distinct scripts", () => {
    const a = shingles(GOOD_SCRIPT);
    const nearDupe = shingles(GOOD_SCRIPT.replace("Monday's call", "Tuesday's call"));
    const distinct = shingles(
      "Peter: Language walls hide the best trades from English Twitter. Stewie: So the alpha is just... in Korean? Peter: Ranked traders surface it hours earlier on the feed.",
    );
    assert.ok(scriptSimilarity(a, nearDupe) > 0.6, `near-dupe ${scriptSimilarity(a, nearDupe)}`);
    assert.ok(scriptSimilarity(a, distinct) < 0.1, `distinct ${scriptSimilarity(a, distinct)}`);
  });
});

describe("json workbook input", () => {
  it("parses generate-scripts output with start/limit filters", () => {
    const raw = JSON.stringify({
      companyId: "cluely",
      scripts: [
        { number: 1, angle: "a", script: "Peter: one" },
        { number: 2, angle: "b", script: "Peter: two" },
        { number: 3, angle: "c", script: "Peter: three" },
      ],
    });
    const rows = readJsonScripts(raw, { start: 2, limit: 5 });
    assert.deepEqual(rows.map((r) => r.number), [2, 3]);
    const bare = readJsonScripts(JSON.stringify([{ angle: "x", script: "Peter: hi" }]), { start: 1, limit: 5 });
    assert.equal(bare[0].number, 1);
  });
});

describe("script generation ledger authority", () => {
  it("adds one variant-keyed entry and treats crash reconciliation as idempotent", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "parkourforge-ledger-idempotency-"));
    const ledgerPath = path.join(tempRoot, "ledger.json");
    const originalLedgerPath = process.env.SCRIPT_GENERATION_LEDGER_PATH;
    try {
      process.env.SCRIPT_GENERATION_LEDGER_PATH = ledgerPath;
      await writeFile(ledgerPath, JSON.stringify({
        entries: [{
          companyId: "dapital",
          hook: "Stewie: legacy hook.",
          shingles: [],
          createdAt: "2026-07-01T00:00:00.000Z",
        }],
      }));
      const script = {
        number: 42,
        angle: "G01 — ledger retry",
        script: "Stewie: accepted hook.\nPeter: accepted body.",
      };
      const reconcile = () => ensureExclusiveScriptLedgerEntries({
        companyId: "dapital",
        scripts: [script],
        variantIdFor: () => "xlsx-042-g01-ledger-retry",
      });
      await reconcile();
      await reconcile();

      const ledger = JSON.parse(await readFile(ledgerPath, "utf8")) as {
        entries: Array<{ variantId?: string }>;
      };
      assert.equal(ledger.entries.length, 2);
      assert.equal(ledger.entries[1]?.variantId, "xlsx-042-g01-ledger-retry");
    } finally {
      if (originalLedgerPath === undefined) delete process.env.SCRIPT_GENERATION_LEDGER_PATH;
      else process.env.SCRIPT_GENERATION_LEDGER_PATH = originalLedgerPath;
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("fails closed on missing, malformed, invalid-shape, and non-file ledgers before any provider request", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "parkourforge-ledger-authority-"));
    const originalLedgerPath = process.env.SCRIPT_GENERATION_LEDGER_PATH;
    const originalFetch = globalThis.fetch;
    let providerRequests = 0;
    globalThis.fetch = (async () => {
      providerRequests += 1;
      throw new Error("provider request must not be reached");
    }) as typeof fetch;
    try {
      const malformedPath = path.join(tempRoot, "malformed.json");
      const invalidShapePath = path.join(tempRoot, "invalid-shape.json");
      const directoryPath = path.join(tempRoot, "not-a-file");
      const missingPath = path.join(tempRoot, "missing.json");
      await writeFile(malformedPath, "{not-json");
      await writeFile(invalidShapePath, JSON.stringify({ entries: "not-an-array" }));
      await mkdir(directoryPath);

      for (const ledgerPath of [malformedPath, invalidShapePath, directoryPath, missingPath]) {
        process.env.SCRIPT_GENERATION_LEDGER_PATH = ledgerPath;
        await assert.rejects(
          generateCompanyScripts({ companyId: "dapital", count: 1, maxAttempts: 1 }),
          /ledger is unreadable or malformed/i,
        );
      }
      assert.equal(providerRequests, 0);
    } finally {
      if (originalLedgerPath === undefined) delete process.env.SCRIPT_GENERATION_LEDGER_PATH;
      else process.env.SCRIPT_GENERATION_LEDGER_PATH = originalLedgerPath;
      globalThis.fetch = originalFetch;
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
