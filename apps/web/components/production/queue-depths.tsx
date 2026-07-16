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
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Daily100 queue")}</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {queueDepths.map(([key, label]) => (
          <div key={key} data-spatial-inset className="rounded-[15px] border border-white/[0.08] p-3.5 [.light_&]:border-black/[0.08]">
            <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t(label)}</div>
            <div className="mt-1.5 text-xl font-semibold tabular-nums text-[#F3F5F7] [.light_&]:text-[#202630]">{depths?.[key] ?? 0}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
