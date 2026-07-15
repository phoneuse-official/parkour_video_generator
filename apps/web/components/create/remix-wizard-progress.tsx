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
      className="rounded-xl border border-border bg-card p-2 shadow-sm"
    >
      <ol className="grid grid-cols-3 gap-1.5">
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
                  "flex min-h-14 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left transition sm:px-3",
                  active
                    ? "bg-blue-600 text-white shadow-sm"
                    : complete
                      ? "bg-green-500/10 text-green-300 hover:bg-green-500/15"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  !available && "cursor-not-allowed opacity-45",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-7 shrink-0 place-items-center rounded-full border text-xs font-bold",
                    active
                      ? "border-white/30 bg-white/15"
                      : complete
                        ? "border-green-500/40 bg-green-500/10"
                        : "border-border bg-background",
                  )}
                >
                  {complete && !active ? <Check className="h-3.5 w-3.5" /> : id}
                </span>
                <span className="min-w-0">
                  <span className="line-clamp-2 text-[10px] font-semibold leading-tight sm:text-sm">
                    {label}
                  </span>
                </span>
                <Icon className="ml-auto hidden h-4 w-4 shrink-0 opacity-70 lg:block" />
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
