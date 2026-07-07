import { NextRequest, NextResponse } from "next/server";

import { isCompanyId, type CompanyId } from "@/config/brand";
import { queueEntryToDto, readQueue } from "@/lib/discovery/store";
import type { DiscoveryPlatform, QueueStatus } from "@/lib/discovery/types";
import { displayGeneratedDir } from "@/lib/generatedPaths";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isPlatform(value: string | null): value is DiscoveryPlatform {
  return value === "web" || value === "instagram" || value === "reddit" || value === "x" || value === "linkedin";
}

function isStatus(value: string | null): value is QueueStatus {
  return (
    value === "new" ||
    value === "bridge-rejected" ||
    value === "generated" ||
    value === "rendered" ||
    value === "published" ||
    value === "rejected" ||
    value === "expired"
  );
}

function platformRank(platform: DiscoveryPlatform): number {
  if (platform === "web") return 4;
  if (platform === "instagram") return 4;
  if (platform === "linkedin") return 3;
  if (platform === "x") return 2;
  if (platform === "reddit") return 1;
  return 0;
}

function materialRank(grade: "A" | "B" | "C" | "D" | undefined): number {
  if (grade === "A") return 4;
  if (grade === "B") return 3;
  if (grade === "C") return 1;
  if (grade === "D") return -2;
  return 0;
}

export async function GET(req: NextRequest) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  const { searchParams } = req.nextUrl;
  const company = searchParams.get("company");
  const platform = searchParams.get("platform");
  const status = searchParams.get("status");
  const candidateId = searchParams.get("candidateId")?.trim() || null;
  const limit = Math.min(200, Math.max(1, Number(searchParams.get("limit") ?? 50)));

  if (company && !isCompanyId(company)) {
    return NextResponse.json({ error: "Invalid company." }, { status: 400 });
  }
  if (platform && !isPlatform(platform)) {
    return NextResponse.json({ error: "Invalid platform." }, { status: 400 });
  }
  if (status && !isStatus(status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }

  const companyId = company as CompanyId | null;
  const statusFilter = status && isStatus(status) ? status : null;
  const entries = (await readQueue())
    .filter((entry) => !candidateId || entry.candidate.id === candidateId)
    .filter((entry) => !platform || entry.candidate.platform === platform)
    .filter((entry) => !companyId || !statusFilter || entry.statusByCompany[companyId] === statusFilter)
    .filter((entry) => companyId || !statusFilter || Object.values(entry.statusByCompany).includes(statusFilter))
    .sort((left, right) => {
      const leftScore = companyId
        ? left.scores.compositeScore[companyId]
        : Math.max(...Object.values(left.scores.compositeScore));
      const rightScore = companyId
        ? right.scores.compositeScore[companyId]
        : Math.max(...Object.values(right.scores.compositeScore));
      if (statusFilter === "new") {
        return (
          materialRank(right.scores.materialGrade) - materialRank(left.scores.materialGrade) ||
          platformRank(right.candidate.platform) - platformRank(left.candidate.platform) ||
          rightScore - leftScore ||
          right.updatedAt.localeCompare(left.updatedAt)
        );
      }
      return rightScore - leftScore || right.updatedAt.localeCompare(left.updatedAt);
    });

  return NextResponse.json({
    entries: entries.slice(0, limit).map(queueEntryToDto),
    total: entries.length,
    sortKey: companyId ? `compositeScore.${companyId}` : "maxCompositeScore",
    outputDir: displayGeneratedDir(),
  });
}
