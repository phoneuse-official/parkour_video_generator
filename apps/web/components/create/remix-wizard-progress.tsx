"use client";

import { Check, Settings2, Users, Video } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type RemixWizardStep = 1 | 2 | 3;

type RemixWizardProgressProps = {
  currentStep: RemixWizardStep;
  selectedSourceCount: number;
  charactersReady: boolean;
  onStepChange: (step: RemixWizardStep) => void;
};

function removeStepNumber(value: string): string {
  return value.replace(/^\d+\.\s*/, "");
}

export function RemixWizardProgress({
  currentStep,
  selectedSourceCount,
  charactersReady,
  onStepChange,
}: RemixWizardProgressProps) {
  const t = useT();
  const steps = [
    {
      id: 1 as const,
      label: removeStepNumber(t("1. Add source video")),
      Icon: Video,
      complete: selectedSourceCount > 0,
      available: true,
    },
    {
      id: 2 as const,
      label: removeStepNumber(t("3. Choose characters")),
      Icon: Users,
      complete: selectedSourceCount > 0 && charactersReady,
      available: selectedSourceCount > 0,
    },
    {
      id: 3 as const,
      label: removeStepNumber(t("2. Output settings")),
      Icon: Settings2,
      complete: false,
      available: selectedSourceCount > 0 && charactersReady,
    },
  ];

  return (
    <nav
      aria-label={t("Source-video remix")}
      className="rounded-xl border border-white/[0.08] bg-[#111419] p-1.5 [.light_&]:border-zinc-200/80 [.light_&]:bg-white [.light_&]:shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <ol className="grid grid-cols-3 gap-1">
        {steps.map(({ id, label, Icon, complete, available }) => {
          const active = currentStep === id;
          return (
            <li key={id} className="min-w-0">
              <button
                type="button"
                onClick={() => onStepChange(id)}
                disabled={!available}
                aria-current={active ? "step" : undefined}
                aria-label={label}
                className={cn(
                  "flex min-h-12 w-full min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left transition sm:px-3",
                  active
                    ? "bg-white/[0.07] text-zinc-100 [.light_&]:bg-zinc-100 [.light_&]:text-zinc-950"
                    : complete
                      ? "text-zinc-200 hover:bg-white/[0.04] [.light_&]:text-zinc-700 [.light_&]:hover:bg-zinc-50"
                      : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-800",
                  !available && "cursor-not-allowed opacity-45",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-7 shrink-0 place-items-center rounded-full border text-xs font-semibold transition",
                    active
                      ? "border-blue-600 bg-blue-600 text-white"
                      : complete
                        ? "border-blue-500/30 bg-blue-500/10 text-blue-300 [.light_&]:bg-blue-50 [.light_&]:text-blue-700"
                        : "border-white/[0.1] bg-white/[0.03] text-zinc-400 [.light_&]:border-zinc-200 [.light_&]:bg-white [.light_&]:text-zinc-500",
                  )}
                >
                  {complete && !active ? <Check className="h-3.5 w-3.5" /> : id}
                </span>
                <span className="min-w-0">
                  <span className="line-clamp-2 text-[10px] font-semibold leading-tight sm:text-sm">
                    {label}
                  </span>
                </span>
                <Icon className="ml-auto hidden h-4 w-4 shrink-0 text-zinc-500 [.light_&]:text-zinc-400 lg:block" />
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
