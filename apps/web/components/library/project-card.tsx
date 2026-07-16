"use client";

import type { Project } from "@/lib/projects/types";
import { useLanguage, useT } from "@/lib/i18n";

const sourceLabels: Record<Project["sourceKind"], string> = {
  topic: "Idea",
  manual_script: "Manual script",
  social_url: "Social URL",
  discovery_candidate: "Idea",
  instagram_or_upload: "Instagram/upload source",
};

const statusLabels: Record<Project["status"], string> = {
  draft: "saved",
  scripted: "scripted",
  variants_ready: "variants ready",
  rendering: "rendering",
  review: "review",
  ready_to_post: "ready to post",
  posted: "posted",
  failed: "failed",
};

export function ProjectCard({ project }: { project: Project }) {
  const t = useT();
  const { lang } = useLanguage();
  const dateLocale = lang === "zh" ? "zh-CN" : undefined;
  return (
    <article data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-semibold">{project.title}</h2>
            <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {t(statusLabels[project.status])}
            </span>
            <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {t(sourceLabels[project.sourceKind])}
            </span>
          </div>
          <p className="mt-2 line-clamp-2 text-sm leading-6 text-muted-foreground">
            {project.source.text || project.source.url || t("No source details yet.")}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {project.companyId} - {new Date(project.updatedAt).toLocaleString(dateLocale)}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <span className="text-xs text-muted-foreground">{t("No actions yet")}</span>
        </div>
      </div>
    </article>
  );
}
