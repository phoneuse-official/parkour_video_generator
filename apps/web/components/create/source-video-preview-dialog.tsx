"use client";

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import Image from "next/image";
import { ExternalLink, Loader2, RotateCcw, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SourceVideo } from "@/types";

type PreviewState = "loading" | "ready" | "error";

type SourceVideoPreviewDialogProps = {
  video: SourceVideo;
  onClose: () => void;
};

export function SourceVideoPreviewDialog({
  video,
  onClose,
}: SourceVideoPreviewDialogProps) {
  const t = useT();
  const [previewState, setPreviewState] = useState<PreviewState>("loading");
  const [attempt, setAttempt] = useState(0);

  const title = video.caption || video.sourceLabel || t("Source video");
  const sourceHref = /^https?:\/\//i.test(video.sourceRef || "")
    ? video.sourceRef
    : "";

  useEffect(() => {
    if (previewState !== "loading") return;
    const timeout = window.setTimeout(() => setPreviewState("error"), 12_000);
    return () => window.clearTimeout(timeout);
  }, [attempt, previewState, video.previewUrl]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm motion-reduce:backdrop-blur-none" />
        <Dialog.Content className="fixed inset-0 z-50 grid h-dvh w-screen grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden border-border bg-card shadow-2xl outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[94dvh] sm:w-[min(94vw,64rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border">
          <div className="flex items-start justify-between gap-4 border-b border-border px-4 py-3 sm:px-5 sm:py-4">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold">
                {t("Preview source video")}
              </Dialog.Title>
              <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                {title}
              </p>
              <Dialog.Description className="mt-1 text-[11px] text-muted-foreground/80">
                {t(
                  "The first preview may take a few seconds while the source is cached.",
                )}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={t("Close source preview")}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] sm:h-9 sm:w-9"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="relative grid min-h-0 place-items-center overflow-hidden bg-black">
            {video.posterUrl ? (
              <Image
                src={video.posterUrl}
                alt=""
                aria-hidden="true"
                fill
                sizes="(max-width: 640px) 94vw, 64rem"
                className="object-contain opacity-70 blur-[1px]"
              />
            ) : null}
            <video
              key={`${video.id}:${attempt}`}
              src={video.previewUrl}
              controls
              autoPlay
              playsInline
              preload="metadata"
              tabIndex={previewState === "ready" ? 0 : -1}
              aria-hidden={previewState !== "ready"}
              aria-label={t("Source video preview: {title}", { title })}
              onLoadStart={() => setPreviewState("loading")}
              onLoadedMetadata={() => setPreviewState("ready")}
              onCanPlay={() => setPreviewState("ready")}
              onPlaying={() => setPreviewState("ready")}
              onWaiting={() => setPreviewState("loading")}
              onStalled={() => setPreviewState("loading")}
              onError={() => setPreviewState("error")}
              className={cn(
                "relative z-10 h-full w-full bg-black object-contain transition-opacity motion-reduce:transition-none",
                previewState === "ready" ? "opacity-100" : "opacity-0",
              )}
            />

            {previewState === "loading" ? (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-20 grid place-items-center bg-black/45 px-6 text-center"
              >
                <div className="rounded-xl border border-white/10 bg-black/65 px-5 py-4 text-sm text-white shadow-xl">
                  <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin motion-reduce:animate-none" />
                  {t("Loading source video preview...")}
                </div>
              </div>
            ) : null}

            {previewState === "error" ? (
              <div
                role="alert"
                className="absolute inset-0 z-20 grid place-items-center bg-black/80 px-6 text-center"
              >
                <div className="max-w-sm text-sm text-white">
                  <p>{t("Unable to load this source preview.")}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewState("loading");
                      setAttempt((current) => current + 1);
                    }}
                    className="mx-auto mt-4 inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 py-2 font-semibold hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5]"
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("Try preview again")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span>{video.sourceLabel || video.sourceType}</span>
              {video.durationLabel ? <span>{video.durationLabel}</span> : null}
            </div>
            {sourceHref ? (
              <a
                href={sourceHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-[#AAB5FF] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] [.light_&]:text-[#4B5FDD] [.light_&]:hover:text-[#3144B8] sm:min-h-0"
              >
                {t("Open original source")}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
