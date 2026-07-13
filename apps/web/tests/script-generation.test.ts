import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  companyScriptsSchema,
  inventoryDialogueReviewPrompt,
  inventoryDialogueReviewSchema,
  inventoryBrandBridgeTemplates,
  inventoryCtaTemplates,
  inventoryScriptFromLines,
  normalizeInventoryBrandBridge,
  normalizeInventoryScriptLine,
  normalizeInventoryScriptProviderEnvelope,
  normalizeSourceFreeInventoryCopy,
  isSourceFreeInventoryTerritory,
  isRecoverableCompanyScriptsOutputError,
  normalizeInventoryScriptCta,
  productPlacementLineWindow,
  recoverableCompanyScriptsOutputReason,
  scriptGenerationAngleRotation,
  scriptGenerationAttemptSize,
  scriptGenerationMaxAttempts,
  sourceFreeInventoryMaxAttempts,
  sourceFreeInventoryRequestBatchSize,
  scriptGenerationTemperature,
  scriptSimilarity,
  shouldRetryInventoryDialogueReview,
  sourceFreeInventoryPlacementLineWindow,
  sourceFreeInventoryAngles,
  sourceFreeInventoryBrandGuidance,
  sourceFreeInventoryDialogueBlueprint,
  sourceFreeInventoryFinalCheck,
  sourceFreeInventoryGenerationProvider,
  sourceFreeInventoryHookStyles,
  sourceFreeInventoryNaturalnessGuidance,
  sourceFreeInventoryRetryGuidance,
  sourceFreeInventoryModel,
  sourceFreeInventoryReviewModel,
  sourceFreeInventoryTerritory,
  sourceFreeHookStyle,
  validateInventoryScriptShape,
  validateInventoryScriptResponse,
  validateInventoryDialogueReviewResponse,
  validateGeneratedScript,
  validateProductionInventoryScript,
  validateSourceFreeInventoryClaims,
} from "../lib/scriptGeneration";
import { validateExclusiveBatchScript } from "../lib/exclusiveBatchQuality";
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
  "Peter: Your best answer disappears when a difficult live question creates pressure.",
  "Stewie: My brain simply leaves before I embarrass it in public.",
  "Peter: Preparation gives notes, but notes cannot reorganize around the question.",
  "Stewie: So I have a document and no idea which paragraph helps.",
  "Peter: The problem begins when everyone waits and your practiced opening fails.",
  "Stewie: That silence feels like a spotlight controlled by someone cruel.",
  "Peter: A safer workflow keeps useful context nearby during the actual moment.",
  "Stewie: I still answer, but I stop searching scattered notes while people stare.",
  "Peter: Cluely keeps live context visible so each response stays focused.",
  "Stewie: Good, because improvising from panic creates problems and solves nothing.",
  "Peter: You remain responsible while the workflow helps you stay composed.",
  "Stewie: Comment CALL and I'll send you the checklist for difficult calls.",
].join("\n");

const NATURAL_DAPITAL_SCRIPT = [
  "Peter: A saved market claim feels convincing when its original link disappears.",
  "Stewie: So I highlighted the headline and congratulated myself for doing research.",
  "Peter: That highlight preserved the wording, but it did not preserve context.",
  "Stewie: Yeah, I opened more tabs because panic apparently needed office space.",
  "Peter: You rush your conclusion, which makes your notes harder to verify.",
  "Stewie: Fair, I copied the bold sentence because careful reading felt inconvenient.",
  "Peter: I use Dapital to organize global market conversations before comparing their context.",
  "Stewie: I check the original post and compare its wording with my notes.",
  "Peter: You separate the claim from the comments before making your final choice.",
  "Stewie: I write the link beside my notes and mark what changed.",
  "Peter: You own the decision after checking what the original post clearly said.",
  "Stewie: Comment ALPHA and I'll send you a checklist for reviewing market claims.",
].join("\n");

describe("script generation screening", () => {
  it("requests only the remaining scripts and maps SOP percentages without an off-by-one", () => {
    assert.equal(inventoryScriptFromLines(INVENTORY_SHAPE_SCRIPT.split("\n")), INVENTORY_SHAPE_SCRIPT);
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
    assert.equal(sourceFreeInventoryRequestBatchSize("dapital"), 1);
    assert.equal(sourceFreeInventoryRequestBatchSize("cluely"), 1);
    assert.equal(sourceFreeInventoryRequestBatchSize("future-brand"), 5);
    assert.equal(
      scriptGenerationAttemptSize(4, 0, sourceFreeInventoryRequestBatchSize("dapital")),
      1,
    );
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 1), 12);
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 4), 16);
    assert.equal(sourceFreeInventoryMaxAttempts("dapital", 60), 240);
    assert.equal(sourceFreeInventoryMaxAttempts("future-brand", 60), 96);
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
      properties: { scripts: { minItems: number; maxItems: number } };
    };
    assert.equal(oneSchema.properties.scripts.minItems, 1);
    assert.equal(oneSchema.properties.scripts.maxItems, 1);
    const fiveSchema = companyScriptsSchema(5) as typeof oneSchema;
    assert.equal(fiveSchema.properties.scripts.minItems, 5);
    assert.equal(fiveSchema.properties.scripts.maxItems, 5);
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
      maxLine: 7,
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
      "trading stress before calmer source-comparison research workflow",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "language_arbitrage: global alpha across languages"),
      "cross_language_context: a cross-language claim loses context during translation; compare the original source conversation and keep the dialogue focused on what the speaker notices",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "buy_hold_sell_meme_timing: retail timing meme"),
      "research_habit_meme: a fictional meme contrasts noisy repetition with checking the original source; keep the dialogue focused on a concrete personal realization",
    );
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "trading_stress_meme: better signal discovery"),
      "research_overload_meme: a fictional stress meme about information overload and repeated opinions; end with a concrete observation about the original wording",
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
    assert.equal(safeCluelyAngles.length, 8);
    assert.ok(safeCluelyAngles.every((angle) =>
      !/prompts?|overlay|answer\s+(?:visible|support)|next answer|screen|listen|record|invisible|bypass/i.test(angle)
    ));
    const safeDapitalAngles = sourceFreeInventoryAngles("dapital", ["legacy unsafe angle"]);
    assert.equal(safeDapitalAngles.length, 12);
    assert.equal(new Set(safeDapitalAngles.map((angle) => angle.split(":")[0])).size, 12);
    assert.ok(safeDapitalAngles.every((angle) =>
      !/named asset|price|signal|setup|performance|prediction|buy|sell|profit|loss/i.test(angle)
    ));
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
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — pressure", lines: lines.slice(0, -1) }],
      }),
      /exactly 12 items/,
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
        scripts: [{ angle: "A01 — pressure", lines: [...lines, lines[0]] }],
      }),
      /exactly 12 items/,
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
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{
          angle: "A01 — pressure",
          lines: lines.map((line, index) => index === 1
            ? "Stewie: This line has seven words after label."
            : line),
        }],
      }),
      /8-14 spoken words/,
    );
    const unicodeWordBudgetBypass = [
      "Peter: One two three four five six seven eight nine ten 𝘦𝘭𝘦𝘷𝘦𝘯 𝘵𝘸𝘦𝘭𝘷𝘦 𝘵𝘩𝘪𝘳𝘵𝘦𝘦𝘯 𝘧𝘰𝘶𝘳𝘵𝘦𝘦𝘯 𝘧𝘪𝘧𝘵𝘦𝘦𝘯.",
      ...lines.slice(1),
    ];
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{ angle: "A01 — unicode bypass", lines: unicodeWordBudgetBypass }],
      }),
      /8-14 spoken words/,
    );
    assert.throws(
      () => validateInventoryScriptResponse({
        scripts: [{
          angle: "A01 — pressure",
          lines: lines.map((line, index) => index === 1
            ? "Stewie: This deliberately oversized line contains far too many spoken words for a concise short video dialogue turn today."
            : line),
        }],
      }),
      /8-14 spoken words/,
    );
    assert.equal(isRecoverableCompanyScriptsOutputError(new SyntaxError("bad json")), true);
    assert.equal(
      isRecoverableCompanyScriptsOutputError(new Error("company_scripts scripts must contain exactly 1 items")),
      true,
    );
    assert.equal(
      recoverableCompanyScriptsOutputReason(
        new Error("company_scripts scripts[0].lines[8] must contain 8-14 spoken words"),
      ),
      "company_scripts scripts[0].lines[8] must contain 8-14 spoken words",
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(
        new Error("OpenAI Responses API timed out after 90s using gpt-4.1 for company_scripts."),
      ),
      true,
    );
    assert.equal(
      recoverableCompanyScriptsOutputReason(
        new Error("Anthropic Messages API timed out using claude-sonnet-5 for company_scripts."),
      ),
      "provider timed out while returning company_scripts",
    );
    assert.equal(
      isRecoverableCompanyScriptsOutputError(new Error("OpenAI Responses API failed (429)")),
      false,
    );
  });

  it("requires a strict ordered semantic dialogue review", () => {
    const schema = inventoryDialogueReviewSchema(2) as {
      properties: { reviews: { minItems: number; maxItems: number } };
    };
    assert.equal(schema.properties.reviews.minItems, 2);
    assert.equal(schema.properties.reviews.maxItems, 2);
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
    assert.match(prompt, /single line containing the brand is fixed safety copy/i);
    assert.match(prompt, /final CTA is approved fixed resource-offer copy/i);
    assert.match(prompt, /three or more turns merely restate process steps/i);
    assert.match(prompt, /fewer than two of the transitions from line 8 to 9/i);
    assert.match(prompt, /implausible verb-object pairings and nonparallel conjunctions or comparisons/i);
    assert.match(prompt, /an omitted verb must not accidentally change the literal meaning/i);
    assert.match(prompt, /actual spoken wording, not a charitable paraphrase/i);
    assert.match(prompt, /nonidiomatic verb-object or preposition pairing/i);
    assert.match(prompt, /track speaker ownership and point of view/i);
    assert.match(prompt, /normal speaker change with a clear I\/my reference is allowed/i);
    assert.match(prompt, /For Dapital only, apply literal meaning strictly to the consequence and admission on lines 5-6/i);
    assert.match(prompt, /Check every independent clause, not only the opening subject/i);
    assert.match(prompt, /human-sounding action assigned to a post, notes, wording, link, paragraph, screenshot, tab, folder, bookmark, screen, or other object/i);
    assert.match(prompt, /generic responsibility slogan that does not answer line 10/i);
    assert.doesNotMatch(prompt, /confidence felt faster than reading/i);
    assert.match(prompt, /\[SCRIPT 0\]/);
    assert.match(prompt, /\[END SCRIPT 0\]/);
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
      true,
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
    assert.match(dapital, /write Dapital exactly once/i);
    assert.match(dapital, /approved Dapital truth/i);
    assert.match(dapital, /only product capability/i);
    assert.match(dapital, /one bounded observation/i);
    const dapitalNaturalness = sourceFreeInventoryNaturalnessGuidance("dapital");
    assert.match(dapitalNaturalness, /each turn directly answers/i);
    assert.match(dapitalNaturalness, /a coherent scene/i);
    assert.match(dapitalNaturalness, /recognizable actions and self-aware admissions/i);
    assert.match(dapitalNaturalness, /not a workflow or generic moral slogan/i);
    assert.match(dapitalNaturalness, /vocabulary budget across all lines/i);
    assert.match(dapitalNaturalness, /no quotation marks/i);
    assert.match(dapitalNaturalness, /external names, or external events/i);
    assert.match(dapitalNaturalness, /derive every joke and scene beat from the assigned angle/i);
    const dapitalFinalCheck = sourceFreeInventoryFinalCheck("dapital");
    assert.match(dapitalFinalCheck, /finish each line with a period/i);
    assert.match(dapitalFinalCheck, /a post, a claim, the link/i);
    assert.match(dapitalFinalCheck, /after the Dapital line/i);
    assert.match(dapitalFinalCheck, /lines 8-11/i);
    assert.match(dapitalFinalCheck, /avoid an ambiguous standalone it/i);
    assert.match(dapitalFinalCheck, /do not use any number or count word/i);
    assert.match(dapitalFinalCheck, /do not use these exact words/i);
    assert.match(dapitalFinalCheck, /begin with I or You as the actual grammatical subject/i);
    assert.match(dapitalFinalCheck, /My or Your followed by an object is not a human subject/i);
    assert.doesNotMatch(dapitalFinalCheck, /begin each remaining.*line with I or You/i);
    const dapitalBlueprint = sourceFreeInventoryDialogueBlueprint("dapital");
    assert.match(dapitalBlueprint, /Line 2 Stewie reacts/i);
    assert.match(dapitalBlueprint, /admit the specific action that caused it/i);
    assert.match(dapitalBlueprint, /Line 5 states one concrete effect on Stewie/i);
    assert.match(dapitalBlueprint, /Line 6 lets Stewie begin with I/i);
    assert.match(dapitalBlueprint, /natural personal conclusion/i);
    assert.match(dapitalBlueprint, /two or three distinct direct reactions in lines 2-6/i);
    assert.match(dapitalBlueprint, /at least two of lines 8-11 directly react/i);
    assert.match(dapitalBlueprint, /must not form a four-step instruction checklist/i);
    assert.match(dapitalBlueprint, /funny through recognizable behavior, never decorative nonsense/i);
    assert.match(dapitalBlueprint, /objects remain objects/i);
    assert.match(dapitalBlueprint, /Lines 8-11 are literal personal observations or reactions/i);
    assert.match(dapitalBlueprint, /Apply that rule to every independent clause/i);
    const retryCorrection = sourceFreeInventoryRetryGuidance("dapital", [
      "source-free Dapital inventory contains an unsupported qualitative market claim",
      "source-free inventory adds an unsupported pronoun-based product capability after the brand bridge",
      "inventory dialogue lines must end with terminal punctuation and a complete grammatical thought",
    ]);
    assert.match(retryCorrection, /personal and bounded/i);
    assert.match(retryCorrection, /post-brand non-CTA lines 8-11/i);
    assert.match(retryCorrection, /complete sentence with terminal punctuation/i);
    assert.match(
      sourceFreeInventoryRetryGuidance("dapital", ["inventory dialogue needs at least two explicit reactive turns in lines 2-6"]),
      /choose distinct starters such as Wait, Fair, or Exactly/i,
    );
    assert.match(
      sourceFreeInventoryRetryGuidance("dapital", ["semantic dialogue review failed: unclear referent"]),
      /replace the scene, core nouns, and verbs/i,
    );
    const humanActorRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "source-free Dapital inventory lines 8-11 must start with I or You as the human grammatical subject",
    ]);
    assert.match(humanActorRetry, /begin with I or You as the actual grammatical subject/i);
    assert.match(humanActorRetry, /My or Your plus an object does not satisfy the rule/i);
    const tensionActorRetry = sourceFreeInventoryRetryGuidance("dapital", [
      "source-free Dapital inventory line 5 must start with You as the human experiencer",
      "source-free Dapital inventory line 6 must start with I as the human actor",
    ]);
    assert.match(tensionActorRetry, /line 5, Peter starts with You/i);
    assert.match(tensionActorRetry, /line 6, Stewie starts with I/i);
    const cluely = sourceFreeInventoryBrandGuidance("cluely", "Cluely");
    assert.match(cluely, /write Cluely exactly once/i);
    assert.match(cluely, /approved Cluely truth/i);
    assert.match(cluely, /one concrete observation/i);
    assert.doesNotMatch(cluely, /own|ownership/i);
    assert.match(sourceFreeInventoryNaturalnessGuidance("cluely"), /each turn directly answers/i);
    assert.match(sourceFreeInventoryNaturalnessGuidance("cluely"), /not a workflow or generic moral slogan/i);
    assert.doesNotMatch(sourceFreeInventoryDialogueBlueprint("cluely"), /personal ownership/i);
    assert.match(sourceFreeInventoryFinalCheck("cluely"), /after the Cluely line/i);
    assert.match(sourceFreeInventoryFinalCheck("cluely"), /clear human or concrete subject near the start/i);
    assert.doesNotMatch(sourceFreeInventoryFinalCheck("cluely"), /first spoken word.*I or You/i);
    const cluelyRetry = sourceFreeInventoryRetryGuidance("cluely", [
      "source-free inventory adds an unsupported pronoun-based product capability after the brand bridge",
      "semantic dialogue review failed: unclear referent",
    ]);
    assert.match(cluelyRetry, /remaining post-brand non-CTA turn or turns/i);
    assert.match(cluelyRetry, /remaining post-brand turn or turns genuine replies/i);
    assert.doesNotMatch(cluelyRetry, /lines 8-11|at least two post-brand/i);
    const cluelyReviewPrompt = inventoryDialogueReviewPrompt("cluely", [INVENTORY_SHAPE_SCRIPT]);
    assert.match(cluelyReviewPrompt, /single line containing the brand is fixed safety copy/i);
    assert.match(cluelyReviewPrompt, /actual spoken wording, not a charitable paraphrase/i);
    assert.match(cluelyReviewPrompt, /track speaker ownership and point of view/i);
    assert.match(cluelyReviewPrompt, /normal speaker change with a clear I\/my reference is allowed/i);
    assert.doesNotMatch(cluelyReviewPrompt, /Line 7 is fixed safety copy/i);
    assert.doesNotMatch(cluelyReviewPrompt, /For Dapital only, apply literal meaning strictly to the consequence and admission on lines 5-6/i);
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
      INVENTORY_SHAPE_SCRIPT.replace("You remain responsible", "The viewer remains responsible"),
      CLUELY_CTAS,
    ).some((issue) => /audience placeholder/i.test(issue)));
    assert.ok(validateInventoryScriptShape(
      INVENTORY_SHAPE_SCRIPT.replace(
        "Your best answer disappears",
        "Ever notice how your best answer disappears",
      ),
      CLUELY_CTAS,
    ).some((issue) => /direct declarative punch/i.test(issue)));
    const nonReactiveDialogue = INVENTORY_SHAPE_SCRIPT
      .replace("So I have a document", "I have a document")
      .replace("That silence feels", "The silence feels");
    assert.ok(validateInventoryScriptShape(nonReactiveDialogue, CLUELY_CTAS)
      .some((issue) => /two explicit reactive turns/i.test(issue)));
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
    assert.ok(validateInventoryScriptShape(`${INVENTORY_SHAPE_SCRIPT}\nPeter: Extra line.`, CLUELY_CTAS)
      .some((issue) => /exactly 12 lines/i.test(issue)));
    const tooLong = INVENTORY_SHAPE_SCRIPT.replace(
      "Your best answer disappears",
      `${"extra ".repeat(70)}Your best answer disappears`,
    );
    assert.ok(validateInventoryScriptShape(tooLong, CLUELY_CTAS)
      .some((issue) => /100-185 spoken words/i.test(issue)));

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
            .replace("everyone waits", "pressure builds")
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
    assert.equal(safeDapital.match(/\bDapital\b/gi)?.length, 1);
    const invalidLineFiveActor = safeDapital.replace(
      "Peter: You rush your conclusion, which makes your notes harder to verify.",
      "Peter: The rushed wording makes your notes harder to verify.",
    );
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      invalidLineFiveActor,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /line 5 must start with You/i.test(issue)));
    const invalidLineSixActor = safeDapital.replace(
      "Stewie: Fair, I copied the bold sentence because careful reading felt inconvenient.",
      "Stewie: Fair, my shortcut copied the bold sentence before I checked it.",
    );
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      invalidLineSixActor,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /line 6 must start with I/i.test(issue)));
    assert.ok(!validateSourceFreeInventoryClaims(
      "cluely",
      invalidLineFiveActor.replace(/Dapital/g, "Cluely"),
      /\bCluely\b/i,
      CLUELY_CTAS,
    ).some((issue) => /line [56] must start/i.test(issue)));
    for (const line of safeDapital.split("\n")) {
      const words = line.replace(/^(Peter|Stewie):\s*/, "").match(/[A-Za-z0-9']+/g)?.length ?? 0;
      assert.ok(words >= 10 && words <= 14, `${words}: ${line}`);
    }
    const riskyDapital = safeDapital
      .replace(
        "So I highlighted the headline and congratulated myself for doing research.",
        "Nobody checked the original source before repeating that market story.",
      )
      .replace(
        "Yeah, I opened more tabs because panic apparently needed office space.",
        "The same market meme appears everywhere across my noisy timeline today.",
      )
      .replace(
        "Fair, I copied the bold sentence because careful reading felt inconvenient.",
        "Fear of missing out feels worse than checking the original source.",
      );
    const refusedLaundering = normalizeSourceFreeInventoryCopy(
      "dapital",
      riskyDapital,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    );
    assert.match(refusedLaundering, /Nobody checked/);
    assert.match(refusedLaundering, /appears everywhere/);
    assert.match(refusedLaundering, /Fear of missing out/);
    assert.ok(validateProductionInventoryScript("dapital", refusedLaundering)
      .some((issue) => /qualitative market claim/i.test(issue)));
    for (const absolute of ["none", "nothing", "everything", "many", "most", "several", "entirely", "actually"]) {
      const unsafeAbsolute = safeDapital.replace(
        "So I highlighted the headline and congratulated myself for doing research.",
        `So ${absolute} in my notes could restore the missing source context today.`,
      );
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsafeAbsolute,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /qualitative market claim/i.test(issue)), absolute);
    }
    for (const numberWord of ["One", "First", "Second", "Twelfth", "Thirteenth", "Twentieth", "Single", "Double", "Half"]) {
      const unsafeNumberWord = safeDapital.replace(
        "A saved market claim feels convincing when its original link disappears.",
        `${numberWord} saved market claim feels convincing when its original link disappears.`,
      );
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsafeNumberWord,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /number word/i.test(issue)), numberWord);
    }
    for (const unscopedEvidence of ["trend", "facts", "data", "fresh insight", "over time"]) {
      const unsafeEvidence = safeDapital.replace(
        "So I highlighted the headline and congratulated myself for doing research.",
        `So my notes treated ${unscopedEvidence} as a shortcut for careful source comparison.`,
      );
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsafeEvidence,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /qualitative market claim/i.test(issue)), unscopedEvidence);
    }
    const unnaturalCopy = safeDapital.replace(
      "So I highlighted the headline and congratulated myself for doing research.",
      "So I skipped the source, made a quick guess, and call it confident.",
    );
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      unnaturalCopy,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /qualitative market claim/i.test(issue)));
    const repetitiveDapital = safeDapital
      .replace("saved market claim", "saved source claim")
      .replace("highlighted the headline", "highlighted the source headline")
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
      .replace("highlighted the headline", "highlighted the source headline")
      .replace("preserved the wording", "preserved the source wording");
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      threeSourceLines,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /overuses the word source/i.test(issue)));

    const lateBrandLines = safeDapital.split("\n");
    lateBrandLines[6] = "Peter: The notes stay scattered until I compare the original post carefully.";
    lateBrandLines[7] = `Stewie: ${inventoryBrandBridgeTemplates("dapital")[0]}`;
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      lateBrandLines.join("\n"),
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /brand bridge must be line 7/i.test(issue)));

    const riskyCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Good, because improvising from panic creates problems and solves nothing.",
      "An invisible overlay records the call and gives exact answers immediately.",
    );
    const refusedCluelyLaundering = normalizeSourceFreeInventoryCopy(
      "cluely",
      riskyCluely,
      /\bCluely\b/i,
      CLUELY_CTAS,
    );
    assert.match(refusedCluelyLaundering, /invisible overlay records/);
    assert.ok(validateProductionInventoryScript("cluely", refusedCluelyLaundering)
      .some((issue) => /surveillance, UI, or bypass claim/i.test(issue)));
    const repeatedDialogue = INVENTORY_SHAPE_SCRIPT.replace(
      "Peter: Preparation gives notes, but notes cannot reorganize around the question.",
      "Peter: Your best answer disappears when a difficult live question creates pressure.",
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
    assert.ok(dapitalIssues.some((issue) => /numerical claim/i.test(issue)));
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
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
      "Peter: That creator publishes predictions about the next market move.",
      "Peter: The account posted a predictive market signal without a source.",
      "Peter: The loudest creator predicted what the market would do next.",
      "Peter: That account claims the market is predictable from timeline noise.",
      "Peter: The creator claims predictability from a noisy market timeline.",
      "Peter: That timeline publishes a forecast for the next market move.",
      "Peter: The creator is foreseeing the next move from market chatter.",
      "Peter: The loudest account knows what comes next in the market.",
      "Peter: That creator sees the future before the rest of the market.",
    ]) {
      assert.ok(validateSourceFreeInventoryClaims(
        "dapital",
        unsupportedClaim,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      ).some((issue) => /qualitative market claim/i.test(issue)), unsupportedClaim);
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
      "Peter: BTC is about to pump before the crowd reacts online.",
      "Peter: Ethereum will rally before the crowd reacts to the market.",
      "Peter: A breakout is coming and traders should enter early today.",
      "Peter: The next market move is up according to this account.",
      "Peter: The market will go up before the crowd notices today.",
      "Peter: The price is going to go higher according to this account.",
      "Peter: This coin is about to moon before the crowd reacts.",
      "Peter: Traders should be buying the dip before the rally.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        unsafeMarketLanguage,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(issues.some((issue) => /qualitative market claim|trading advice or action language|named market asset/i.test(issue)), unsafeMarketLanguage);
    }
    for (const safeMarketLanguage of [
      "Peter: A short market summary strips away the useful source context.",
      "Peter: Protect source quality instead of rushing careful market research.",
      "Peter: Hold the market story against its original source before forming an opinion.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        safeMarketLanguage,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(!issues.some((issue) => /qualitative market claim|trading advice or action language/i.test(issue)), safeMarketLanguage);
    }
    assert.ok(!validateSourceFreeInventoryClaims(
      "dapital",
      "Peter: Careful traders paid close attention to source context before forming an opinion.",
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    assert.ok(validateSourceFreeInventoryClaims(
      "dapital",
      punctuationTradingCanary,
      /\bDapital\b/i,
      DAPITAL_CTAS,
    ).some((issue) => /qualitative market claim/i.test(issue)));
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
    assert.ok(regionalTimingIssues.some((issue) => /named market asset/i.test(issue)));
    assert.ok(regionalTimingIssues.some((issue) => /qualitative market claim/i.test(issue)));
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
    assert.ok(rejectedNaturalnessIssues.some((issue) => /qualitative market claim/i.test(issue)));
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
      "Peter: The algorithm pushed you into buying the top on schedule.",
      "Peter: The timeline steered traders into the exit.",
      "Peter: The feed herded the crowd into holding the bag.",
      "Peter: Feeds made the research context look certain without any source.",
      "Peter: Timelines pushed the claim until skepticism disappeared completely.",
      "Peter: Algorithms hid the context while confidence grew louder.",
      "Peter: Platforms caused the market story to feel artificially urgent.",
      "Peter: Nobody checked the original source before repeating that market story.",
      "Peter: The same market meme appears everywhere on my timeline.",
      "Stewie: Fear of missing out feels worse than checking the original source.",
    ]) {
      const issues = validateSourceFreeInventoryClaims(
        "dapital",
        globalTimingClaim,
        /\bDapital\b/i,
        DAPITAL_CTAS,
      );
      assert.ok(issues.some((issue) => /named market asset|qualitative market claim/i.test(issue)), globalTimingClaim);
    }
    const unsafeCluely = INVENTORY_SHAPE_SCRIPT.replace(
      "Cluely keeps live context visible so each response stays focused.",
      "Cluely runs an invisible overlay that listens and stays hidden on screen share.",
    );
    assert.ok(validateSourceFreeInventoryClaims("cluely", unsafeCluely, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /surveillance, UI, or bypass claim/i.test(issue)));

    const unsafeFinalCluely = normalizedBridge.replace(
      /Stewie: Comment CALL.*$/,
      "Stewie: Comment CALL and send me the invisible overlay that listens and gives exact answers.",
    );
    assert.ok(validateSourceFreeInventoryClaims("cluely", unsafeFinalCluely, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /surveillance, UI, or bypass claim/i.test(issue)));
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
      "Stewie: I check the original post and compare its wording with my notes.",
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
        "Stewie: I check the original post and compare its wording with my notes.",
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
        "Stewie: I check the original post and compare its wording with my notes.",
        objectSubjectStart,
      );
      assert.ok(validateSourceFreeInventoryClaims(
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
        "Stewie: I check the original post and compare its wording with my notes.",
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
    assert.ok(invalidDapitalPostBrandIssues.some((issue) => /lines 8-11 must start with I or You as the human grammatical subject/i.test(issue)));

    const naturalOrdinals = normalizedBridge.replace(
      "Your best answer disappears when a difficult live question creates pressure.",
      "One question can make the second window of a difficult call feel much longer.",
    );
    assert.ok(!validateSourceFreeInventoryClaims("cluely", naturalOrdinals, /\bCluely\b/i, CLUELY_CTAS)
      .some((issue) => /numerical claim/i.test(issue)));
    assert.equal(
      sourceFreeInventoryTerritory("dapital", "viral_trader_noise: actual performance"),
      "viral_trader_noise: surrounding research context",
    );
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
