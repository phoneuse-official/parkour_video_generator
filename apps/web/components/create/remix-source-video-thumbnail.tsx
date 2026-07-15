"use client";

import Image from "next/image";
import { FileVideo, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SourceVideo } from "@/types";

type RemixSourceVideoThumbnailProps = {
  video: SourceVideo;
  selected: boolean;
  previewLabel: string;
  onPreview: (trigger: HTMLButtonElement) => void;
};

function isLikelyImageUrl(url: string): boolean {
  const cleanUrl = url.split(/[?#]/)[0]?.toLowerCase() ?? "";
  return /\.(avif|gif|jpe?g|png|webp)$/.test(cleanUrl);
}

function videoThumbnailSrc(url: string): string {
  if (!url || url.includes("#")) return url;
  return `${url}#t=0.1`;
}

export function RemixSourceVideoThumbnail({
  video,
  selected,
  previewLabel,
  onPreview,
}: RemixSourceVideoThumbnailProps) {
  const imageUrl =
    video.posterUrl ||
    (video.previewUrl && isLikelyImageUrl(video.previewUrl)
      ? video.previewUrl
      : "");
  // Automatic discovery can return a Reel without a CDN poster. Avoid turning
  // a catalog view into many implicit full-video downloads.
  const videoUrl =
    imageUrl || video.autoDiscovered ? "" : (video.previewUrl ?? "");

  return (
    <button
      type="button"
      onClick={(event) => onPreview(event.currentTarget)}
      disabled={!video.previewUrl}
      aria-label={previewLabel}
      title={previewLabel}
      className={cn(
        "group/preview relative h-24 w-16 shrink-0 overflow-hidden rounded-md border bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-default",
        selected ? "border-blue-500/70" : "border-border/80",
      )}
    >
      {imageUrl ? (
        <Image
          src={imageUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes="4rem"
          className="object-cover"
        />
      ) : videoUrl ? (
        <video
          src={videoThumbnailSrc(videoUrl)}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full bg-black object-cover"
          aria-hidden="true"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
          <FileVideo className="h-5 w-5" />
        </div>
      )}
      {video.previewUrl ? (
        <span className="absolute inset-0 grid place-items-center bg-black/0 transition group-hover/preview:bg-black/30 group-focus-visible/preview:bg-black/30">
          <span className="grid h-8 w-8 place-items-center rounded-full border border-white/40 bg-black/65 text-white shadow-lg transition group-hover/preview:scale-105">
            <Play className="ml-0.5 h-4 w-4 fill-current" />
          </span>
        </span>
      ) : null}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-1 pt-5 text-[10px] font-semibold uppercase leading-none text-white/85">
        {video.sourceType}
      </div>
    </button>
  );
}
