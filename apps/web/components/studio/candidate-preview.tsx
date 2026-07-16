"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useT } from "@/lib/i18n";
import type { StudioBrollCandidate } from "@/lib/studioBrollTypes";

type CandidatePreviewSize = "slot" | "slotWide" | "summary" | "review" | "inspect";
type CandidatePreviewFit = "contain" | "cover";

const previewFrameClass: Record<CandidatePreviewSize, string> = {
  slot: "h-40 w-32",
  slotWide: "h-44 w-full sm:h-48 sm:w-64",
  summary: "h-56 w-full sm:h-64",
  review: "h-[22rem] w-full lg:h-[26rem]",
  inspect: "h-[72vh] max-h-[760px] min-h-[28rem] w-full",
};

const imageSizes: Record<CandidatePreviewSize, string> = {
  slot: "8rem",
  slotWide: "(min-width: 640px) 16rem, 90vw",
  summary: "(min-width: 1280px) 20rem, (min-width: 640px) 45vw, 90vw",
  review: "(min-width: 1280px) 42rem, 90vw",
  inspect: "90vw",
};

export function CandidatePreview({
  candidate,
  size = "slot",
  fit = "contain",
  onPreviewError,
}: {
  candidate: StudioBrollCandidate;
  size?: CandidatePreviewSize;
  fit?: CandidatePreviewFit;
  onPreviewError?: () => void;
}) {
  const t = useT();
  const initialPreviewUrl = candidate.thumbnailUrl || candidate.url;
  const [previewUrl, setPreviewUrl] = useState(initialPreviewUrl);
  const [hasPreviewError, setHasPreviewError] = useState(false);
  const objectFitClass = fit === "cover" ? "object-cover" : "object-contain";
  const showCropBadge = size === "review" && fit === "cover";
  useEffect(() => {
    setPreviewUrl(initialPreviewUrl);
    setHasPreviewError(false);
  }, [initialPreviewUrl]);
  const handlePreviewError = () => {
    if (previewUrl !== candidate.url) {
      setPreviewUrl(candidate.url);
      return;
    }
    setHasPreviewError(true);
    onPreviewError?.();
  };
  if (hasPreviewError || candidate.status === "failed") {
    return (
      <div
        data-preview-size={size}
        className={`flex ${previewFrameClass[size]} shrink-0 items-center justify-center rounded-[14px] border border-red-500/30 bg-red-500/[0.08] p-3 text-center text-[11px] font-semibold uppercase tracking-[0.12em] text-red-200 [.light_&]:text-[#B53A45]`}
      >
        {t("preview failed")}
      </div>
    );
  }
  if (candidate.url.startsWith("card://")) {
    return (
      <div
        data-preview-size={size}
        className={`flex ${previewFrameClass[size]} shrink-0 items-center justify-center rounded-[14px] border border-border bg-muted p-3 text-center text-[11px] font-semibold uppercase text-muted-foreground`}
      >
        {candidate.type.replace("_", " ")}
      </div>
    );
  }
  if (candidate.mediaType === "video") {
    return (
      <div
        data-preview-size={size}
        className={`relative ${previewFrameClass[size]} shrink-0 overflow-hidden rounded-[14px] border border-border bg-black`}
      >
        <video
          src={previewUrl}
          autoPlay
          controls={size === "review"}
          muted
          loop
          playsInline
          onError={handlePreviewError}
          className={`h-full w-full ${objectFitClass}`}
        />
        {showCropBadge && (
          <span className="absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white">
            {t("Crop preview")}
          </span>
        )}
      </div>
    );
  }
  if (candidate.mediaType === "gif") {
    return (
      <div
        data-preview-size={size}
        className={`relative ${previewFrameClass[size]} shrink-0 overflow-hidden rounded-[14px] border border-border bg-black`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={previewUrl}
          alt=""
          onError={handlePreviewError}
          className={`h-full w-full ${objectFitClass}`}
        />
        {showCropBadge && (
          <span className="absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white">
            {t("Crop preview")}
          </span>
        )}
      </div>
    );
  }
  return (
    <div
      data-preview-size={size}
      className={`relative ${previewFrameClass[size]} shrink-0 overflow-hidden rounded-[14px] border border-border bg-black`}
    >
      <Image
        src={previewUrl}
        alt=""
        fill
        sizes={imageSizes[size]}
        unoptimized
        onError={handlePreviewError}
        className={objectFitClass}
      />
      {showCropBadge && (
        <span className="absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white">
          {t("Crop preview")}
        </span>
      )}
    </div>
  );
}
