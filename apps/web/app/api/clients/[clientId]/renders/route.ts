import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Lists finished renders for an exclusive client so the studio UI can show a
 * reviewable gallery (operator: "没有直接从 UI 查看的地方"). Files live on the
 * render host's GENERATED_RENDERS_DIR, so on Vercel this proxies to the VPS;
 * video URLs are made absolute via PUBLIC_GENERATED_ORIGIN so the browser
 * streams straight from the render host regardless of which UI served the
 * page.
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
  gate: string | null;
};

type BatchReportSummary = {
  file: string;
  modifiedAt: string;
  done: number;
  failed: number;
};

function publicRendersUrl(file: string): string {
  const origin = (process.env.PUBLIC_GENERATED_ORIGIN ?? "").trim().replace(/\/+$/, "");
  return `${origin}/generated/renders/${encodeURIComponent(file)}`;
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

async function collectGateVerdicts(
  clientId: string,
  reportFiles: string[],
): Promise<{ verdicts: Map<number, string>; reports: BatchReportSummary[] }> {
  const verdicts = new Map<number, string>();
  const reports: BatchReportSummary[] = [];
  // Oldest first so newer reports overwrite older verdicts for the same row.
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
      for (const row of results) {
        if (typeof row.number === "number" && row.status === "done" && row.gate) {
          verdicts.set(row.number, row.gate);
        }
      }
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
  return { verdicts, reports: reports.slice(0, 8) };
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

    const { verdicts, reports } = await collectGateVerdicts(clientId, reportFiles);

    const renders: RenderEntry[] = [];
    for (const file of videoFiles) {
      const filePath = path.join(GENERATED_RENDERS_DIR, file);
      try {
        const info = await stat(filePath);
        const { label, number } = labelFromFile(clientId, file);
        const coverFile = file.replace(/\.mp4$/i, "-cover.png");
        renders.push({
          file,
          url: publicRendersUrl(file),
          coverUrl: files.includes(coverFile) ? publicRendersUrl(coverFile) : null,
          label,
          number,
          sizeBytes: info.size,
          modifiedAt: info.mtime.toISOString(),
          durationSec: await readSidecarDuration(filePath),
          gate: number !== null ? verdicts.get(number) ?? null : null,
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
