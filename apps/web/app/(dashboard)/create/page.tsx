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
    <main className="min-h-screen bg-[#0b0d10] px-4 py-6 [.light_&]:bg-zinc-50 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header className="border-b border-white/[0.08] pb-5 [.light_&]:border-zinc-200/80">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-zinc-100 text-zinc-950 shadow-sm [.light_&]:bg-zinc-950 [.light_&]:text-white">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="max-w-3xl">
                <h1 className="text-xl font-semibold tracking-tight text-zinc-100 [.light_&]:text-zinc-950">
                  {t("Create")}
                </h1>
                <p className="mt-1 text-xs leading-5 text-zinc-400 [.light_&]:text-zinc-500">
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
              className="grid w-full grid-cols-3 rounded-xl border border-white/[0.08] bg-white/[0.035] p-1 [.light_&]:border-zinc-200/80 [.light_&]:bg-zinc-100/80 sm:w-[560px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "remix"}
                onClick={() => setActiveTab("remix")}
                className={`relative inline-flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition after:absolute after:bottom-1 after:h-0.5 after:rounded-full after:bg-blue-500 after:transition-all ${
                  activeTab === "remix"
                    ? "bg-white/[0.08] text-zinc-100 shadow-sm after:w-7 [.light_&]:bg-white [.light_&]:text-zinc-950"
                    : "text-zinc-400 after:w-0 hover:bg-white/[0.04] hover:text-zinc-100 [.light_&]:text-zinc-500 [.light_&]:hover:bg-white/70 [.light_&]:hover:text-zinc-900"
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
                className={`relative inline-flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition after:absolute after:bottom-1 after:h-0.5 after:rounded-full after:bg-blue-500 after:transition-all ${
                  activeTab === "script"
                    ? "bg-white/[0.08] text-zinc-100 shadow-sm after:w-7 [.light_&]:bg-white [.light_&]:text-zinc-950"
                    : "text-zinc-400 after:w-0 hover:bg-white/[0.04] hover:text-zinc-100 [.light_&]:text-zinc-500 [.light_&]:hover:bg-white/70 [.light_&]:hover:text-zinc-900"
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
                className={`relative inline-flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition after:absolute after:bottom-1 after:h-0.5 after:rounded-full after:bg-blue-500 after:transition-all ${
                  activeTab === "exclusive"
                    ? "bg-white/[0.08] text-zinc-100 shadow-sm after:w-7 [.light_&]:bg-white [.light_&]:text-zinc-950"
                    : "text-zinc-400 after:w-0 hover:bg-white/[0.04] hover:text-zinc-100 [.light_&]:text-zinc-500 [.light_&]:hover:bg-white/70 [.light_&]:hover:text-zinc-900"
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
