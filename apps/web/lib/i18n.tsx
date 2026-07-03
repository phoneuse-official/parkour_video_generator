"use client";

/**
 * Lightweight client-side UI i18n (no dependencies).
 *
 * - Keys ARE the English source strings: `t("Add source video")`.
 * - Missing dictionary entries fall back to the English key, so untranslated
 *   strings degrade gracefully and `lang === "en"` renders identical UI.
 * - Simple `{var}` interpolation: `t("Deleted {n} jobs.", { n: 3 })`.
 * - Only import from "use client" components — never from server components.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ZH_DICT } from "@/lib/i18nDict";

export type UiLanguage = "en" | "zh";

export const UI_LANGUAGE_STORAGE_KEY = "parkourforge:lang";

type LanguageContextValue = {
  lang: UiLanguage;
  setLang: (lang: UiLanguage) => void;
};

const LanguageContext = createContext<LanguageContextValue>({
  lang: "en",
  setLang: () => undefined,
});

function isUiLanguage(value: unknown): value is UiLanguage {
  return value === "en" || value === "zh";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<UiLanguage>("en");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
      if (isUiLanguage(stored)) {
        setLangState(stored);
      }
    } catch {
      // localStorage unavailable (private mode, etc.) — stay on English.
    }
  }, []);

  const setLang = useCallback((next: UiLanguage) => {
    setLangState(next);
    try {
      window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Persisting is best-effort only.
    }
  }, []);

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

export type TranslateVars = Record<string, string | number>;

export type Translator = (key: string, vars?: TranslateVars) => string;

function interpolate(template: string, vars?: TranslateVars): string {
  if (!vars) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/**
 * Returns `t(key, vars?)`. The key is the English string; the zh dictionary
 * is looked up per key and missing entries fall back to the English key.
 */
export function useT(): Translator {
  const { lang } = useLanguage();
  return useCallback(
    (key: string, vars?: TranslateVars) =>
      interpolate(lang === "zh" ? ZH_DICT[key] ?? key : key, vars),
    [lang],
  );
}
