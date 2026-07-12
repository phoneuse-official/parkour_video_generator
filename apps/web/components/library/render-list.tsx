"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderDown,
  Layers3,
  LoaderCircle,
  RefreshCw,
  Search,
} from "lucide-react";
import { toast } from "sonner";

import { RenderCard } from "@/components/library/render-card";
import { useLanguage, useT } from "@/lib/i18n";
import type { LibraryPipeline, LibraryRender, LibrarySummary } from "@/lib/libraryRenders";

const BEST_RENDER_IDS_KEY = "parkourforge.library.bestRenderIds";
const PIPELINE_ORDER: LibraryPipeline[] = ["remix", "exclusive", "production"];
const EMPTY_SUMMARY: LibrarySummary = {
  total: 0,
  byPipeline: { remix: 0, exclusive: 0, production: 0 },
  pass: 0,
  repair: 0,
  fail: 0,
  unscored: 0,
  readyToPost: 0,
};

const PIPELINE_META: Record<LibraryPipeline, { label: string; body: string; href: string }> = {
  remix: {
    label: "Remix",
    body: "Master videos and variants grouped by the original source.",
    href: "/create?mode=remix",
  },
  exclusive: {
    label: "Exclusive / Create",
    body: "Dapital and Cluely client batches, grouped by client and run.",
    href: "/create?mode=exclusive",
  },
  production: {
    label: "Production / Daily100",
    body: "Non-ad growth renders with authoritative QA and publish status.",
    href: "/production",
  },
};

type RenderGroup = {
  id: string;
  groupId: string;
  pipeline: LibraryPipeline;
  title: string;
  renders: LibraryRender[];
  latestAt: string;
  groupDownload: LibraryRender["groupDownload"];
};

type BundleSelection =
  | { ids: string[] }
  | { pipeline: LibraryPipeline; groupId: string };

function readBestIds(): Set<string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(BEST_RENDER_IDS_KEY) || "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function buildGroups(renders: LibraryRender[]): RenderGroup[] {
  const groups = new Map<string, RenderGroup>();
  for (const render of renders) {
    const id = `${render.pipeline}:${render.groupId}`;
    const group = groups.get(id);
    if (group) {
      group.renders.push(render);
      if (render.updatedAt > group.latestAt) group.latestAt = render.updatedAt;
      if (render.groupDownload.total > group.groupDownload.total) {
        group.groupDownload = render.groupDownload;
      }
    } else {
      groups.set(id, {
        id,
        groupId: render.groupId,
        pipeline: render.pipeline,
        title: render.groupTitle,
        renders: [render],
        latestAt: render.updatedAt,
        groupDownload: render.groupDownload,
      });
    }
  }
  return Array.from(groups.values()).sort((left, right) => right.latestAt.localeCompare(left.latestAt));
}

function mergeUnique(current: LibraryRender[], incoming: LibraryRender[]): LibraryRender[] {
  const rows = new Map(current.map((render) => [render.id, render]));
  for (const render of incoming) rows.set(render.id, render);
  return Array.from(rows.values()).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function RenderList() {
  const t = useT();
  const { lang } = useLanguage();
  const [pipeline, setPipeline] = useState<"all" | LibraryPipeline>("all");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [gate, setGate] = useState("all");
  const [bestOnly, setBestOnly] = useState(false);
  const [renders, setRenders] = useState<LibraryRender[]>([]);
  const [summary, setSummary] = useState<LibrarySummary>(EMPTY_SUMMARY);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bestIds, setBestIds] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bundling, setBundling] = useState(false);
  const [groupExpansion, setGroupExpansion] = useState<Record<string, boolean>>({});
  const receiptRefreshTimers = useRef<number[]>([]);

  useEffect(() => setBestIds(readBestIds()), []);
  useEffect(() => () => clearReceiptRefreshTimers(), []);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  async function load(reset: boolean, nextCursor?: string | null, preserveSelection = false) {
    if (!preserveSelection) {
      if (reset) setLoading(true);
      else setLoadingMore(true);
      setError(null);
    }
    const params = new URLSearchParams({ pipeline, limit: "36" });
    if (query) params.set("query", query);
    if (gate !== "all") params.set("gate", gate);
    if (!reset && nextCursor) params.set("cursor", nextCursor);
    try {
      const response = await fetch(`/api/library/renders?${params.toString()}`, { cache: "no-store" });
      const payload = await response.json().catch(() => null) as {
        renders?: LibraryRender[];
        summary?: LibrarySummary;
        nextCursor?: string | null;
        error?: string;
      } | null;
      if (!response.ok || !Array.isArray(payload?.renders)) {
        throw new Error(payload?.error || `Library failed (HTTP ${response.status}).`);
      }
      setRenders((current) => reset
        ? preserveSelection ? mergeUnique(current, payload.renders!) : payload.renders!
        : mergeUnique(current, payload.renders!));
      setSummary(payload.summary ?? EMPTY_SUMMARY);
      setCursor(payload.nextCursor ?? null);
      if (reset && !preserveSelection) setSelectedIds(new Set());
    } catch (reason) {
      if (!preserveSelection) {
        setError(reason instanceof Error ? reason.message : "Library failed to load.");
        if (reset) setRenders([]);
      }
    } finally {
      if (!preserveSelection) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    clearReceiptRefreshTimers();
    void load(true);
    // load is intentionally keyed by the server-side filters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipeline, query, gate]);

  const visibleRenders = useMemo(
    () => bestOnly ? renders.filter((render) => bestIds.has(render.id)) : renders,
    [bestIds, bestOnly, renders],
  );
  const groups = useMemo(() => buildGroups(visibleRenders), [visibleRenders]);

  function toggleBest(id: string) {
    setBestIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      window.localStorage.setItem(BEST_RENDER_IDS_KEY, JSON.stringify([...next]));
      return next;
    });
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function scheduleReceiptRefresh() {
    clearReceiptRefreshTimers();
    receiptRefreshTimers.current = [2_000, 10_000, 30_000, 120_000, 300_000, 900_000].map((delay) =>
      window.setTimeout(() => void load(true, null, true), delay));
  }

  function clearReceiptRefreshTimers() {
    for (const timer of receiptRefreshTimers.current) window.clearTimeout(timer);
    receiptRefreshTimers.current = [];
  }

  async function downloadBundle(selection: BundleSelection, label: string, expectedCount?: number) {
    if ("ids" in selection && selection.ids.length === 0) return;
    setBundling(true);
    try {
      const response = await fetch("/api/library/bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...selection, label }),
      });
      const payload = await response.json().catch(() => null) as { bundle?: { href?: string; count?: number }; error?: string } | null;
      if (!response.ok || !payload?.bundle?.href) throw new Error(payload?.error || `Bundle failed (HTTP ${response.status}).`);
      toast.success(t("Bundle ready: {n} videos", { n: payload.bundle.count ?? expectedCount ?? 0 }));
      window.location.assign(payload.bundle.href);
      scheduleReceiptRefresh();
    } catch (reason) {
      toast.error(
        lang === "zh"
          ? t("Bundle failed. Check the server connection and retry.")
          : reason instanceof Error ? reason.message : t("Bundle failed."),
      );
    } finally {
      setBundling(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t("Final videos")}</p>
          <p className="mt-1 text-2xl font-semibold">{summary.total}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t("Publish-ready")}</p>
          <p className="mt-1 text-2xl font-semibold text-green-400">{summary.readyToPost}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t("Needs repair")}</p>
          <p className="mt-1 text-2xl font-semibold text-amber-300">{summary.repair}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t("Failed QA")}</p>
          <p className="mt-1 text-2xl font-semibold text-red-300">{summary.fail}</p>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t("Unscored")}</p>
          <p className="mt-1 text-2xl font-semibold">{summary.unscored}</p>
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        {PIPELINE_ORDER.map((id) => {
          const meta = PIPELINE_META[id];
          return (
            <button key={id} type="button" onClick={() => setPipeline(pipeline === id ? "all" : id)} className={`rounded-lg border p-4 text-left transition ${pipeline === id ? "border-blue-500 bg-blue-500/10" : "border-border bg-card hover:bg-muted/40"}`}>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold">{t(meta.label)}</span>
                <span className="rounded bg-background px-2 py-1 text-xs font-semibold text-muted-foreground">{summary.byPipeline[id]}</span>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{t(meta.body)}</p>
            </button>
          );
        })}
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 lg:flex-row lg:items-center">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input value={queryInput} onChange={(event) => setQueryInput(event.target.value)} placeholder={t("Search filename, batch, brand, or parent job")} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
        <select value={gate} onChange={(event) => setGate(event.target.value)} className="h-10 rounded-md border border-border bg-background px-3 text-sm">
          <option value="all">{t("All QA states")}</option>
          <option value="pass">{t("Pass")}</option>
          <option value="repair">{t("Repair")}</option>
          <option value="manual_review">{t("Manual review")}</option>
          <option value="fail">{t("Fail")}</option>
          <option value="unscored">{t("Unscored")}</option>
        </select>
        <button type="button" aria-pressed={bestOnly} onClick={() => setBestOnly((value) => !value)} className={`h-10 rounded-md border px-3 text-xs font-semibold ${bestOnly ? "border-blue-500 bg-blue-500/10 text-blue-400" : "border-border"}`}>
          {t("Best only ({n})", { n: bestIds.size })}
        </button>
        <button type="button" onClick={() => void load(true)} className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border px-3 text-xs font-semibold hover:bg-muted">
          <RefreshCw className="h-4 w-4" /> {t("Refresh")}
        </button>
        <button type="button" disabled={selectedIds.size === 0 || bundling} onClick={() => void downloadBundle({ ids: [...selectedIds] }, "parkourforge-selected", selectedIds.size)} className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-green-500 px-3 text-xs font-semibold text-green-400 disabled:opacity-40">
          {bundling ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
          {t("Download selected ({n})", { n: selectedIds.size })}
        </button>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200">
          {lang === "zh" ? t("Library failed to load. Check the server connection and retry.") : error}
        </div>
      )}
      {loading ? (
        <div className="grid min-h-56 place-items-center rounded-lg border border-border bg-card"><LoaderCircle className="h-6 w-6 animate-spin text-blue-400" /></div>
      ) : (
        <div className="grid gap-4">
          {groups.map((group) => {
            const passCount = group.renders.filter((render) => render.readyToPost).length;
            const expanded = groupExpansion[group.id] ?? group.renders.length <= 6;
            const groupTotal = group.groupDownload.total || group.renders.length;
            const groupFullyDownloaded = groupTotal > 0 && group.groupDownload.downloaded >= groupTotal;
            const groupDownloadedAt = group.groupDownload.lastDownloadedAt
              ? new Date(group.groupDownload.lastDownloadedAt).toLocaleString(lang === "zh" ? "zh-CN" : undefined)
              : "";
            return (
              <section key={group.id} className="overflow-hidden rounded-lg border border-border bg-card">
                <header className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Layers3 className="h-4 w-4 text-blue-400" />
                      <h2 className="truncate text-sm font-semibold">{t(group.title)}</h2>
                      <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">{t("{n} videos", { n: groupTotal })}</span>
                      {passCount > 0 && <span className="inline-flex items-center gap-1 rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-400"><CheckCircle2 className="h-3 w-3" />{t("{n} publish-ready", { n: passCount })}</span>}
                      {group.groupDownload.downloaded > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-400">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("{downloaded}/{total} downloaded", {
                            downloaded: group.groupDownload.downloaded,
                            total: groupTotal,
                          })}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {new Date(group.latestAt).toLocaleString(lang === "zh" ? "zh-CN" : undefined)}
                    </p>
                    {groupFullyDownloaded && groupDownloadedAt && (
                      <p className="mt-1 text-xs font-medium text-green-400">
                        {t("Batch downloaded {time}", { time: groupDownloadedAt })}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      title={t(expanded ? "Collapse group" : "Expand group")}
                      onClick={() => setGroupExpansion((current) => ({ ...current, [group.id]: !expanded }))}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-muted"
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                    <Link href={PIPELINE_META[group.pipeline].href} className="inline-flex h-9 items-center gap-2 rounded-md border border-border px-3 text-xs font-semibold hover:bg-muted"><Search className="h-3.5 w-3.5" />{t("Open workspace")}</Link>
                    <button
                      type="button"
                      disabled={bundling}
                      onClick={() => {
                        if (
                          groupFullyDownloaded &&
                          !window.confirm(t("This group was fully downloaded at {time}. Download it again?", {
                            time: groupDownloadedAt,
                          }))
                        ) return;
                        void downloadBundle(
                          { pipeline: group.pipeline, groupId: group.groupId },
                          group.title,
                          groupTotal,
                        );
                      }}
                      className="inline-flex h-9 items-center gap-2 rounded-md border border-green-500 px-3 text-xs font-semibold text-green-400"
                    >
                      <FolderDown className="h-3.5 w-3.5" />
                      {t(groupFullyDownloaded ? "Download group again" : "Download group")}
                    </button>
                  </div>
                </header>
                {expanded && (
                  <div className="grid gap-2 p-3">
                    {group.renders.map((render) => (
                      <RenderCard
                        key={render.id}
                        render={render}
                        best={bestIds.has(render.id)}
                        selected={selectedIds.has(render.id)}
                        onToggleBest={() => toggleBest(render.id)}
                        onToggleSelected={() => toggleSelected(render.id)}
                        onDownloadStarted={scheduleReceiptRefresh}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {visibleRenders.length === 0 && <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">{t("No final videos match these filters.")}</div>}
        </div>
      )}

      {cursor && !loading && (
        <button type="button" disabled={loadingMore} onClick={() => void load(false, cursor)} className="mx-auto inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-xs font-semibold hover:bg-muted disabled:opacity-50">
          {loadingMore && <LoaderCircle className="h-4 w-4 animate-spin" />}{t("Load more")}
        </button>
      )}
    </div>
  );
}
