import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

function component(name: string): string {
  return readFileSync(
    path.join(repoRoot, "apps/web/components/create", name),
    "utf8",
  );
}

function repoFile(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("frontend UX boundaries", () => {
  it("keeps the Remix controller focused by delegating major visual responsibilities", () => {
    const panel = component("remix-video-panel.tsx");
    const lineCount = panel.split("\n").length;

    assert.ok(
      lineCount < 2250,
      `expected the Remix controller below 2250 lines, received ${lineCount}`,
    );
    assert.match(panel, /<RemixJobHistorySection/);
    assert.match(panel, /<RemixBatchVariantDialog/);
    assert.match(panel, /<RemixOutputPreviewDialog/);
    assert.match(panel, /<RemixCharacterChoiceGroup/);
    assert.match(panel, /<RemixSourceVideoThumbnail/);
  });

  it("gives output previews a finite loading state and a retry action", () => {
    const preview = component("remix-output-preview-dialog.tsx");

    assert.match(
      preview,
      /window\.setTimeout\(\(\) => setPreviewState\("error"\), 12_000\)/,
    );
    assert.match(preview, /role="status"/);
    assert.match(preview, /role="alert"/);
    assert.match(preview, /onRetry/);
    assert.match(preview, /Try preview again/);
  });

  it("keeps failed and completed client runs behind a collapsed history disclosure", () => {
    const runs = component("exclusive-run-list.tsx");
    const panel = component("dapital-client-panel.tsx");

    assert.match(runs, /ACTIVE_STATUSES/);
    assert.match(runs, /historicalRuns/);
    assert.match(runs, /<details/);
    assert.match(runs, /Recent batches:/);
    assert.doesNotMatch(runs, /<details[^>]*\sopen(?:=|\s|>)/);
    assert.match(
      panel,
      /incomingRuns\.find\(\(run\) =>[\s\S]*?queued[\s\S]*?completed/,
    );
    assert.doesNotMatch(panel, /const latest = \(payload\.runs/);
  });

  it("uses compact QA markers while preserving accessible labels", () => {
    const card = component("exclusive-render-card.tsx");

    assert.match(card, /aria-label=\{t\(marker\.text\)\}/);
    assert.match(card, /rounded-full/);
    assert.match(card, /title=\{t\("Review only"\)\}/);
    assert.match(
      card,
      /window\.setTimeout\(\(\) => setMediaState\("error"\), 12_000\)/,
    );
  });

  it("hides internal manifest paths behind human-readable retry UI", () => {
    const alert = component("operator-error-alert.tsx");

    assert.match(alert, /manifest.*malformed|malformed.*manifest/);
    assert.match(alert, /data\|home\|Users\|var\|srv/);
    assert.match(alert, /Exclusive batch request failed/);
    assert.match(alert, /<details/);
    assert.match(alert, /onRetry/);
    assert.match(alert, /t\("Retry"\)/);
  });

  it("separates the Remix creation wizard from the jobs route", () => {
    const panel = component("remix-video-panel.tsx");
    const createPage = repoFile("apps/web/app/(dashboard)/create/page.tsx");
    const jobsPage = repoFile("apps/web/app/(dashboard)/remix/page.tsx");

    assert.match(createPage, /<RemixVideoPanel view="create" \/>/);
    assert.match(jobsPage, /<RemixVideoPanel view="jobs" \/>/);
    assert.match(jobsPage, /href="\/create\?mode=remix"/);
    assert.match(panel, /view === "create" \? \(/);
    assert.match(panel, /router\.push\("\/remix"\)/);
    assert.match(
      panel,
      /if \(view !== "create"\) \{[\s\S]*?loadPopularSources/,
    );
    assert.match(panel, /const refreshJobs = useCallback/);
    assert.match(panel, /refreshJobsPromiseRef/);
    assert.match(panel, /options\.freshAfterInflight/);
    assert.match(panel, /await refreshJobsPromiseRef\.current/);
    assert.match(panel, /const refreshJobsFresh = useCallback/);
    assert.match(panel, /applyBootstrapConfig/);
    assert.match(panel, /view === "jobs"[\s\S]*?4_000[\s\S]*?12_000/);
    assert.match(panel, /30_000/);
    assert.match(panel, /document\.visibilityState === "visible"/);
    assert.match(
      panel,
      /document\.visibilityState === "visible" && busy === null/,
    );
    assert.match(panel, /addEventListener\("visibilitychange"/);
    assert.match(panel, /onRefresh=\{refreshJobsFresh\}/);
  });

  it("shows one Remix wizard step at a time with compact advanced settings", () => {
    const panel = component("remix-video-panel.tsx");
    const progress = component("remix-wizard-progress.tsx");
    const characters = component("remix-character-choice-group.tsx");

    assert.match(panel, /hidden=\{wizardStep !== 1\}/);
    assert.match(panel, /hidden=\{wizardStep !== 2\}/);
    assert.match(panel, /hidden=\{wizardStep !== 3\}/);
    assert.match(panel, /t\("Previous page"\)/);
    assert.match(panel, /t\("Next page"\)/);
    assert.match(panel, /<details className="mt-4/);
    assert.doesNotMatch(panel, /<details[^>]*\sopen(?:=|\s|>)/);
    assert.match(progress, /aria-current=\{active \? "step" : undefined\}/);
    assert.match(progress, /disabled=\{!available\}/);
    assert.match(panel, /window\.scrollTo\(\{ top: 0, behavior: "auto" \}\)/);
    assert.match(characters, /<fieldset/);
    assert.match(characters, /type="radio"/);
    assert.match(characters, /name=\{groupName\}/);
    assert.match(characters, /max-w-44 grid-cols-1/);
    assert.match(
      panel,
      /max-w-3xl gap-6 md:grid-cols-2/,
    );
    assert.doesNotMatch(characters, /aria-pressed/);
    assert.doesNotMatch(characters, /compact/);
  });

  it("keeps empty task centers quiet and preserves the Studio handoff", () => {
    const history = component("remix-job-history-section.tsx");
    const variants = component("remix-variant-status-grid.tsx");
    const activeSummary = component("remix-active-jobs-summary.tsx");
    const panel = component("remix-video-panel.tsx");
    const studioVariants = repoFile(
      "apps/web/components/studio/use-studio-variants.ts",
    );

    assert.match(history, /const hasJobs =/);
    assert.match(history, /const hasSelection =/);
    assert.match(history, /groupDisplayPriority/);
    assert.match(history, /\{hasJobs \? \([\s\S]*?Select all/);
    assert.match(history, /\{hasSelection \? \([\s\S]*?Pause selected/);
    assert.doesNotMatch(history, /groupShouldAutoExpand/);
    assert.match(history, /groupIsExpanded && \(/);
    assert.match(history, /<RemixVariantStatusGrid/);
    assert.match(history, /attentionVariantJobs/);
    assert.match(history, /secondaryVariantJobs/);
    assert.match(history, /variantRowsExpanded \? secondaryVariantJobs/);
    assert.match(history, /node\.indeterminate = groupPartiallySelected/);
    assert.match(history, /groupPartiallySelected \? "mixed"/);
    assert.match(variants, /<details/);
    assert.doesNotMatch(variants, /<details[^>]*\sopen(?:=|\s|>)/);
    assert.match(activeSummary, /const activeJobCount = activeGroups\.reduce/);
    assert.match(activeSummary, /const latestFailedGroup = groups/);
    assert.match(activeSummary, /t\("\{n\} active"/);
    assert.match(activeSummary, /href="\/remix"/);
    assert.match(activeSummary, /t\("No active workload"\)/);
    assert.match(panel, /<RemixActiveJobsSummary/);
    assert.match(studioVariants, /router\.push\("\/create\?mode=remix"\)/);
    assert.doesNotMatch(studioVariants, /router\.push\("\/remix"\)/);
  });
});
