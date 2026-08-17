"use client";

import type { Dispatch, SetStateAction } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Send, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { Character, HardAd, Job, SubtitleTemplate } from "@/types";

export type RemixBatchVariantDraft = {
  jobId: string;
  title: string;
  count: number;
  subtitleTemplateId: string;
  subtitlePosition: Job["subtitlePosition"];
  leftCharacterId: string;
  peterCharacterId: string;
  hardAdId: string;
};

type RemixBatchVariantDialogProps = {
  batchVariantDraft: RemixBatchVariantDraft;
  setBatchVariantDraft: Dispatch<SetStateAction<RemixBatchVariantDraft | null>>;
  busy: string | null;
  leftCharacters: Character[];
  peterCharacters: Character[];
  enabledHardAds: HardAd[];
  subtitleTemplates: SubtitleTemplate[];
  onSubmit: () => Promise<void>;
};

export function RemixBatchVariantDialog({
  batchVariantDraft,
  setBatchVariantDraft,
  busy,
  leftCharacters,
  peterCharacters,
  enabledHardAds,
  subtitleTemplates,
  onSubmit,
}: RemixBatchVariantDialogProps) {
  const t = useT();
  const closeDialog = () => {
    if (busy !== "batch") setBatchVariantDraft(null);
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) closeDialog();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay data-spatial-overlay className="fixed inset-0 z-50 bg-[#05070A]/72 backdrop-blur-sm motion-reduce:backdrop-blur-none" />
        <Dialog.Content
          data-spatial-surface="thick"
          data-spatial-popover
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = Array.from(
              document.querySelectorAll<HTMLElement>(
                "[data-remix-variant-trigger], [data-remix-job-menu-trigger]",
              ),
            ).find(
              (element) =>
                element.dataset.remixVariantTrigger ===
                  batchVariantDraft.jobId ||
                element.dataset.remixJobMenuTrigger === batchVariantDraft.jobId,
            );
            window.requestAnimationFrame(() => trigger?.focus());
          }}
          onEscapeKeyDown={(event) => {
            if (busy === "batch") event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (busy === "batch") event.preventDefault();
          }}
          className="fixed inset-x-2 bottom-2 z-50 max-h-[calc(100dvh-1rem)] overflow-hidden rounded-[24px] border border-white/[0.1] bg-[#11161D]/90 text-[#F3F5F7] shadow-[0_-20px_60px_rgba(0,0,0,0.45)] outline-none [.light_&]:border-white/90 [.light_&]:bg-white/85 [.light_&]:text-[#18212B] sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[min(92vw,42rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[24px]"
        >
          <form
            className="grid max-h-[calc(100dvh-1rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-h-[88dvh]"
            onSubmit={(event) => {
              event.preventDefault();
              void onSubmit();
            }}
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-4 py-4 [.light_&]:border-[#DDE3EA] sm:px-5">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold tracking-[-0.01em]">
                  {t("Top up this batch")}
                </Dialog.Title>
                <Dialog.Description className="mt-1 line-clamp-2 break-words text-xs leading-5 text-[#8993A1] [.light_&]:text-[#687383]">
                  {batchVariantDraft.title}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  data-spatial-control
                  type="button"
                  disabled={busy === "batch"}
                  aria-label={t("Close batch top-up")}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-white/[0.09] text-[#A4ADB8] transition hover:bg-white/[0.05] hover:text-white disabled:opacity-50 motion-reduce:transition-none [.light_&]:border-[#DDE3EA] [.light_&]:text-[#667085] [.light_&]:hover:bg-[#F6F7F9] [.light_&]:hover:text-[#18212B] lg:h-9 lg:w-9"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
            <div className="grid min-h-0 gap-4 overflow-y-auto overscroll-contain px-4 py-5 sm:grid-cols-2 sm:px-5">
              <label className="block text-sm">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Variant count")}
                </span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={batchVariantDraft.count}
                  onChange={(event) => {
                    const count = Number(event.target.value || "1");
                    setBatchVariantDraft((current) =>
                      current
                        ? {
                            ...current,
                            count: Math.max(1, Math.min(100, count)),
                          }
                        : current,
                    );
                  }}
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                />
              </label>

              <label className="block text-sm">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Left track")}
                </span>
                <select
                  value={batchVariantDraft.leftCharacterId}
                  onChange={(event) =>
                    setBatchVariantDraft((current) =>
                      current
                        ? { ...current, leftCharacterId: event.target.value }
                        : current,
                    )
                  }
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                >
                  {leftCharacters.map((character) => (
                    <option key={character.id} value={character.id}>
                      {character.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Company Peter asset")}
                </span>
                <select
                  value={batchVariantDraft.peterCharacterId}
                  onChange={(event) =>
                    setBatchVariantDraft((current) =>
                      current
                        ? { ...current, peterCharacterId: event.target.value }
                        : current,
                    )
                  }
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                >
                  {peterCharacters.map((character) => (
                    <option key={character.id} value={character.id}>
                      {character.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Hard ad (optional and independent)")}
                </span>
                <select
                  value={batchVariantDraft.hardAdId}
                  onChange={(event) =>
                    setBatchVariantDraft((current) =>
                      current
                        ? { ...current, hardAdId: event.target.value }
                        : current,
                    )
                  }
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                >
                  <option value="">{t("No Ad")}</option>
                  {enabledHardAds.map((ad) => (
                    <option key={ad.id} value={ad.id}>
                      {[ad.label, ad.brand, ad.variant]
                        .filter(Boolean)
                        .join(" - ")}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Subtitle template")}
                </span>
                <select
                  value={batchVariantDraft.subtitleTemplateId}
                  onChange={(event) =>
                    setBatchVariantDraft((current) =>
                      current
                        ? { ...current, subtitleTemplateId: event.target.value }
                        : current,
                    )
                  }
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                >
                  {subtitleTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm sm:col-span-2">
                <span className="mb-2 block text-xs font-medium text-[#A4ADB8] [.light_&]:text-[#667085]">
                  {t("Subtitle placement")}
                </span>
                <select
                  value={batchVariantDraft.subtitlePosition}
                  onChange={(event) =>
                    setBatchVariantDraft((current) =>
                      current
                        ? {
                            ...current,
                            subtitlePosition: event.target
                              .value as Job["subtitlePosition"],
                          }
                        : current,
                    )
                  }
                  className="h-11 w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 text-base outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD] sm:h-10 sm:text-sm"
                >
                  <option value="safe">
                    {t("Character-safe middle subtitles")}
                  </option>
                  <option value="bottom">
                    {t("Character-safe bottom subtitles")}
                  </option>
                  <option value="center">{t("Upper center subtitles")}</option>
                  <option value="none">{t("No subtitles")}</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-white/[0.07] bg-transparent px-4 py-4 [.light_&]:border-[#DDE3EA] sm:px-5">
              <Dialog.Close asChild>
                <button
                  data-spatial-control
                  type="button"
                  disabled={busy === "batch"}
                  className="h-11 rounded-[10px] border border-white/[0.09] px-4 text-sm font-semibold text-[#C9D0D9] transition hover:bg-white/[0.05] disabled:opacity-50 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-[#F6F7F9] sm:h-10"
                >
                  {t("Cancel")}
                </button>
              </Dialog.Close>
              <button
                data-spatial-primary
                type="submit"
                disabled={
                  busy !== null ||
                  !batchVariantDraft.leftCharacterId ||
                  !batchVariantDraft.peterCharacterId
                }
                className="inline-flex h-11 items-center gap-2 rounded-[10px] bg-[#6375F5] px-4 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:bg-[#252B35] disabled:text-[#707A87] [.light_&]:bg-[#4B5FDD] [.light_&]:disabled:bg-[#E8ECF0] [.light_&]:disabled:text-[#7C8795] sm:h-10"
              >
                <Send className="h-4 w-4" />
                {busy === "batch" ? t("Queueing...") : t("Top up this batch")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
