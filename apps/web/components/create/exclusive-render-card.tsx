"use client";

import { useEffect, useState } from "react";
import { CircleAlert, Download, Loader2, RotateCcw } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type ExclusiveRenderEntry = {
  file: string;
  url: string;
  coverUrl: string | null;
  label: string;
  number: number | null;
  sizeBytes: number;
  modifiedAt: string;
  durationSec: number | null;
  gate: string;
  gateScore: number | null;
  readyToPost: boolean;
  artifactId: string | null;
  variantId: string | null;
};

type MediaState = "loading" | "ready" | "error";

type ExclusiveRenderCardProps = {
  render: ExclusiveRenderEntry;
  dateLocale?: string;
};

const numberFormatter = new Intl.NumberFormat("en-US");

function formatSize(sizeBytes: number): string {
  if (!sizeBytes) return "";
  return `${numberFormatter.format(Math.round(sizeBytes / 1024 / 1024))} MB`;
}

function formatDuration(durationSec: number | null): string {
  if (!durationSec) return "";
  const total = Math.round(durationSec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatWhen(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function gateMarker(gate: string) {
  if (gate === "pass") return { text: "PASS", className: "bg-emerald-400" };
  if (gate === "repair") return { text: "REPAIR", className: "bg-amber-400" };
  if (gate === "fail") return { text: "FAIL", className: "bg-red-400" };
  if (gate === "manual_review")
    return { text: "MANUAL REVIEW", className: "bg-amber-300" };
  if (gate === "gate_running")
    return { text: "QA RUNNING", className: "bg-blue-400" };
  return { text: "UNSCORED", className: "bg-muted-foreground" };
}

export function ExclusiveRenderCard({
  render,
  dateLocale,
}: ExclusiveRenderCardProps) {
  const t = useT();
  const [mediaState, setMediaState] = useState<MediaState>("loading");
  const [attempt, setAttempt] = useState(0);
  const marker = gateMarker(render.gate);

  useEffect(() => {
    if (mediaState !== "loading") return;
    const timeout = window.setTimeout(() => setMediaState("error"), 12_000);
    return () => window.clearTimeout(timeout);
  }, [attempt, mediaState, render.url]);

  return (
    <article data-spatial-surface="clear" className="overflow-hidden rounded-[16px] border">
      <div className="relative aspect-[9/16] max-h-[340px] w-full bg-black">
        <video
          key={`${render.file}:${attempt}:${render.url}`}
          controls
          preload="metadata"
          playsInline
          poster={render.coverUrl ?? undefined}
          src={render.url}
          onLoadStart={() => setMediaState("loading")}
          onLoadedMetadata={() => setMediaState("ready")}
          onCanPlay={() => setMediaState("ready")}
          onPlaying={() => setMediaState("ready")}
          onError={() => setMediaState("error")}
          className={cn(
            "h-full w-full bg-black object-contain transition-opacity",
            mediaState === "ready" ? "opacity-100" : "opacity-60",
          )}
        />
        {mediaState === "loading" ? (
          <div
            role="status"
            aria-live="polite"
            className="absolute inset-0 grid place-items-center bg-black/55 text-white"
          >
            <div data-spatial-casting-caption className="rounded-[12px] border px-4 py-3 text-center text-xs">
              <Loader2 className="mx-auto mb-2 h-4 w-4 animate-spin" />
              {t("Preparing signed preview...")}
            </div>
          </div>
        ) : null}
        {mediaState === "error" ? (
          <div
            role="alert"
            className="absolute inset-0 grid place-items-center bg-black/80 px-4 text-center text-white"
          >
            <div className="text-xs">
              <p className="font-semibold">{t("preview failed")}</p>
              <button
                data-spatial-control
                type="button"
                onClick={() => {
                  setMediaState("loading");
                  setAttempt((current) => current + 1);
                }}
                className="mt-3 inline-flex items-center gap-1.5 rounded-[10px] border border-white/20 bg-white/10 px-3 py-1.5 font-medium hover:bg-white/20"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t("Try preview again")}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold">
            {render.number !== null ? `#${render.number} ` : ""}
            {render.label}
          </span>
          <span
            title={t(marker.text)}
            aria-label={t(marker.text)}
            className={cn(
              "h-2.5 w-2.5 shrink-0 rounded-full ring-4 ring-background",
              marker.className,
            )}
          />
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {[
              formatDuration(render.durationSec),
              formatSize(render.sizeBytes),
              formatWhen(render.modifiedAt, dateLocale),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {render.readyToPost ? (
            <a
              data-spatial-control
              data-spatial-button="glass"
              href={render.url}
              download
              className="inline-flex shrink-0 items-center gap-1 rounded-[9px] border px-2 py-1 font-medium"
            >
              <Download className="h-3 w-3" />
              {t("Save")}
            </a>
          ) : (
            <span
              title={t("Review only")}
              aria-label={t("Review only")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground"
            >
              <CircleAlert className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
