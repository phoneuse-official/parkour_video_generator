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
    <section data-spatial-surface="glass" className="rounded-[18px] border border-white/[0.1] p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <span className="inline-flex h-8 items-center justify-center gap-2 rounded-full border border-border px-3 text-xs font-medium text-foreground">
          <Filter className="h-3.5 w-3.5" />
          {t("Render filters")}
        </span>
        <div className="flex flex-1 flex-col gap-2 sm:flex-row lg:max-w-3xl">
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("Search filename, batch, brand, or parent job")}
            className="h-10 min-w-0 flex-1 rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]"
          />
          <select
            value={pipeline}
            onChange={(event) => onPipelineChange(event.target.value as "all" | LibraryPipeline)}
            className="h-10 rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]"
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
            data-spatial-control
            data-spatial-button="glass"
            className={`h-10 px-3 text-sm font-medium ${
              showBestOnly
                ? "border-[#667CF3]/50 bg-[#667CF3]/10 text-[#9FACFF] [.light_&]:text-[#4E63C6]"
                : "text-foreground"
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
