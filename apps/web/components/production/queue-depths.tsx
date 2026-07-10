"use client";

import type { ProductionQueueDepths } from "@/components/production/production-controls";
import { useT } from "@/lib/i18n";

const queueDepths: Array<[keyof ProductionQueueDepths, string]> = [
  ["source", "Source"],
  ["script", "Script"],
  ["prepare", "Prepare"],
  ["render", "Render"],
  ["repair", "Repair"],
  ["upload", "Upload"],
];

export function QueueDepths({ depths }: { depths?: Partial<ProductionQueueDepths> }) {
  const t = useT();
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">{t("Daily100 queue")}</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {queueDepths.map(([key, label]) => (
          <div key={key} className="rounded-lg bg-background p-3">
            <div className="text-xs text-muted-foreground">{t(label)}</div>
            <div className="mt-1 text-lg font-semibold">{depths?.[key] ?? 0}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
