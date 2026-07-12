"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Download, Eye, RotateCcw, Star, X } from "lucide-react";
import { useLanguage, useT } from "@/lib/i18n";
import type { LibraryRender } from "@/lib/libraryRenders";

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function RenderCard({
  render,
  best,
  selected,
  onToggleBest,
  onToggleSelected,
  onDownloadStarted,
}: {
  render: LibraryRender;
  best: boolean;
  selected: boolean;
  onToggleBest: () => void;
  onToggleSelected: () => void;
  onDownloadStarted: () => void;
}) {
  const t = useT();
  const { lang } = useLanguage();
  const dateLocale = lang === "zh" ? "zh-CN" : undefined;
  const [previewOpen, setPreviewOpen] = useState(false);
  const returnHref =
    render.pipeline === "remix"
      ? "/create?mode=remix"
      : render.pipeline === "exclusive"
        ? `/create?mode=exclusive&client=${render.clientId ?? "dapital"}`
        : "/production";
  const returnLabel =
    render.pipeline === "remix"
      ? "Open Remix"
      : render.pipeline === "exclusive"
        ? "Open Create"
        : "Open Production";

  return (
    <>
      <article className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-lg border border-border bg-card p-4 md:flex-row md:items-center md:justify-between">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={t("Select {title}", { title: render.title })}
          className="h-4 w-4 shrink-0 accent-blue-500"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 max-w-full break-all text-sm font-semibold md:line-clamp-1">
              {render.title}
            </h2>
            <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
              {t(render.sourceLabel)}
            </span>
            <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
              {t(render.role)}
            </span>
            {render.gate && (
              <span className={`rounded px-2 py-1 text-[11px] font-semibold ${
                render.gate === "pass"
                  ? "bg-green-500/10 text-green-400"
                  : render.gate === "repair" || render.gate === "manual_review"
                    ? "bg-amber-500/10 text-amber-300"
                    : render.gate === "fail"
                      ? "bg-red-500/10 text-red-300"
                      : "bg-muted text-muted-foreground"
              }`}>
                {t(render.gate)}{typeof render.gateScore === "number" ? ` ${render.gateScore}` : ""}
              </span>
            )}
            {render.readyToPost && (
              <span className="rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-400">{t("publish-ready")}</span>
            )}
            {render.downloadedAt && (
              <span className="inline-flex items-center gap-1 rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-400">
                <CheckCircle2 className="h-3 w-3" />
                {t("Downloaded")}
              </span>
            )}
            {best && (
              <span className="rounded bg-blue-500/10 px-2 py-1 text-[11px] font-semibold text-blue-400">
                {t("best variant")}
              </span>
            )}
            {render.parentJobId && (
              <span className="max-w-full break-all rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                {t("parent {id}", { id: render.parentJobId })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {render.sizeBytes > 0 ? formatBytes(render.sizeBytes) : t("size pending")} - {new Date(render.updatedAt).toLocaleString(dateLocale)}
            {render.number ? ` - ${t("script #{n}", { n: render.number })}` : ""}
          </p>
          {render.downloadedAt && (
            <p className="mt-1 text-xs font-medium text-green-400">
              {t("Downloaded {time} ({count} times)", {
                time: new Date(render.downloadedAt).toLocaleString(dateLocale),
                count: render.downloadCount,
              })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted"
          >
            <Eye className="h-3.5 w-3.5" />
            {t("Preview")}
          </button>
          <button
            type="button"
            aria-pressed={best}
            onClick={onToggleBest}
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-semibold ${
              best
                ? "border-blue-500 bg-blue-500/10 text-blue-400"
                : "border-border hover:bg-muted"
            }`}
          >
            <Star className="h-3.5 w-3.5" />
            {best ? t("Best") : t("Mark best")}
          </button>
          <Link
            href={returnHref}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t(returnLabel)}
          </Link>
          <a
            href={render.downloadHref}
            target="_blank"
            rel="noreferrer"
            onClick={onDownloadStarted}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-green-500 px-3 text-xs font-semibold text-green-400 hover:bg-green-500 hover:text-white"
          >
            <Download className="h-3.5 w-3.5" />
            {t(render.downloadedAt ? "Download again" : "Download")}
          </a>
        </div>
      </article>

      {previewOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`render-preview-${render.id}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <section
            className="max-h-[92vh] w-full max-w-4xl overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h2 id={`render-preview-${render.id}`} className="truncate text-base font-semibold">
                  {t("Preview render")}
                </h2>
                <p className="mt-1 truncate text-xs text-muted-foreground">{render.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                aria-label={t("Close preview")}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid max-h-[calc(92vh-73px)] place-items-center overflow-auto bg-black p-4">
              <video
                src={render.href}
                controls
                className="aspect-[9/16] max-h-[78vh] w-full rounded-lg bg-black object-contain"
              />
            </div>
          </section>
        </div>
      )}
    </>
  );
}
