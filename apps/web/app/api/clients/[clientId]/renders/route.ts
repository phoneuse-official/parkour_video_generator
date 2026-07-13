import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import {
  authoritativeReadyArtifactVariantIds,
  isContractlessExclusivePassArtifact,
  listRenderArtifactsByFilePaths,
  requiresExclusiveContractDigestAuthority,
} from "@/lib/renderArtifactStore";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Lists finished renders for an exclusive client so the studio UI can show a
 * reviewable gallery (operator: "没有直接从 UI 查看的地方"). Files live on the
 * render host's GENERATED_RENDERS_DIR, so on Vercel this proxies to the VPS;
 * signed Library URLs are made absolute via PUBLIC_GENERATED_ORIGIN so the
 * browser streams from the render host regardless of which UI served the page.
 */

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

type RenderEntry = {
  file: string;
  url: string;
  coverUrl: string | null;
  label: string;
  number: number | null;
  sizeBytes: number;
  modifiedAt: string;
  durationSec: number | null;
  gate: string;
  gateScore: number | null;
  readyToPost: boolean;
  artifactId: string | null;
  variantId: string | null;
};

type BatchReportSummary = {
  file: string;
  modifiedAt: string;
  done: number;
  failed: number;
};

function publicArtifactOrigin(): string {
  const configured = (process.env.PUBLIC_GENERATED_ORIGIN ?? "").trim();
  try {
    const url = new URL(configured);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.pathname !== "/" && url.pathname !== "") ||
      url.search ||
      url.hash
    ) {
      throw new Error("not an exact HTTPS origin");
    }
    return url.origin;
  } catch {
    throw new Error("PUBLIC_GENERATED_ORIGIN must be configured as an exact HTTPS origin.");
  }
}

function labelFromFile(clientId: string, file: string): { label: string; number: number | null } {
  const base = file.replace(/\.mp4$/i, "").replace(new RegExp(`^${clientId}-`), "");
  const numberMatch = /^xlsx-0*(\d+)-/.exec(base);
  const number = numberMatch ? Number.parseInt(numberMatch[1], 10) : null;
  const slug = base.replace(/^xlsx-\d+-/, "").replace(/-/g, " ");
  return { label: slug, number };
}

async function readSidecarDuration(filePath: string): Promise<number | null> {
  try {
    const sidecar = JSON.parse(await readFile(`${filePath}.composition.json`, "utf8")) as {
      durationSec?: number;
    };
    return typeof sidecar.durationSec === "number" ? sidecar.durationSec : null;
  } catch {
    return null;
  }
}

async function collectBatchReports(reportFiles: string[]): Promise<BatchReportSummary[]> {
  const reports: BatchReportSummary[] = [];
  for (const file of reportFiles) {
    const filePath = path.join(GENERATED_RENDERS_DIR, file);
    try {
      const [payload, info] = await Promise.all([
        readFile(filePath, "utf8").then((text) => JSON.parse(text) as {
          results?: Array<{ number?: number; status?: string; gate?: string }>;
        }),
        stat(filePath),
      ]);
      const results = payload.results ?? [];
      reports.push({
        file,
        modifiedAt: info.mtime.toISOString(),
        done: results.filter((row) => row.status === "done").length,
        failed: results.filter((row) => row.status === "failed").length,
      });
    } catch {
      // Unreadable report — skip it.
    }
  }
  reports.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
  return reports.slice(0, 8);
}

export async function GET(request: NextRequest, context: RouteContext) {
  const { clientId } = await context.params;
  if (!/^[a-z0-9_-]+$/i.test(clientId)) {
    return NextResponse.json({ ok: false, error: "Invalid client id." }, { status: 400 });
  }

  const proxied = await proxyToProductionWorker(request, `/api/clients/${clientId}/renders`);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }

  try {
    let files: string[] = [];
    try {
      files = await readdir(GENERATED_RENDERS_DIR);
    } catch {
      files = [];
    }

    const videoFiles = files
      .filter((file) => file.startsWith(`${clientId}-`) && /\.mp4$/i.test(file))
      .filter((file) => !/\.(vetoed|aivideo[\w-]*)\.mp4$/i.test(file) && !file.includes(".mp4."));
    const reportFiles = files.filter((file) => file.startsWith(`batch-report-${clientId}-`) && file.endsWith(".json")).sort();

    const reports = await collectBatchReports(reportFiles);
    const artifactOrigin = publicArtifactOrigin();
    const artifactsByFile = new Map<string, ReturnType<typeof listRenderArtifactsByFilePaths>[number]>();
    const exactArtifacts = listRenderArtifactsByFilePaths(
      videoFiles.map((file) => path.join(GENERATED_RENDERS_DIR, file)),
    );
    for (const artifact of exactArtifacts) {
      if (
        artifact.companyId?.toLowerCase() === clientId.toLowerCase() &&
        !artifactsByFile.has(path.basename(artifact.filePath))
      ) {
        artifactsByFile.set(path.basename(artifact.filePath), artifact);
      }
    }

    const renders: RenderEntry[] = [];
    for (const file of videoFiles) {
      const filePath = path.join(GENERATED_RENDERS_DIR, file);
      try {
        const info = await stat(filePath);
        const { label, number } = labelFromFile(clientId, file);
        const artifact = artifactsByFile.get(file);
        if (!artifact) {
          // The render registry is the only authority allowed to expose a
          // production MP4. A matching filename on disk is not sufficient.
          continue;
        }
        if (
          isContractlessExclusivePassArtifact(artifact) ||
          (
            requiresExclusiveContractDigestAuthority(artifact) &&
            artifact.role === "repair" &&
            artifact.qaStatus === "pass" &&
            (artifact.gateScore ?? 0) >= 85 &&
            authoritativeReadyArtifactVariantIds(artifact).length === 0
          )
        ) {
          // A legacy ready bit without its contract digest, or a repair with
          // an invalid parent chain, must not expose its MP4 here.
          continue;
        }
        const artifactPathname = `/api/library/file/artifact/${encodeURIComponent(artifact.id)}`;
        renders.push({
          file,
          url: await signedDownloadUrl(artifactPathname, artifactOrigin),
          // Covers are not registered render artifacts yet. Do not revive the
          // retired raw /generated/renders surface to provide a poster.
          coverUrl: null,
          label,
          number,
          sizeBytes: info.size,
          modifiedAt: info.mtime.toISOString(),
          durationSec: await readSidecarDuration(filePath),
          gate: artifact.qaStatus ?? "unscored",
          gateScore: artifact.gateScore ?? null,
          readyToPost: artifact.readyToPost,
          artifactId: artifact.id,
          variantId: artifact.variantId,
        });
      } catch {
        // File vanished mid-scan — skip.
      }
    }
    renders.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));

    return NextResponse.json({ ok: true, renders, reports });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to list renders." },
      { status: 500 },
    );
  }
}
