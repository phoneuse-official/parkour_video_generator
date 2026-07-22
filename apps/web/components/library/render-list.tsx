"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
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
import { buildGroups, type RenderGroup } from "@/lib/libraryGrouping";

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
  missing: 0,
  superseded: 0,
  archived: 0,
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
  const [view, setView] = useState<"active" | "delivered" | "archive">("active");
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
  const [reconciling, setReconciling] = useState(false);
  const [groupExpansion, setGroupExpansion] = useState<Record<string, boolean>>({});
  const receiptRefreshTimers = useRef<number[]>([]);
  // Every filter change starts a new load. The previous cursor walk can still
  // be mid-flight and would merge its rows into the new list — that is how
  // selecting Remix ended up showing the whole library.
  const loadGeneration = useRef(0);

  useEffect(() => setBestIds(readBestIds()), []);
  useEffect(() => () => clearReceiptRefreshTimers(), []);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  async function load(reset: boolean, nextCursor?: string | null, preserveSelection = false) {
    const generation = ++loadGeneration.current;
    const isCurrent = () => loadGeneration.current === generation;
    if (!preserveSelection) {
      if (reset) setLoading(true);
      else setLoadingMore(true);
      setError(null);
    }
    try {
      // Operator request: no repeated "Load more" clicking — follow the
      // cursor chain to the end in one pass (server pages are capped at 100).
      let pageCursor = reset ? null : nextCursor ?? null;
      let first = true;
      for (let page = 0; page < 200; page += 1) {
        // "delivered" is a client-side slice of the active set: the server has no
        // notion of "the delivery person already took this group".
        const params = new URLSearchParams({ pipeline, limit: "100", view: view === "archive" ? "archive" : "active" });
        if (query) params.set("query", query);
        if (gate !== "all") params.set("gate", gate);
        if (pageCursor) params.set("cursor", pageCursor);
        if (!isCurrent()) return;
        const response = await fetch(`/api/library/renders?${params.toString()}`, { cache: "no-store" });
        if (!isCurrent()) return;
        const payload = await response.json().catch(() => null) as {
          renders?: LibraryRender[];
          summary?: LibrarySummary;
          nextCursor?: string | null;
          error?: string;
        } | null;
        if (!response.ok || !Array.isArray(payload?.renders)) {
          throw new Error(payload?.error || `Library failed (HTTP ${response.status}).`);
        }
        const replace = reset && first;
        setRenders((current) => replace
          ? preserveSelection ? mergeUnique(current, payload.renders!) : payload.renders!
          : mergeUnique(current, payload.renders!));
        setSummary(payload.summary ?? EMPTY_SUMMARY);
        setCursor(payload.nextCursor ?? null);
        if (replace && !preserveSelection) setSelectedIds(new Set());
        first = false;
        if (!payload.nextCursor) break;
        pageCursor = payload.nextCursor;
      }
    } catch (reason) {
      if (!preserveSelection && isCurrent()) {
        setError(reason instanceof Error ? reason.message : "Library failed to load.");
        if (reset) setRenders([]);
      }
    } finally {
      if (!preserveSelection && isCurrent()) {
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
  }, [pipeline, query, gate, view]);

  const visibleRenders = useMemo(
    () => bestOnly ? renders.filter((render) => bestIds.has(render.id)) : renders,
    [bestIds, bestOnly, renders],
  );
  const allGroups = useMemo(() => buildGroups(visibleRenders), [visibleRenders]);
  const isFullyDownloaded = (group: RenderGroup) => {
    const total = group.groupDownload.total || group.renders.length;
    return total > 0 && group.groupDownload.downloaded >= total;
  };
  const deliveredCount = useMemo(
    () => allGroups.filter(isFullyDownloaded).length,
    [allGroups],
  );
  // Whoever is handing videos to the client only wants what is still
  // outstanding — a fully downloaded group moves to the Delivered tab
  // instead of padding the working list (operator request).
  const groups = useMemo(() => {
    if (view === "archive") return allGroups;
    return allGroups.filter((group) => isFullyDownloaded(group) === (view === "delivered"));
  }, [allGroups, view]);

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

  async function reconcileLibrary() {
    setReconciling(true);
    try {
      const response = await fetch("/api/library/renders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reconcile" }),
      });
      const payload = await response.json().catch(() => null) as {
        summary?: { indexed?: number; availability?: { missing?: number; restored?: number } };
        error?: string;
      } | null;
      if (!response.ok || !payload?.summary) {
        throw new Error(payload?.error || `Reconcile failed (HTTP ${response.status}).`);
      }
      toast.success(t("Reconcile complete: archived {missing} missing, restored {restored}, indexed {indexed}.", {
        missing: payload.summary.availability?.missing ?? 0,
        restored: payload.summary.availability?.restored ?? 0,
        indexed: payload.summary.indexed ?? 0,
      }));
      await load(true);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : t("Reconcile failed."));
    } finally {
      setReconciling(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Available videos")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{summary.total}</p>
        </div>
        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Publish-ready")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-green-300 [.light_&]:text-[#167A53]">{summary.readyToPost}</p>
        </div>
        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Needs repair")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-amber-300 [.light_&]:text-[#956C12]">{summary.repair}</p>
        </div>
        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Failed QA")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-red-300 [.light_&]:text-[#B53A45]">{summary.fail}</p>
        </div>
        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Unscored")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{summary.unscored}</p>
        </div>
        <button
          type="button"
          onClick={() => setView((current) => current === "delivered" ? "active" : "delivered")}
          data-spatial-surface="content"
          className={`rounded-[16px] border p-4 text-left ${view === "delivered" ? "border-[#667CF3]/55 bg-[#667CF3]/10" : "border-border"}`}
        >
          <p className="text-xs font-medium text-muted-foreground">{t("Delivered")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-green-300 [.light_&]:text-[#167A53]">{deliveredCount}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">{t("Fully downloaded groups")}</p>
        </button>
        <button
          type="button"
          onClick={() => setView((current) => current === "archive" ? "active" : "archive")}
          data-spatial-surface="content"
          className={`rounded-[16px] border p-4 text-left ${view === "archive" ? "border-[#667CF3]/55 bg-[#667CF3]/10" : "border-border"}`}
        >
          <p className="text-xs font-medium text-muted-foreground">{t("Archived")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{summary.archived}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">{t("{missing} missing · {superseded} superseded", {
            missing: summary.missing,
            superseded: summary.superseded,
          })}</p>
        </button>
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        {PIPELINE_ORDER.map((id) => {
          const meta = PIPELINE_META[id];
          return (
            <button key={id} type="button" data-spatial-surface="content" data-spatial-lift onClick={() => setPipeline(pipeline === id ? "all" : id)} className={`rounded-[16px] border p-4 text-left ${pipeline === id ? "border-[#667CF3]/55 bg-[#667CF3]/10" : "border-border"}`}>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold">{t(meta.label)}</span>
                <span className="rounded-full border border-border/70 bg-muted/50 px-2.5 py-1 text-xs font-medium tabular-nums text-muted-foreground">{summary.byPipeline[id]}</span>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{t(meta.body)}</p>
            </button>
          );
        })}
      </section>

      <section data-spatial-surface="glass" className="flex flex-col gap-3 rounded-[18px] border border-white/[0.1] p-3 lg:flex-row lg:items-center">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[12px] border border-border bg-background px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input value={queryInput} onChange={(event) => setQueryInput(event.target.value)} placeholder={t("Search filename, batch, brand, or parent job")} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
        <select value={gate} onChange={(event) => setGate(event.target.value)} className="h-10 rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]">
          <option value="all">{t("All QA states")}</option>
          <option value="pass">{t("Pass")}</option>
          <option value="repair">{t("Repair")}</option>
          <option value="manual_review">{t("Manual review")}</option>
          <option value="fail">{t("Fail")}</option>
          <option value="unscored">{t("Unscored")}</option>
        </select>
        <button type="button" data-spatial-control data-spatial-button="glass" aria-pressed={bestOnly} onClick={() => setBestOnly((value) => !value)} className={`h-10 px-3 text-xs font-medium ${bestOnly ? "border-[#667CF3]/50 bg-[#667CF3]/10 text-[#9FACFF] [.light_&]:text-[#4E63C6]" : ""}`}>
          {t("Best only ({n})", { n: bestIds.size })}
        </button>
        <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void load(true)} className="inline-flex h-10 items-center justify-center gap-2 px-3 text-xs font-medium">
          <RefreshCw className="h-4 w-4" /> {t("Refresh")}
        </button>
        <button type="button" data-spatial-control data-spatial-button="glass" disabled={reconciling} onClick={() => void reconcileLibrary()} className="inline-flex h-10 items-center justify-center gap-2 px-3 text-xs font-medium disabled:opacity-50">
          {reconciling ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("Reconcile now")}
        </button>
        <button type="button" data-spatial-control data-spatial-button="glass" disabled={selectedIds.size === 0 || bundling} onClick={() => void downloadBundle({ ids: [...selectedIds] }, "parkourforge-selected", selectedIds.size)} className="inline-flex h-10 items-center justify-center gap-2 border-green-500/35 px-3 text-xs font-medium text-green-300 disabled:opacity-40 [.light_&]:text-[#167A53]">
          {bundling ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
          {t("Download selected ({n})", { n: selectedIds.size })}
        </button>
      </section>

      {error && (
        <div className="rounded-[14px] border border-red-500/30 bg-red-500/[0.08] p-4 text-sm text-red-200 [.light_&]:text-[#B53A45]">
          {lang === "zh" ? t("Library failed to load. Check the server connection and retry.") : error}
        </div>
      )}
      {loading ? (
        <div data-spatial-surface="content" className="grid min-h-56 place-items-center rounded-[18px] border border-border"><LoaderCircle className="h-6 w-6 animate-spin text-[#9FACFF] [.light_&]:text-[#4E63C6]" /></div>
      ) : (
        <div className="grid gap-4">
          {groups.map((group, groupIndex) => {
            const passCount = group.renders.filter((render) => render.readyToPost).length;
            const expanded = groupExpansion[group.id] ?? group.renders.length === 1;
            const groupTotal = group.groupDownload.total || group.renders.length;
            // A merged card spans several lineages, so no single group id can
            // address it — bundle the exact rows instead.
            const groupSelection: BundleSelection = group.groupIds.length > 1
              ? { ids: group.renders.map((render) => render.id) }
              : { pipeline: group.pipeline, groupId: group.groupId };
            const startsMasterSection = group.kind === "master"
              && (groupIndex === 0 || groups[groupIndex - 1].kind !== "master");
            const groupFullyDownloaded = groupTotal > 0 && group.groupDownload.downloaded >= groupTotal;
            const groupDownloadedAt = group.groupDownload.lastDownloadedAt
              ? new Date(group.groupDownload.lastDownloadedAt).toLocaleString(lang === "zh" ? "zh-CN" : undefined)
              : "";
            return (
              <Fragment key={group.id}>
                {startsMasterSection && (
                  <div className="flex items-center gap-3 pt-2">
                    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("Masters awaiting variants")}
                    </span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                )}
                <section data-spatial-surface="glass" className="overflow-hidden rounded-[20px] border border-white/[0.1]">
                <header className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Layers3 className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />
                      <h2 className="truncate text-sm font-semibold">
                        {t(group.title)}{group.batchLabel ? ` · ${group.batchLabel}` : ""}
                      </h2>
                      {group.kind === "master" && (
                        <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">{t("Master only")}</span>
                      )}
                    </div>
                    {/* Counts and receipts live on their own line so the title
                        row stays readable at a glance (operator request). */}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">{t("{n} videos", { n: groupTotal })}</span>
                      {group.groupIds.length > 1 && (
                        <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
                          {t("{n} lineages merged", { n: group.groupIds.length })}
                        </span>
                      )}
                      {passCount > 0 && <span className="inline-flex items-center gap-1 rounded-full border border-green-500/20 bg-green-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-green-300 [.light_&]:text-[#167A53]"><CheckCircle2 className="h-3 w-3" />{t("{n} publish-ready", { n: passCount })}</span>}
                      {group.groupDownload.downloaded > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-green-500/20 bg-green-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-green-300 [.light_&]:text-[#167A53]">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("{downloaded}/{total} downloaded", {
                            downloaded: group.groupDownload.downloaded,
                            total: groupTotal,
                          })}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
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
                      data-spatial-control data-spatial-button="glass"
                      className="inline-flex h-9 w-9 items-center justify-center"
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                    <Link href={PIPELINE_META[group.pipeline].href} data-spatial-control data-spatial-button="glass" className="inline-flex h-9 items-center gap-2 px-3 text-xs font-medium"><Search className="h-3.5 w-3.5" />{t("Open workspace")}</Link>
                    {view === "active" && <button
                      type="button"
                      disabled={bundling}
                      onClick={() => {
                        if (
                          groupFullyDownloaded &&
                          !window.confirm(t("This group was fully downloaded at {time}. Download it again?", {
                            time: groupDownloadedAt,
                          }))
                        ) return;
                        void downloadBundle(groupSelection, group.title, groupTotal);
                      }}
                      data-spatial-control data-spatial-button="glass"
                      className="inline-flex h-9 items-center gap-2 border-green-500/35 px-3 text-xs font-medium text-green-300 [.light_&]:text-[#167A53]"
                    >
                      <FolderDown className="h-3.5 w-3.5" />
                      {t(groupFullyDownloaded ? "Download group again" : "Download group")}
                    </button>}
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
              </Fragment>
            );
          })}
          {groups.length === 0 && <div data-spatial-inset className="rounded-[18px] border border-dashed border-border p-12 text-center text-sm text-muted-foreground">{view === "delivered"
            ? t("No groups are fully downloaded yet.")
            : view === "active" && deliveredCount > 0 && visibleRenders.length > 0
              ? t("Everything here has been downloaded — switch to Delivered to review it.")
              : t("No final videos match these filters.")}</div>}
        </div>
      )}

      {cursor && !loading && (
        <button type="button" data-spatial-control data-spatial-button="glass" disabled={loadingMore} onClick={() => void load(false, cursor)} className="mx-auto inline-flex h-10 items-center gap-2 px-4 text-xs font-medium disabled:opacity-50">
          {loadingMore && <LoaderCircle className="h-4 w-4 animate-spin" />}{t("Load all")}
        </button>
      )}
    </div>
  );
}
