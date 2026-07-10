"use client";

import { Filter } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { LibraryPipeline } from "@/lib/libraryRenders";

type LibraryFiltersProps = {
  bestCount: number;
  pipeline: "all" | LibraryPipeline;
  query: string;
  renderedCount: number;
  showBestOnly: boolean;
  totalCount: number;
  onPipelineChange: (pipeline: "all" | LibraryPipeline) => void;
  onQueryChange: (query: string) => void;
  onShowBestOnlyChange: (showBestOnly: boolean) => void;
};

export function LibraryFilters({
  bestCount,
  pipeline,
  query,
  renderedCount,
  showBestOnly,
  totalCount,
  onPipelineChange,
  onQueryChange,
  onShowBestOnlyChange,
}: LibraryFiltersProps) {
  const t = useT();
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <span className="inline-flex h-8 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-foreground">
          <Filter className="h-3.5 w-3.5" />
          {t("Render filters")}
        </span>
        <div className="flex flex-1 flex-col gap-2 sm:flex-row lg:max-w-3xl">
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("Search filename, batch, brand, or parent job")}
            className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-blue-500"
          />
          <select
            value={pipeline}
            onChange={(event) => onPipelineChange(event.target.value as "all" | LibraryPipeline)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-blue-500"
            aria-label={t("Library section")}
          >
            <option value="all">{t("All sections")}</option>
            <option value="remix">{t("Remix")}</option>
            <option value="exclusive">{t("Exclusive / Create")}</option>
            <option value="production">{t("Production / Daily100")}</option>
          </select>
          <button
            type="button"
            aria-pressed={showBestOnly}
            onClick={() => onShowBestOnlyChange(!showBestOnly)}
            className={`h-9 rounded-lg border px-3 text-sm font-semibold transition ${
              showBestOnly
                ? "border-blue-500 bg-blue-500/10 text-blue-400"
                : "border-border text-foreground hover:bg-muted"
            }`}
          >
            {t("Best only ({n})", { n: bestCount })}
          </button>
        </div>
        <span className="text-xs text-muted-foreground">
          {t("Showing {rendered}/{total} disk renders", {
            rendered: renderedCount,
            total: totalCount,
          })}
        </span>
      </div>
    </section>
  );
}
