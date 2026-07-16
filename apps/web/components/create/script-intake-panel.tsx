"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, FileText, Link2, Search } from "lucide-react";
import { useT } from "@/lib/i18n";
import {
  trimStudioHandoffText,
  writeStudioHandoff,
  type StudioHandoff,
} from "@/lib/studioHandoff";
import type { SourceMediaItem } from "@/lib/sourceMedia";
import type { ProjectSourceKind } from "@/lib/projects/types";
import type { ScriptMode } from "@/lib/types";
import { STUDIO_SCRIPT_MODE_OPTIONS } from "@/components/studio/types";

export type ScriptSeedType = "idea" | "script" | "url";

type SeedOption = {
  id: ScriptSeedType;
  label: string;
  sourceKind: ProjectSourceKind;
  icon: typeof FileText;
};

const seedOptions: SeedOption[] = [
  { id: "url", label: "From URL", sourceKind: "social_url", icon: Link2 },
  { id: "idea", label: "Idea", sourceKind: "discovery_candidate", icon: Search },
  { id: "script", label: "Paste script", sourceKind: "manual_script", icon: FileText },
];

const seedCopy: Record<ScriptSeedType, { title: string; placeholder: string; inputLabel: string }> = {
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

export function isScriptSeedType(value: string | null): value is ScriptSeedType {
  return value === "script" || value === "url" || value === "idea";
}

function shortTitle(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > 76 ? `${trimmed.slice(0, 73)}...` : trimmed;
}

type ScriptIntakePanelProps = {
  initialSeedType?: ScriptSeedType;
  initialSeedValue?: string;
  initialSourceUrl?: string;
  initialCandidateId?: string;
  initialSourceMedia?: SourceMediaItem[];
};

export function ScriptIntakePanel({
  initialSeedType = "url",
  initialSeedValue = "",
  initialSourceUrl = "",
  initialCandidateId,
  initialSourceMedia = [],
}: ScriptIntakePanelProps) {
  const router = useRouter();
  const t = useT();
  const [seedType, setSeedType] = useState<ScriptSeedType>(initialSeedType);
  const [seedValue, setSeedValue] = useState(initialSeedValue);
  const [scriptMode, setScriptMode] = useState<ScriptMode>("soft_ad_short");
  const [handoffError, setHandoffError] = useState("");

  useEffect(() => {
    setSeedType(initialSeedType);
    setSeedValue(initialSeedValue);
    setHandoffError("");
  }, [initialSeedType, initialSeedValue]);

  const activeSeed = seedOptions.find((option) => option.id === seedType) ?? seedOptions[0];
  const activeCopy = seedCopy[seedType];
  const handoffTitle = useMemo(
    () => shortTitle(seedValue, activeCopy.title),
    [activeCopy.title, seedValue],
  );
  const canSendToStudio = seedValue.trim().length > 0;
  const sendDisabledReason = canSendToStudio
    ? null
    : t("Paste a {input} to start.", { input: t(activeCopy.inputLabel).toLowerCase() });

  const sendToStudio = () => {
    const text = trimStudioHandoffText(seedValue);
    if (!text) {
      setHandoffError(t("Add a {input} first.", { input: t(activeCopy.inputLabel).toLowerCase() }));
      return;
    }

    const handoff: StudioHandoff = {
      version: 1,
      sourceKind: activeSeed.sourceKind,
      title: handoffTitle,
      text,
      scriptMode,
      url: seedType === "url" ? text : initialSourceUrl || undefined,
      candidateId: initialCandidateId,
      sourceMedia: initialSourceMedia,
      autoBuild: true,
      createdAt: Date.now(),
    };

    writeStudioHandoff(window.sessionStorage, handoff);
    writeStudioHandoff(window.localStorage, handoff);
    router.push("/studio?from=create");
  };

  return (
    <section
      role="tabpanel"
      aria-label={t("Script short")}
      data-spatial-surface="content"
      className="rounded-[20px] border border-white/[0.1] p-5 sm:p-6"
    >
      <div className="mb-5">
        <h2 className="text-lg font-semibold tracking-[-0.015em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("1. Add the source")}</h2>
        <p className="mt-1 text-sm leading-6 text-[#A4ADB8] [.light_&]:text-[#526071]">
          {t("Choose a URL, idea, or finished script. Studio will turn it into a clean cut and a directed B-roll cut.")}
        </p>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("Required input type")}</legend>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {seedOptions.map((option) => (
            <label
              key={option.id}
              data-spatial-control
              className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-[11px] border px-3 py-2 text-sm transition ${
                seedType === option.id
                  ? "border-[#667CF3]/45 bg-[#667CF3]/10 text-[#B7C0FF] [.light_&]:border-[#4E63C6]/35 [.light_&]:bg-[#4E63C6]/[0.07] [.light_&]:text-[#4054B9]"
                  : "border-white/[0.1] bg-black/10 text-[#C9D0D9] hover:bg-white/[0.05] [.light_&]:border-black/[0.1] [.light_&]:bg-white/28 [.light_&]:text-[#526071] [.light_&]:hover:bg-white/58"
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
                className="h-4 w-4 accent-[#667CF3]"
              />
              <option.icon className="h-4 w-4" />
              <span className="font-medium">{t(option.label)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label
        htmlFor="script-seed-input"
        className="mb-2 mt-5 block text-sm font-medium text-[#E9EDF2] [.light_&]:text-[#344154]"
      >
        {t(activeCopy.inputLabel)} <span className="text-red-300">*</span>
      </label>
      {seedType === "script" || seedType === "idea" ? (
        <textarea
          id="script-seed-input"
          value={seedValue}
          onChange={(event) => {
            setSeedValue(event.target.value);
            setHandoffError("");
          }}
          placeholder={t(activeCopy.placeholder)}
          className="min-h-[220px] w-full resize-y rounded-[12px] border px-3 py-3 text-sm leading-6 outline-none"
        />
      ) : (
        <input
          id="script-seed-input"
          value={seedValue}
          onChange={(event) => {
            setSeedValue(event.target.value);
            setHandoffError("");
          }}
          placeholder={t(activeCopy.placeholder)}
          className="h-11 w-full rounded-[12px] border px-3 text-sm outline-none"
          type="url"
        />
      )}

      <div className="mt-5 border-t border-white/[0.08] pt-4 [.light_&]:border-black/[0.09]">
        <h3 className="text-sm font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("2. Video options")}</h3>
        <div className="mt-3 grid gap-3 text-sm text-[#9AA4B2] [.light_&]:text-[#526071] sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label
              htmlFor="create-script-mode"
              className="mb-2 block text-sm font-medium text-[#E9EDF2] [.light_&]:text-[#344154]"
            >
              {t("Script mode")}
            </label>
            <select
              id="create-script-mode"
              className="h-11 w-full rounded-[12px] border px-3 text-sm text-foreground outline-none"
              value={scriptMode}
              onChange={(event) => setScriptMode(event.target.value as ScriptMode)}
            >
              {STUDIO_SCRIPT_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              ))}
            </select>
            <p className="mt-2 text-xs text-[#8993A1] [.light_&]:text-[#687383]">
              {t(STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.detail ?? "")}
            </p>
          </div>
          <div>
            <span className="font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("Format:")}</span>{" "}
            {t("9:16 Minecraft parkour short")}
          </div>
          <div>
            <span className="font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("Output:")}</span>{" "}
            {t("clean cut + directed B-roll cut")}
          </div>
          <div>
            <span className="font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("Preview:")}</span>{" "}
            {t("generated before MP4 export")}
          </div>
          <div>
            <span className="font-medium text-[#E9EDF2] [.light_&]:text-[#344154]">{t("Download:")}</span>{" "}
            {t("final MP4 after render")}
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          data-spatial-primary
          type="button"
          disabled={!canSendToStudio}
          title={sendDisabledReason ?? undefined}
          onClick={sendToStudio}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-[12px] px-4 text-sm font-medium text-white disabled:cursor-not-allowed"
        >
          {t("Send to Studio")}
          <ArrowRight className="h-4 w-4" />
        </button>
        <span className="text-sm text-[#9AA4B2] [.light_&]:text-[#526071]">
          {canSendToStudio
            ? t("Studio will build the two cuts from this source.")
            : sendDisabledReason}
        </span>
      </div>
      {handoffError && (
        <p className="mt-3 text-sm text-[#F08A91] [.light_&]:text-[#B53A45]">{handoffError}</p>
      )}
    </section>
  );
}
