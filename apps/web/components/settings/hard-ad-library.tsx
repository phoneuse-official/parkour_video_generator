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
    <section className="rounded-lg border border-border bg-card p-5">
      <div>
        <h2 className="text-base font-semibold">{t("Hard Ad Library")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("Upload finished ad clips for Remix variant tail appends.")}
        </p>
        {checkingAds && <p className="mt-1 text-xs text-muted-foreground">{t("Checking hard-ad video files...")}</p>}
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_280px]">
        <div className="grid gap-4">
          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              {t("Ad Video")}
            </span>
            <input
              ref={inputRef}
              type="file"
              disabled={isUploading}
              accept="video/mp4,video/quicktime,video/x-m4v,video/webm"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
              className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-sm file:text-foreground"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">{t("Name")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t("CTA clip 8s")}
                className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">{t("Brand")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={brand}
                onChange={(event) => setBrand(event.target.value)}
                placeholder={t("Brand name")}
                className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">{t("Version")}</span>
              <input
                type="text"
                disabled={isUploading}
                value={variant}
                onChange={(event) => setVariant(event.target.value)}
                placeholder={t("Strong CTA")}
                className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={upload}
            disabled={isUploading}
            className="inline-flex w-fit items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("Upload Hard Ad")}
          </button>
        </div>

        <div className="flex min-h-[220px] items-center justify-center rounded-lg border border-border bg-background">
          {previewUrl ? (
            <video src={previewUrl} controls className="max-h-[280px] w-full rounded-lg bg-black object-contain" />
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
          <div className="rounded-lg border border-dashed border-border bg-background p-8 text-center text-sm text-muted-foreground lg:col-span-2">
            {t("No hard ads uploaded yet.")}
          </div>
        ) : (
          hardAds.map((ad) => {
            const videoUrl = ad.videoUrl ? buildBrowserVideoWorkerMediaUrl(ad.videoUrl) : "";
            const mediaHealth = healthById[ad.id];
            const mediaFailed = mediaHealth === "missing" || mediaHealth === "unavailable";
            return (
              <div key={ad.id} className={cn(
                "grid grid-cols-[104px_1fr_auto] gap-4 rounded-lg border bg-background p-3",
                mediaFailed ? "border-red-500/60" : "border-border",
              )}>
                <div className="aspect-[9/16] overflow-hidden rounded-lg border border-border bg-black">
                  {videoUrl && !mediaFailed ? (
                    <video src={videoUrl} controls className="h-full w-full object-contain" />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Film className="h-5 w-5 text-muted-foreground/50" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 py-1">
                  <div className="truncate text-sm font-semibold">{ad.label}</div>
                  <div className="mt-1 truncate text-xs text-muted-foreground">
                    {[ad.brand, ad.variant].filter(Boolean).join(" · ") || ad.originalName}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                      {(ad.durationSec || 0).toFixed(1)}s
                    </span>
                    {!!ad.width && !!ad.height && (
                      <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                        {ad.width}x{ad.height}
                      </span>
                    )}
                    <span
                      className={cn(
                        "rounded px-2 py-1 text-[11px]",
                        mediaFailed
                          ? "bg-red-500/10 text-red-300"
                          : ad.enabled ? "bg-emerald-500/10 text-emerald-400" : "bg-muted text-muted-foreground",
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
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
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
