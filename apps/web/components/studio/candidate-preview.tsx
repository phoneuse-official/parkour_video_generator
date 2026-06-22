"use client";

import Image from "next/image";
import type { StudioBrollCandidate } from "@/lib/studioBrollTypes";

type CandidatePreviewSize = "slot" | "summary" | "review";
type CandidatePreviewFit = "contain" | "cover";

const previewFrameClass: Record<CandidatePreviewSize, string> = {
  slot: "h-40 w-32",
  summary: "h-56 w-full sm:h-64",
  review: "h-[22rem] w-full lg:h-[26rem]",
};

const imageSizes: Record<CandidatePreviewSize, string> = {
  slot: "8rem",
  summary: "(min-width: 1280px) 20rem, (min-width: 640px) 45vw, 90vw",
  review: "(min-width: 1280px) 42rem, 90vw",
};

export function CandidatePreview({
  candidate,
  size = "slot",
  fit = "contain",
}: {
  candidate: StudioBrollCandidate;
  size?: CandidatePreviewSize;
  fit?: CandidatePreviewFit;
}) {
  const previewUrl = candidate.thumbnailUrl || candidate.url;
  const objectFitClass = fit === "cover" ? "object-cover" : "object-contain";
  if (candidate.url.startsWith("card://")) {
    return (
      <div className={`flex ${previewFrameClass[size]} shrink-0 items-center justify-center rounded-lg border border-border bg-muted p-3 text-center text-[11px] font-semibold uppercase text-muted-foreground`}>
        {candidate.type.replace("_", " ")}
      </div>
    );
  }
  if (candidate.mediaType === "video" || candidate.mediaType === "gif") {
    return (
      <video
        src={previewUrl}
        autoPlay
        controls={size === "review"}
        muted
        loop
        playsInline
        className={`${previewFrameClass[size]} shrink-0 rounded-lg border border-border bg-black ${objectFitClass}`}
      />
    );
  }
  return (
    <div className={`relative ${previewFrameClass[size]} shrink-0 overflow-hidden rounded-lg border border-border bg-black`}>
      <Image
        src={previewUrl}
        alt=""
        fill
        sizes={imageSizes[size]}
        unoptimized
        className={objectFitClass}
      />
    </div>
  );
}
