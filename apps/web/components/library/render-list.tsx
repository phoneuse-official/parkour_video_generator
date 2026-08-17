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
import { buildPublishingGroups, type RenderGroup } from "@/lib/libraryGrouping";
import { trackUiEvent } from "@/lib/uiTelemetry";

const PIPELINE_ORDER: LibraryPipeline[] = ["remix", "exclusive", "production"];
const PUBLISHED_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
// "Ready" is deliverability, not a QA verdict: speed-mode renders ship unscored
// (990 of 1002 remix rows), so gating this tab on the gate would empty it.
type LibraryView = "active" | "delivered" | "publishedArchive" | "archive";
const VIEW_TABS: Array<{ id: LibraryView; label: string }> = [
  { id: "active", label: "Ready to hand over" },
  { id: "delivered", label: "Downloaded" },
  { id: "publishedArchive", label: "Archive" },
  { id: "archive", label: "Needs attention" },
];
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
    body: "Finished videos packed into 65-video publishing hand-overs.",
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
    href: "/create?mode=production",
  },
};

type BundleSelection =
  | { ids: string[] }
  | { pipeline: LibraryPipeline; groupId: string };

function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function mergeUnique(current: LibraryRender[], incoming: LibraryRender[]): LibraryRender[] {
  const rows = new Map(current.map((render) => [render.id, render]));
  for (const render of incoming) rows.set(render.id, render);
  return Array.from(rows.values()).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function isFullyDownloaded(group: RenderGroup): boolean {
  const total = group.groupDownload.total || group.renders.length;
  return total > 0 && group.groupDownload.downloaded >= total;
}

function isPublishedArchive(group: RenderGroup, now: number): boolean {
  if (!isFullyDownloaded(group) || !group.groupDownload.lastDownloadedAt) return false;
  const publishedAt = Date.parse(group.groupDownload.lastDownloadedAt);
  return Number.isFinite(publishedAt) && now - publishedAt >= PUBLISHED_RETENTION_MS;
}

export function RenderList() {
  const t = useT();
  const { lang } = useLanguage();
  const [pipeline, setPipeline] = useState<"all" | LibraryPipeline>("all");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [gate, setGate] = useState("all");
  const [view, setView] = useState<LibraryView>("active");
  const [retentionNow, setRetentionNow] = useState(() => Date.now());
  const [renders, setRenders] = useState<LibraryRender[]>([]);
  const [summary, setSummary] = useState<LibrarySummary>(EMPTY_SUMMARY);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Each in-flight batch download is tracked by its own key, so downloading one
  // delivery never disables the others. A single boolean here made every other
  // "Download group" button read as "waiting" until the first finished
  // (operator: 下载一个列表时点不了下一个列表, 显示等待中). Server-side bundling
  // is just a manifest write, so concurrent downloads are safe.
  const [bundlingKeys, setBundlingKeys] = useState<Set<string>>(new Set());
  const isBundling = (key: string) => bundlingKeys.has(key);
  const [reconciling, setReconciling] = useState(false);
  const [groupExpansion, setGroupExpansion] = useState<Record<string, boolean>>({});
  const receiptRefreshTimers = useRef<number[]>([]);
  // Every filter change starts a new load. The previous cursor walk can still
  // be mid-flight and would merge its rows into the new list — that is how
  // selecting Remix ended up showing the whole library.
  const loadGeneration = useRef(0);

  useEffect(() => () => clearReceiptRefreshTimers(), []);
  useEffect(() => {
    const timer = window.setInterval(() => setRetentionNow(Date.now()), 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);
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

  const publishingViews = useMemo(() => {
    const isRecentRemixDownload = (render: LibraryRender) => {
      if (render.pipeline !== "remix" || !render.downloadedAt) return false;
      const downloadedAt = Date.parse(render.downloadedAt);
      return Number.isFinite(downloadedAt) && retentionNow - downloadedAt < PUBLISHED_RETENTION_MS;
    };
    const isArchivedRemixDownload = (render: LibraryRender) =>
      render.pipeline === "remix" && Boolean(render.downloadedAt) && !isRecentRemixDownload(render);

    // Remix videos are fungible posting inventory. Download receipts partition
    // the rows BEFORE 65-packs are built: a downloaded row disappears from the
    // pickup list immediately and can never contaminate a fresh hand-over pack.
    // Exclusive/Production retain their established batch-level lifecycle.
    const active = buildPublishingGroups(renders.filter((render) =>
      render.pipeline !== "remix" || !render.downloadedAt)).filter((group) =>
      group.pipeline === "remix" || !isFullyDownloaded(group));
    const delivered = buildPublishingGroups(renders.filter((render) =>
      render.pipeline !== "remix" || isRecentRemixDownload(render))).filter((group) =>
      group.pipeline === "remix"
        ? group.renders.length > 0
        : group.groupDownload.downloaded > 0 && !isPublishedArchive(group, retentionNow));
    const publishedArchive = buildPublishingGroups(renders.filter((render) =>
      render.pipeline !== "remix" || isArchivedRemixDownload(render))).filter((group) =>
      group.pipeline === "remix"
        ? group.renders.length > 0
        : isPublishedArchive(group, retentionNow));
    return { active, delivered, publishedArchive };
  }, [renders, retentionNow]);
  const groups = view === "archive" ? buildPublishingGroups(renders)
    : publishingViews[view];
  const viewCounts = {
    active: publishingViews.active.length,
    delivered: publishingViews.delivered.length,
    publishedArchive: publishingViews.publishedArchive.length,
    archive: summary.archived,
  };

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

  async function downloadBundle(
    selection: BundleSelection,
    label: string,
    expectedCount?: number,
    bundleKey = "selected",
    options?: { skipDownloaded?: boolean },
  ) {
    if ("ids" in selection && selection.ids.length === 0) return;
    if (isBundling(bundleKey)) return;
    setBundlingKeys((current) => new Set(current).add(bundleKey));
    trackUiEvent("download_started", {
      control: "library_batch_download",
      entityType: "delivery_batch",
      entityId: "groupId" in selection ? selection.groupId : "selected",
      count: expectedCount,
    });
    try {
      const response = await fetch("/api/library/bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...selection, label, ...(options?.skipDownloaded ? { skipDownloaded: true } : {}) }),
      });
      const payload = await response.json().catch(() => null) as { bundle?: { href?: string; count?: number }; error?: string } | null;
      // 409 = the client's receipt state is stale (someone else already
      // downloaded these, or the files left the disk) — resync, don't scold.
      if (response.status === 409) {
        toast.info(t(payload?.error || "Every video in this selection was already downloaded."));
        scheduleReceiptRefresh();
        return;
      }
      if (!response.ok || !payload?.bundle?.href) throw new Error(payload?.error || `Bundle failed (HTTP ${response.status}).`);
      // A server that predates skipDownloaded ignores the flag and bundles the
      // whole group; shipping that archive would betray the button's promise.
      if (options?.skipDownloaded && typeof expectedCount === "number" && (payload.bundle.count ?? 0) > expectedCount) {
        toast.error(t("The server does not support partial downloads yet — deploy the latest release first."));
        return;
      }
      toast.success(t("Bundle ready: {n} videos", { n: payload.bundle.count ?? expectedCount ?? 0 }));
      trackUiEvent("download_completed", {
        control: "library_batch_download",
        entityType: "delivery_batch",
        entityId: "groupId" in selection ? selection.groupId : "selected",
        count: payload.bundle.count ?? expectedCount,
      });
      window.location.assign(payload.bundle.href);
      scheduleReceiptRefresh();
    } catch (reason) {
      trackUiEvent("download_failed", {
        control: "library_batch_download",
        entityType: "delivery_batch",
        entityId: "groupId" in selection ? selection.groupId : "selected",
      });
      toast.error(
        lang === "zh"
          ? t("Bundle failed. Check the server connection and retry.")
          : reason instanceof Error ? reason.message : t("Bundle failed."),
      );
    } finally {
      setBundlingKeys((current) => {
        const next = new Set(current);
        next.delete(bundleKey);
        return next;
      });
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
      {/* Counts belong next to the thing they filter, not in a row of boxes
          that pushes every video below the fold (operator: "七八张统计卡"). */}
      <section className="flex flex-wrap items-center gap-2">
        {VIEW_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setView(tab.id)}
            data-spatial-control
            className={`inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium ${
              view === tab.id
                ? "border-[#667CF3]/55 bg-[#667CF3]/12 text-foreground"
                : "border-border text-muted-foreground"
            }`}
          >
            {t(tab.label)}
            <span className="tabular-nums text-xs text-muted-foreground">{viewCounts[tab.id]}</span>
          </button>
        ))}
        <span className="mx-1 hidden h-5 w-px bg-border sm:block" />
        {PIPELINE_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => setPipeline(pipeline === id ? "all" : id)}
            data-spatial-control
            className={`inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium ${
              pipeline === id
                ? "border-[#667CF3]/55 bg-[#667CF3]/12 text-foreground"
                : "border-border text-muted-foreground"
            }`}
          >
            {t(PIPELINE_META[id].label)}
            <span className="tabular-nums text-xs text-muted-foreground">{summary.byPipeline[id]}</span>
          </button>
        ))}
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
        <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void load(true)} className="inline-flex h-10 items-center justify-center gap-2 px-3 text-xs font-medium">
          <RefreshCw className="h-4 w-4" /> {t("Refresh")}
        </button>
        <button type="button" data-spatial-control data-spatial-button="glass" disabled={reconciling} onClick={() => void reconcileLibrary()} className="inline-flex h-10 items-center justify-center gap-2 px-3 text-xs font-medium disabled:opacity-50">
          {reconciling ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("Reconcile now")}
        </button>
        <button type="button" data-spatial-control data-spatial-button="glass" disabled={selectedIds.size === 0 || isBundling("selected")} onClick={() => void downloadBundle({ ids: [...selectedIds] }, "parkourforge-selected", selectedIds.size, "selected")} className="inline-flex h-10 items-center justify-center gap-2 border-green-500/35 px-3 text-xs font-medium text-green-300 disabled:opacity-40 [.light_&]:text-[#167A53]">
          {isBundling("selected") ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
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
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {groups.map((group, groupIndex) => {
            const expanded = groupExpansion[group.id] ?? group.renders.length === 1;
            const groupTotal = group.groupDownload.total || group.renders.length;
            // A merged card spans several lineages, so no single group id can
            // address it — bundle the exact rows instead.
            const groupSelection: BundleSelection = group.rowSelection || group.groupIds.length > 1
              ? { ids: group.renders.map((render) => render.id) }
              : { pipeline: group.pipeline, groupId: group.groupId };
            const startsMasterSection = group.kind === "master"
              && (groupIndex === 0 || groups[groupIndex - 1].kind !== "master");
            const groupFullyDownloaded = groupTotal > 0 && group.groupDownload.downloaded >= groupTotal;
            const groupPartiallyDownloaded = !groupFullyDownloaded && group.groupDownload.downloaded > 0;
            // A merged card can only bundle the rows the client can see, so its
            // remainder must be counted from those rows — the authority-wide
            // number may include rows hidden by the active gate/query filters.
            const groupIsMerged = group.rowSelection || group.groupIds.length > 1;
            const groupUndownloadedIds = group.renders.filter((render) => !render.downloadedAt).map((render) => render.id);
            const groupRemaining = groupIsMerged
              ? groupUndownloadedIds.length
              : Math.max(0, groupTotal - group.groupDownload.downloaded);
            const groupDownloadedAt = group.groupDownload.lastDownloadedAt
              ? new Date(group.groupDownload.lastDownloadedAt).toLocaleString(lang === "zh" ? "zh-CN" : undefined)
              : "";
            return (
              <Fragment key={group.id}>
                {startsMasterSection && (
                  <div className="flex items-center gap-3 pt-2 md:col-span-2 xl:col-span-3">
                    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("Masters awaiting variants")}
                    </span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                )}
                <section data-spatial-surface="glass" className={`overflow-hidden rounded-[20px] border border-white/[0.1] ${expanded ? "md:col-span-2 xl:col-span-3" : ""}`}>
                <header className="flex gap-4 border-b border-border p-4">
                  {/* The poster carries the card: these renders differ by the
                      broll on screen, so a frame identifies a batch faster than
                      any label can. */}
                  <button
                    type="button"
                    onClick={() => setGroupExpansion((current) => ({ ...current, [group.id]: !expanded }))}
                    aria-expanded={expanded}
                    aria-label={t(expanded ? "Collapse group" : "Expand group")}
                    className="relative aspect-[9/16] w-24 shrink-0 overflow-hidden rounded-[12px] border border-border bg-muted/40 sm:w-28 xl:w-32"
                  >
                    {group.coverUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={group.coverUrl}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="grid h-full w-full place-items-center text-muted-foreground">
                        <Layers3 className="h-5 w-5" />
                      </span>
                    )}
                    {group.durationSec ? (
                      <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white">
                        {formatDuration(group.durationSec)}
                      </span>
                    ) : null}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-sm font-semibold">
                        {t(group.title)}{group.batchLabel ? ` · ${group.batchLabel}` : ""}
                      </h2>
                      <span className="rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{t(PIPELINE_META[group.pipeline].label)}</span>
                      {group.pipeline === "remix" && group.peterAssetLabel ? (
                        <span className="rounded-full border border-[#667CF3]/30 bg-[#667CF3]/10 px-2 py-0.5 text-[10px] font-medium text-[#AEB8FF] [.light_&]:text-[#4053B8]">
                          {t(group.peterAssetLabel)}
                        </span>
                      ) : null}
                      {group.kind === "master" && (
                        <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">{t("Master only")}</span>
                      )}
                    </div>
                    {/* Counts and receipts live on their own line so the title
                        row stays readable at a glance (operator request). */}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">{t("{n} videos", { n: groupTotal })}</span>
                      {group.groupDownload.downloaded > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-green-500/20 bg-green-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-green-300 [.light_&]:text-[#167A53]">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("{downloaded}/{total} downloaded", {
                            downloaded: group.groupDownload.downloaded,
                            total: groupTotal,
                          })}
                        </span>
                      )}
                      {view === "delivered" && groupPartiallyDownloaded && (
                        <span className="rounded-full border border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-amber-300 [.light_&]:text-[#8A6116]">
                          {t("Partially delivered — {n} still pending", { n: groupRemaining })}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {new Date(group.latestAt).toLocaleString(lang === "zh" ? "zh-CN" : undefined)}
                    </p>
                    {group.pipeline === "remix" && group.sourceLineages.length > 0 && (
                      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {t("{n} source masters", { n: group.sourceLineages.length })}
                        </span>
                        {group.sourceLineages.slice(0, 3).map((lineage) => (
                          <span
                            key={lineage.id}
                            data-remix-source-lineage={lineage.id}
                            aria-label={`${lineage.title} · ${lineage.id} · ${lineage.count}`}
                            title={`${lineage.title} · ${lineage.id}`}
                            className="max-w-48 truncate rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] text-muted-foreground"
                          >
                            {lineage.title} · {lineage.id.slice(0, 12)}{lineage.count > 1 ? ` · ${lineage.count}` : ""}
                          </span>
                        ))}
                        {group.sourceLineages.length > 3 && (
                          <span className="text-[10px] text-muted-foreground">
                            +{group.sourceLineages.length - 3}
                          </span>
                        )}
                      </div>
                    )}
                    {groupFullyDownloaded && groupDownloadedAt && (
                      <p className="mt-1 text-xs font-medium text-green-400">
                        {t("Batch downloaded {time}", { time: groupDownloadedAt })}
                      </p>
                    )}
                  </div>

                  <div className="ml-auto flex shrink-0 flex-col items-end gap-2">
                    {view === "active" && <button
                      type="button"
                      disabled={isBundling(group.id) || (groupPartiallyDownloaded && groupIsMerged && groupRemaining === 0)}
                      title={groupPartiallyDownloaded && groupIsMerged && groupRemaining === 0
                        ? t("The undownloaded videos are hidden by the current filters.")
                        : undefined}
                      onClick={() => {
                        if (
                          groupFullyDownloaded &&
                          !window.confirm(t("This group was fully downloaded at {time}. Download it again?", {
                            time: groupDownloadedAt,
                          }))
                        ) return;
                        // A partially delivered group bundles only what the
                        // delivery person does not have yet — never all N again.
                        // Merged cards address their visible undownloaded rows
                        // directly; single-lineage cards let the server resolve
                        // the whole group and drop receipted members.
                        void downloadBundle(
                          groupPartiallyDownloaded && groupIsMerged ? { ids: groupUndownloadedIds } : groupSelection,
                          group.title,
                          groupPartiallyDownloaded ? groupRemaining : groupTotal,
                          group.id,
                          groupPartiallyDownloaded ? { skipDownloaded: true } : undefined,
                        );
                      }}
                      data-spatial-control data-spatial-button="glass"
                      className="inline-flex h-9 items-center gap-2 border-green-500/35 px-3 text-xs font-medium text-green-300 disabled:opacity-60 [.light_&]:text-[#167A53]"
                    >
                      {isBundling(group.id)
                        ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        : <FolderDown className="h-3.5 w-3.5" />}
                      {isBundling(group.id)
                        ? t("Preparing…")
                        : groupFullyDownloaded
                          ? t("Download group again")
                          : groupPartiallyDownloaded
                            ? t("Download remaining ({n})", { n: groupRemaining })
                            : t("Download group")}
                    </button>}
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
                  </div>
                </header>
                {expanded && (
                  <div className="grid gap-2 p-3">
                    {group.renders.map((render) => (
                      <RenderCard
                        key={render.id}
                        render={render}
                        selected={selectedIds.has(render.id)}
                        onToggleSelected={() => toggleSelected(render.id)}
                        onDownloadStarted={scheduleReceiptRefresh}
                      />
                    ))}
                    <Link href={PIPELINE_META[group.pipeline].href} data-spatial-control data-spatial-button="glass" className="mt-1 inline-flex h-10 w-fit items-center gap-2 px-3 text-xs font-medium"><Search className="h-3.5 w-3.5" />{t("Open workspace")}</Link>
                  </div>
                )}
                </section>
              </Fragment>
            );
          })}
          {groups.length === 0 && <div data-spatial-inset className="rounded-[18px] border border-dashed border-border p-12 text-center text-sm text-muted-foreground">{view === "delivered"
            ? t("No downloaded videos yet.")
            : view === "publishedArchive"
              ? t("Published batches move here after three days.")
            : view === "active" && (publishingViews.delivered.length > 0 || publishingViews.publishedArchive.length > 0) && renders.length > 0
              ? t("Everything here has been downloaded — switch to Downloaded to review it.")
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
