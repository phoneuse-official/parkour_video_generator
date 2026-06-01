import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Library } from "lucide-react";
import { LibraryFilters } from "@/components/library/library-filters";
import { ProjectCard } from "@/components/library/project-card";
import { type LibraryRender, RenderCard } from "@/components/library/render-card";
import { readProjects } from "@/lib/projects/store";

export const dynamic = "force-dynamic";

async function listMp4Files(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const nested = await Promise.all(
      entries.map(async (entry) => {
        const filePath = path.join(root, entry.name);
        if (entry.isDirectory()) {
          return listMp4Files(filePath);
        }
        if (entry.isFile() && entry.name.toLowerCase().endsWith(".mp4")) {
          return [filePath];
        }
        return [];
      }),
    );
    return nested.flat();
  } catch {
    return [];
  }
}

async function buildRenderList(): Promise<LibraryRender[]> {
  const generatedRenderDir = path.join(process.cwd(), "public", "generated", "renders");
  const workerRuntimeDir =
    process.env.VIDEO_WORKER_RUNTIME_DIR ||
    path.resolve(process.cwd(), "..", "..", "services", "video-worker", ".runtime");
  const workerJobsDir = path.join(workerRuntimeDir, "jobs");
  const workerBase = process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";

  const remotionFiles = await listMp4Files(generatedRenderDir);
  const workerFiles = await listMp4Files(workerJobsDir);

  const remotion = await Promise.all(
    remotionFiles.map(async (filePath): Promise<LibraryRender> => {
      const info = await stat(filePath);
      const filename = path.basename(filePath);
      return {
        id: `remotion-${filename}`,
        title: filename,
        engine: "remotion",
        href: `/generated/renders/${encodeURIComponent(filename)}`,
        sizeBytes: info.size,
        updatedAt: info.mtime.toISOString(),
      };
    }),
  );

  const worker = await Promise.all(
    workerFiles.map(async (filePath): Promise<LibraryRender> => {
      const info = await stat(filePath);
      const relative = path.relative(workerJobsDir, filePath);
      const parts = relative.split(path.sep);
      const jobId = parts[0] || path.basename(filePath, ".mp4");
      return {
        id: `worker-${relative}`,
        title: path.basename(filePath),
        engine: "worker-ffmpeg",
        href: `${workerBase}/api/jobs/${encodeURIComponent(jobId)}/download`,
        sizeBytes: info.size,
        updatedAt: info.mtime.toISOString(),
        parentJobId: jobId.includes("_variant_") ? jobId.split("_variant_")[0] : undefined,
      };
    }),
  );

  return [...remotion, ...worker].sort(
    (left, right) =>
      new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
  );
}

export default async function ProjectsPage() {
  const [projects, renders] = await Promise.all([readProjects(), buildRenderList()]);

  return (
    <main className="min-h-screen p-4 sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Library className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">Library</h1>
            <p className="text-xs text-muted-foreground">
              Renders, exports, and performance from every production workflow.
            </p>
          </div>
        </div>

        <LibraryFilters />

        <section className="grid min-w-0 gap-3">
          <div>
            <h2 className="text-sm font-semibold">Projects</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Saved project records and generated variants appear here.
            </p>
          </div>
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
          {projects.length === 0 && (
            <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
              No saved project records yet. Finished renders will appear below.
            </div>
          )}
        </section>

        <div className="grid min-w-0 gap-3">
          <div>
            <h2 className="text-sm font-semibold">Renders</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Finished MP4s from Remotion and the source-video worker.
            </p>
          </div>
          {renders.map((render) => (
            <RenderCard key={render.id} render={render} />
          ))}
          {renders.length === 0 && (
            <div className="rounded-lg border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
              No renders yet. Create a Studio MP4 or finish a Remix worker job.
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
