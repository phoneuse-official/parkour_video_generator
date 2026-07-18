import { ChevronDown, Library } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { ProjectCard } from "@/components/library/project-card";
import { RenderList } from "@/components/library/render-list";
import { PublishingHashRedirect } from "@/components/publishing/publishing-hash-redirect";
import { readProjects } from "@/lib/projects/store";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const projects = await readProjects();

  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div className="mx-auto flex min-w-0 max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="flex items-center gap-3 pb-1">
          <div data-spatial-surface="glass" className="flex h-11 w-11 items-center justify-center rounded-[16px] border border-white/[0.08] text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
            <Library className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-[-0.025em]"><TranslatedText value="Library" /></h1>
            <p className="mt-1 text-sm text-[#A4ADB8] [.light_&]:text-[#526071]">
              <TranslatedText value="Browse finished videos by Remix, Exclusive client batch, and Production output." />
            </p>
          </div>
        </header>

        <RenderList />
        <PublishingHashRedirect />

        <details data-spatial-surface="glass" className="group min-w-0 rounded-[22px] border border-white/[0.1]">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 marker:content-none sm:px-6">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold"><TranslatedText value="Saved drafts" /></h2>
              <p className="mt-1 text-xs text-muted-foreground">
                <TranslatedText value="Older project records are kept here and do not affect the video library." />
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2 text-xs font-medium text-muted-foreground">
              <span className="tabular-nums">{projects.length}</span>
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
            </div>
          </summary>
          <div className="grid min-w-0 gap-3 border-t border-border p-4 sm:p-5">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
            {projects.length === 0 && (
              <div data-spatial-inset className="rounded-[16px] border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                <TranslatedText value="No saved project records yet." />
              </div>
            )}
          </div>
        </details>
      </div>
    </main>
  );
}
