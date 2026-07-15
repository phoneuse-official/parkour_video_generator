"use client";

import { useEffect, useState } from "react";
import { Clapperboard, FileText, MonitorPlay, Upload } from "lucide-react";
import { ExclusiveClientPanel } from "@/components/create/exclusive-client-panel";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { useT } from "@/lib/i18n";
import { normalizeSourceMedia, type SourceMediaItem } from "@/lib/sourceMedia";
import {
  isScriptSeedType,
  ScriptIntakePanel,
  type ScriptSeedType,
} from "@/components/create/script-intake-panel";

type CreateTab = "script" | "remix" | "exclusive";

export default function CreatePage() {
  const t = useT();
  const [activeTab, setActiveTab] = useState<CreateTab>("script");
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
    if (mode === "script" || mode === "remix" || mode === "exclusive") {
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

  return (
    <main className="min-h-screen bg-[#090C10] px-4 py-6 text-[#F3F5F7] [.light_&]:bg-[#F4F6F8] [.light_&]:text-[#18212B] sm:px-6 xl:px-8">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-6">
        <header className="border-b border-white/[0.07] pb-4 [.light_&]:border-[#DDE3EA]">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-[#6375F5]/12 text-[#8E9AFF] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#4B5FDD]">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="max-w-3xl">
                <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#18212B]">
                  {t("Create")}
                </h1>
                <p className="mt-1 text-sm leading-[21px] text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {activeTab === "remix"
                    ? t(
                        "Turn source videos into remixed variants with new backgrounds, characters, and subtitles.",
                      )
                    : activeTab === "exclusive"
                      ? t(
                          "Batch production lanes for exclusive clients, driven by brand playbooks.",
                        )
                      : t(
                          "Collect the source first. Studio handles script variants, previews, and MP4 export.",
                        )}
                </p>
              </div>
            </div>
            <div
              role="tablist"
              aria-label={t("Video generation mode")}
              className="grid w-full grid-cols-3 border-b border-white/[0.07] [.light_&]:border-[#DDE3EA] sm:w-auto sm:min-w-[34rem]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "remix"}
                onClick={() => setActiveTab("remix")}
                className={`relative inline-flex h-11 items-center justify-center gap-2 border-b-2 px-3 text-sm font-medium transition ${
                  activeTab === "remix"
                    ? "border-[#6375F5] text-[#F3F5F7] [.light_&]:border-[#4B5FDD] [.light_&]:text-[#18212B]"
                    : "border-transparent text-[#707A87] hover:text-[#C9D0D9] [.light_&]:text-[#7C8795] [.light_&]:hover:text-[#344054]"
                }`}
              >
                <Upload className="h-4 w-4" />
                <span className="sm:hidden">{t("Remix")}</span>
                <span className="hidden sm:inline">
                  {t("Remix Existing Videos")}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "script"}
                onClick={() => setActiveTab("script")}
                className={`relative inline-flex h-11 items-center justify-center gap-2 border-b-2 px-3 text-sm font-medium transition ${
                  activeTab === "script"
                    ? "border-[#6375F5] text-[#F3F5F7] [.light_&]:border-[#4B5FDD] [.light_&]:text-[#18212B]"
                    : "border-transparent text-[#707A87] hover:text-[#C9D0D9] [.light_&]:text-[#7C8795] [.light_&]:hover:text-[#344054]"
                }`}
              >
                <FileText className="h-4 w-4" />
                <span className="sm:hidden">{t("Script")}</span>
                <span className="hidden sm:inline">
                  {t("Create from Script")}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "exclusive"}
                onClick={() => setActiveTab("exclusive")}
                className={`relative inline-flex h-11 items-center justify-center gap-2 border-b-2 px-3 text-sm font-medium transition ${
                  activeTab === "exclusive"
                    ? "border-[#6375F5] text-[#F3F5F7] [.light_&]:border-[#4B5FDD] [.light_&]:text-[#18212B]"
                    : "border-transparent text-[#707A87] hover:text-[#C9D0D9] [.light_&]:text-[#7C8795] [.light_&]:hover:text-[#344054]"
                }`}
              >
                <MonitorPlay className="h-4 w-4" />
                <span className="sm:hidden">{t("Batch")}</span>
                <span className="hidden sm:inline">{t("Client Batch")}</span>
              </button>
            </div>
          </div>
        </header>

        {activeTab === "script" ? (
          <ScriptIntakePanel
            initialSeedType={initialSeedType}
            initialSeedValue={initialSeedValue}
            initialSourceUrl={initialSourceUrl}
            initialCandidateId={initialCandidateId}
            initialSourceMedia={initialSourceMedia}
          />
        ) : activeTab === "remix" ? (
          <section
            role="tabpanel"
            aria-label={t("Source-video remix")}
            className="min-w-0"
          >
            <RemixVideoPanel view="create" />
          </section>
        ) : (
          <ExclusiveClientPanel />
        )}
      </div>
    </main>
  );
}
