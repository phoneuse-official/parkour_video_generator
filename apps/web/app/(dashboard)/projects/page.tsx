import { ChevronDown, Library } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { ProjectCard } from "@/components/library/project-card";
import { RenderList } from "@/components/library/render-list";
import { PublishingConsole } from "@/components/library/publishing-console";
import { readProjects } from "@/lib/projects/store";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const projects = await readProjects();

  return (
    <main className="min-h-screen p-4 sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Library className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-xl font-semibold"><TranslatedText value="Library" /></h1>
            <p className="text-xs text-muted-foreground">
              <TranslatedText value="Browse finished videos by Remix, Exclusive client batch, and Production output." />
            </p>
          </div>
        </div>

        <RenderList />
        <PublishingConsole />

        <details className="group min-w-0 rounded-lg border border-border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 marker:content-none">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold"><TranslatedText value="Saved drafts" /></h2>
              <p className="mt-1 text-xs text-muted-foreground">
                <TranslatedText value="Older project records are kept here and do not affect the video library." />
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <span>{projects.length}</span>
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
            </div>
          </summary>
          <div className="grid min-w-0 gap-3 border-t border-border p-4">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
            {projects.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                <TranslatedText value="No saved project records yet." />
              </div>
            )}
          </div>
        </details>
      </div>
    </main>
  );
}
