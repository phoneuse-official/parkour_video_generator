"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, RotateCcw, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Job } from "@/types";

type PreviewState = "loading" | "ready" | "error";

type RemixOutputPreviewDialogProps = {
  job: Job;
  src: string;
  onClose: () => void;
  onRetry: () => Promise<void>;
};

export function RemixOutputPreviewDialog({
  job,
  src,
  onClose,
  onRetry,
}: RemixOutputPreviewDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [previewState, setPreviewState] = useState<PreviewState>("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (previewState !== "loading") return;
    const timeout = window.setTimeout(() => setPreviewState("error"), 12_000);
    return () => window.clearTimeout(timeout);
  }, [attempt, previewState, src]);

  useEffect(() => {
    closeButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([hidden]), a[href]:not([aria-hidden="true"]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), video[controls]:not([aria-hidden="true"]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"]):not([aria-hidden="true"])',
        ) ?? [],
      ).filter(
        (element) =>
          !element.closest("[hidden]") && element.getClientRects().length > 0,
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  const retry = async () => {
    closeButtonRef.current?.focus();
    setPreviewState("loading");
    try {
      await onRetry();
      setAttempt((current) => current + 1);
    } catch {
      setPreviewState("error");
    }
  };

  const handleBuffering = () => {
    if (document.activeElement === videoRef.current) {
      closeButtonRef.current?.focus();
    }
    setPreviewState("loading");
  };

  return (
    <div
      data-spatial-overlay
      data-state="open"
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="remix-preview-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 p-2 backdrop-blur-sm motion-reduce:backdrop-blur-none sm:p-4"
      onClick={onClose}
      onKeyDown={handleDialogKeyDown}
    >
      <section
        data-spatial-popover
        data-state="open"
        className="relative h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] w-full overflow-hidden rounded-[24px] border border-white/[0.12] bg-black shadow-2xl sm:h-[92dvh] sm:max-h-[92dvh] sm:max-w-4xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div data-spatial-surface="clear" className="absolute inset-x-0 top-0 z-30 m-2 flex items-center justify-between gap-4 rounded-[16px] border border-white/[0.16] px-4 py-3 text-white sm:mx-3 sm:mt-3 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 id="remix-preview-title" className="text-base font-semibold">
              {t("Preview remix output")}
            </h2>
            <p className="mt-1 line-clamp-2 break-words text-xs text-white/65">
              {job.title}
            </p>
          </div>
          <button
            data-spatial-control
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={t("Close preview")}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-white/[0.14] text-white hover:bg-white/[0.1] lg:h-9 lg:w-9"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative grid h-full min-h-0 place-items-center overflow-hidden bg-black">
          <video
            ref={videoRef}
            key={`${job.id}:${attempt}:${src}`}
            src={src}
            controls
            autoPlay
            playsInline
            preload="metadata"
            tabIndex={previewState === "ready" ? 0 : -1}
            aria-hidden={previewState !== "ready"}
            aria-label={`${t("Preview remix output")}: ${job.title}`}
            onLoadStart={() => setPreviewState("loading")}
            onLoadedMetadata={() => setPreviewState("ready")}
            onCanPlay={() => setPreviewState("ready")}
            onPlaying={() => setPreviewState("ready")}
            onWaiting={handleBuffering}
            onStalled={handleBuffering}
            onError={() => setPreviewState("error")}
            className={cn(
              "h-full min-h-0 w-full bg-black object-contain transition-opacity duration-[240ms] motion-reduce:transition-none",
              previewState === "ready" ? "opacity-100" : "opacity-0",
            )}
          />

          {previewState === "loading" ? (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 grid place-items-center bg-black/55 px-6 text-center"
            >
              <div data-spatial-surface="thick" data-spatial-video data-spatial-reveal className="relative rounded-[18px] border border-white/10 bg-black/75 px-5 py-4 text-sm text-white shadow-xl">
                <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin motion-reduce:animate-none" />
                {t("Preparing signed preview...")}
              </div>
            </div>
          ) : null}

          {previewState === "error" ? (
            <div
              role="alert"
              className="absolute inset-0 grid place-items-center bg-black/80 px-6 text-center"
            >
              <div data-spatial-surface="thick" data-spatial-video data-spatial-reveal className="relative max-w-sm rounded-[18px] border border-white/[0.12] bg-black/75 px-6 py-5 text-sm text-white">
                <p className="font-semibold">{t("preview failed")}</p>
                <button
                  data-spatial-control
                  type="button"
                  onClick={() => void retry()}
                  className="mx-auto mt-4 inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-white/20 bg-white/10 px-4 py-2 font-semibold hover:bg-white/20"
                >
                  <RotateCcw className="h-4 w-4" />
                  {t("Try preview again")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
