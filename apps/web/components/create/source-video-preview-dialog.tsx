"use client";

import { useEffect, useRef, useState } from "react";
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
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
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

  const handleBuffering = () => {
    if (document.activeElement === videoRef.current) {
      closeButtonRef.current?.focus();
    }
    setPreviewState("loading");
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay data-spatial-overlay className="fixed inset-0 z-50 bg-black/78 backdrop-blur-sm motion-reduce:backdrop-blur-none" />
        <Dialog.Content data-spatial-popover className="fixed inset-2 z-50 h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] overflow-hidden rounded-[24px] border border-white/[0.12] bg-black shadow-2xl outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[92dvh] sm:w-[min(94vw,64rem)] sm:-translate-x-1/2 sm:-translate-y-1/2">
          <div data-spatial-surface="clear" className="absolute inset-x-0 top-0 z-30 m-2 flex items-start justify-between gap-2 rounded-[16px] border border-white/[0.16] px-4 py-3 text-white sm:mx-3 sm:mt-3 sm:gap-4 sm:px-5 sm:py-4">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold">
                {t("Preview source video")}
              </Dialog.Title>
              <p className="mt-1 line-clamp-2 text-xs leading-5 text-white/70">
                {title}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-white/55">
                <span>{video.sourceLabel || video.sourceType}</span>
                {video.durationLabel ? <span>{video.durationLabel}</span> : null}
              </div>
              <Dialog.Description
                className={cn(
                  "mt-1 text-[11px] text-white/50",
                  previewState !== "loading" && "sr-only",
                )}
              >
                {t(
                  "The first preview may take a few seconds while the source is cached.",
                )}
              </Dialog.Description>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {sourceHref ? (
                <a
                  data-spatial-control
                  href={sourceHref}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t("Open original source")}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[12px] border border-white/[0.14] px-3 font-semibold text-[#B8C1FF] hover:bg-white/[0.1] hover:text-white lg:h-9"
                >
                  <span className="hidden text-xs sm:inline">
                    {t("Open original source")}
                  </span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : null}
              <Dialog.Close asChild>
                <button
                  data-spatial-control
                  ref={closeButtonRef}
                  type="button"
                  aria-label={t("Close source preview")}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-white/[0.14] text-white hover:bg-white/[0.1] lg:h-9 lg:w-9"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <div className="relative grid h-full min-h-0 place-items-center overflow-hidden bg-black">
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
              ref={videoRef}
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
              onWaiting={handleBuffering}
              onStalled={handleBuffering}
              onError={() => setPreviewState("error")}
              className={cn(
                "relative z-10 h-full w-full bg-black object-contain transition-opacity duration-[240ms] motion-reduce:transition-none",
                previewState === "ready" ? "opacity-100" : "opacity-0",
              )}
            />

            {previewState === "loading" ? (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-20 grid place-items-center bg-black/45 px-6 text-center"
              >
                <div data-spatial-surface="thick" data-spatial-video data-spatial-reveal className="relative rounded-[18px] border border-white/10 bg-black/70 px-5 py-4 text-sm text-white shadow-xl">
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
                <div data-spatial-surface="thick" data-spatial-video data-spatial-reveal className="relative max-w-sm rounded-[18px] border border-white/[0.12] bg-black/75 px-6 py-5 text-sm text-white">
                  <p className="font-semibold">{t("preview failed")}</p>
                  <p className="mt-1 text-white/65">
                    {t("Unable to load this source preview.")}
                  </p>
                  <button
                    data-spatial-control
                    type="button"
                    onClick={() => {
                      closeButtonRef.current?.focus();
                      setPreviewState("loading");
                      setAttempt((current) => current + 1);
                    }}
                    className="mx-auto mt-4 inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-white/20 bg-white/10 px-4 py-2 font-semibold hover:bg-white/20"
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("Try preview again")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
