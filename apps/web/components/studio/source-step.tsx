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
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xl font-semibold">{t("Source and brand")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Confirm the brand context or import a source URL directly into this workspace.")}
            </p>
          </div>
        </div>
        {handoffStatus.kind !== "idle" && (
          <p className={`mb-4 rounded-lg border px-3 py-2 text-sm ${studioStatusClass(handoffStatus.kind)}`}>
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
          className="mb-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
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
          className="mb-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
          value={scriptMode}
          onChange={(event) => onScriptModeChange(event.target.value as ScriptMode)}
        >
          {STUDIO_SCRIPT_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>

        <div className="rounded-lg border border-border bg-background p-3 text-xs text-muted-foreground">
          <div className="font-medium text-foreground">{activeCompany.name}</div>
          <div>{t("Assets:")} /assets/{activeCompany.assetFolder}</div>
          <div>{t("CTA:")} {activeCompany.discountCode}</div>
          <div>
            {t("Mode:")} {t(STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.label ?? scriptMode)}
          </div>
          <div>{t("Ready previews:")} {readyCount}/2</div>
        </div>

        <form
          className="mt-4 rounded-lg border border-border bg-background p-3"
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
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none transition focus:border-blue-500"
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
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Sparkles className="h-4 w-4" />
            {t(sourceUrlSubmitLabel(sourceUrlStatus))}
          </button>
          {sourceUrlStatus.kind !== "idle" && sourceUrlStatus.kind !== "loading" && (
            <p className={`mt-3 text-xs ${sourceUrlStatus.kind === "ready" ? "text-emerald-400" : "text-red-400"}`}>
              {lang === "en"
                ? sourceUrlStatus.message
                : sourceUrlStatus.kind === "ready"
                  ? t("Source URL import completed.")
                  : t("Source URL import failed. Check the URL and retry.")}
            </p>
          )}
        </form>
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <h2 className="text-xl font-semibold">{t("Material checkpoint")}</h2>
        <div className="mt-4 grid gap-3 text-sm">
          <div className="rounded-lg border border-border bg-background p-3">
            <label
              htmlFor="studio-material-script"
              className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground"
            >
              {t("Script or idea")}
            </label>
            <textarea
              id="studio-material-script"
              className="mt-2 h-56 w-full resize-none rounded-lg border border-border bg-card p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
              value={script}
              onChange={(event) => onScriptChange(event.target.value)}
              placeholder={t("Paste a script, rough idea, or notes here.")}
              spellCheck={false}
            />
          </div>
          <div className="rounded-lg border border-border bg-background p-3 text-xs text-muted-foreground">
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
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
            {t("Continue to script")}
          </button>
          <button
            type="button"
            onClick={onResetSample}
            className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted"
          >
            {t("Reset sample")}
          </button>
        </div>
      </div>
    </section>
  );
}
