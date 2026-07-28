"use client";

import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type BatchRackStatus = "done" | "running" | "failed" | "paused" | "queued";

export type BatchRackItem = {
  n: number;
  status: BatchRackStatus;
  /** 0-100, only meaningful while running. */
  progress?: number;
  /** Extra tooltip context (e.g. the script angle). */
  label?: string;
};

const statusText: Record<BatchRackStatus, string> = {
  done: "text-[#8BDDB8] [.light_&]:text-[#167A53]",
  running: "text-[#C8D0FF] [.light_&]:text-[#4E63C6]",
  failed: "text-[#F5A0A6] [.light_&]:text-[#B53A45]",
  paused: "text-[#A6AFBC] [.light_&]:text-[#687383]",
  queued: "text-[#A6AFBC] [.light_&]:text-[#687383]",
};

const statusLabels: Record<BatchRackStatus, string> = {
  done: "Done",
  running: "Running",
  failed: "Failed",
  paused: "Paused",
  queued: "Queued",
};

const legendItems = [
  { label: "Done", className: "bg-[#35B982]" },
  { label: "Running", className: "bg-[#667CF3]" },
  { label: "Failed", className: "bg-[#E66A73]" },
  { label: "Queued", className: "bg-[#929AA7]" },
];

/** The same numbered status map remix parents use, decoupled from remix Job
 * objects so exclusive client batches (and anything itemized) can render an
 * at-a-glance progress rack. */
export function BatchStatusRack({
  items,
  ariaLabel,
  className,
  selected,
  onSelect,
}: {
  items: BatchRackItem[];
  ariaLabel: string;
  className?: string;
  /** Highlighted item number (tiles become buttons when onSelect is given). */
  selected?: number;
  onSelect?: (n: number) => void;
}) {
  const t = useT();
  if (items.length === 0) return null;
  const done = items.filter((item) => item.status === "done").length;
  const running = items.filter((item) => item.status === "running").length;
  const live = running > 0 || items.some((item) => item.status === "queued");
  const summary = t("{completed}/{total} complete", { completed: done, total: items.length });

  return (
    <section
      data-spatial-progress-map
      data-remix-variant-map={live ? "live" : "history"}
      aria-label={ariaLabel}
      className={cn("min-w-0 rounded-[14px] border px-3 py-3", className)}
    >
      <span role={live ? "status" : undefined} aria-live={live ? "polite" : undefined} className="sr-only">
        {summary}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium leading-4 text-[#9AA4B2] [.light_&]:text-[#687383]">
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className={cn("h-1.5 w-1.5 rounded-full", item.className)} aria-hidden="true" />
            {t(item.label)}
          </span>
        ))}
      </div>
      <div role="list" className="mt-2.5 flex max-w-full flex-wrap gap-1.5">
        {items.map((item) => {
          const title = item.label
            ? `${item.n} · ${t(statusLabels[item.status])} · ${item.label}`
            : `${item.n} · ${t(statusLabels[item.status])}`;
          const progress = Math.max(0, Math.min(100, item.progress ?? 0));
          const Cell: "button" | "span" = onSelect ? "button" : "span";
          return (
            <Cell
              key={item.n}
              {...(onSelect
                ? { type: "button" as const, onClick: () => onSelect(item.n), "aria-pressed": selected === item.n }
                : { role: "listitem" })}
              data-spatial-status-cell
              data-status={item.status}
              title={title}
              aria-label={title}
              className={cn(
                "relative inline-flex h-7 min-w-7 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border px-1 text-[11px] font-semibold leading-4 tabular-nums sm:h-8 sm:min-w-8 sm:text-xs",
                statusText[item.status],
                onSelect && "cursor-pointer",
                selected === item.n && "ring-2 ring-[#667CF3]/70",
              )}
            >
              <span className="relative z-10">{item.n}</span>
              {item.status === "running" && progress > 0 ? (
                <span
                  data-spatial-status-progress
                  className="absolute inset-x-1 bottom-0.5 h-0.5 origin-left rounded-full"
                  style={{ width: `calc((100% - 0.5rem) * ${progress / 100})` }}
                  aria-hidden="true"
                />
              ) : null}
            </Cell>
          );
        })}
      </div>
    </section>
  );
}
