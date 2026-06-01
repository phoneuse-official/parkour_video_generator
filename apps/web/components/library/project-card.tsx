import { FileText, Layers, Play } from "lucide-react";
import { userFacingActionForEngine } from "@/lib/projects/engineAdapters";
import type { Project } from "@/lib/projects/types";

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
  return (
    <article className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-semibold">{project.title}</h2>
            <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
              {statusLabels[project.status]}
            </span>
            <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
              {sourceLabels[project.sourceKind]}
            </span>
          </div>
          <p className="mt-2 line-clamp-2 text-sm leading-6 text-muted-foreground">
            {project.source.text || project.source.url || "No source details yet."}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {project.companyId} - {new Date(project.updatedAt).toLocaleString()}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
          >
            <FileText className="h-3.5 w-3.5" />
            Generate scripts
          </button>
          <button
            type="button"
            disabled
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
          >
            <Layers className="h-3.5 w-3.5" />
            {userFacingActionForEngine(project.engine)}
          </button>
          <button
            type="button"
            disabled
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
          >
            <Play className="h-3.5 w-3.5" />
            Render
          </button>
        </div>
      </div>
    </article>
  );
}
