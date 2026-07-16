"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Lightbulb, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { CandidateCard } from "@/components/discovery/candidate-card";
import {
  ACTIVE_PRODUCTION_COMPANY_CONFIGS,
  COMPANY_CONFIGS,
  DEFAULT_COMPANY_ID,
  type CompanyId,
} from "@/config/brand";
import type { QueueEntryDto } from "@/lib/discovery/types";
import type { CandidateTranslation, CandidateTranslationInput } from "@/lib/discovery/candidateTranslation";
import { useLanguage, useT } from "@/lib/i18n";

const CANDIDATES_PER_PAGE = 8;

type QueueResponse = {
  entries: QueueEntryDto[];
  total: number;
  outputDir: string;
};

type ScanPlatformSummary = {
  fetched: number;
  keptAfterFilters: number;
  scored: number;
  disabled: boolean;
  rateLimited: boolean;
  errors: string[];
};

type ScanResponse = {
  newCount?: number;
  totalQueued?: number;
  perPlatform?: Record<string, ScanPlatformSummary>;
  error?: string;
};

function formatScore(score: number | undefined): string {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return "--";
  }
  return Math.round(score).toString();
}

function ideasUnavailableMessage(lang: "en" | "zh"): string {
  return lang === "zh"
    ? "暂时无法加载灵感数据。请检查工作服务连接后重试。"
    : "Ideas are temporarily unavailable. Check the worker connection, then try again.";
}

function retryActionLabel(lang: "en" | "zh"): string {
  return lang === "zh" ? "重试" : "Try again";
}

function technicalDetailsLabel(lang: "en" | "zh"): string {
  return lang === "zh" ? "技术详情" : "Technical details";
}

export default function DiscoveryPage() {
  const t = useT();
  const { lang } = useLanguage();
  const [companyId, setCompanyId] = useState<CompanyId>(DEFAULT_COMPANY_ID);
  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [queueError, setQueueError] = useState("");
  const [scanMessage, setScanMessage] = useState("");
  const [busy, setBusy] = useState<"scan" | "refresh" | null>(null);
  const [candidatePage, setCandidatePage] = useState(0);
  const [translations, setTranslations] = useState<Record<string, CandidateTranslation>>({});
  const [translationBusy, setTranslationBusy] = useState(false);
  const [translationError, setTranslationError] = useState(false);
  const activeCompany = COMPANY_CONFIGS[companyId];

  const loadQueue = useCallback(async () => {
    setBusy((current) => current ?? "refresh");
    try {
      const res = await fetch(`/api/discovery/queue?company=${companyId}&limit=50`, {
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(t("Ideas failed: HTTP {status}", { status: res.status }));
      }
      setQueue((await res.json()) as QueueResponse);
      setQueueError("");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setQueueError(message);
      throw error;
    } finally {
      setBusy((current) => (current === "refresh" ? null : current));
    }
  }, [companyId, t]);

  useEffect(() => {
    void loadQueue().catch(() => undefined);
  }, [loadQueue]);

  const entries = useMemo(() => queue?.entries ?? [], [queue]);
  const candidatePageCount = Math.max(1, Math.ceil(entries.length / CANDIDATES_PER_PAGE));
  const visibleEntries = useMemo(
    () => entries.slice(candidatePage * CANDIDATES_PER_PAGE, (candidatePage + 1) * CANDIDATES_PER_PAGE),
    [candidatePage, entries],
  );
  const initialLoading = queue === null && busy === "refresh" && !queueError;
  const topScore = useMemo(
    () =>
      entries.reduce<number | undefined>((best, entry) => {
        const score = entry.scores.compositeScore[companyId];
        if (typeof score !== "number" || Number.isNaN(score)) {
          return best;
        }
        return typeof best === "number" ? Math.max(best, score) : score;
      }, undefined),
    [companyId, entries],
  );

  useEffect(() => {
    setCandidatePage(0);
    setTranslations({});
    setTranslationError(false);
  }, [companyId]);

  useEffect(() => {
    if (candidatePage >= candidatePageCount) setCandidatePage(candidatePageCount - 1);
  }, [candidatePage, candidatePageCount]);

  useEffect(() => {
    if (lang !== "zh" || visibleEntries.length === 0) {
      setTranslationBusy(false);
      setTranslationError(false);
      return;
    }
    const unresolved = visibleEntries.filter(
      (entry) => !translations[`${companyId}:${entry.candidate.id}`],
    );
    if (unresolved.length === 0) {
      setTranslationBusy(false);
      setTranslationError(false);
      return;
    }

    const controller = new AbortController();
    const translationInputs: CandidateTranslationInput[] = unresolved.map((entry) => {
      const plan = entry.bridgePlans?.[companyId];
      const title = entry.candidate.title || entry.candidate.url;
      const hook =
        plan?.recommendedHook?.trim() ||
        title ||
        entry.candidate.text.split(/[.!?]\s/)[0]?.trim() ||
        "Untitled idea";
      return {
        candidateId: entry.candidate.id,
        companyId,
        hook,
        sourcePain: plan?.sourcePain?.trim() || "",
        reason: entry.scores.reasons[companyId]?.trim() || "",
        sourceText: entry.candidate.text,
      };
    });

    setTranslationBusy(true);
    setTranslationError(false);
    void fetch("/api/discovery/translations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: translationInputs }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => null) as { translations?: CandidateTranslation[] } | null;
        if (
          !response.ok ||
          !Array.isArray(payload?.translations) ||
          payload.translations.length !== translationInputs.length
        ) {
          throw new Error("translation unavailable");
        }
        setTranslations((current) => {
          const next = { ...current };
          for (const translation of payload.translations!) {
            next[`${companyId}:${translation.candidateId}`] = translation;
          }
          return next;
        });
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setTranslationError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setTranslationBusy(false);
      });
    return () => controller.abort();
  }, [companyId, lang, translations, visibleEntries]);

  const runScan = async () => {
    setBusy("scan");
    try {
      const res = await fetch("/api/discovery/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId }),
      });
      const summary = (await res.json().catch(() => ({}))) as ScanResponse;
      if (!res.ok) {
        throw new Error(summary.error || t("Scan failed: HTTP {status}", { status: res.status }));
      }
      await loadQueue();
      const providerErrors = Object.entries(summary.perPlatform ?? {})
        .flatMap(([provider, platform]) =>
          platform.errors.slice(0, 3).map((error) => `${provider}: ${error}`),
        );
      if ((summary.newCount ?? 0) === 0 && providerErrors.length > 0) {
        const message = t("No ideas found. {errors}", { errors: providerErrors.join(" · ") });
        setScanMessage(message);
        toast.error(message);
      } else {
        const message = t("{brand} ideas refreshed: {newCount} new, {queued} queued.", {
          brand: activeCompany.name,
          newCount: summary.newCount ?? 0,
          queued: summary.totalQueued ?? queue?.total ?? 0,
        });
        setScanMessage(message);
        toast.success(message);
      }
    } finally {
      setBusy(null);
    }
  };

  const runRefresh = async () => {
    await loadQueue();
    toast.success(t("Ideas loaded."));
  };

  return (
    <main
      data-spatial-page
      className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8"
    >
      <div className="mx-auto flex max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="flex flex-col gap-4 pb-1 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div
              data-spatial-surface="glass"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[16px] border border-white/[0.08] text-[#AAB5FF] [.light_&]:text-[#4E63C6]"
            >
              <Lightbulb className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-[-0.025em]">{t("Ideas")}</h1>
              <p className="mt-1 text-sm text-[#A4ADB8] [.light_&]:text-[#526071]">{t("Idea inbox")}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t("Company")}
              className="h-10 rounded-[12px] border border-border bg-background px-3 text-sm font-medium outline-none focus:border-[#667CF3]"
              value={companyId}
              onChange={(event) => setCompanyId(event.target.value as CompanyId)}
            >
              {ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy === "scan"}
              onClick={() => void runScan().catch((error) => toast.error(error.message))}
              data-spatial-primary
              className="inline-flex h-10 items-center justify-center gap-2 px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Search className="h-4 w-4" />
              {busy === "scan" ? t("Scanning...") : t("Scan for ideas")}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runRefresh().catch(() => toast.error(ideasUnavailableMessage(lang)))}
              data-spatial-control
              data-spatial-button="glass"
              className="inline-flex h-10 items-center justify-center gap-2 px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className="h-4 w-4" />
              {t("Refresh")}
            </button>
          </div>
        </header>

        <section className="grid gap-3 md:grid-cols-3">
          <div data-spatial-surface="content" className="rounded-[18px] border border-border p-4">
            <div className="text-xs font-medium text-muted-foreground">{t("Brand")}</div>
            <div className="mt-2 text-lg font-semibold tracking-[-0.015em]">{activeCompany.name}</div>
          </div>
          <div data-spatial-surface="content" className="rounded-[18px] border border-border p-4">
            <div className="text-xs font-medium text-muted-foreground">{t("Ideas")}</div>
            <div className="mt-2 text-2xl font-semibold tabular-nums">{queue?.total ?? 0}</div>
          </div>
          <div data-spatial-surface="content" className="rounded-[18px] border border-border p-4">
            <div className="text-xs font-medium text-muted-foreground">{t("Top score")}</div>
            <div className="mt-2 text-2xl font-semibold tabular-nums text-[#9FACFF] [.light_&]:text-[#4E63C6]">{formatScore(topScore)}</div>
          </div>
        </section>

        <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-4 sm:p-6">
          <div className="mb-4 flex flex-col gap-1">
            <h2 className="text-sm font-semibold">{t("Candidate list")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Review source material, then send the best angle into Create.")}
            </p>
          </div>

          <div className="grid gap-3">
            {scanMessage && (
              <div className="rounded-[14px] border border-amber-500/25 bg-amber-500/[0.08] p-4 text-sm text-amber-200 [.light_&]:text-[#956C12]">
                {scanMessage}
              </div>
            )}
            {initialLoading ? (
              <div data-spatial-surface="content" className="rounded-[16px] border border-border p-5">
                <div className="h-4 w-40 animate-shimmer rounded" />
                <div className="mt-4 grid gap-3">
                  {[0, 1, 2].map((item) => (
                    <div key={item} className="h-16 animate-shimmer rounded-lg" />
                  ))}
                </div>
              </div>
            ) : queueError ? (
              <div role="alert" className="rounded-[14px] border border-red-500/25 bg-red-500/[0.08] p-5 text-sm text-red-200 [.light_&]:text-[#B53A45]">
                <p className="font-medium">{ideasUnavailableMessage(lang)}</p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void loadQueue().catch(() => toast.error(ideasUnavailableMessage(lang)))}
                    data-spatial-control
                    data-spatial-button="glass"
                    className="inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {retryActionLabel(lang)}
                  </button>
                  <details className="text-xs text-red-200/75 [.light_&]:text-[#8E2E38]">
                    <summary className="cursor-pointer select-none font-medium">
                      {technicalDetailsLabel(lang)}
                    </summary>
                    <p className="mt-2 break-all font-mono text-[11px] leading-5">{queueError}</p>
                  </details>
                </div>
              </div>
            ) : (
              <>
                {lang === "zh" && translationBusy && (
                  <div className="rounded-[14px] border border-blue-500/25 bg-blue-500/[0.08] px-4 py-3 text-sm text-blue-200 [.light_&]:text-[#4E63C6]">
                    {t("Translating candidate summaries...")}
                  </div>
                )}
                {lang === "zh" && translationError && (
                  <div className="rounded-[14px] border border-amber-500/25 bg-amber-500/[0.08] px-4 py-3 text-sm text-amber-200 [.light_&]:text-[#956C12]">
                    {t("Chinese summaries could not load. English originals remain available under source details.")}
                  </div>
                )}
                {visibleEntries.map((entry) => (
                  <CandidateCard
                    key={entry.candidate.id}
                    entry={entry}
                    companyId={companyId}
                    translation={translations[`${companyId}:${entry.candidate.id}`]}
                    translationPending={lang === "zh" && translationBusy}
                  />
                ))}
                {entries.length === 0 && (
                  <div data-spatial-inset className="rounded-[16px] border border-dashed border-border p-10 text-center text-sm leading-6 text-muted-foreground">
                    {t("No ideas in the local queue for {brand}. Run a scan after provider keys are configured, or paste an idea in Create.", {
                      brand: activeCompany.name,
                    })}
                  </div>
                )}
                {entries.length > CANDIDATES_PER_PAGE && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                    <button
                      type="button"
                      disabled={candidatePage === 0}
                      onClick={() => setCandidatePage((current) => Math.max(0, current - 1))}
                      data-spatial-control
                      data-spatial-button="glass"
                      className="inline-flex h-9 items-center gap-2 px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      {t("Previous page")}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {t("Page {page} of {pages}", { page: candidatePage + 1, pages: candidatePageCount })}
                    </span>
                    <button
                      type="button"
                      disabled={candidatePage + 1 >= candidatePageCount}
                      onClick={() => setCandidatePage((current) => Math.min(candidatePageCount - 1, current + 1))}
                      data-spatial-control
                      data-spatial-button="glass"
                      className="inline-flex h-9 items-center gap-2 px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t("Next page")}
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
