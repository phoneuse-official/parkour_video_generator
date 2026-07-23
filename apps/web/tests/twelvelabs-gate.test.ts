import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  isTwelveLabsConfigured,
  resolveTwelveLabsAnalyzeUrl,
  resolveTwelveLabsApiVersion,
  resolveTwelveLabsBaseUrl,
  resolveTwelveLabsGateConfig,
} from "../lib/_node/twelveLabsConfig";
import { parseAnalyzeJson, TwelveLabsError } from "../lib/_node/twelveLabsClient";
import { compileBeatTimelineFromSegments } from "../lib/beatTimeline";
import {
  buildGatePrompt,
  coerceGateReport,
  evaluateTwelveLabsGate,
  runTwelveLabsFinalGate,
  twelveLabsGateSidecarPath,
} from "../lib/twelveLabsFinalGate";
import type { MainCompositionInputProps, TwelveLabsGateReport } from "../lib/types";

function sampleProps(): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: null,
    segments: [
      {
        id: "seg-1",
        lineNumber: 0,
        text: "English Twitter is always late to the move.",
        speaker: "Peter",
        audioUrl: "/generated/audio/a.mp3",
        durationInFrames: 90,
        broll: null,
        words: [],
        captionGroups: [],
      },
      {
        id: "seg-2",
        lineNumber: 1,
        text: "Dapital ranks traders by real performance.",
        speaker: "Stewie",
        audioUrl: "/generated/audio/b.mp3",
        durationInFrames: 150,
        broll: null,
        words: [],
        captionGroups: [],
      },
    ],
  };
}

describe("twelve labs config", () => {
  it("defaults and trims the base url and version", () => {
    assert.equal(resolveTwelveLabsBaseUrl({}), "https://api.twelvelabs.io");
    assert.equal(
      resolveTwelveLabsBaseUrl({ TWELVELABS_API_BASE: "https://gw.example.com/" }),
      "https://gw.example.com",
    );
    assert.equal(resolveTwelveLabsApiVersion({}), "v1.3");
    assert.equal(resolveTwelveLabsApiVersion({ TWELVELABS_API_VERSION: "/v1.4/" }), "v1.4");
    assert.equal(
      resolveTwelveLabsAnalyzeUrl({ TWELVELABS_API_BASE: "https://gw.example.com/" }),
      "https://gw.example.com/v1.3/analyze",
    );
  });

  it("reports configuration only when an api key is present", () => {
    assert.equal(isTwelveLabsConfigured({}), false);
    assert.equal(isTwelveLabsConfigured({ TWELVELABS_API_KEY: "  " }), false);
    assert.equal(isTwelveLabsConfigured({ TWELVELABS_API_KEY: "tlk_x" }), true);
  });

  it("resolves gate config with defaults, overrides, and clamping", () => {
    const defaults = resolveTwelveLabsGateConfig({});
    assert.equal(defaults.model, "pegasus1.5");
    assert.equal(defaults.mode, "observe");
    assert.equal(defaults.minScore, 85);
    assert.equal(defaults.dailyAnalyzeBudget, 60);

    const custom = resolveTwelveLabsGateConfig({
      TWELVELABS_GATE_MODEL: "pegasus1.2",
      TWELVELABS_GATE_MODE: "ENFORCE",
      TWELVELABS_GATE_MIN_SCORE: "250",
      TWELVELABS_DAILY_ANALYZE_BUDGET: "-5",
    });
    assert.equal(custom.model, "pegasus1.2");
    assert.equal(custom.mode, "enforce");
    assert.equal(custom.minScore, 100);
    assert.equal(custom.dailyAnalyzeBudget, 0);
  });
});

describe("analyze json parsing", () => {
  it("parses plain, fenced, and prose-wrapped json", () => {
    assert.deepEqual(parseAnalyzeJson('{"a":1}'), { a: 1 });
    assert.deepEqual(parseAnalyzeJson('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseAnalyzeJson('Here is the report: {"a":1}'), { a: 1 });
    assert.deepEqual(parseAnalyzeJson('{"a":1} Hope this helps!'), { a: 1 });
  });

  it("throws a typed parse error on non-json output", () => {
    assert.throws(() => parseAnalyzeJson("the video looks fine"), (error: unknown) => {
      return error instanceof TwelveLabsError && error.kind === "parse";
    });
  });
});

describe("gate prompt", () => {
  it("includes per-line time windows and the brand", () => {
    const prompt = buildGatePrompt({ companyId: "dapital", props: sampleProps() });
    assert.match(prompt, /"dapital"/);
    assert.match(prompt, /L0 \[0\.0-3\.0s\] Peter/);
    assert.match(prompt, /L1 \[3\.0-8\.0s\] Stewie/);
    assert.match(prompt, /JSON only/);
  });

  // Operator hard rule: the gameplay retention background must NEVER be
  // graded as content. Enforce mode is only allowed to exist while every
  // one of these exemption clauses survives in the prompt — if a prompt
  // edit drops one, this test must fail before any video gets blocked
  // for its background.
  it("stays under the Pegasus token limit even for very long scripts", () => {
    const props = sampleProps();
    const longSegments = Array.from({ length: 60 }, (_, i) => ({
      ...props.segments[i % props.segments.length],
      lineNumber: i,
      text: `This is a deliberately verbose narration line number ${i} packed with numbers like 12,345 dollars and 67.8 percent and long trailing clauses that keep going. `.repeat(3),
    }));
    const prompt = buildGatePrompt({ companyId: "dapital", props: { ...props, segments: longSegments as never } });
    assert.ok(prompt.length / 3.0 <= 1850, `estimated tokens ${Math.ceil(prompt.length / 3.0)} exceed limit`);
    assert.match(prompt, /COMPLETELY IGNORE the/);
  });

  it("always carries the gameplay-background exemption clauses", () => {
    const prompt = buildGatePrompt({ companyId: "dapital", props: sampleProps() });
    assert.match(prompt, /COMPLETELY IGNORE the/);
    assert.match(prompt, /gameplay background when judging content/i);
    assert.match(prompt, /never grade the gameplay background as if it were the evidence/i);
    assert.match(prompt, /gameplay background is exempt/i);
    assert.match(prompt, /flag them as generic_visual or broll_mismatch for being memes/i);
  });

  it("reviews every beat while applying the correct visual evidence burden", () => {
    const props = sampleProps();
    props.beatTimeline = compileBeatTimelineFromSegments([
      { lineNumber: 1, speaker: "Peter", text: "Exactly. I trusted the caption and skipped the link." },
      { lineNumber: 2, speaker: "Stewie", text: "Cluely keeps relevant live context organized while I answer." },
      { lineNumber: 3, speaker: "Peter", text: "The overlay stays hidden on screen share." },
      { lineNumber: 4, speaker: "Stewie", text: "Conversion improved by 20 percent." },
      { lineNumber: 5, speaker: "Peter", text: "Search Cluely for the checklist." },
    ], { appendCta: false });

    const prompt = buildGatePrompt({ companyId: "cluely", props });
    assert.match(prompt, /expectation:semantic[^\n]*Exactly\. I trusted/i);
    assert.match(prompt, /expectation:official_product[^\n]*Cluely keeps relevant live context/i);
    assert.match(prompt, /expectation:official_product[^\n]*overlay stays hidden on screen share/i);
    assert.match(prompt, /expectation:literal_source[^\n]*20 percent/i);
    assert.match(prompt, /expectation:cta[^\n]*Search Cluely/i);
    assert.match(prompt, /evaluate EVERY non-empty beat/i);
    assert.match(prompt, /semantic beats, flag unrelated or mistimed visuals without demanding a source card/i);
    assert.match(prompt, /official_product beats, require authorized official product material/i);
    assert.match(prompt, /literal_source beats, require literal evidence for the exact claim/i);
  });

  it("does not require CTAs for non-ad growth explainers", () => {
    const prompt = buildGatePrompt({
      companyId: "interviewcoder",
      props: { ...sampleProps(), companyId: "interviewcoder", scriptMode: "technical_explainer" },
    });
    assert.match(prompt, /non-ad educational Growth content/i);
    assert.match(prompt, /never report cta_missing/i);
    assert.match(prompt, /account warming, not an ad/i);
    assert.match(prompt, /standalone knowledge, tips, news context, or practical explanation/i);
    assert.match(prompt, /evidence or a hybrid evidence overlay/i);
    assert.doesNotMatch(prompt, /Is there a call to action near the end/i);
  });

  it("names every overlay panel so gameplay can't be misattributed to it", () => {
    const props = sampleProps();
    props.segments[1] = {
      ...props.segments[1],
      broll: {
        url: "/generated/broll/x.mp4",
        startFrame: 30,
        endFrame: 120,
        source: "manual",
        mediaType: "video",
        title: "official Cluely reveal ad (first mention)",
        query: "q",
        anchorPhrase: null,
      } as never,
    };
    const prompt = buildGatePrompt({ companyId: "cluely", props });
    assert.match(prompt, /OVERLAY PANEL SCHEDULE/);
    assert.match(prompt, /\[4\.0-7\.0s\] official Cluely reveal ad/);
    assert.match(prompt, /NEVER describe gameplay as 'the/);
    assert.match(prompt, /operator-approved brand evidence/);
  });
});

describe("gate report coercion", () => {
  const windows = [
    { lineNumber: 0, startSec: 0, endSec: 3 },
    { lineNumber: 1, startSec: 3, endSec: 8 },
  ];

  it("coerces a well-formed response and maps line numbers", () => {
    const report = coerceGateReport(
      {
        publish_score: 78,
        decision: "repair",
        summary: "Mostly good.",
        issues: [
          {
            start_sec: 4.2,
            end_sec: 6.8,
            type: "broll_mismatch",
            severity: "high",
            evidence: "Narration mentions rankings, visual shows a generic chart.",
            suggested_action: "replace_broll",
          },
        ],
        checks: {
          hook_clear_in_2s: true,
          script_matches_visuals: false,
          captions_readable: true,
          cta_visible: true,
          brand_safe: true,
          music_not_overpowering: true,
          background_not_distracting: true,
          looks_publish_ready: false,
        },
      },
      windows,
    );
    assert.equal(report.publishScore, 78);
    assert.equal(report.decision, "repair");
    assert.equal(report.issues[0].lineNumber, 1);
    assert.equal(report.checks?.scriptMatchesVisuals, false);
  });

  it("drops issues whose evidence describes gameplay content (background misattribution)", () => {
    const report = coerceGateReport(
      {
        publish_score: 45,
        decision: "fail",
        issues: [
          { start_sec: 25, end_sec: 28, type: "broll_mismatch", severity: "high", evidence: "the overlay shows a yellow car drifting, unrelated to the claim" },
          { start_sec: 30, end_sec: 33, type: "broll_mismatch", severity: "high", evidence: "overlay shows a snowboarder falling with no coaching visual" },
          { start_sec: 39, end_sec: 42, type: "broll_mismatch", severity: "high", evidence: "overlay shows a tennis ball rolling" },
          { start_sec: 4, end_sec: 6, type: "broll_mismatch", severity: "high", evidence: "Narration mentions rankings, visual shows a generic chart." },
        ],
      },
      windows,
    );
    assert.equal(report.issues.length, 1);
    assert.match(report.issues[0].evidence, /generic chart/);
  });

  it("drops authorization-doubt issues inside official panel windows only", () => {
    // The composition binding proves the official panels deterministically;
    // Pegasus calling that material a "generic mockup ... no indication it is
    // authorized" is a known false positive. The same wording OUTSIDE an
    // official window must survive.
    const doubt = "The overlay shows a generic mobile app UI mockup with 'Main Account' and 'Holdings'; " +
      "there is no indication it is an authorized Dapital capture.";
    const report = coerceGateReport(
      {
        publish_score: 75,
        decision: "repair",
        issues: [
          { start_sec: 26.5, end_sec: 29.2, type: "brand_mismatch", severity: "high", evidence: doubt },
          { start_sec: 10, end_sec: 12, type: "brand_mismatch", severity: "high", evidence: doubt },
        ],
      },
      windows,
      [{ startSec: 26.5, endSec: 29.3 }],
    );
    assert.equal(report.issues.length, 1);
    assert.equal(report.issues[0].startSec, 10);
  });

  it("degrades unknown enums and bad numbers conservatively", () => {
    const report = coerceGateReport(
      {
        publish_score: "not-a-number",
        decision: "maybe",
        issues: [
          {
            start_sec: -2,
            end_sec: "x",
            type: "weird_new_type",
            severity: "catastrophic",
            evidence: 42,
            suggested_action: "panic",
          },
        ],
      },
      windows,
    );
    assert.equal(report.publishScore, 0);
    assert.equal(report.decision, "repair");
    assert.equal(report.issues[0].type, "other");
    assert.equal(report.issues[0].severity, "medium");
    assert.equal(report.issues[0].suggestedAction, "manual_review");
    assert.equal(report.issues[0].startSec, 0);
  });
});

describe("gate evaluation", () => {
  const completed = (overrides: Partial<TwelveLabsGateReport>): TwelveLabsGateReport => ({
    status: "completed",
    publishScore: 90,
    decision: "pass",
    issues: [],
    ...overrides,
  });
  const observe = { model: "pegasus1.5", mode: "observe" as const, minScore: 85, dailyAnalyzeBudget: 60 };
  const enforce = { ...observe, mode: "enforce" as const };

  it("never vetoes in observe mode", () => {
    const result = evaluateTwelveLabsGate(completed({ decision: "fail", publishScore: 10 }), observe);
    assert.equal(result.veto, false);
    assert.ok(result.notes.some((note) => note.includes("fail")));
  });

  it("vetoes in enforce mode only on a (double-confirmed) fail decision", () => {
    // Calibration: single-run scores swing ±30 and most healthy videos land
    // on "repair" — low score / high issues must surface as notes, never veto.
    assert.equal(evaluateTwelveLabsGate(completed({}), enforce).veto, false);
    assert.equal(evaluateTwelveLabsGate(completed({ decision: "fail" }), enforce).veto, true);
    assert.equal(evaluateTwelveLabsGate(completed({ publishScore: 40 }), enforce).veto, false);
    assert.equal(evaluateTwelveLabsGate(completed({ decision: "repair", publishScore: 45 }), enforce).veto, false);
    assert.equal(
      evaluateTwelveLabsGate(
        completed({
          issues: [
            {
              startSec: 1,
              endSec: 2,
              type: "broll_mismatch",
              severity: "high",
              evidence: "x",
              suggestedAction: "replace_broll",
            },
          ],
        }),
        enforce,
      ).veto,
      false,
    );
    const noted = evaluateTwelveLabsGate(completed({ decision: "repair", publishScore: 45 }), enforce);
    assert.ok(noted.notes.length >= 1, "repair verdicts must still surface notes for the review queue");
  });

  it("never vetoes and annotates when the gate did not run", () => {
    const result = evaluateTwelveLabsGate({ status: "not_run", reason: "daily_budget_exhausted", issues: [] }, enforce);
    assert.equal(result.veto, false);
    assert.ok(result.notes[0].includes("daily_budget_exhausted"));
    assert.deepEqual(
      evaluateTwelveLabsGate({ status: "not_run", reason: "not_configured", issues: [] }, enforce).notes,
      [],
    );
  });
});

describe("gate runner", () => {
  const budgetKey = "TWELVELABS_DAILY_ANALYZE_BUDGET";
  const usageFileKey = "TWELVELABS_USAGE_FILE";
  afterEach(() => {
    delete process.env[budgetKey];
    delete process.env[usageFileKey];
  });

  async function isolatedUsageFile(): Promise<void> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-usage-"));
    process.env[usageFileKey] = path.join(dir, "usage.json");
  }

  it("returns not_run without deps in a test runtime", async () => {
    const report = await runTwelveLabsFinalGate({ companyId: "dapital", variantId: "tl-test-none" });
    assert.equal(report.status, "not_run");
  });

  it("analyzes via injected deps, persists a sidecar, and caches by hash", async () => {
    process.env[budgetKey] = "10000";
    await isolatedUsageFile();
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-gate-test-"));
    const videoPath = path.join(dir, "video.mp4");
    await writeFile(videoPath, Buffer.alloc(4096, 7));

    let analyzeCalls = 0;
    const deps = {
      buildProxy: async () => ({ base64: "AAAA", proxyBytes: 3 }),
      analyze: async () => {
        analyzeCalls += 1;
        return {
          data: {
            publish_score: 91,
            decision: "pass",
            summary: "Ready.",
            issues: [],
            checks: {
              hook_clear_in_2s: true,
              script_matches_visuals: true,
              captions_readable: true,
              cta_visible: true,
              brand_safe: true,
              music_not_overpowering: true,
              background_not_distracting: true,
              looks_publish_ready: true,
            },
          },
          rawText: "{}",
        };
      },
    };

    const first = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-cache",
      videoPath,
      inputProps: sampleProps(),
      deps,
    });
    assert.equal(first.status, "completed");
    assert.equal(first.publishScore, 91);
    assert.equal(first.meta?.videoDurationSec, 8);
    assert.equal(analyzeCalls, 1);

    const sidecar = JSON.parse(
      await readFile(twelveLabsGateSidecarPath(videoPath), "utf8"),
    ) as TwelveLabsGateReport;
    assert.equal(sidecar.status, "completed");

    const second = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-cache",
      videoPath,
      inputProps: sampleProps(),
      deps,
    });
    assert.equal(second.status, "completed");
    assert.equal(analyzeCalls, 1, "cached sidecar must prevent a second paid analyze call");
  });

  it("keeps observational samples out of the publish-authority sidecar", async () => {
    process.env[budgetKey] = "10000";
    await isolatedUsageFile();
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-gate-sample-"));
    const videoPath = path.join(dir, "video.mp4");
    const sampleSidecarPath = path.join(dir, "video.twelvelabs-sample.json");
    await writeFile(videoPath, Buffer.alloc(4096, 8));

    const report = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-sample",
      videoPath,
      inputProps: sampleProps(),
      outputSidecarPath: sampleSidecarPath,
      force: true,
      deps: {
        buildProxy: async () => ({ base64: "AAAA", proxyBytes: 3 }),
        analyze: async () => ({
          data: {
            publish_score: 82,
            decision: "pass",
            summary: "Sample only.",
            issues: [],
            checks: {
              hook_clear_in_2s: true,
              script_matches_visuals: true,
              captions_readable: true,
              cta_visible: true,
              brand_safe: true,
              music_not_overpowering: true,
              background_not_distracting: true,
              looks_publish_ready: true,
            },
          },
          rawText: "{}",
        }),
      },
    });

    assert.equal(report.status, "completed");
    assert.equal(
      (JSON.parse(await readFile(sampleSidecarPath, "utf8")) as TwelveLabsGateReport).publishScore,
      82,
    );
    await assert.rejects(readFile(twelveLabsGateSidecarPath(videoPath), "utf8"), /ENOENT/);
  });

  it("ignores CTA-only issues for non-ad growth explainers", async () => {
    process.env[budgetKey] = "10000";
    await isolatedUsageFile();
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-gate-growth-cta-"));
    const videoPath = path.join(dir, "video.mp4");
    await writeFile(videoPath, Buffer.alloc(4096, 7));

    const report = await runTwelveLabsFinalGate({
      companyId: "interviewcoder",
      variantId: "tl-test-growth-cta",
      videoPath,
      inputProps: { ...sampleProps(), companyId: "interviewcoder", scriptMode: "technical_explainer" },
      deps: {
        buildProxy: async () => ({ base64: "AAAA", proxyBytes: 3 }),
        analyze: async () => ({
          data: {
            publish_score: 88,
            decision: "fail",
            summary: "No CTA is visible.",
            issues: [
              {
                start_sec: 40,
                end_sec: 45,
                type: "cta_missing",
                severity: "high",
                evidence: "The ending has no CTA.",
                suggested_action: "manual_review",
              },
            ],
            checks: {
              hook_clear_in_2s: true,
              script_matches_visuals: true,
              captions_readable: true,
              cta_visible: false,
              brand_safe: true,
              music_not_overpowering: true,
              background_not_distracting: true,
              looks_publish_ready: true,
            },
          },
          rawText: "{}",
        }),
      },
    });

    assert.equal(report.status, "completed");
    assert.equal(report.decision, "pass");
    assert.deepEqual(report.issues, []);
    assert.equal(report.checks?.ctaVisible, true);
  });

  it("skips analysis when the daily budget is exhausted", async () => {
    process.env[budgetKey] = "0";
    await isolatedUsageFile();
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-gate-budget-"));
    const videoPath = path.join(dir, "video.mp4");
    await writeFile(videoPath, Buffer.alloc(4096, 7));
    const report = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-budget",
      videoPath,
      inputProps: sampleProps(),
      deps: {
        buildProxy: async () => ({ base64: "AAAA", proxyBytes: 3 }),
        analyze: async () => {
          throw new Error("must not be called");
        },
      },
    });
    assert.equal(report.status, "not_run");
    assert.equal(report.reason, "daily_budget_exhausted");
  });

  it("records api failures as error reports without caching them", async () => {
    process.env[budgetKey] = "10000";
    await isolatedUsageFile();
    const dir = await mkdtemp(path.join(os.tmpdir(), "tl-gate-error-"));
    const videoPath = path.join(dir, "video.mp4");
    await writeFile(videoPath, Buffer.alloc(4096, 7));
    let analyzeCalls = 0;
    const deps = {
      buildProxy: async () => ({ base64: "AAAA", proxyBytes: 3 }),
      analyze: async () => {
        analyzeCalls += 1;
        throw new TwelveLabsError("http", "boom", 500);
      },
    };
    const first = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-error",
      videoPath,
      inputProps: sampleProps(),
      deps,
    });
    assert.equal(first.status, "error");
    assert.match(first.reason ?? "", /boom/);

    const second = await runTwelveLabsFinalGate({
      companyId: "dapital",
      variantId: "tl-test-error",
      videoPath,
      inputProps: sampleProps(),
      deps,
    });
    assert.equal(second.status, "error");
    assert.equal(analyzeCalls, 2, "error sidecars must not be treated as cache hits");
  });
});
