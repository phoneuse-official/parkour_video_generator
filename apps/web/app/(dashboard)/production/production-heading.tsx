"use client";

import { Gauge } from "lucide-react";

import { useT } from "@/lib/i18n";

export function ProductionHeading() {
  const t = useT();
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
        <Gauge className="h-4 w-4" />
      </div>
      <div>
        <h1 className="text-2xl font-semibold">{t("Daily100 Production")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Controls for the Daily100 runner. Remix worker jobs are tracked separately in Command Center and Create.")}
        </p>
      </div>
    </div>
  );
}
