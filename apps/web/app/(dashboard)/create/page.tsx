"use client";

import { use, useEffect, useState, type KeyboardEvent } from "react";
import { Clapperboard, FileText, Gauge, MonitorPlay, Upload } from "lucide-react";
import { ExclusiveClientPanel } from "@/components/create/exclusive-client-panel";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { ProductionDashboard } from "@/components/production/production-dashboard";
import { useT } from "@/lib/i18n";
import { normalizeSourceMedia, type SourceMediaItem } from "@/lib/sourceMedia";
import {
  isScriptSeedType,
  ScriptIntakePanel,
  type ScriptSeedType,
} from "@/components/create/script-intake-panel";

type CreateTab = "script" | "remix" | "exclusive" | "production";

const CREATE_TABS: CreateTab[] = ["remix", "script", "exclusive", "production"];

type CreatePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstSearchParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function resolveInitialCreateTab(
  searchParams: Record<string, string | string[] | undefined>,
): CreateTab {
  const mode = firstSearchParam(searchParams.mode);
  const hasScriptSeed =
    isScriptSeedType(firstSearchParam(searchParams.seed)) ||
    Boolean(firstSearchParam(searchParams.text));
  if (hasScriptSeed && mode !== "remix") return "script";
  if (mode === "dapital") return "exclusive";
  if (mode === "script" || mode === "remix" || mode === "exclusive" || mode === "production") {
    return mode;
  }
  return "script";
}

export default function CreatePage({ searchParams }: CreatePageProps) {
  const initialSearchParams = use(searchParams);
  const t = useT();
  const [activeTab, setActiveTab] = useState<CreateTab>(() =>
    resolveInitialCreateTab(initialSearchParams),
  );
  const [initialSeedType, setInitialSeedType] = useState<ScriptSeedType>("url");
  const [initialSeedValue, setInitialSeedValue] = useState("");
  const [initialSourceUrl, setInitialSourceUrl] = useState("");
  const [initialCandidateId, setInitialCandidateId] = useState<
    string | undefined
  >();
  const [initialSourceMedia, setInitialSourceMedia] = useState<
    SourceMediaItem[]
  >([]);

  useEffect(() => {
    const params = new URL(window.location.href).searchParams;
    const mode = params.get("mode");
    if (mode === "script" || mode === "remix" || mode === "exclusive" || mode === "production") {
      setActiveTab(mode);
    }
    if (mode === "dapital") {
      setActiveTab("exclusive");
    }
    let hasScriptSeed = false;
    const seed = params.get("seed");
    if (isScriptSeedType(seed)) {
      setInitialSeedType(seed);
      hasScriptSeed = true;
    }
    const text = params.get("text");
    if (text) {
      setInitialSeedValue(text);
      hasScriptSeed = true;
    }
    const sourceUrl = params.get("sourceUrl");
    if (sourceUrl) {
      setInitialSourceUrl(sourceUrl);
    }
    const candidateId = params.get("candidateId");
    if (candidateId) {
      setInitialCandidateId(candidateId);
      void fetch("/api/discovery/queue?limit=200")
        .then((response) => (response.ok ? response.json() : null))
        .then((payload: unknown) => {
          const entry = (
            payload as {
              entries?: Array<{
                candidate?: { id?: unknown; media?: unknown; url?: unknown };
              }>;
            } | null
          )?.entries?.find((item) => item.candidate?.id === candidateId);
          setInitialSourceMedia(normalizeSourceMedia(entry?.candidate?.media));
          if (
            typeof entry?.candidate?.url === "string" &&
            entry.candidate.url
          ) {
            setInitialSourceUrl(entry.candidate.url);
          }
        })
        .catch(() => undefined);
    }
    if (hasScriptSeed && mode !== "remix") {
      setActiveTab("script");
    }
  }, []);

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    currentTab: CreateTab,
  ) => {
    const currentIndex = CREATE_TABS.indexOf(currentTab);
    const lastIndex = CREATE_TABS.length - 1;
    const nextIndex =
      event.key === "ArrowRight"
        ? (currentIndex + 1) % CREATE_TABS.length
        : event.key === "ArrowLeft"
          ? (currentIndex - 1 + CREATE_TABS.length) % CREATE_TABS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? lastIndex
              : null;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = CREATE_TABS[nextIndex];
    if (!nextTab) return;
    setActiveTab(nextTab);
    window.requestAnimationFrame(() =>
      document.getElementById(`create-mode-tab-${nextTab}`)?.focus(),
    );
  };
  const activeTabIndex = CREATE_TABS.indexOf(activeTab);

  return (
    <main
      data-spatial-page
      className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8"
    >
      <div className="mx-auto flex max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="pb-2">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex items-start gap-3 sm:items-center">
              <div data-spatial-surface="glass" className="relative mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-[16px] border border-white/[0.08] text-[#AAB5FF] [.light_&]:text-[#4E63C6] sm:mt-0">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="max-w-3xl">
                <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#202630]">
                  {t("Create")}
                </h1>
                <p className="mt-1 text-sm leading-[21px] text-[#A4ADB8] [.light_&]:text-[#526071]">
                  {activeTab === "remix"
                    ? t(
                        "Turn source videos into remixed variants with new backgrounds, characters, and subtitles.",
                      )
                    : activeTab === "exclusive"
                      ? t(
                          "Batch production lanes for exclusive clients, driven by brand playbooks.",
                        )
                      : activeTab === "production"
                        ? t("Run recurring and high-volume production batches.")
                      : t(
                          "Collect the source first. Studio handles script variants, previews, and MP4 export.",
                        )}
                </p>
              </div>
            </div>
            <div
              role="tablist"
              aria-label={t("Video generation mode")}
              data-spatial-segment
              className="relative grid h-[54px] w-full min-w-0 grid-cols-4 rounded-[20px] border border-white/[0.1] p-1 xl:w-auto xl:min-w-[43rem]"
            >
              <span
                data-spatial-segment-indicator
                aria-hidden="true"
                className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-[16px] transition-transform duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                style={{
                  width: "calc((100% - 0.5rem) / 4)",
                  transform: `translateX(${activeTabIndex * 100}%)`,
                }}
              />
              <button
                id="create-mode-tab-remix"
                type="button"
                role="tab"
                aria-selected={activeTab === "remix"}
                aria-controls="create-mode-panel"
                tabIndex={activeTab === "remix" ? 0 : -1}
                onClick={() => setActiveTab("remix")}
                onKeyDown={(event) => handleTabKeyDown(event, "remix")}
                className={`relative z-10 inline-flex h-11 items-center justify-center gap-2 rounded-[13px] px-3 text-sm font-medium transition-colors ${
                  activeTab === "remix"
                    ? "text-[#F3F5F7] [.light_&]:text-[#202630]"
                    : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#687383] [.light_&]:hover:text-[#202630]"
                }`}
              >
                <Upload className="h-4 w-4" />
                <span className="sm:hidden">{t("Remix")}</span>
                <span className="hidden sm:inline">
                  {t("Remix Existing Videos")}
                </span>
              </button>
              <button
                id="create-mode-tab-script"
                type="button"
                role="tab"
                aria-selected={activeTab === "script"}
                aria-controls="create-mode-panel"
                tabIndex={activeTab === "script" ? 0 : -1}
                onClick={() => setActiveTab("script")}
                onKeyDown={(event) => handleTabKeyDown(event, "script")}
                className={`relative z-10 inline-flex h-11 items-center justify-center gap-2 rounded-[13px] px-3 text-sm font-medium transition-colors ${
                  activeTab === "script"
                    ? "text-[#F3F5F7] [.light_&]:text-[#202630]"
                    : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#687383] [.light_&]:hover:text-[#202630]"
                }`}
              >
                <FileText className="h-4 w-4" />
                <span className="sm:hidden">{t("Script")}</span>
                <span className="hidden sm:inline">
                  {t("Create from Script")}
                </span>
              </button>
              <button
                id="create-mode-tab-exclusive"
                type="button"
                role="tab"
                aria-selected={activeTab === "exclusive"}
                aria-controls="create-mode-panel"
                tabIndex={activeTab === "exclusive" ? 0 : -1}
                onClick={() => setActiveTab("exclusive")}
                onKeyDown={(event) => handleTabKeyDown(event, "exclusive")}
                className={`relative z-10 inline-flex h-11 items-center justify-center gap-2 rounded-[13px] px-3 text-sm font-medium transition-colors ${
                  activeTab === "exclusive"
                    ? "text-[#F3F5F7] [.light_&]:text-[#202630]"
                    : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#687383] [.light_&]:hover:text-[#202630]"
                }`}
              >
                <MonitorPlay className="h-4 w-4" />
                <span className="sm:hidden">{t("Batch")}</span>
                <span className="hidden sm:inline">{t("Client Batch")}</span>
              </button>
              <button
                id="create-mode-tab-production"
                type="button"
                role="tab"
                aria-selected={activeTab === "production"}
                aria-controls="create-mode-panel"
                tabIndex={activeTab === "production" ? 0 : -1}
                onClick={() => setActiveTab("production")}
                onKeyDown={(event) => handleTabKeyDown(event, "production")}
                className={`relative z-10 inline-flex h-11 items-center justify-center gap-2 rounded-[13px] px-3 text-sm font-medium transition-colors ${
                  activeTab === "production"
                    ? "text-[#F3F5F7] [.light_&]:text-[#202630]"
                    : "text-[#AEB7C4] hover:text-[#D9DEE5] [.light_&]:text-[#5E6978] [.light_&]:hover:text-[#202630]"
                }`}
              >
                <Gauge className="h-4 w-4" />
                <span className="sm:hidden">{t("Production")}</span>
                <span className="hidden sm:inline">{t("Production / Daily100")}</span>
              </button>
            </div>
          </div>
        </header>

        <section
          id="create-mode-panel"
          role="tabpanel"
          aria-labelledby={`create-mode-tab-${activeTab}`}
          className="min-w-0"
        >
          <div key={activeTab} data-spatial-reveal>
            {activeTab === "script" ? (
              <ScriptIntakePanel
                initialSeedType={initialSeedType}
                initialSeedValue={initialSeedValue}
                initialSourceUrl={initialSourceUrl}
                initialCandidateId={initialCandidateId}
                initialSourceMedia={initialSourceMedia}
              />
            ) : activeTab === "remix" ? (
              <RemixVideoPanel view="create" />
            ) : activeTab === "exclusive" ? (
              <ExclusiveClientPanel />
            ) : (
              <ProductionDashboard />
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
