"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Compass, Play, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { COMPANY_CONFIGS, DEFAULT_COMPANY_ID, type CompanyId } from "@/config/brand";
import type { QueueEntryDto } from "@/lib/discovery/types";

type QueueResponse = {
  entries: QueueEntryDto[];
  total: number;
  outputDir: string;
};

type AutoProduceState =
  | { kind: "idle" }
  | { kind: "running"; message: string }
  | { kind: "done"; summary: string }
  | { kind: "error"; message: string };

async function readSse(response: Response, onMessage: (message: string) => void) {
  if (!response.body) {
    throw new Error("Response body is empty.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7).trim();
        if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      const payload = JSON.parse(data) as { message?: string };
      if (event === "progress") onMessage(payload.message || "Working...");
      if (event === "done") return payload;
      if (event === "error") throw new Error(payload.message || "Auto-produce failed.");
    }
  }
}

export default function DiscoveryPage() {
  const [companyId, setCompanyId] = useState<CompanyId>(DEFAULT_COMPANY_ID);
  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [activeView, setActiveView] = useState<"sources" | "scripts" | "output" | "daily" | "settings">("sources");
  const [autoProduce, setAutoProduce] = useState<AutoProduceState>({ kind: "idle" });
  const activeCompany = COMPANY_CONFIGS[companyId];

  const loadQueue = useCallback(async () => {
    const res = await fetch(`/api/discovery/queue?company=${companyId}&limit=50`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Queue failed: HTTP ${res.status}`);
    }
    setQueue((await res.json()) as QueueResponse);
  }, [companyId]);

  useEffect(() => {
    loadQueue().catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
  }, [loadQueue]);

  const entries = queue?.entries ?? [];
  const renderedCount = useMemo(
    () =>
      entries.filter((entry) =>
        Object.values(entry.statusByCompany).some((status) => status === "rendered" || status === "published"),
      ).length,
    [entries],
  );

  const runScan = async () => {
    const res = await fetch("/api/discovery/scan", { method: "POST" });
    if (!res.ok) {
      throw new Error(`Scan failed: HTTP ${res.status}`);
    }
    await loadQueue();
    toast.success("Discovery scan finished.");
  };

  const runAutoProduceClick = async () => {
    setAutoProduce({ kind: "running", message: "Starting..." });
    try {
      const res = await fetch("/api/discovery/auto-produce", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId,
          limit: 1,
          variantsPerCandidate: 1,
          scanFirst: false,
          renderQuality: "draft",
        }),
      });
      if (!res.ok) throw new Error(`Auto-produce failed: HTTP ${res.status}`);
      const result = await readSse(res, (message) =>
        setAutoProduce({ kind: "running", message }),
      );
      setAutoProduce({ kind: "done", summary: JSON.stringify(result, null, 2) });
      await loadQueue();
    } catch (error) {
      setAutoProduce({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Compass className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">Discovery</h1>
              <p className="text-xs text-muted-foreground">
                Local candidate queue, scripts, output library, daily status, and settings.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              value={companyId}
              onChange={(event) => setCompanyId(event.target.value as CompanyId)}
            >
              {Object.values(COMPANY_CONFIGS).map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void runScan().catch((error) => toast.error(error.message))}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
            >
              <Search className="h-4 w-4" />
              Dry scan
            </button>
            <button
              type="button"
              onClick={runAutoProduceClick}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              <Play className="h-4 w-4" />
              Auto dry run
            </button>
            <button
              type="button"
              onClick={() => void loadQueue()}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>
        </div>

        <div className="mb-4 grid gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">Company</div>
            <div className="text-sm font-semibold">{activeCompany.name}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">Candidates</div>
            <div className="text-sm font-semibold">{queue?.total ?? 0}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">Rendered</div>
            <div className="text-sm font-semibold">{renderedCount}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">Output</div>
            <div className="truncate text-sm font-semibold">{queue?.outputDir ?? "..."}</div>
          </div>
        </div>

        <div className="mb-4 flex flex-wrap gap-2">
          {(["sources", "scripts", "output", "daily", "settings"] as const).map((view) => (
            <button
              key={view}
              type="button"
              onClick={() => setActiveView(view)}
              className={`rounded-lg border px-3 py-2 text-sm font-semibold capitalize ${
                activeView === view
                  ? "border-blue-500 bg-blue-600 text-white"
                  : "border-border hover:bg-muted"
              }`}
            >
              {view}
            </button>
          ))}
        </div>

        <section className="rounded-lg border border-border bg-card p-5">
          {activeView === "sources" && (
            <div className="grid gap-3">
              {entries.map((entry) => (
                <article key={entry.candidate.id} className="rounded-lg border border-border bg-background p-4">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{entry.candidate.platform}</span>
                    <span>{entry.statusByCompany[companyId]}</span>
                    <span>score {entry.scores.compositeScore[companyId] ?? 0}</span>
                  </div>
                  <h2 className="mt-2 text-sm font-semibold">{entry.candidate.title || entry.candidate.url}</h2>
                  <p className="mt-2 line-clamp-3 text-sm text-muted-foreground">{entry.candidate.text}</p>
                </article>
              ))}
              {entries.length === 0 && (
                <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  No discovery candidates yet. Configure providers or add queue JSON under ~/.parkourforge/discovery.
                </div>
              )}
            </div>
          )}

          {activeView !== "sources" && (
            <pre className="max-h-[520px] overflow-auto rounded-lg bg-background p-4 text-xs text-muted-foreground">
              {autoProduce.kind === "idle"
                ? `${activeView} view is wired for local v1 state. Run Auto dry run for current status.`
                : autoProduce.kind === "running"
                  ? autoProduce.message
                  : autoProduce.kind === "done"
                    ? autoProduce.summary
                    : autoProduce.message}
            </pre>
          )}
        </section>
      </div>
    </main>
  );
}
