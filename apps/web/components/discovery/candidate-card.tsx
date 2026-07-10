"use client";

import Image from "next/image";
import type { CompanyId } from "@/config/brand";
import type { QueueEntryDto, SopGateAction } from "@/lib/discovery/types";
import type { CandidateTranslation } from "@/lib/discovery/candidateTranslation";
import { useLanguage, useT, type Translator } from "@/lib/i18n";
import { CandidateActions } from "./candidate-actions";
import { TwelveLabsGateChip } from "./twelvelabs-gate-chip";

type CandidateCardProps = {
  entry: QueueEntryDto;
  companyId: CompanyId;
  translation?: CandidateTranslation;
  translationPending?: boolean;
};

type RenderedVideo = NonNullable<NonNullable<QueueEntryDto["renderedVideos"]>[CompanyId]>[number];

const PLATFORM_LABELS: Record<string, string> = {
  web: "Web source",
  linkedin: "LinkedIn source",
  x: "X source",
  instagram: "Instagram source",
  youtube: "YouTube source",
  tiktok: "TikTok source",
};

function formatScore(score: number | undefined): string {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return "--";
  }
  return Math.round(score).toString();
}

function sopToneClass(action: SopGateAction | undefined): string {
  if (action === "pass") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
  if (action === "warn") return "border-amber-500/30 bg-amber-500/10 text-amber-100";
  if (action === "would_block" || action === "block") return "border-red-500/30 bg-red-500/10 text-red-100";
  return "border-border bg-muted text-muted-foreground";
}

function formatSopMeta(video: RenderedVideo, t: Translator): string {
  const gate = video.sopGate;
  if (!gate) return t("SOP report not available");
  const product =
    typeof gate.productPlacementPct === "number"
      ? t("product {percent}%", { percent: gate.productPlacementPct })
      : t("product n/a");
  const cta = gate.ctaKeyword ? t("CTA {keyword}", { keyword: gate.ctaKeyword }) : t("CTA n/a");
  const translatedMode = gate.mode === "enforce" ? t("enforce") : t("observe");
  const mode = gate.blockingEnabled
    ? translatedMode
    : t("{mode}, non-blocking", { mode: translatedMode });
  return `${product} · ${cta} · ${mode}`;
}

function mediaLabel(type: string, t: Translator): string {
  if (type === "image") return t("Image");
  if (type === "video") return t("Video");
  if (type === "gif") return "GIF";
  return t("Media");
}

function platformLabel(platform: string, t: Translator): string {
  return t(PLATFORM_LABELS[platform.toLowerCase()] ?? platform);
}

function sopLabel(action: SopGateAction | undefined, t: Translator): string {
  if (action === "pass") return t("SOP pass");
  if (action === "warn") return t("SOP warning");
  if (action === "would_block") return t("SOP would block");
  if (action === "block") return t("SOP blocked");
  return t("SOP missing");
}

export function CandidateCard({ entry, companyId, translation, translationPending = false }: CandidateCardProps) {
  const t = useT();
  const { lang } = useLanguage();
  const reason = entry.scores.reasons[companyId]?.trim();
  const bridgePlan = entry.bridgePlans?.[companyId];
  const renderedVideos = entry.renderedVideos?.[companyId] ?? [];
  const title = entry.candidate.title || entry.candidate.url;
  const hook =
    bridgePlan?.recommendedHook?.trim() ||
    title ||
    entry.candidate.text.split(/[.!?]\s/)[0]?.trim() ||
    t("Untitled idea");
  const sourcePain = bridgePlan?.sourcePain?.trim();
  const chineseMode = lang === "zh";
  const displayHook = chineseMode
    ? translation?.hook || (translationPending ? t("Translating this idea...") : t("Chinese summary unavailable"))
    : hook;
  const displaySourcePain = chineseMode
    ? translation?.sourcePain || translation?.sourceSummary || ""
    : sourcePain;
  const displayReason = chineseMode ? translation?.reason || "" : reason;

  return (
    <article className="rounded-lg border border-border bg-background p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded bg-muted px-2 py-1">{platformLabel(entry.candidate.platform, t)}</span>
        <span className="rounded bg-muted px-2 py-1">
          {t("Fit score {score}", { score: formatScore(entry.scores.compositeScore[companyId]) })}
        </span>
        {entry.scores.materialGrade && (
          <span className="rounded bg-muted px-2 py-1">
            {t("Material grade {grade}", { grade: entry.scores.materialGrade })}
          </span>
        )}
      </div>

      <h2 className="mt-3 text-base font-semibold leading-6">{displayHook}</h2>
      {displaySourcePain && (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {displaySourcePain}
        </p>
      )}

      {displayReason && (
        <div className="mt-3 rounded-lg border border-border bg-card px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            {t("Why this could work")}
          </div>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">{displayReason}</p>
        </div>
      )}

      {entry.candidate.media?.length ? (
        <div className="mt-3 rounded-lg border border-border bg-card px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            {t("Source media")}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.candidate.media.slice(0, 4).map((item, index) => {
              const previewUrl = item.previewUrl || (item.type === "image" ? item.url : "");
              return (
                <a
                  key={`${item.url}-${index}`}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group block overflow-hidden rounded-md border border-border bg-background"
                >
                  {previewUrl ? (
                    <Image
                      src={previewUrl}
                      alt=""
                      width={112}
                      height={80}
                      unoptimized
                      className="h-20 w-28 object-cover opacity-90 transition group-hover:opacity-100"
                    />
                  ) : (
                    <div className="flex h-20 w-28 items-center justify-center text-xs font-semibold text-muted-foreground">
                      {mediaLabel(item.type, t)}
                    </div>
                  )}
                </a>
              );
            })}
          </div>
        </div>
      ) : null}

      {renderedVideos.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            {t("Rendered output")}
          </div>
          <div className="mt-2 grid gap-2">
            {renderedVideos.map((video) => (
              <div key={video.variantId} className="rounded-md border border-border/70 bg-card/60 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-muted-foreground">{video.variantId}</span>
                  <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                    {video.readyToPost ? t("ready") : t("rendered")}
                  </span>
                  {typeof video.publishScore === "number" && (
                    <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                      {t("score {score}", { score: Math.round(video.publishScore) })}
                    </span>
                  )}
                  <span className={`rounded border px-2 py-0.5 ${sopToneClass(video.sopGate?.action)}`}>
                    {sopLabel(video.sopGate?.action, t)}
                  </span>
                  <TwelveLabsGateChip companyId={companyId} variantId={video.variantId} />
                </div>
                <div className="mt-2 text-xs leading-5 text-muted-foreground">
                  {formatSopMeta(video, t)}
                  {video.sopGate?.reason && video.sopGate.reason !== "No SOP issues." && (
                    <span>
                      {" · "}
                      {lang === "zh"
                        ? t("SOP reported an issue. Review QA before publishing.")
                        : video.sopGate.reason}
                    </span>
                  )}
                </div>
                {video.sopGate?.topIssues.length ? (
                  <ul className="mt-1 space-y-1 text-xs leading-5 text-muted-foreground">
                    {lang === "zh" ? (
                      <li>{t("{count} SOP issues require review.", { count: video.sopGate.topIssues.length })}</li>
                    ) : (
                      video.sopGate.topIssues.map((issue) => <li key={issue}>- {issue}</li>)
                    )}
                  </ul>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  <a className="font-semibold text-blue-300 hover:text-blue-200" href={video.renderUrl}>
                    {t("View video")}
                  </a>
                  {video.postTextUrl && (
                    <a className="font-semibold text-blue-300 hover:text-blue-200" href={video.postTextUrl}>
                      {t("View post text")}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <details className="mt-3 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-foreground">
          {chineseMode ? t("Original source details (English)") : t("Source details")}
        </summary>
        {title && title !== hook && (
          <p className="mt-3 font-semibold text-foreground">{title}</p>
        )}
        <p className="mt-2 leading-6">{entry.candidate.text}</p>
      </details>

      <div className="mt-4">
        <CandidateActions entry={entry} companyId={companyId} />
      </div>
    </article>
  );
}
