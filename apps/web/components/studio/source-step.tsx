"use client";

import { Check, Sparkles } from "lucide-react";
import type { CompanyConfig, CompanyId } from "@/config/brand";
import type { ScriptMode } from "@/lib/types";
import { useLanguage, useT } from "@/lib/i18n";
import {
  STUDIO_SCRIPT_MODE_OPTIONS,
  studioStatusClass,
  type HandoffStatus,
  type SourceUrlStatus,
  type StudioStep,
} from "./types";

type SourceStepProps = {
  activeCompany: CompanyConfig;
  companies: CompanyConfig[];
  handoffStatus: HandoffStatus;
  readyCount: number;
  script: string;
  scriptMode: ScriptMode;
  sourceUrl: string;
  sourceUrlStatus: SourceUrlStatus;
  onGenerateFromUrl: () => void;
  onResetSample: () => void;
  onScriptChange: (value: string) => void;
  onSelectCompany: (companyId: CompanyId) => void;
  onScriptModeChange: (mode: ScriptMode) => void;
  onSetSourceUrl: (value: string) => void;
  onSetSourceUrlStatus: (status: SourceUrlStatus) => void;
  onSetStep: (step: StudioStep) => void;
};

function sourceUrlSubmitLabel(status: SourceUrlStatus) {
  if (status.kind === "loading") return "Importing URL...";
  if (status.kind === "error") return "Retry URL import";
  if (status.kind === "ready") return "Generate again";
  return "Generate scripts from URL";
}

export function StudioSourceStep({
  activeCompany,
  companies,
  handoffStatus,
  readyCount,
  script,
  scriptMode,
  sourceUrl,
  sourceUrlStatus,
  onGenerateFromUrl,
  onResetSample,
  onScriptChange,
  onSelectCompany,
  onScriptModeChange,
  onSetSourceUrl,
  onSetSourceUrlStatus,
  onSetStep,
}: SourceStepProps) {
  const t = useT();
  const { lang } = useLanguage();
  const canGenerateFromUrl = sourceUrl.trim().length > 0 && sourceUrlStatus.kind !== "loading";
  const sourceUrlDisabledReason = sourceUrlStatus.kind === "loading"
    ? t("URL import is already running.")
    : sourceUrl.trim().length === 0
      ? t("Paste a source URL before importing.")
      : null;
  return (
    <section className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
      <div data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-3">
          <div data-spatial-surface="content" className="flex h-10 w-10 items-center justify-center rounded-[14px] border border-border text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.015em]">{t("Source and brand")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Confirm the brand context or import a source URL directly into this workspace.")}
            </p>
          </div>
        </div>
        {handoffStatus.kind !== "idle" && (
          <p className={`mb-4 rounded-[14px] border px-3.5 py-2.5 text-sm [.light_&]:text-[#526071] ${studioStatusClass(handoffStatus.kind)}`}>
            {lang === "en"
              ? handoffStatus.message
              : handoffStatus.kind === "loading"
                ? t("Studio request is running.")
                : handoffStatus.kind === "ready"
                  ? t("Studio request completed.")
                  : t("Studio request failed. Check the current step and retry.")}
          </p>
        )}

        <label
          htmlFor="studio-company"
          className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
        >
          {t("Company")}
        </label>
        <select
          id="studio-company"
          className="mb-4 h-10 w-full rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]"
          value={activeCompany.id}
          onChange={(event) => onSelectCompany(event.target.value as CompanyId)}
        >
          {companies.map((company) => (
            <option key={company.id} value={company.id}>
              {company.name}
            </option>
          ))}
        </select>

        <label
          htmlFor="studio-script-mode"
          className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
        >
          {t("Script mode")}
        </label>
        <select
          id="studio-script-mode"
          className="mb-4 h-10 w-full rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]"
          value={scriptMode}
          onChange={(event) => onScriptModeChange(event.target.value as ScriptMode)}
        >
          {STUDIO_SCRIPT_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>

        <div data-spatial-inset className="rounded-[14px] border border-border p-3.5 text-xs leading-5 text-muted-foreground">
          <div className="font-medium text-foreground">{activeCompany.name}</div>
          <div>{t("Assets:")} /assets/{activeCompany.assetFolder}</div>
          <div>{t("CTA:")} {activeCompany.discountCode}</div>
          <div>
            {t("Mode:")} {t(STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.label ?? scriptMode)}
          </div>
          <div>{t("Ready previews:")} {readyCount}/2</div>
        </div>

        <form
          data-spatial-surface="content"
          className="mt-4 rounded-[16px] border border-border p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            onGenerateFromUrl();
          }}
        >
          <label
            htmlFor="studio-source-url"
            className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
          >
            {t("Quick source URL import")}
          </label>
          <input
            id="studio-source-url"
            className="h-10 w-full rounded-[12px] border border-border bg-background px-3 text-sm outline-none transition focus:border-[#667CF3]"
            value={sourceUrl}
            onChange={(event) => {
              onSetSourceUrl(event.target.value);
              if (sourceUrlStatus.kind !== "loading") {
                onSetSourceUrlStatus({ kind: "idle" });
              }
            }}
            placeholder="https://..."
            type="url"
          />
          <button
            type="submit"
            disabled={!canGenerateFromUrl}
            title={sourceUrlDisabledReason ?? undefined}
            data-spatial-primary
            className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Sparkles className="h-4 w-4" />
            {t(sourceUrlSubmitLabel(sourceUrlStatus))}
          </button>
          {sourceUrlStatus.kind !== "idle" && sourceUrlStatus.kind !== "loading" && (
            <p className={`mt-3 text-xs ${sourceUrlStatus.kind === "ready" ? "text-emerald-300 [.light_&]:text-[#167A53]" : "text-red-300 [.light_&]:text-[#B53A45]"}`}>
              {lang === "en"
                ? sourceUrlStatus.message
                : sourceUrlStatus.kind === "ready"
                  ? t("Source URL import completed.")
                  : t("Source URL import failed. Check the URL and retry.")}
            </p>
          )}
        </form>
      </div>

      <div data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-[-0.015em]">{t("Material checkpoint")}</h2>
        <div className="mt-4 grid gap-3 text-sm">
          <div data-spatial-surface="content" className="rounded-[16px] border border-border p-3.5">
            <label
              htmlFor="studio-material-script"
              className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground"
            >
              {t("Script or idea")}
            </label>
            <textarea
              id="studio-material-script"
              className="mt-2 h-56 w-full resize-none rounded-[12px] border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-[#667CF3]"
              value={script}
              onChange={(event) => onScriptChange(event.target.value)}
              placeholder={t("Paste a script, rough idea, or notes here.")}
              spellCheck={false}
            />
          </div>
          <div data-spatial-inset className="rounded-[14px] border border-border p-3.5 text-xs leading-5 text-muted-foreground">
            <div>{t("Source URL:")} {sourceUrl.trim() || t("manual / not provided")}</div>
            <div>{t("Selected brand:")} {activeCompany.name}</div>
            <div>{t("Script mode:")} {t(STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.label ?? scriptMode)}</div>
            <div>{t("Output plan: clean cut + directed B-roll cut")}</div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => onSetStep("script")}
            disabled={script.trim().length === 0}
            title={script.trim().length === 0 ? t("Add a script or idea before continuing.") : undefined}
            data-spatial-primary
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
            {t("Continue to script")}
          </button>
          <button
            type="button"
            onClick={onResetSample}
            data-spatial-control data-spatial-button="glass"
            className="px-4 py-2 text-sm font-medium text-foreground"
          >
            {t("Reset sample")}
          </button>
        </div>
      </div>
    </section>
  );
}
