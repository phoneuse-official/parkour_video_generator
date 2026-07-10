"use client";

import { useEffect, useState } from "react";
import { Player } from "@remotion/player";
import { Play } from "lucide-react";

import { MainComposition } from "@/remotion/MainComposition";
import { getCompositionDurationFrames } from "@/lib/compositionTiming";
import type { GenerateResponse, MainCompositionInputProps } from "@/lib/types";
import type { VideoVariant } from "@/lib/variant";
import type { CompanyId } from "@/config/brand";
import { useLanguage, useT, type Translator } from "@/lib/i18n";
import {
  canGenerateStudioPreview,
  canStartStudioRender,
  studioPreviewDisabledReason,
  studioRenderDisabledReason,
  studioScriptEditDisabledReason,
} from "@/components/studio/studio-utils";

export type VariantPreviewState =
  | { kind: "idle" }
  | { kind: "loading"; progress: number; stage: string }
  | { kind: "ready"; props: MainCompositionInputProps; response: GenerateResponse }
  | { kind: "error"; message: string };

export type VariantRenderState =
  | { kind: "idle" }
  | { kind: "queued"; queuedAt?: number }
  | { kind: "rendering"; progress: number; stage: string; startedAt?: number }
  | { kind: "rendered"; at: number; durationMs?: number }
  | { kind: "error"; message: string };

export type VariantCard = {
  variant: VideoVariant;
  preview: VariantPreviewState;
  render: VariantRenderState;
  remixError?: string;
};

type VariantCardGridProps = {
  cards: VariantCard[];
  companyId: CompanyId;
  copyValue: string | null;
  onEditScript: (variantId: string, script: string) => void;
  onGeneratePreview: (variant: VideoVariant, index: number) => void;
  onUseScript: (script: string) => void;
  onCopyScript: (script: string, key: string) => void;
  onRender: (variantId: string) => void;
  onSendToRemix?: (variantId: string) => void;
  sendingRemixVariantIds?: Set<string>;
};

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `${seconds}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function scriptModeLabel(value: string | undefined, t: Translator): string {
  if (value === "soft_ad_short") return t("Soft ad short");
  if (value === "tool_or_resource") return t("Tool/resource");
  if (value === "technical_explainer") return t("Technical explainer");
  if (value === "fix_tutorial") return t("Fix tutorial");
  return value ?? t("Not set");
}

function sopToneClass(status: string | undefined): string {
  if (status === "pass") return "border-green-500/30 bg-green-500/10 text-green-300";
  if (status === "fail") return "border-red-500/30 bg-red-500/10 text-red-300";
  return "border-amber-500/30 bg-amber-500/10 text-amber-200";
}

export function VariantCardGrid({
  cards,
  companyId,
  copyValue,
  onEditScript,
  onGeneratePreview,
  onUseScript,
  onCopyScript,
  onRender,
  onSendToRemix,
  sendingRemixVariantIds = new Set(),
}: VariantCardGridProps) {
  const t = useT();
  const { lang } = useLanguage();
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const hasActiveRender = cards.some((card) =>
      card.render.kind === "queued" || card.render.kind === "rendering",
    );
    if (!hasActiveRender) {
      return;
    }
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [cards]);

  if (cards.length === 0) {
    return null;
  }

  const readyIds = new Set(
    cards.filter((c) => c.preview.kind === "ready").map((c) => c.variant.id),
  );
  const effectiveActiveId =
    activeVariantId !== null && readyIds.has(activeVariantId)
      ? activeVariantId
      : (cards.find((c) => c.preview.kind === "ready")?.variant.id ?? null);

  return (
    <div className="rounded-lg border border-border bg-card p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-xl font-semibold">{t("Video Variants")}</h2>
        <span className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
          {t("{count} outputs", { count: cards.length })}
        </span>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {cards.map((card, index) => {
          const previewFrames =
            card.preview.kind === "ready"
              ? getCompositionDurationFrames(card.preview.props.segments)
              : 1;
          const canGeneratePreview = canGenerateStudioPreview(card);
          const previewDisabledReason = studioPreviewDisabledReason(card);
          const renderDisabledReason = studioRenderDisabledReason(card);
          const scriptEditDisabledReason = studioScriptEditDisabledReason(card);
          const renderElapsedMs = card.render.kind === "queued" && card.render.queuedAt
            ? now - card.render.queuedAt
            : card.render.kind === "rendering" && card.render.startedAt
              ? now - card.render.startedAt
              : null;

          return (
            <article
              key={card.variant.id}
              className="rounded-lg border border-border bg-background p-4"
            >
              <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded bg-muted px-2 py-1 font-semibold text-foreground">
                  {t(card.variant.title)}
                </span>
                <span className="rounded bg-muted px-2 py-1 text-muted-foreground">
                  {t("B-roll: {status}", { status: card.variant.enableBroll ? t("on") : t("off") })}
                </span>
                {card.variant.recommended && (
                  <span className="rounded bg-blue-500/10 px-2 py-1 font-semibold text-blue-400">
                    {t("best script")}
                  </span>
                )}
              </div>

              <label
                htmlFor={`${card.variant.id}-script`}
                className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
              >
                {t("Editable script")}
              </label>
              <textarea
                id={`${card.variant.id}-script`}
                className="mb-3 h-52 w-full rounded-lg border border-border bg-card p-3 font-mono text-xs leading-5 text-foreground outline-none transition focus:border-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                value={card.variant.script}
                onChange={(event) => onEditScript(card.variant.id, event.target.value)}
                disabled={Boolean(scriptEditDisabledReason)}
                title={scriptEditDisabledReason ?? undefined}
                spellCheck={false}
              />
              {scriptEditDisabledReason && (
                <p className="mb-3 text-xs text-muted-foreground">
                  {t("Script editing locked: {reason}", { reason: t(scriptEditDisabledReason) })}
                </p>
              )}

              {card.preview.kind === "ready" && (
                <div className="mb-3 rounded-lg border border-border bg-card p-3 text-xs">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="rounded bg-muted px-2 py-1 font-semibold text-foreground">
                      {t("Mode: {mode}", { mode: scriptModeLabel(
                        card.preview.response.scriptMode ??
                          card.preview.response.qualityReport?.sopCompliance?.script.scriptMode,
                        t,
                      ) })}
                    </span>
                    <span className={`rounded border px-2 py-1 font-semibold ${sopToneClass(card.preview.response.qualityReport?.sopCompliance?.status)}`}>
                      {t("SOP: {status}", {
                        status: t(card.preview.response.qualityReport?.sopCompliance?.status ?? "not checked"),
                      })}
                    </span>
                    <span className="rounded bg-muted px-2 py-1 text-muted-foreground">
                      {t("B-roll slots: {count}", {
                        count: card.preview.response.qualityReport?.sopCompliance?.broll.slots.length ?? 0,
                      })}
                    </span>
                    {typeof card.preview.response.qualityReport?.visualBeats?.brollQualityScore === "number" && (
                      <span className="rounded bg-muted px-2 py-1 text-muted-foreground">
                        {t("B-roll score: {score}", {
                          score: card.preview.response.qualityReport.visualBeats.brollQualityScore,
                        })}
                      </span>
                    )}
                  </div>
                  {card.preview.response.qualityReport?.sopCompliance?.issues[0] && (
                    <p className="text-muted-foreground">
                      {t("First SOP issue: {issue}", {
                        issue: lang === "zh"
                          ? t("Review the SOP details before rendering.")
                          : card.preview.response.qualityReport.sopCompliance.issues[0].message,
                      })}
                    </p>
                  )}
                  {card.preview.response.qualityReport?.visualBeats?.brollStyleWarnings?.[0] && (
                    <p className="mt-1 text-muted-foreground">
                      {t("B-roll warning: {warning}", {
                        warning: lang === "zh"
                          ? t("Review the B-roll match before rendering.")
                          : card.preview.response.qualityReport.visualBeats.brollStyleWarnings[0],
                      })}
                    </p>
                  )}
                </div>
              )}

              {(card.variant.caption || card.variant.dmTemplate) && (
                <div className="mb-4 space-y-3">
                  {card.variant.caption && (
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                          {t("Caption")}
                        </p>
                        <button
                          onClick={() =>
                            onCopyScript(card.variant.caption ?? "", `${card.variant.id}-caption`)
                          }
                          className="rounded-lg border border-border px-3 py-1 text-xs font-bold text-foreground transition hover:bg-muted"
                        >
                          {copyValue === `${card.variant.id}-caption` ? t("Copied") : t("Copy caption")}
                        </button>
                      </div>
                      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3 text-xs leading-5 text-muted-foreground">
                        {card.variant.caption}
                      </pre>
                    </div>
                  )}
                  {card.variant.dmTemplate && (
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                          {t("DM reply")}
                        </p>
                        <button
                          onClick={() =>
                            onCopyScript(card.variant.dmTemplate ?? "", `${card.variant.id}-dm`)
                          }
                          className="rounded-lg border border-border px-3 py-1 text-xs font-bold text-foreground transition hover:bg-muted"
                        >
                          {copyValue === `${card.variant.id}-dm` ? t("Copied") : t("Copy DM")}
                        </button>
                      </div>
                      <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3 text-xs leading-5 text-muted-foreground">
                        {card.variant.dmTemplate}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {card.preview.kind === "idle" && (
                <p className="mb-3 text-xs text-amber-300">
                  {t("Script changed or not generated yet. Generate preview before creating the MP4.")}
                </p>
              )}

              <div
                className="overflow-hidden rounded-lg border border-border bg-black"
                style={{ aspectRatio: "9 / 16" }}
              >
                {card.preview.kind === "ready" ? (
                  effectiveActiveId === card.variant.id ? (
                    <Player
                      component={MainComposition}
                      durationInFrames={previewFrames}
                      fps={30}
                      compositionWidth={1080}
                      compositionHeight={1920}
                      inputProps={card.preview.props}
                      controls
                      numberOfSharedAudioTags={20}
                      style={{ width: "100%", height: "100%" }}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveVariantId(card.variant.id)}
                      className="flex h-full w-full items-center justify-center gap-2 bg-card text-muted-foreground transition hover:text-foreground"
                    >
                      <Play className="h-8 w-8 shrink-0" fill="currentColor" />
                      <span className="text-sm">{t("Load preview")}</span>
                    </button>
                  )
                ) : card.preview.kind === "loading" ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-blue-500 transition-[width] duration-200"
                        style={{ width: `${Math.round(card.preview.progress * 100)}%` }}
                      />
                    </div>
                    <span>{lang === "zh" ? t("Generating preview...") : card.preview.stage}</span>
                  </div>
                ) : card.preview.kind === "error" ? (
                  <div className="flex h-full w-full items-center justify-center px-6 text-center text-sm text-red-300">
                    {lang === "zh" ? t("Preview generation failed. Check the source and retry.") : card.preview.message}
                  </div>
                ) : (
                  <div className="flex h-full w-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
                    {t("Preview not generated yet.")}
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  onClick={() => {
                    setActiveVariantId(card.variant.id);
                    onGeneratePreview(card.variant, index);
                  }}
                  disabled={!canGeneratePreview}
                  title={previewDisabledReason ?? undefined}
                  className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {card.preview.kind === "loading"
                    ? t("Generating... {percent}%", { percent: Math.round(card.preview.progress * 100) })
                    : card.preview.kind === "ready"
                      ? t("Regenerate preview")
                      : t("Generate preview")}
                </button>
                <button
                  onClick={() => {
                    if (!window.confirm(t("Replace the current script with this one?"))) {
                      return;
                    }
                    onUseScript(card.variant.script);
                  }}
                  className="inline-flex items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-bold text-foreground transition hover:bg-muted"
                >
                  {t("Use this script")}
                </button>
                <button
                  onClick={() => onCopyScript(card.variant.script, card.variant.id)}
                  className="inline-flex items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-bold text-foreground transition hover:bg-muted"
                >
                  {copyValue === card.variant.id ? t("Copied") : t("Copy script")}
                </button>
                <button
                  onClick={() => onRender(card.variant.id)}
                  disabled={!canStartStudioRender(card)}
                  title={renderDisabledReason ?? undefined}
                  className="inline-flex items-center justify-center rounded-lg border border-blue-500 px-4 py-2 text-sm font-bold text-blue-400 transition hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {card.render.kind === "queued"
                    ? t("Queued")
                    : card.render.kind === "rendering"
                      ? t("Creating MP4... {percent}%", { percent: Math.round(card.render.progress * 100) })
                      : t("Create MP4")}
                </button>
                {card.render.kind === "rendered" && (
                  <>
                    <a
                      key={`${card.variant.id}-${card.render.at}`}
                      href={`/api/render/file?companyId=${companyId}&variantId=${card.variant.id}&t=${card.render.at}`}
                      download
                      title={t("Download the verified MP4 render.")}
                      className="inline-flex items-center justify-center rounded-lg border border-green-500 px-4 py-2 text-sm font-bold text-green-400 transition hover:bg-green-500 hover:text-white"
                    >
                      {t("Download video")}
                    </a>
                    <a
                      href={`/api/render/file?companyId=${companyId}&variantId=${card.variant.id}&format=text&t=${card.render.at}`}
                      download
                      title={t("Download the caption and DM reply text generated with this render.")}
                      className="inline-flex items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-bold text-foreground transition hover:bg-muted"
                    >
                      {t("Caption/DM file")}
                    </a>
                    {onSendToRemix && (
                      <button
                        type="button"
                        onClick={() => onSendToRemix(card.variant.id)}
                        disabled={sendingRemixVariantIds.has(card.variant.id)}
                        title={t("Send this rendered MP4 to Remix Variants as a source video.")}
                        className="inline-flex items-center justify-center rounded-lg border border-blue-500 px-4 py-2 text-sm font-bold text-blue-400 transition hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {sendingRemixVariantIds.has(card.variant.id)
                          ? t("Sending...")
                          : t("Send to Remix Variants")}
                      </button>
                    )}
                  </>
                )}
              </div>

              {(previewDisabledReason || renderDisabledReason) && (
                <div className="mt-3 grid gap-2 text-xs text-muted-foreground">
                  {previewDisabledReason && (
                    <p>{t("Preview: {reason}", { reason: t(previewDisabledReason) })}</p>
                  )}
                  {renderDisabledReason && (
                    <p>{t("MP4: {reason}", { reason: t(renderDisabledReason) })}</p>
                  )}
                </div>
              )}

              {card.render.kind === "idle" && card.preview.kind === "ready" && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t("Click Create MP4 to generate the final downloadable video.")}
                </p>
              )}

              {(card.render.kind === "queued" || card.render.kind === "rendering") && (
                <div className="mt-3 rounded-lg border border-blue-500/30 bg-blue-500/10 p-3 text-xs text-blue-100">
                  <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-blue-950/60">
                    <div
                      className="h-full bg-blue-400 transition-[width] duration-300"
                      style={{
                        width: `${card.render.kind === "rendering"
                          ? Math.max(3, Math.round(card.render.progress * 100))
                          : 3}%`,
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      {card.render.kind === "queued"
                        ? t("Waiting for current render")
                        : lang === "zh"
                          ? t("Rendering MP4...")
                          : card.render.stage}
                    </span>
                    {renderElapsedMs !== null && (
                      <span className="text-blue-200">
                        {t("elapsed {duration}", { duration: formatDuration(renderElapsedMs) })}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-blue-200/80">
                    {t("Remotion renders can pause near media-heavy stages; progress is still updating while this panel is visible.")}
                  </p>
                </div>
              )}

              {card.render.kind === "rendered" && (
                <p className="mt-3 text-xs text-green-400">
                  {t("Your final video is ready{duration}. Click Download video.", {
                    duration: card.render.durationMs
                      ? t(" after {duration}", { duration: formatDuration(card.render.durationMs) })
                      : "",
                  })}
                </p>
              )}

              {card.remixError && (
                <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm whitespace-pre-wrap text-amber-100">
                  {lang === "zh"
                    ? t("Send to Remix failed. Review the task details and retry.")
                    : t("Send to Remix failed: {error}", { error: card.remixError })}
                </div>
              )}

              {card.render.kind === "error" && (
                <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm whitespace-pre-wrap text-red-200">
                  {lang === "zh"
                    ? t("MP4 rendering failed. Review the task details and retry.")
                    : card.render.message}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
