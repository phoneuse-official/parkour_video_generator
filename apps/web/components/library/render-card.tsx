"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { CheckCircle2, Download, Eye, FileWarning, RotateCcw, Star, X } from "lucide-react";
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
  // The card sits inside a glass surface whose backdrop-filter creates a
  // containing block, so a `position: fixed` overlay rendered inline lands
  // relative to the CARD instead of the viewport (operator: "预览窗口会跑到
  // 很下面"). Portal the dialog to <body> so it is always viewport-centred.
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => setPortalReady(true), []);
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
      <article data-spatial-surface="content" className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-[16px] border border-border p-4 md:flex-row md:items-center md:justify-between">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          disabled={render.availability === "missing"}
          aria-label={t("Select {title}", { title: render.title })}
          className="h-4 w-4 shrink-0 accent-blue-500"
        />
        {/* A frame of the video reads faster than its title — these renders
            differ by the broll on screen, not by their filename. */}
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          aria-label={t("Preview {title}", { title: render.title })}
          className="relative aspect-[9/16] w-14 shrink-0 overflow-hidden rounded-[10px] border border-border bg-muted/40"
        >
          {render.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={render.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
          ) : (
            <span className="grid h-full w-full place-items-center text-muted-foreground">
              <Eye className="h-4 w-4" />
            </span>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 max-w-full break-all text-sm font-semibold md:line-clamp-1">
              {render.title}
            </h2>
            <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
              {t(render.sourceLabel)}
            </span>
            <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
              {t(render.role)}
            </span>
            {render.gate && (
              <span className={`rounded-full border border-transparent px-2.5 py-1 text-[11px] font-medium ${
                render.gate === "pass"
                  ? "border-green-500/20 bg-green-500/[0.08] text-green-300 [.light_&]:text-[#167A53]"
                  : render.gate === "repair" || render.gate === "manual_review"
                    ? "border-amber-500/20 bg-amber-500/[0.08] text-amber-300 [.light_&]:text-[#956C12]"
                    : render.gate === "fail"
                      ? "border-red-500/20 bg-red-500/[0.08] text-red-300 [.light_&]:text-[#B53A45]"
                      : "bg-muted text-muted-foreground"
              }`}>
                {t(render.gate)}{typeof render.gateScore === "number" ? ` ${render.gateScore}` : ""}
              </span>
            )}
            {render.readyToPost && (
              <span className="rounded-full border border-green-500/20 bg-green-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-green-300 [.light_&]:text-[#167A53]">{t("publish-ready")}</span>
            )}
            {render.availability === "missing" && (
              <span className="inline-flex items-center gap-1 rounded-full border border-red-500/20 bg-red-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-red-300 [.light_&]:text-[#B53A45]">
                <FileWarning className="h-3 w-3" />
                {t("File missing")}
              </span>
            )}
            {render.downloadedAt && (
              <span className="inline-flex items-center gap-1 rounded-full border border-green-500/20 bg-green-500/[0.08] px-2.5 py-1 text-[11px] font-medium text-green-300 [.light_&]:text-[#167A53]">
                <CheckCircle2 className="h-3 w-3" />
                {t("Downloaded")}
              </span>
            )}
            {best && (
              <span className="rounded-full border border-[#667CF3]/20 bg-[#667CF3]/10 px-2.5 py-1 text-[11px] font-medium text-[#9FACFF] [.light_&]:text-[#4E63C6]">
                {t("best variant")}
              </span>
            )}
            {render.parentJobId && (
              <span className="max-w-full break-all rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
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
            disabled={render.availability === "missing"}
            data-spatial-control data-spatial-button="glass"
            className="inline-flex h-9 items-center justify-center gap-2 px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Eye className="h-3.5 w-3.5" />
            {t("Preview")}
          </button>
          <button
            type="button"
            aria-pressed={best}
            onClick={onToggleBest}
            data-spatial-control data-spatial-button="glass"
            className={`inline-flex h-9 items-center justify-center gap-2 px-3 text-xs font-medium ${
              best
                ? "border-[#667CF3]/50 bg-[#667CF3]/10 text-[#9FACFF] [.light_&]:text-[#4E63C6]"
                : ""
            }`}
          >
            <Star className="h-3.5 w-3.5" />
            {best ? t("Best") : t("Mark best")}
          </button>
          <Link
            href={returnHref}
            data-spatial-control data-spatial-button="glass"
            className="inline-flex h-9 items-center justify-center gap-2 px-3 text-xs font-medium"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t(returnLabel)}
          </Link>
          {render.availability === "available" && <a
            href={render.downloadHref}
            target="_blank"
            rel="noreferrer"
            onClick={onDownloadStarted}
            data-spatial-control data-spatial-button="glass"
            className="inline-flex h-9 items-center justify-center gap-2 border-green-500/35 px-3 text-xs font-medium text-green-300 [.light_&]:text-[#167A53]"
          >
            <Download className="h-3.5 w-3.5" />
            {t(render.downloadedAt ? "Download again" : "Download")}
          </a>}
        </div>
      </article>

      {previewOpen && portalReady && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`render-preview-${render.id}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <section
            data-spatial-surface="thick"
            className="max-h-[92vh] w-full max-w-4xl overflow-hidden rounded-[22px] border border-border shadow-2xl"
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
                data-spatial-control data-spatial-button="glass"
                className="inline-flex h-9 w-9 items-center justify-center"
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
        </div>,
        document.body,
      )}
    </>
  );
}
