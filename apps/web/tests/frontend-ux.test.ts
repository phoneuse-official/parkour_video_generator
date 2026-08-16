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
    assert.match(panel, /<RemixCharacterStage/);
    assert.match(panel, /<RemixActiveJobsSummary/);
    assert.match(panel, /<RemixSourceVideoThumbnail/);
    assert.match(panel, /data-spatial-inset/);
  });

  it("keeps spatial materials decorative, resilient, and accessible", () => {
    const layout = repoFile("apps/web/app/(dashboard)/layout.tsx");
    const spatial = repoFile(
      "apps/web/components/layout/spatial-theme.tsx",
    );
    const sidebar = repoFile("apps/web/components/layout/sidebar.tsx");
    const releaseBanner = repoFile(
      "apps/web/components/layout/release-integrity-banner.tsx",
    );
    const quietGlassSources = [
      layout,
      sidebar,
      component("remix-active-jobs-summary.tsx"),
      component("remix-character-choice-group.tsx"),
      component("remix-character-stage.tsx"),
      component("remix-variant-status-grid.tsx"),
      component("remix-wizard-progress.tsx"),
    ].join("\n");
    const normalMaterialCss = spatial.slice(
      0,
      spatial.indexOf("@media (prefers-reduced-transparency"),
    );
    const noBackdropFallback = spatial.slice(
      spatial.indexOf("@supports not"),
      spatial.indexOf("@media (prefers-reduced-motion"),
    );

    assert.match(layout, /<SpatialTheme \/>/);
    assert.match(layout, /data-spatial-shell/);
    assert.match(spatial, /className="spatial-backdrop" aria-hidden="true" \/>/);
    assert.match(spatial, /prefers-reduced-motion: reduce/);
    assert.match(spatial, /animation: none !important/);
    assert.match(spatial, /transition: none !important/);
    assert.match(spatial, /prefers-reduced-transparency: reduce/);
    assert.match(spatial, /prefers-contrast: more/);
    assert.match(spatial, /@supports not \(\(-webkit-backdrop-filter/);
    assert.match(spatial, /forced-colors: active/);
    assert.match(spatial, /var\(--forge-ease,/);
    assert.match(spatial, /\[data-spatial-casting-caption\]/);
    assert.match(spatial, /\[data-spatial-progress-map\]/);
    assert.match(spatial, /\[data-spatial-status-cell\]/);
    assert.match(spatial, /\[data-spatial-inset\]/);
    assert.match(spatial, /\[data-spatial-progress-fill\]/);
    assert.match(noBackdropFallback, /\[data-spatial-primary\]/);
    assert.match(noBackdropFallback, /\[data-spatial-inset\]/);
    assert.doesNotMatch(normalMaterialCss, /(?:radial|linear)-gradient\(/);
    assert.doesNotMatch(normalMaterialCss, /brightness\(/);
    assert.doesNotMatch(normalMaterialCss, /box-shadow\s*:[^;}]*\binset\b/);
    assert.doesNotMatch(normalMaterialCss, /\.spatial-backdrop::(?:before|after)/);
    assert.doesNotMatch(
      normalMaterialCss,
      /\[data-spatial-surface[^\]]*\]::(?:before|after)/,
    );
    assert.doesNotMatch(quietGlassSources, /radial-gradient\(/);
    assert.doesNotMatch(quietGlassSources, /shadow-\[inset_/);
    assert.doesNotMatch(quietGlassSources, /shadow-\[0_0_/);
    assert.doesNotMatch(quietGlassSources, /bg-gradient-to-/);
    assert.match(
      spatial,
      /\.peer:focus-visible \+ \[data-spatial-casting-option\]/,
    );
    assert.match(spatial, /\[data-spatial-primary\]:disabled/);
    assert.match(spatial, /\[data-spatial-control\]:focus-visible/);
    assert.match(spatial, /outline: 2px solid/);
    assert.doesNotMatch(
      spatial,
      /\[data-spatial-surface\]\s*\{[^}]*position:\s*relative/,
    );
    assert.doesNotMatch(spatial, /\n\s*translate:\s/);
    assert.match(sidebar, /md:min-h-0[\s\S]*md:overflow-y-auto/);
    assert.match(releaseBanner, /role=\{mismatch \? "alert" : "status"\}/);
  });

  it("gives output previews a finite loading state and a retry action", () => {
    const preview = component("remix-output-preview-dialog.tsx");
    const panel = component("remix-video-panel.tsx");

    assert.match(
      preview,
      /window\.setTimeout\(\(\) => setPreviewState\("error"\), 12_000\)/,
    );
    assert.match(preview, /role="status"/);
    assert.match(preview, /role="alert"/);
    assert.match(preview, /onRetry/);
    assert.match(preview, /Try preview again/);
    assert.match(preview, /closeButtonRef\.current\?\.focus\(\)/);
    assert.match(preview, /handleDialogKeyDown/);
    assert.match(preview, /event\.key === "Tab"/);
    assert.match(preview, /document\.body\.style\.overflow = "hidden"/);
    assert.match(preview, /tabIndex=\{previewState === "ready" \? 0 : -1\}/);
    assert.match(preview, /aria-hidden=\{previewState !== "ready"\}/);
    assert.match(panel, /outputPreviewTriggerRef\.current\?\.focus\(\)/);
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
    const jobRow = component("remix-job-row.tsx");

    assert.match(alert, /manifest.*malformed|malformed.*manifest/);
    assert.match(alert, /data\|home\|Users\|var\|srv/);
    assert.match(alert, /Exclusive batch request failed/);
    assert.match(alert, /<details/);
    assert.match(alert, /onRetry/);
    assert.match(alert, /t\("Retry"\)/);
    assert.match(jobRow, /manifest\.\*malformed\|malformed\.\*manifest/);
    assert.match(jobRow, /data\|home\|Users\|var\|srv/);
    assert.match(jobRow, /!trimmed \|\|/);
    assert.match(jobRow, /canShowDetails: Boolean\(trimmed\)/);
    assert.match(jobRow, /job\.status === "FAILED" \|\| \(job\.status !== "PAUSED" && job\.errorMessage\)/);
    assert.match(jobRow, /title: "Batch failed"/);
    assert.match(jobRow, /onClick=\{onRetry\}/);
    assert.match(jobRow, /t\("Retry"\)/);
    assert.match(jobRow, /aria-controls=\{errorDetailsId\}/);
    assert.match(jobRow, /aria-expanded=\{errorExpanded\}/);
    assert.match(jobRow, /id=\{errorDetailsId\}/);
    assert.match(jobRow, /<DropdownMenu\.Portal>/);
  });

  it("separates the Remix creation wizard from the jobs route", () => {
    const panel = component("remix-video-panel.tsx");
    const createPage = repoFile("apps/web/app/(dashboard)/create/page.tsx");
    const jobsPage = repoFile("apps/web/app/(dashboard)/jobs/page.tsx");

    assert.match(createPage, /<RemixVideoPanel view="create" \/>/);
    assert.match(jobsPage, /<RemixVideoPanel view="jobs" \/>/);
    assert.match(jobsPage, /href="\/create"/);
    assert.match(panel, /view === "create" \? \(/);
    assert.match(panel, /router\.push\("\/jobs#remix-jobs"\)/);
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
    assert.match(createPage, /resolveInitialCreateTab\(initialSearchParams\)/);
    assert.match(createPage, /const initialSearchParams = use\(searchParams\)/);
    assert.match(
      panel,
      /url\.searchParams\.set\("step", WIZARD_STEP_QUERY\[step\]\)/,
    );
    assert.match(panel, /window\.history\.pushState\(null, "", url\)/);
    assert.match(panel, /window\.history\.replaceState\(null, "", url\)/);
    assert.match(panel, /if \(step === wizardStep\) return/);
    assert.match(panel, /function focusWizardStep/);
    assert.match(panel, /data-remix-wizard-step/);
    assert.match(
      panel,
      /addEventListener\("popstate", syncWizardStepFromUrl\)/,
    );
    assert.match(
      panel,
      /removeEventListener\("popstate", syncWizardStepFromUrl\)/,
    );
  });

  it("shows one Remix wizard step at a time with compact advanced settings", () => {
    const panel = component("remix-video-panel.tsx");
    const progress = component("remix-wizard-progress.tsx");
    const characterStage = component("remix-character-stage.tsx");
    const characters = component("remix-character-choice-group.tsx");

    assert.match(panel, /hidden=\{wizardStep !== 1\}/);
    assert.match(panel, /hidden=\{wizardStep !== 2\}/);
    assert.match(panel, /hidden=\{wizardStep !== 3\}/);
    assert.match(panel, /t\("Previous page"\)/);
    assert.match(panel, /t\("Next page"\)/);
    assert.match(panel, /<details className="[^"]*mt-5/);
    assert.doesNotMatch(panel, /<details[^>]*\sopen(?:=|\s|>)/);
    assert.match(progress, /aria-current=\{active \? "step" : undefined\}/);
    assert.match(progress, /disabled=\{!available\}/);
    assert.match(progress, /xl:flex xl:flex-col/);
    assert.match(panel, /window\.scrollTo\(\{ top: 0, behavior: "auto" \}\)/);
    assert.match(panel, /<RemixCharacterStage/);
    assert.match(characterStage, /<Dialog\.Root open=\{open\}/);
    assert.match(characterStage, /<Dialog\.Trigger asChild>/);
    assert.match(characterStage, /<Dialog\.Content/);
    assert.match(characterStage, /<RemixCharacterChoiceGroup/);
    assert.match(
      characterStage,
      /<Dialog\.Title[\s\S]*t\("Select \{title\}", \{ title \}\)[\s\S]*<\/Dialog\.Title>/,
    );
    assert.match(
      characterStage,
      /characters\.length === 1[\s\S]*t\("\{n\} options", \{ n: characters\.length \}\)/,
    );
    assert.match(characterStage, /onOpenAutoFocus/);
    assert.match(characterStage, /input\[type=\"radio\"\]:checked/);
    assert.match(characterStage, /<Dialog\.Close asChild>/);
    assert.match(
      characterStage,
      /inset-x-2 bottom-2[\s\S]*max-h-\[calc\(100dvh-1rem\)\]/,
    );
    assert.match(characterStage, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/);
    assert.match(characterStage, /overflow-y-auto overscroll-contain/);
    assert.doesNotMatch(characterStage, /onSelect=\{\(id\) =>/);
    assert.match(characters, /<fieldset/);
    assert.match(characters, /type="radio"/);
    assert.match(characters, /name=\{groupName\}/);
    assert.match(characters, /aspect-\[3\/4\]/);
    assert.match(characterStage, /max-w-\[21rem\] grid-cols-2/);
    assert.match(characterStage, /data-spatial-casting-caption/);
    assert.match(characters, /data-spatial-casting-option/);
    assert.doesNotMatch(characters, /aria-pressed/);
  });

  it("keeps empty task centers quiet and preserves the Studio handoff", () => {
    const history = component("remix-job-history-section.tsx");
    const taskCard = component("remix-task-inspector.tsx");
    const variants = component("remix-variant-status-grid.tsx");
    const activeSummary = component("remix-active-jobs-summary.tsx");
    const activeSummaryModel = component(
      "remix-active-jobs-summary-model.ts",
    );
    const batchVariantDialog = component("remix-batch-variant-dialog.tsx");
    const panel = component("remix-video-panel.tsx");
    const studioVariants = repoFile(
      "apps/web/components/studio/use-studio-variants.ts",
    );

    assert.match(history, /const hasSelection =/);
    assert.match(history, /const visibleJobs = visibleGroups\.flatMap/);
    assert.match(history, /toggleAllSelectedJobs\(visibleJobs\)/);
    assert.match(history, /\{selected\}\/\{total\} selected/);
    assert.match(history, /if \(hasSelection\) clearSelectedJobs\(\)/);
    assert.match(history, /clearSelectedJobs\(\)/);
    assert.match(history, /previousActiveGroupIdsRef/);
    assert.match(history, /setRequestedFilter\("attention"\)/);
    assert.match(
      history,
      /type TaskFilter = "active" \| "attention" \| "held" \| "completed" \| "history"/,
    );
    assert.match(history, /function groupPriority/);
    assert.match(history, /function sortGroups/);
    assert.match(history, /\{visibleJobs\.length > 0 \? \([\s\S]*?Select all/);
    assert.match(history, /\{hasSelection \? \([\s\S]*?Pause selected/);
    assert.doesNotMatch(history, /groupShouldAutoExpand/);
    assert.match(history, /role="tablist"/);
    assert.match(history, /role="tab"/);
    assert.match(history, /aria-selected=\{active\}/);
    assert.match(history, /role="tabpanel"/);
    assert.match(history, /aria-controls="remix-task-filter-panel"/);
    assert.match(history, /event\.key === "ArrowRight"/);
    assert.match(history, /label: "Running"/);
    assert.match(history, /label: "Needs attention"/);
    assert.match(history, /label: "On hold"/);
    assert.match(history, /label: "Completed"/);
    assert.match(history, /label: "History"/);
    assert.match(history, /groupIsResolvedFailureHistory/);
    assert.match(history, /<RemixTaskInspector/);
    assert.match(
      repoFile("apps/web/components/library/render-list.tsx"),
      /data-remix-source-lineage/,
    );
    assert.match(taskCard, /data-remix-task-card=\{group\.id\}/);
    assert.match(taskCard, /<RemixVariantStatusGrid/);
    assert.match(taskCard, /node\.indeterminate = groupPartiallySelected/);
    assert.match(
      taskCard,
      /groupPartiallySelected \? "mixed" : groupAllSelected/,
    );
    assert.match(taskCard, /aria-expanded=\{jobDetailsExpanded\}/);
    assert.match(taskCard, /hidden=\{!jobDetailsExpanded\}/);
    assert.match(taskCard, /role="progressbar"/);
    assert.match(taskCard, /<time/);
    assert.match(taskCard, /data-remix-created-at/);
    assert.match(taskCard, /dateTime=\{createdAt\}/);
    assert.match(taskCard, /group\.primaryJob\.createdAt/);
    assert.match(taskCard, /group\.primaryJob\.updatedAt/);
    assert.doesNotMatch(taskCard, /font-mono/);
    assert.match(variants, /data-remix-variant-map/);
    assert.match(variants, /<section/);
    assert.doesNotMatch(variants, /<(?:details|summary)\b/);
    assert.doesNotMatch(variants, /ChevronDown/);
    assert.match(variants, /role="list"/);
    assert.match(variants, /role="listitem"/);
    assert.match(activeSummary, /const activeJobCount = activeGroups\.reduce/);
    assert.match(activeSummary, /const recentFailedGroups = groups\.filter/);
    assert.match(activeSummary, /const latestFailedGroup = \[\.\.\.recentFailedGroups\]/);
    assert.match(activeSummary, /t\("\{n\} active"/);
    assert.match(activeSummary, /href="\/jobs#remix-jobs"/);
    assert.match(activeSummary, /t\("No active workload"\)/);
    assert.match(activeSummary, /data-spatial-activity/);
    assert.match(activeSummary, /data-spatial-live-window/);
    assert.match(activeSummary, /const activeProgress =/);
    assert.match(activeSummary, /conic-gradient/);
    assert.match(activeSummary, /role="progressbar"/);
    assert.match(activeSummary, /aria-valuenow=\{activeProgress\}/);
    assert.match(activeSummaryModel, /groups\.flatMap/);
    assert.doesNotMatch(activeSummary, /window\.matchMedia/);
    assert.doesNotMatch(activeSummary, /<details[^>]*\sopen(?:=|\s|>)/);
    assert.doesNotMatch(activeSummary, /xl:!block/);
    assert.match(activeSummary, /data-spatial-button="glass"/);
    assert.doesNotMatch(activeSummary, /lg:absolute/);
    assert.match(history, /data-spatial-workbench="tasks"/);
    assert.doesNotMatch(history, /xl:grid-cols-\[minmax\(20rem/);
    assert.match(panel, /data-spatial-workbench="studio"/);
    assert.match(batchVariantDialog, /<Dialog\.Root/);
    assert.match(batchVariantDialog, /<Dialog\.Portal>/);
    assert.match(batchVariantDialog, /onCloseAutoFocus/);
    assert.match(batchVariantDialog, /data-remix-variant-trigger/);
    assert.match(batchVariantDialog, /data-remix-job-menu-trigger/);
    assert.match(batchVariantDialog, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/);
    assert.match(batchVariantDialog, /overflow-y-auto overscroll-contain/);
    assert.match(panel, /<RemixActiveJobsSummary/);
    assert.match(studioVariants, /router\.push\("\/create\?mode=remix"\)/);
    assert.doesNotMatch(studioVariants, /router\.push\("\/remix"\)/);
  });

  it("uses the same spatial page hierarchy across every dashboard destination", () => {
    const destinations = [
      "apps/web/app/(dashboard)/command-center/command-center-dashboard.tsx",
      "apps/web/app/(dashboard)/create/page.tsx",
      "apps/web/app/(dashboard)/discovery/page.tsx",
      "apps/web/app/(dashboard)/projects/page.tsx",
      "apps/web/app/(dashboard)/settings/page.tsx",
      "apps/web/app/(dashboard)/studio/page.tsx",
    ];

    for (const destination of destinations) {
      const source = repoFile(destination);
      assert.match(source, /data-spatial-page/);
    }

    assert.match(
      repoFile("apps/web/app/(dashboard)/production/page.tsx"),
      /redirect\("\/create\?mode=production"\)/,
    );
    assert.match(
      repoFile("apps/web/app/(dashboard)/remix/page.tsx"),
      /redirect\("\/jobs#remix-jobs"\)/,
    );

    const pageSurfaces = [
      repoFile("apps/web/app/(dashboard)/command-center/command-center-dashboard.tsx"),
      repoFile("apps/web/app/(dashboard)/discovery/page.tsx"),
      repoFile("apps/web/components/library/render-list.tsx"),
      repoFile("apps/web/components/production/production-controls.tsx"),
      repoFile("apps/web/components/settings/service-health.tsx"),
      repoFile("apps/web/components/studio/broll-workbench.tsx"),
    ].join("\n");

    assert.match(pageSurfaces, /data-spatial-surface="content"/);
    assert.match(pageSurfaces, /data-spatial-inset/);
    assert.doesNotMatch(pageSurfaces, /bg-gradient-to-/);
  });

  it("keeps dashboard failures human-readable with retry and secondary diagnostics", () => {
    const discovery = repoFile("apps/web/app/(dashboard)/discovery/page.tsx");
    const commandCenter = repoFile(
      "apps/web/app/(dashboard)/command-center/command-center-dashboard.tsx",
    );

    assert.match(discovery, /Ideas are temporarily unavailable/);
    assert.match(discovery, /ideasUnavailableMessage\(lang\)/);
    assert.match(discovery, /data-spatial-button="glass"/);
    assert.match(discovery, /<details/);
    assert.match(commandCenter, /Live status is temporarily unavailable/);
    assert.match(commandCenter, /Recommendations are temporarily unavailable/);
    assert.match(commandCenter, /onClick=\{\(\) => void loadOverview\(true\)\}/);
    assert.match(commandCenter, /<details/);
  });
});
