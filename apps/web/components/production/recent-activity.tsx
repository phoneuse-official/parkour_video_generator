"use client";

import { Activity, Clock3 } from "lucide-react";
import { useLanguage, useT, type Translator, type UiLanguage } from "@/lib/i18n";
import { formatActivityRows, type ProductionActivityEvent } from "@/lib/productionActivity";

function activityStageLabel(stage: string, t: Translator): string {
  const labels: Record<string, string> = {
    scan: "Source discovery",
    source: "Source discovery",
    script: "Script generation",
    prepare: "Render preparation",
    render: "Video rendering",
    repair: "QA repair",
    upload: "Publishing review",
    skip: "Skipped item",
    done: "Completed item",
  };
  return t(labels[stage.toLowerCase()] ?? "Production event");
}

function activityMessageLabel(message: string, lang: UiLanguage, t: Translator): string {
  if (lang === "en") return message;
  if (/\bSOP:\s*pass\b/i.test(message)) return t("The video passed SOP and is ready for the next step.");
  if (/\bSOP:\s*needs_review\b/i.test(message)) return t("The video needs SOP review before publishing.");
  if (/\bSOP:\s*fail\b/i.test(message)) return t("The video failed SOP and is blocked from publishing.");
  if (/\b(fail|failed|error|timeout|timed out)\b/i.test(message)) {
    return t("This stage failed. Open the task details or server log before retrying.");
  }
  if (/\b(skip|skipped)\b/i.test(message)) return t("This item was skipped.");
  if (/\b(complete|completed|ready|finished|uploaded|prepared)\b/i.test(message)) {
    return t("This stage completed.");
  }
  if (/\b(queue|queued|start|started|running|processing|scanning|generating|rendering)\b/i.test(message)) {
    return t("This stage is running.");
  }
  return t("Production activity recorded.");
}

export function RecentActivity({ events }: { events?: ProductionActivityEvent[] }) {
  const t = useT();
  const { lang } = useLanguage();
  const rows = formatActivityRows(events);

  return (
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Daily100 activity")}</h2>
          <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
            {t("Live source, script, render, upload, and skip events from the current Daily100 run.")}
          </p>
        </div>
        <Activity className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
      </div>

      {rows.length === 0 ? (
        <div data-spatial-inset className="mt-4 rounded-[16px] border border-dashed border-white/[0.1] p-6 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]">
          {t("No Daily100 events yet. Remix worker activity is shown in Command Center and Create.")}
        </div>
      ) : (
        <div data-spatial-inset className="mt-4 max-h-96 overflow-y-auto rounded-[16px] border border-white/[0.08] [.light_&]:border-black/[0.08]">
          {rows.map((row) => (
            <div
              key={row.key}
              className="grid gap-3 border-b border-white/[0.07] p-3.5 last:border-b-0 [.light_&]:border-black/[0.07] sm:grid-cols-[88px_110px_1fr_auto]"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Clock3 className="h-3.5 w-3.5" />
                {row.timeLabel}
              </div>
              <div className="text-xs font-medium text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
                {activityStageLabel(row.stage, t)}
              </div>
              <div className="min-w-0">
                <div className="break-words text-sm leading-5 text-foreground">
                  {activityMessageLabel(row.message, lang, t)}
                </div>
                {row.detail && (
                  <div className="mt-1 text-xs text-muted-foreground">
                    {row.detail.replace(/^batch (\d+)/, (_, batch: string) => t("batch {batch}", { batch }))}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                {row.sopLabel && (
                  <span className="rounded-full border border-[#D7A63C]/25 bg-[#D7A63C]/8 px-2 py-0.5 text-xs font-medium text-[#E8CA83] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/7 [.light_&]:text-[#76540E]">
                    {t(row.sopLabel)}
                  </span>
                )}
                {row.progressLabel && (
                  <div className="text-xs font-semibold text-muted-foreground">{row.progressLabel}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
