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
    loadQueue().catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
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
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <div className="flex flex-col gap-4 border-b border-border pb-5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Lightbulb className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">{t("Ideas")}</h1>
              <p className="text-xs text-muted-foreground">{t("Idea inbox")}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t("Company")}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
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
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Search className="h-4 w-4" />
              {busy === "scan" ? t("Scanning...") : t("Scan for ideas")}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runRefresh().catch((error) => toast.error(error.message))}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className="h-4 w-4" />
              {t("Refresh")}
            </button>
          </div>
        </div>

        <section className="grid gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">{t("Brand")}</div>
            <div className="mt-1 text-sm font-semibold">{activeCompany.name}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">{t("Ideas")}</div>
            <div className="mt-1 text-sm font-semibold">{queue?.total ?? 0}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">{t("Top score")}</div>
            <div className="mt-1 text-sm font-semibold">{formatScore(topScore)}</div>
          </div>
        </section>

        <section className="rounded-lg border border-border bg-card p-5">
          <div className="mb-4 flex flex-col gap-1">
            <h2 className="text-sm font-semibold">{t("Candidate list")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Review source material, then send the best angle into Create.")}
            </p>
          </div>

          <div className="grid gap-3">
            {scanMessage && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
                {scanMessage}
              </div>
            )}
            {initialLoading ? (
              <div className="rounded-lg border border-border bg-background p-5">
                <div className="h-4 w-40 animate-shimmer rounded" />
                <div className="mt-4 grid gap-3">
                  {[0, 1, 2].map((item) => (
                    <div key={item} className="h-16 animate-shimmer rounded-lg" />
                  ))}
                </div>
              </div>
            ) : queueError ? (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-5 text-sm text-red-100">
                {t("Ideas could not load: {error}", { error: queueError })}
              </div>
            ) : (
              <>
                {lang === "zh" && translationBusy && (
                  <div className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-4 py-3 text-sm text-blue-100">
                    {t("Translating candidate summaries...")}
                  </div>
                )}
                {lang === "zh" && translationError && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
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
                  <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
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
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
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
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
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
