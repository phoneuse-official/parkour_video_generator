"use client";

import { useT, type TranslateVars } from "@/lib/i18n";

export function TranslatedText({ value, vars }: { value: string; vars?: TranslateVars }) {
  const t = useT();
  return <>{t(value, vars)}</>;
}
