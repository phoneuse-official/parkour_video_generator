"use client";

import type { Dispatch, SetStateAction } from "react";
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-variants-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={() => {
        if (busy !== "batch") {
          setBatchVariantDraft(null);
        }
      }}
    >
      <section
        className="w-full max-w-2xl rounded-lg border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id="batch-variants-title" className="text-base font-semibold">
              {t("Create variants")}
            </h2>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {batchVariantDraft.title}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBatchVariantDraft(null)}
            disabled={busy === "batch"}
            aria-label={t("Close create variants")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-4 px-5 py-5 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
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
                    ? { ...current, count: Math.max(1, Math.min(100, count)) }
                    : current,
                );
              }}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
            />
          </label>

          <label className="block text-sm">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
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
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
            >
              {leftCharacters.map((character) => (
                <option key={character.id} value={character.id}>
                  {character.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              {t("Peter appearance")}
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
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
            >
              {peterCharacters.map((character) => (
                <option key={character.id} value={character.id}>
                  {character.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              {t("Tail Hard Ad")}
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
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
            >
              <option value="">{t("No Ad")}</option>
              {enabledHardAds.map((ad) => (
                <option key={ad.id} value={ad.id}>
                  {[ad.label, ad.brand, ad.variant].filter(Boolean).join(" - ")}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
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
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
            >
              {subtitleTemplates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm sm:col-span-2">
            <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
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
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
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
        <div className="flex justify-end gap-2 border-t border-border px-5 py-4">
          <button
            type="button"
            onClick={() => setBatchVariantDraft(null)}
            disabled={busy === "batch"}
            className="rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50"
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={() => void onSubmit()}
            disabled={
              busy !== null ||
              !batchVariantDraft.leftCharacterId ||
              !batchVariantDraft.peterCharacterId
            }
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {busy === "batch" ? t("Queueing...") : t("Create variants")}
          </button>
        </div>
      </section>
    </div>
  );
}
