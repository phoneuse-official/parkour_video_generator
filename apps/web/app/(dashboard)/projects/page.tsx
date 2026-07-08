import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Library } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { ProjectCard } from "@/components/library/project-card";
import { RenderList } from "@/components/library/render-list";
import type { LibraryRender } from "@/components/library/render-card";
import { readProjects } from "@/lib/projects/store";
import { productionWorkerBaseUrl } from "@/lib/productionWorkerProxy";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";

const REMOTE_CLIENT_IDS = ["dapital", "cluely"] as const;

type ClientRenderEntry = {
  file?: string;
  url?: string;
  label?: string;
  number?: number;
  sizeBytes?: number;
  modifiedAt?: string | number;
  durationSec?: number;
  gate?: unknown;
};

function sortByUpdatedAtDesc(renders: LibraryRender[]): LibraryRender[] {
  return renders.sort(
    (left, right) =>
      new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
  );
}

async function fetchClientRenders(
  base: string,
  clientId: string,
): Promise<LibraryRender[]> {
  try {
    const headers = new Headers();
    const token = process.env.WORKER_PROXY_TOKEN?.trim();
    if (token) {
      headers.set(WORKER_PROXY_TOKEN_HEADER, token);
    }
    const response = await fetch(`${base}/api/clients/${clientId}/renders`, {
      cache: "no-store",
      headers,
    });
    if (!response.ok) {
      return [];
    }
    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      renders?: ClientRenderEntry[];
    } | null;
    if (payload?.ok !== true || !Array.isArray(payload.renders)) {
      return [];
    }
    return payload.renders.flatMap((entry): LibraryRender[] => {
      if (!entry || typeof entry.url !== "string" || !entry.url) {
        return [];
      }
      const file =
        typeof entry.file === "string" && entry.file
          ? entry.file
          : entry.url.split("/").pop() || entry.url;
      const updatedAt =
        typeof entry.modifiedAt === "number"
          ? new Date(entry.modifiedAt).toISOString()
          : typeof entry.modifiedAt === "string" && entry.modifiedAt
            ? entry.modifiedAt
            : new Date(0).toISOString();
      return [
        {
          id: `client-${clientId}-${file}`,
          title: typeof entry.label === "string" && entry.label ? entry.label : file,
          engine: "worker-ffmpeg",
          // Already an absolute playable/downloadable URL on the render host.
          href: entry.url,
          sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : 0,
          updatedAt,
        },
      ];
    });
  } catch {
    return [];
  }
}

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
  // Deployed (Vercel UI + VPS render host): the local filesystem has no
  // renders, so list them from the render host's client-render endpoints.
  const productionBase = productionWorkerBaseUrl();
  if (productionBase) {
    const clientRenders = await Promise.all(
      REMOTE_CLIENT_IDS.map((clientId) => fetchClientRenders(productionBase, clientId)),
    );
    return sortByUpdatedAtDesc(clientRenders.flat());
  }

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

  return sortByUpdatedAtDesc([...remotion, ...worker]);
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
            <h1 className="text-xl font-semibold"><TranslatedText value="Library" /></h1>
            <p className="text-xs text-muted-foreground">
              <TranslatedText value="Local MP4 renders, exports, and review status from completed workflows." />
            </p>
          </div>
        </div>

        <RenderList renders={renders} />

        <section className="grid min-w-0 gap-3">
          <div>
            <h2 className="text-sm font-semibold"><TranslatedText value="Projects" /></h2>
            <p className="mt-1 text-xs text-muted-foreground">
              <TranslatedText value="Saved project records and generated variants appear here." />
            </p>
          </div>
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
          {projects.length === 0 && (
            <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
              <TranslatedText value="No saved project records yet." />
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
