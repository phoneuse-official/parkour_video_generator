/**
 * harvest-topic-cards — nutritious-front-content harvester + distiller
 * (PARKOURFORGE_TOPIC_CARDS lane, component A).
 *
 * Standalone by design: nothing in the legacy pipeline imports or invokes
 * this script, so flag-off behavior stays byte-identical. Running it only
 * writes inert card JSON + ledger + proof assets; consumption is gated
 * separately inside script generation.
 *
 * Per company: fetch hot-news sources (10s timeout, 1 retry, 90s wall
 * budget; any single-source failure warns and continues) -> freshness
 * filter -> 7-day ledger dedup -> deterministic pre-score (freshness *
 * magnitude * nicheFit) -> top-12 into ONE structured-output LLM call that
 * ranks meme-ability and fills the four hooks (curiosity / comedy /
 * mechanism / closer) -> deterministic post-check (numbers must cite fact
 * receipts, hard floor) -> Playwright source screenshots ingested as
 * proof_source manifest clips (failure degrades that fact to text_only) ->
 * atomic card write + ledger append.
 *
 *   npm run topics:harvest -- --company=dapital
 *   npm run topics:harvest -- --company=all --skip-screenshots
 *   npm run topics:harvest -- --dry-run          # harvest + rank only
 *
 * Best-effort contract with the scheduler tick: operational failures
 * (sources down, LLM failure, screenshot failure) warn and exit 0. Only
 * usage errors exit nonzero.
 */
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { openaiStructuredOutput } from "@/lib/openai";
import { writeExclusiveSupplyTextAtomic } from "@/lib/exclusiveSupplyTransaction";
import {
  topicCardFilePath,
  topicCardsRuntimeDir,
  utcDateKey,
  validateTopicCardFile,
  type TopicCompanyId,
} from "@/lib/topicCards/topicCardSchema";
import { harvestCompanyCandidates } from "@/lib/topicCards/topicHarvest";
import {
  buildDistillPrompt,
  buildTopicCardFile,
  buildTopicFidelityReviewPrompt,
  deterministicTopicPostCheck,
  distillTopicsResponseSchema,
  rankCandidatesForDistillation,
  topicFidelityReviewResponseSchema,
  topicLlmTimeoutMs,
  validateDistillTopicsResponse,
  validateTopicFidelityReviewResponse,
  DISTILL_TEMPERATURE,
  type AcceptedTopic,
  type FactProofResolution,
} from "@/lib/topicCards/topicDistill";
import {
  appendTopicLedgerEntries,
  readTopicLedger,
  topicLedgerPath,
  writeTopicLedger,
  type TopicLedgerEntry,
} from "@/lib/topicCards/topicLedger";
import {
  ingestProofScreenshot,
  proofPageSupportsFact,
} from "@/lib/topicCards/topicProofAssets";

function argValue(args: string[], flag: string): string | undefined {
  const prefixed = args.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  const index = args.indexOf(flag);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith("--")) return args[index + 1];
  return undefined;
}

const SCREENSHOT_NAV_TIMEOUT_MS = 15_000;
const SCREENSHOT_VIEWPORT = { width: 1_440, height: 2_200 };

type ScreenshotCapture = {
  capture(url: string): Promise<{ png: Buffer; pageText: string } | null>;
  close(): Promise<void>;
};

/** Playwright chromium via the repo-root devDependency lane; unavailability
 * degrades every fact to text_only instead of failing the harvest. */
async function createScreenshotCapture(): Promise<ScreenshotCapture | null> {
  let chromium: { launch(options: { headless: boolean }): Promise<unknown> } | undefined;
  for (const moduleName of ["playwright", "@playwright/test"]) {
    try {
      const imported = (await import(moduleName)) as { chromium?: typeof chromium };
      if (imported.chromium) {
        chromium = imported.chromium;
        break;
      }
    } catch {
      // Try the next module id.
    }
  }
  if (!chromium) return null;
  let browser: {
    newPage(options: { viewport: typeof SCREENSHOT_VIEWPORT }): Promise<{
      goto(url: string, options: { timeout: number; waitUntil: string }): Promise<unknown>;
      waitForTimeout(ms: number): Promise<void>;
      title(): Promise<string>;
      locator(selector: string): { innerText(options: { timeout: number }): Promise<string> };
      screenshot(options: { type: "png" }): Promise<Buffer>;
      close(): Promise<void>;
    }>;
    close(): Promise<void>;
  };
  try {
    browser = (await chromium.launch({ headless: true })) as typeof browser;
  } catch (error) {
    console.warn(`[topic-cards] chromium launch failed, receipts stay text_only: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  return {
    async capture(url: string): Promise<{ png: Buffer; pageText: string } | null> {
      let page: Awaited<ReturnType<typeof browser.newPage>> | undefined;
      try {
        page = await browser.newPage({ viewport: SCREENSHOT_VIEWPORT });
        await page.goto(url, { timeout: SCREENSHOT_NAV_TIMEOUT_MS, waitUntil: "domcontentloaded" });
        await page.waitForTimeout(1_500);
        const [png, title, bodyText] = await Promise.all([
          page.screenshot({ type: "png" }),
          page.title().catch(() => ""),
          page.locator("body").innerText({ timeout: 5_000 }).catch(() => ""),
        ]);
        return { png, pageText: `${title}\n${bodyText}`.slice(0, 100_000) };
      } catch {
        return null;
      } finally {
        await page?.close().catch(() => undefined);
      }
    },
    async close(): Promise<void> {
      await browser.close().catch(() => undefined);
    },
  };
}

async function resolveProofRoot(): Promise<string | null> {
  const root =
    process.env.PARKOURFORGE_TOPIC_PROOF_ROOT?.trim() ||
    process.env.DAPITAL_BROLL_LIBRARY_ROOT?.trim() ||
    "/Volumes/Mac SSD/ParkourForge/broll";
  try {
    const info = await stat(root);
    return info.isDirectory() ? root : null;
  } catch {
    return null;
  }
}

async function distillWithRetry(prompt: string, candidateCount: number): Promise<unknown> {
  const model = process.env.PARKOURFORGE_TOPIC_DISTILL_MODEL?.trim() ||
    process.env.OPENAI_SCRIPT_MODEL?.trim() ||
    process.env.OPENAI_STRUCTURED_MODEL?.trim() ||
    undefined;
  const request = () =>
    openaiStructuredOutput<unknown>({
      prompt,
      schemaName: "topic_card_distill",
      schema: distillTopicsResponseSchema(candidateCount),
      temperature: DISTILL_TEMPERATURE,
      maxOutputTokens: 4_000,
      timeoutMs: topicLlmTimeoutMs(),
      ...(model ? { model } : {}),
      // One paid request per attempt; the retry budget lives here, not in the
      // transport's internal fan-out.
      requestAttempts: 1,
    });
  try {
    return await request();
  } catch {
    return await request();
  }
}

async function reviewTopicFidelity(prompt: string, topicCount: number): Promise<unknown> {
  const model = process.env.PARKOURFORGE_TOPIC_FIDELITY_MODEL?.trim() ||
    process.env.PARKOURFORGE_TOPIC_DISTILL_MODEL?.trim() ||
    process.env.OPENAI_SCRIPT_MODEL?.trim() ||
    process.env.OPENAI_STRUCTURED_MODEL?.trim() ||
    undefined;
  return openaiStructuredOutput<unknown>({
    prompt,
    schemaName: "topic_card_fidelity",
    schema: topicFidelityReviewResponseSchema(topicCount),
    temperature: 0,
    maxOutputTokens: 3_000,
    ...(model ? { model } : {}),
    requestAttempts: 1,
    timeoutMs: topicLlmTimeoutMs(),
  });
}

async function harvestCompany(params: {
  companyId: TopicCompanyId;
  outDir: string;
  dryRun: boolean;
  skipScreenshots: boolean;
  screenshots: ScreenshotCapture | null;
  proofRoot: string | null;
}): Promise<void> {
  const { companyId } = params;
  const now = new Date();
  const harvest = await harvestCompanyCandidates({ companyId, now });
  for (const warning of harvest.warnings) console.warn(warning);
  if (harvest.succeededSources === 0) {
    console.warn(`[topic-cards] ${companyId}: zero sources succeeded; no card this run`);
    return;
  }
  const ledgerFile = topicLedgerPath(params.outDir);
  const ledger = await readTopicLedger(ledgerFile);
  const { selected, droppedAsDuplicates } = rankCandidatesForDistillation({
    companyId,
    candidates: harvest.candidates,
    ledger,
    now,
  });
  console.log(
    `[topic-cards] ${companyId}: ${harvest.candidates.length} fresh candidates from ` +
      `${harvest.succeededSources}/${harvest.totalSources} sources, ${droppedAsDuplicates} deduped, ${selected.length} into distillation`,
  );
  if (selected.length === 0) {
    console.warn(`[topic-cards] ${companyId}: no distillable candidates; no card this run`);
    return;
  }
  if (params.dryRun) {
    for (const { candidate, preScore } of selected) {
      console.log(`  ${preScore.toFixed(3)}  [${candidate.sourceId}] ${candidate.title}`);
    }
    return;
  }

  let raw: unknown;
  try {
    raw = await distillWithRetry(buildDistillPrompt({ companyId, selected }), selected.length);
  } catch (error) {
    console.warn(`[topic-cards] ${companyId}: distillation failed after retry; no card this run: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  let accepted: AcceptedTopic[] = [];
  try {
    const drafts = validateDistillTopicsResponse(raw, selected.length);
    for (const draft of drafts) {
      const scored = selected[draft.candidate_index];
      const violations = deterministicTopicPostCheck(draft, scored.candidate);
      if (violations.length > 0) {
        console.warn(`[topic-cards] ${companyId}: dropping "${draft.headline}": ${violations.join("; ")}`);
        continue;
      }
      accepted.push({ draft, candidate: scored.candidate, preScore: scored.preScore, topicKey: scored.topicKey });
    }
  } catch (error) {
    console.warn(`[topic-cards] ${companyId}: distillation output invalid; no card this run: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (accepted.length === 0) {
    console.warn(`[topic-cards] ${companyId}: every distilled topic failed the deterministic post-check; no card this run`);
    return;
  }
  try {
    const fidelity = validateTopicFidelityReviewResponse(
      await reviewTopicFidelity(buildTopicFidelityReviewPrompt({ companyId, accepted }), accepted.length),
      accepted.length,
    );
    accepted = accepted.filter((topic, index) => {
      const verdict = fidelity[index];
      if (verdict.pass) return true;
      console.warn(
        `[topic-cards] ${companyId}: dropping semantically unsupported "${topic.draft.headline}": ` +
          verdict.issues.join("; "),
      );
      return false;
    });
  } catch (error) {
    console.warn(
      `[topic-cards] ${companyId}: semantic fidelity review failed; no card this run: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (accepted.length === 0) {
    console.warn(`[topic-cards] ${companyId}: every distilled topic failed semantic fidelity; no card this run`);
    return;
  }
  accepted = accepted.sort((a, b) => b.draft.meme_score - a.draft.meme_score);

  const dateKey = utcDateKey(now);
  const proofByFactId = new Map<string, FactProofResolution>();
  if (!params.skipScreenshots && params.screenshots && params.proofRoot) {
    const captureByUrl = new Map<string, { png: Buffer; pageText: string } | null>();
    for (const topic of accepted) {
      for (const seed of topic.candidate.facts) {
        if (!topic.draft.cited_fact_ids.includes(seed.fact_id) || proofByFactId.has(seed.fact_id)) continue;
        if (!captureByUrl.has(seed.source_url)) {
          captureByUrl.set(seed.source_url, await params.screenshots.capture(seed.source_url));
        }
        const capture = captureByUrl.get(seed.source_url);
        if (!capture) continue;
        if (!proofPageSupportsFact({
          pageText: capture.pageText,
          headline: topic.draft.headline,
          claim: seed.claim,
          excerpt: seed.excerpt,
        })) {
          console.warn(`[topic-cards] ${companyId}: screenshot page text did not support ${seed.fact_id}; text_only`);
          continue;
        }
        const ingest = await ingestProofScreenshot({
          brollRoot: params.proofRoot,
          companyId,
          dateKey,
          factId: seed.fact_id,
          sourceUrl: seed.source_url,
          sourceName: seed.source_name,
          headline: topic.draft.headline,
          retrievedAt: seed.retrieved_at,
          png: capture.png,
        });
        if (ingest.ok) {
          proofByFactId.set(seed.fact_id, { receipt_grade: "screenshot", proof_asset_id: ingest.proofAssetId });
        } else {
          console.warn(`[topic-cards] ${companyId}: screenshot for ${seed.fact_id} rejected (${ingest.reason}); text_only`);
        }
      }
    }
  } else if (!params.skipScreenshots) {
    console.warn(`[topic-cards] ${companyId}: screenshot lane unavailable (playwright or proof root missing); receipts are text_only`);
  }

  const card = buildTopicCardFile({
    companyId,
    harvestedAt: harvest.retrievedAt,
    accepted,
    proofByFactId,
    now,
  });
  const cardErrors = validateTopicCardFile(card);
  if (cardErrors.length > 0) {
    console.warn(`[topic-cards] ${companyId}: refusing to write an invalid card: ${cardErrors.join("; ")}`);
    return;
  }
  const cardPath = topicCardFilePath(companyId, dateKey, params.outDir);
  await mkdir(path.dirname(cardPath), { recursive: true });
  await writeExclusiveSupplyTextAtomic(cardPath, `${JSON.stringify(card, null, 2)}\n`);
  const additions: TopicLedgerEntry[] = accepted.slice(0, card.topics.length).map((topic) => ({
    companyId,
    topicKey: topic.topicKey,
    usedAt: harvest.retrievedAt,
  }));
  await writeTopicLedger(appendTopicLedgerEntries(await readTopicLedger(ledgerFile), additions), ledgerFile);
  const screenshotFacts = card.topics.flatMap((topic) => topic.facts).filter((fact) => fact.receipt_grade === "screenshot").length;
  console.log(`[topic-cards] ${companyId}: wrote ${card.topics.length} topics (${screenshotFacts} screenshot-grade receipts) -> ${cardPath}`);
}

async function main(): Promise<void> {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const args = process.argv.slice(2);
  const companyArg = argValue(args, "--company") ?? "all";
  if (!["dapital", "cluely", "all"].includes(companyArg)) {
    console.error(`Unknown --company "${companyArg}" (expected dapital, cluely, or all)`);
    process.exitCode = 1;
    return;
  }
  const companies: TopicCompanyId[] = companyArg === "all" ? ["dapital", "cluely"] : [companyArg as TopicCompanyId];
  const outDir = path.resolve(argValue(args, "--out-dir") ?? topicCardsRuntimeDir());
  const dryRun = args.includes("--dry-run");
  const skipScreenshots = args.includes("--skip-screenshots");

  const proofRoot = dryRun || skipScreenshots ? null : await resolveProofRoot();
  const screenshots = dryRun || skipScreenshots || !proofRoot ? null : await createScreenshotCapture();
  try {
    for (const companyId of companies) {
      try {
        await harvestCompany({ companyId, outDir, dryRun, skipScreenshots, screenshots, proofRoot });
      } catch (error) {
        // Best-effort lane: a company failing never fails the scheduler tick.
        console.warn(`[topic-cards] ${companyId}: harvest failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    await screenshots?.close();
  }
}

main().catch((error) => {
  console.warn(`[topic-cards] harvester failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  // Best-effort contract: never fail the scheduler tick.
  process.exitCode = 0;
});
