"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Film, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { buildBrowserVideoWorkerMediaUrl, videoWorkerApi } from "@/lib/videoWorkerApi";
import { excludePausedBrandHardAds } from "@/lib/activeHardAds";
import { applyHardAdMediaHealth, type HardAdMediaHealth } from "@/lib/hardAdHealth";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";
import type { HardAd } from "@/types";

function checkHardAds(rows: HardAd[]) {
  return applyHardAdMediaHealth(
    excludePausedBrandHardAds(rows),
    buildBrowserVideoWorkerMediaUrl,
  );
}

export function HardAdLibrary() {
  const t = useT();
  const { hardAds, setConfig } = useAppStore();
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [brand, setBrand] = useState("");
  const [variant, setVariant] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [checkingAds, setCheckingAds] = useState(false);
  const [healthById, setHealthById] = useState<Record<string, HardAdMediaHealth>>({});
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const updateHardAds = useCallback(async (rows: typeof hardAds) => {
    setCheckingAds(true);
    try {
      const result = await checkHardAds(rows);
      setHealthById(result.healthById);
      setConfig({ hardAds: result.hardAds });
      return result;
    } finally {
      setCheckingAds(false);
    }
  }, [setConfig]);

  useEffect(() => {
    let active = true;
    setCheckingAds(true);
    videoWorkerApi.getHardAds()
      .then((payload) => checkHardAds(payload.hardAds || []))
      .then((result) => {
        if (!active) return;
        setHealthById(result.healthById);
        setConfig({ hardAds: result.hardAds });
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setCheckingAds(false);
      });
    return () => { active = false; };
  }, [setConfig]);

  const upload = async () => {
    if (!file || !label.trim()) {
      toast.error(t("Choose a video and enter an ad name."));
      return;
    }
    setIsUploading(true);
    try {
      const payload = await videoWorkerApi.uploadHardAd(file, {
        label: label.trim(),
        brand: brand.trim(),
        variant: variant.trim(),
      });
      const result = await updateHardAds(payload.hardAds || []);
      setFile(null);
      setLabel("");
      setBrand("");
      setVariant("");
      if (inputRef.current) {
        inputRef.current.value = "";
      }
      if (result.healthById[payload.hardAd.id] === "available") {
        toast.success(t("Hard ad uploaded."));
      } else {
        toast.error(t("Hard ad uploaded, but its video file is unavailable and has been disabled."));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setIsUploading(false);
    }
  };

  const remove = async (adId: string) => {
    const ad = hardAds.find((item) => item.id === adId);
    const confirmed = window.confirm(
      t('Delete "{label}"?\n\nExisting jobs will not be changed, but this clip will no longer be available for new remix variants.', {
        label: ad?.label ?? t("this hard ad"),
      }),
    );
    if (!confirmed) {
      return;
    }
    setDeletingId(adId);
    try {
      const payload = await videoWorkerApi.deleteHardAd(adId);
      await updateHardAds(payload.hardAds || []);
      toast.success(t("Hard ad deleted."));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <div>
        <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Hard Ad Library")}</h2>
        <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
          {t("Upload finished ad clips for Remix variant tail appends.")}
        </p>
        {checkingAds && <p className="mt-1 text-xs text-[#929CAA] [.light_&]:text-[#687383]">{t("Checking hard-ad video files...")}</p>}
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="grid gap-4">
          <label className="block">
            <span className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">
              {t("Ad Video")}
            </span>
            <input
              ref={inputRef}
              type="file"
              disabled={isUploading}
              accept="video/mp4,video/quicktime,video/x-m4v,video/webm"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
              className="mt-2 w-full rounded-[11px] border border-white/[0.1] bg-black/10 px-3 py-2 text-sm text-[#929CAA] file:mr-3 file:rounded-[8px] file:border-0 file:bg-white/[0.06] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-[#D9DEE5] [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:text-[#687383] [.light_&]:file:bg-black/[0.04] [.light_&]:file:text-[#526071]"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Name")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t("CTA clip 8s")}
                className="mt-2 h-11 w-full rounded-[11px] border border-white/[0.1] bg-black/10 px-3 text-sm outline-none focus:border-[#6375F5] [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:focus:border-[#4E63C6]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Brand")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={brand}
                onChange={(event) => setBrand(event.target.value)}
                placeholder={t("Brand name")}
                className="mt-2 h-11 w-full rounded-[11px] border border-white/[0.1] bg-black/10 px-3 text-sm outline-none focus:border-[#6375F5] [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:focus:border-[#4E63C6]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Version")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={variant}
                onChange={(event) => setVariant(event.target.value)}
                placeholder={t("Strong CTA")}
                className="mt-2 h-11 w-full rounded-[11px] border border-white/[0.1] bg-black/10 px-3 text-sm outline-none focus:border-[#6375F5] [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:focus:border-[#4E63C6]"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={upload}
            disabled={isUploading}
            className="inline-flex min-h-10 w-fit items-center gap-2 rounded-[10px] bg-[#6375F5] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:opacity-45 [.light_&]:bg-[#4E63C6]"
          >
            {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("Upload Hard Ad")}
          </button>
        </div>

        <div data-spatial-inset className="flex min-h-[220px] items-center justify-center overflow-hidden rounded-[16px] border border-white/[0.09] [.light_&]:border-black/[0.09]">
          {previewUrl ? (
            <video src={previewUrl} controls className="max-h-[280px] w-full bg-black object-contain" />
          ) : (
            <div className="text-center">
              <Film className="mx-auto h-8 w-8 text-muted-foreground/40" />
              <p className="mt-2 text-xs text-muted-foreground">{t("MP4, MOV, M4V, or WEBM")}</p>
            </div>
          )}
        </div>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {hardAds.length === 0 ? (
          <div data-spatial-inset className="rounded-[16px] border border-dashed border-white/[0.1] p-10 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383] lg:col-span-2">
            {t("No hard ads uploaded yet.")}
          </div>
        ) : (
          hardAds.map((ad) => {
            const videoUrl = ad.videoUrl ? buildBrowserVideoWorkerMediaUrl(ad.videoUrl) : "";
            const mediaHealth = healthById[ad.id];
            const mediaFailed = mediaHealth === "missing" || mediaHealth === "unavailable";
            return (
              <div key={ad.id} className={cn(
                "grid grid-cols-[104px_minmax(0,1fr)_auto] gap-4 rounded-[16px] border bg-black/[0.08] p-3 [.light_&]:bg-white/30",
                mediaFailed ? "border-[#F06F73]/35 [.light_&]:border-[#B53A45]/28" : "border-white/[0.09] [.light_&]:border-black/[0.09]",
              )}>
                <div className="aspect-[9/16] overflow-hidden rounded-[11px] border border-white/[0.09] bg-black [.light_&]:border-black/[0.09]">
                  {videoUrl && !mediaFailed ? (
                    <video src={videoUrl} controls className="h-full w-full object-contain" />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Film className="h-5 w-5 text-muted-foreground/50" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 py-1">
                  <div className="truncate text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{ad.label}</div>
                  <div className="mt-1 truncate text-xs text-[#929CAA] [.light_&]:text-[#687383]">
                    {[ad.brand, ad.variant].filter(Boolean).join(" · ") || ad.originalName}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 text-[11px] text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]">
                      {(ad.durationSec || 0).toFixed(1)}s
                    </span>
                    {!!ad.width && !!ad.height && (
                      <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 text-[11px] text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]">
                        {ad.width}x{ad.height}
                      </span>
                    )}
                    <span
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        mediaFailed
                          ? "border-[#F06F73]/25 bg-[#F06F73]/8 text-[#F59397] [.light_&]:border-[#B53A45]/20 [.light_&]:bg-[#B53A45]/7 [.light_&]:text-[#B53A45]"
                          : ad.enabled
                            ? "border-[#55C998]/22 bg-[#55C998]/8 text-[#79D7B0] [.light_&]:border-[#167A53]/18 [.light_&]:bg-[#167A53]/7 [.light_&]:text-[#167A53]"
                            : "border-white/[0.08] bg-white/[0.035] text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]",
                      )}
                    >
                      {mediaHealth === "missing"
                        ? t("File missing · disabled")
                        : mediaHealth === "unavailable"
                          ? t("File check failed · disabled")
                          : ad.enabled ? t("Enabled") : t("Disabled")}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => remove(ad.id)}
                  disabled={deletingId === ad.id}
                  className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-white/[0.09] text-[#929CAA] transition hover:bg-[#F06F73]/8 hover:text-[#F59397] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#687383] [.light_&]:hover:bg-[#B53A45]/7 [.light_&]:hover:text-[#B53A45]"
                  aria-label={t("Delete {label}", { label: ad.label })}
                >
                  {deletingId === ad.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </button>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
