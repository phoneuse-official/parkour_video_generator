"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, FileText, Link2, Radio, Search, Upload } from "lucide-react";
import { CreateDraftButton } from "@/components/create/create-draft-button";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import {
  STUDIO_HANDOFF_STORAGE_KEY,
  trimStudioHandoffText,
  type StudioHandoff,
} from "@/lib/studioHandoff";
import type { ProjectSourceKind } from "@/lib/projects/types";

type CreateTab = "script" | "remix";
type SeedType = "topic" | "script" | "url" | "idea";

const seedOptions: Array<{
  id: SeedType;
  label: string;
  sourceKind: ProjectSourceKind;
  icon: typeof FileText;
}> = [
  { id: "topic", label: "Topic", sourceKind: "topic", icon: Radio },
  { id: "script", label: "Paste script", sourceKind: "manual_script", icon: FileText },
  { id: "url", label: "From URL", sourceKind: "social_url", icon: Link2 },
  { id: "idea", label: "Idea", sourceKind: "discovery_candidate", icon: Search },
];

const seedCopy: Record<SeedType, { title: string; placeholder: string; inputLabel: string }> = {
  topic: {
    title: "Script video from topic",
    inputLabel: "Topic",
    placeholder: "AI interview panic, job-market resource list, coding-round survival...",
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
  idea: {
    title: "Script video from idea",
    inputLabel: "Idea",
    placeholder: "Paste or choose an idea from the Ideas inbox.",
  },
};

function shortTitle(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > 76 ? `${trimmed.slice(0, 73)}...` : trimmed;
}

export default function CreatePage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<CreateTab>("script");
  const [seedType, setSeedType] = useState<SeedType>("topic");
  const [seedValue, setSeedValue] = useState("");
  const [handoffError, setHandoffError] = useState("");

  useEffect(() => {
    const params = new URL(window.location.href).searchParams;
    if (params.get("seed") === "idea") {
      setSeedType("idea");
    }
    const text = params.get("text");
    if (text) {
      setSeedValue(text);
    }
  }, []);

  const activeSeed = seedOptions.find((option) => option.id === seedType) ?? seedOptions[0];
  const activeCopy = seedCopy[seedType];
  const draftTitle = useMemo(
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
      title: draftTitle,
      text,
      url: seedType === "url" ? text : undefined,
      autoBuild: true,
      createdAt: Date.now(),
    };

    window.sessionStorage.setItem(STUDIO_HANDOFF_STORAGE_KEY, JSON.stringify(handoff));
    router.push("/studio?from=create");
  };

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <div className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Create</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Script videos and source-video remixes live here.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Create mode"
            className="grid w-full grid-cols-2 rounded-lg border border-border bg-muted/20 p-1 sm:w-[380px]"
          >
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
              Script Video
            </button>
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
              Remix Video
            </button>
          </div>
        </div>

        {activeTab === "script" ? (
          <section
            role="tabpanel"
            aria-label="Script Video"
            className="grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(360px,0.55fr)]"
          >
            <div className="rounded-lg border border-border bg-card p-5">
              <fieldset>
                <legend className="text-sm font-semibold">Start from</legend>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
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
                {activeCopy.inputLabel}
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

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
                <CreateDraftButton
                  title={draftTitle}
                  sourceKind={activeSeed.sourceKind}
                  text={seedValue}
                  url={seedType === "url" ? seedValue : undefined}
                  platform={seedType === "url" ? "social" : undefined}
                />
                <button
                  type="button"
                  disabled={!canGenerateVariants}
                  onClick={handleGenerateVariants}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-4 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Generate variants
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
              {handoffError && (
                <p className="mt-3 text-sm text-red-400">{handoffError}</p>
              )}
            </div>

            <aside className="rounded-lg border border-border bg-card p-5">
              <h2 className="text-base font-semibold">Script pipeline</h2>
              <div className="mt-4 grid gap-3 text-sm">
                <div className="rounded-lg border border-border bg-background p-3">
                  <div className="font-medium">1. Seed</div>
                  <div className="mt-1 text-muted-foreground">{activeSeed.label}</div>
                </div>
                <div className="rounded-lg border border-border bg-background p-3">
                  <div className="font-medium">2. Variants</div>
                  <div className="mt-1 text-muted-foreground">Four scripts in Studio</div>
                </div>
                <div className="rounded-lg border border-border bg-background p-3">
                  <div className="font-medium">3. Render</div>
                  <div className="mt-1 text-muted-foreground">Remotion Minecraft short</div>
                </div>
              </div>
            </aside>
          </section>
        ) : (
          <section role="tabpanel" aria-label="Remix Video">
            <RemixVideoPanel />
          </section>
        )}
      </div>
    </main>
  );
}
