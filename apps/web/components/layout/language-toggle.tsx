"use client";

import { cn } from "@/lib/utils";
import { useLanguage, useT, type UiLanguage } from "@/lib/i18n";

const LANGUAGE_OPTIONS: { value: UiLanguage; label: string }[] = [
  { value: "en", label: "EN" },
  { value: "zh", label: "中文" },
];

export function LanguageToggle({ collapsed = false }: { collapsed?: boolean }) {
  const { lang, setLang } = useLanguage();
  const t = useT();

  return (
    <div
      role="group"
      aria-label={t("UI language")}
      className={cn(
        "flex w-full items-center gap-0.5 rounded-lg border border-border p-0.5",
        collapsed && "flex-col",
      )}
    >
      {LANGUAGE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => setLang(option.value)}
          aria-pressed={lang === option.value}
          className={cn(
            "w-full flex-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition-colors",
            lang === option.value
              ? "bg-blue-500/10 text-blue-600 dark:text-blue-400"
              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
