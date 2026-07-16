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
      data-spatial-surface="glass"
      data-spatial-progress
      aria-label={t("Source-video remix")}
      className="relative min-w-0 rounded-[22px] border border-white/[0.1] px-3 py-3 [.light_&]:border-white/85 xl:px-4 xl:py-5"
    >
      <ol className="grid grid-cols-3 xl:flex xl:flex-col">
        {steps.map(({ id, label, Icon, complete, available }) => {
          const active = currentStep === id;
          return (
            <li
              key={id}
              className={cn(
                "relative min-w-0 after:absolute after:left-[calc(50%+18px)] after:right-[calc(-50%+18px)] after:top-3.5 after:h-px last:after:hidden xl:min-h-[76px] xl:after:bottom-[-6px] xl:after:left-3.5 xl:after:right-auto xl:after:top-10 xl:after:h-auto xl:after:w-px",
                complete
                  ? "after:bg-[#6375F5]/45"
                  : "after:bg-white/[0.09] [.light_&]:after:bg-[#DDE3EA]",
              )}
            >
              <button
                type="button"
                onClick={() => onStepChange(id)}
                disabled={!available}
                aria-current={active ? "step" : undefined}
                aria-label={label}
                className={cn(
                  "relative z-10 flex min-h-14 w-full min-w-0 flex-col items-center gap-2 px-1 text-center transition-colors focus-visible:rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] focus-visible:ring-offset-4 focus-visible:ring-offset-[#090C10] motion-reduce:transition-none [.light_&]:focus-visible:ring-offset-[#F4F6F8] xl:grid xl:min-h-11 xl:grid-cols-[28px_minmax(0,1fr)] xl:items-start xl:gap-3 xl:px-0 xl:py-1.5 xl:text-left",
                  active
                    ? "text-[#F3F5F7] [.light_&]:text-[#18212B]"
                    : complete
                      ? "text-[#A4ADB8] hover:text-[#F3F5F7] [.light_&]:text-[#667085] [.light_&]:hover:text-[#18212B]"
                      : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#687383] [.light_&]:hover:text-[#344054]",
                  !available && "cursor-not-allowed opacity-50",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums transition-colors motion-reduce:transition-none",
                    active
                      ? "bg-[#6375F5] text-white shadow-[0_0_0_4px_rgba(99,117,245,0.12)] [.light_&]:bg-[#4B5FDD]"
                      : complete
                        ? "border border-[#6375F5]/35 bg-[#6375F5]/10 text-[#8E9AFF] [.light_&]:border-[#4B5FDD]/25 [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#4B5FDD]"
                        : "border border-white/[0.1] bg-[#11161D] text-[#8993A1] [.light_&]:border-[#DDE3EA] [.light_&]:bg-white [.light_&]:text-[#687383]",
                  )}
                >
                  {complete && !active ? <Check className="h-3.5 w-3.5" /> : id}
                </span>
                <span className="min-w-0 xl:pt-0.5">
                  <span className="flex min-w-0 items-center justify-center gap-2 xl:justify-start">
                    <span className="line-clamp-2 text-xs font-medium leading-[18px] xl:text-sm xl:leading-5">
                      {label}
                    </span>
                    <Icon
                      className="hidden h-4 w-4 shrink-0 text-[#8993A1] xl:block [.light_&]:text-[#687383]"
                      aria-hidden="true"
                    />
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
