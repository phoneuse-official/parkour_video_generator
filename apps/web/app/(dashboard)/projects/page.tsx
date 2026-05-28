import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Download, Film } from "lucide-react";

type ProjectRender = {
  id: string;
  title: string;
  engine: "remotion" | "worker-ffmpeg";
  href: string;
  sizeBytes: number;
  updatedAt: string;
  parentJobId?: string;
};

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

async function buildRenderList(): Promise<ProjectRender[]> {
  const generatedRenderDir = path.join(process.cwd(), "public", "generated", "renders");
  const workerRuntimeDir =
    process.env.VIDEO_WORKER_RUNTIME_DIR ||
    path.resolve(process.cwd(), "..", "..", "services", "video-worker", ".runtime");
  const workerJobsDir = path.join(workerRuntimeDir, "jobs");
  const workerBase = process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://localhost:8789";

  const remotionFiles = await listMp4Files(generatedRenderDir);
  const workerFiles = await listMp4Files(workerJobsDir);

  const remotion = await Promise.all(
    remotionFiles.map(async (filePath): Promise<ProjectRender> => {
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
    workerFiles.map(async (filePath): Promise<ProjectRender> => {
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

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default async function ProjectsPage() {
  const renders = await buildRenderList();

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Film className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">Projects</h1>
            <p className="text-xs text-muted-foreground">
              Remotion renders and source-video worker outputs.
            </p>
          </div>
        </div>

        <div className="grid gap-3">
          {renders.map((render) => (
            <article
              key={render.id}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 md:flex-row md:items-center md:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold">{render.title}</h2>
                  <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                    {render.engine}
                  </span>
                  {render.parentJobId && (
                    <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                      parent {render.parentJobId}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {formatBytes(render.sizeBytes)} - {new Date(render.updatedAt).toLocaleString()}
                </p>
              </div>
              <a
                href={render.href}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
              >
                <Download className="h-4 w-4" />
                Download
              </a>
            </article>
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
