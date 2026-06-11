"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Clapperboard, FileText, Link2, Search, Upload } from "lucide-react";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import {
  STUDIO_HANDOFF_STORAGE_KEY,
  trimStudioHandoffText,
  type StudioHandoff,
} from "@/lib/studioHandoff";
import type { ProjectSourceKind } from "@/lib/projects/types";

type CreateTab = "script" | "remix";
type SeedType = "idea" | "script" | "url";

const seedOptions: Array<{
  id: SeedType;
  label: string;
  sourceKind: ProjectSourceKind;
  icon: typeof FileText;
}> = [
  { id: "url", label: "From URL", sourceKind: "social_url", icon: Link2 },
  { id: "idea", label: "Idea", sourceKind: "discovery_candidate", icon: Search },
  { id: "script", label: "Paste script", sourceKind: "manual_script", icon: FileText },
];

const seedCopy: Record<SeedType, { title: string; placeholder: string; inputLabel: string }> = {
  idea: {
    title: "Script video from idea",
    inputLabel: "Idea",
    placeholder: "AI interview panic, free coding resources, job-board trap, Meta AI interview news...",
  },
  script: {
    title: "Script video from pasted script",
    inputLabel: "Script",
    placeholder: "Peter: ...\nStewie: ...",
  },
  url: {
    title: "Script video from URL",
    inputLabel: "URL",
    placeholder: "https://www.linkedin.com/posts/...",
  },
};

function shortTitle(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > 76 ? `${trimmed.slice(0, 73)}...` : trimmed;
}

export default function CreatePage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<CreateTab>("remix");
  const [seedType, setSeedType] = useState<SeedType>("url");
  const [seedValue, setSeedValue] = useState("");
  const [handoffError, setHandoffError] = useState("");

  useEffect(() => {
    const params = new URL(window.location.href).searchParams;
    const mode = params.get("mode");
    if (mode === "script" || mode === "remix") {
      setActiveTab(mode);
    }
    let hasScriptSeed = false;
    const seed = params.get("seed");
    if (seed === "script" || seed === "url" || seed === "idea") {
      setSeedType(seed);
      hasScriptSeed = true;
    }
    const text = params.get("text");
    if (text) {
      setSeedValue(text);
      hasScriptSeed = true;
    }
    if (hasScriptSeed && mode !== "remix") {
      setActiveTab("script");
    }
  }, []);

  const activeSeed = seedOptions.find((option) => option.id === seedType) ?? seedOptions[0];
  const activeCopy = seedCopy[seedType];
  const handoffTitle = useMemo(
    () => shortTitle(seedValue, activeCopy.title),
    [activeCopy.title, seedValue],
  );
  const canGenerateVariants = seedValue.trim().length > 0;

  const handleGenerateVariants = () => {
    const text = trimStudioHandoffText(seedValue);
    if (!text) {
      setHandoffError(`Add a ${activeCopy.inputLabel.toLowerCase()} first.`);
      return;
    }

    const handoff: StudioHandoff = {
      version: 1,
      sourceKind: activeSeed.sourceKind,
      title: handoffTitle,
      text,
      url: seedType === "url" ? text : undefined,
      autoBuild: true,
      createdAt: Date.now(),
    };

    window.sessionStorage.setItem(STUDIO_HANDOFF_STORAGE_KEY, JSON.stringify(handoff));
    router.push("/studio?from=create");
  };

  return (
    <main className="min-h-screen bg-background px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header className="border-b border-border pb-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="max-w-3xl">
                <h1 className="text-xl font-semibold">Create</h1>
                <p className="mt-1 text-xs text-muted-foreground">
                  Collect the source first. Studio handles script variants, previews, and MP4 export.
                </p>
              </div>
            </div>
            <div
              role="tablist"
              aria-label="Video generation mode"
              className="grid w-full grid-cols-2 rounded-lg border border-border bg-muted/20 p-1 sm:w-[420px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "remix"}
                onClick={() => setActiveTab("remix")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-md text-sm font-semibold transition ${
                  activeTab === "remix"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Upload className="h-4 w-4" />
                Source video
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "script"}
                onClick={() => setActiveTab("script")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-md text-sm font-semibold transition ${
                  activeTab === "script"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <FileText className="h-4 w-4" />
                Script or URL
              </button>
            </div>
          </div>
        </header>

        {activeTab === "script" ? (
          <section
            role="tabpanel"
            aria-label="Script short"
            className="rounded-lg border border-border bg-card p-5"
          >
                <div className="mb-5">
                  <h2 className="text-lg font-semibold">1. Add the source</h2>
                  <p className="mt-1 text-sm leading-6 text-muted-foreground">
                    This is the only required input. Choose the source type,
                    paste the content, then send it to Studio for variants,
                    previews, and MP4 export.
                  </p>
                </div>

                <fieldset>
                  <legend className="text-sm font-semibold">Required input type</legend>
                  <div className="mt-3 grid gap-2 sm:grid-cols-3">
                    {seedOptions.map((option) => (
                      <label
                        key={option.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition ${
                          seedType === option.id
                            ? "border-blue-500 bg-blue-500/10 text-blue-400"
                            : "border-border bg-background hover:bg-muted"
                        }`}
                      >
                        <input
                          type="radio"
                          name="script-seed"
                          value={option.id}
                          checked={seedType === option.id}
                          onChange={() => {
                            setSeedType(option.id);
                            setHandoffError("");
                          }}
                          className="h-4 w-4 accent-blue-500"
                        />
                        <option.icon className="h-4 w-4" />
                        <span className="font-medium">{option.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <label
                  htmlFor="script-seed-input"
                  className="mb-2 mt-5 block text-sm font-semibold"
                >
                  {activeCopy.inputLabel} <span className="text-red-300">*</span>
                </label>
                {seedType === "script" || seedType === "idea" ? (
                  <textarea
                    id="script-seed-input"
                    value={seedValue}
                    onChange={(event) => {
                      setSeedValue(event.target.value);
                      setHandoffError("");
                    }}
                    placeholder={activeCopy.placeholder}
                    className="min-h-[220px] w-full resize-y rounded-lg border border-border bg-background px-3 py-3 text-sm leading-6 outline-none focus:border-blue-500"
                  />
                ) : (
                  <input
                    id="script-seed-input"
                    value={seedValue}
                    onChange={(event) => {
                      setSeedValue(event.target.value);
                      setHandoffError("");
                    }}
                    placeholder={activeCopy.placeholder}
                    className="h-11 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-blue-500"
                    type={seedType === "url" ? "url" : "text"}
                  />
                )}

                <div className="mt-5 border-t border-border pt-4">
                  <h3 className="text-sm font-semibold">2. Video options</h3>
                  <div className="mt-3 grid gap-3 text-sm text-muted-foreground sm:grid-cols-2">
                    <div>
                      <span className="font-medium text-foreground">Format:</span>{" "}
                      9:16 Minecraft parkour short
                    </div>
                    <div>
                      <span className="font-medium text-foreground">Output:</span>{" "}
                      four script variants
                    </div>
                    <div>
                      <span className="font-medium text-foreground">Preview:</span>{" "}
                      generated before MP4 export
                    </div>
                    <div>
                      <span className="font-medium text-foreground">Download:</span>{" "}
                      final MP4 after render
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    disabled={!canGenerateVariants}
                    onClick={handleGenerateVariants}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-transparent bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted"
                  >
                    Send to Studio
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <span className="text-sm text-muted-foreground">
                    {canGenerateVariants
                      ? "Studio will make variants from this source."
                      : `Paste a ${activeCopy.inputLabel.toLowerCase()} to start.`}
                  </span>
                </div>
                {handoffError && (
                  <p className="mt-3 text-sm text-red-400">{handoffError}</p>
                )}
          </section>
        ) : (
          <section role="tabpanel" aria-label="Source-video remix">
            <RemixVideoPanel />
          </section>
        )}
      </div>
    </main>
  );
}
