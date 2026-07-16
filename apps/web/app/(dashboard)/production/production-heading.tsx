"use client";

import { Gauge } from "lucide-react";

import { useT } from "@/lib/i18n";

export function ProductionHeading() {
  const t = useT();
  return (
    <header data-spatial-page-header className="flex items-start gap-3.5 py-1">
      <div
        data-spatial-surface="clear"
        className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] border border-white/[0.1] text-[#9EAAFF] [.light_&]:text-[#4E63C6]"
      >
        <Gauge className="h-4 w-4" />
      </div>
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#202630] sm:text-[1.7rem]">
          {t("Daily100 Production")}
        </h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
          {t("Controls for the Daily100 runner. Remix worker jobs are tracked separately in Command Center and Create.")}
        </p>
      </div>
    </header>
  );
}
