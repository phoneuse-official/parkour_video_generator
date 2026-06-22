"use client";

import Image from "next/image";
import type { StudioBrollCandidate } from "@/lib/studioBrollTypes";

type CandidatePreviewSize = "slot" | "review";

const previewFrameClass: Record<CandidatePreviewSize, string> = {
  slot: "h-28 w-20",
  review: "h-64 w-full",
};

const imageSizes: Record<CandidatePreviewSize, string> = {
  slot: "5rem",
  review: "(min-width: 1280px) 28rem, 90vw",
};

export function CandidatePreview({
  candidate,
  size = "slot",
}: {
  candidate: StudioBrollCandidate;
  size?: CandidatePreviewSize;
}) {
  const previewUrl = candidate.thumbnailUrl || candidate.url;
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
        className={`${previewFrameClass[size]} shrink-0 rounded-lg border border-border bg-black object-contain`}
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
        className="object-contain"
      />
    </div>
  );
}
