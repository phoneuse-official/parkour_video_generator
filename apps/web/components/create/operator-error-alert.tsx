"use client";

import { AlertTriangle, RotateCcw } from "lucide-react";
import { useLanguage, useT } from "@/lib/i18n";

type OperatorErrorAlertProps = {
  message: string;
  onRetry: () => void | Promise<void>;
};

const SENSITIVE_ERROR_PATTERN =
  /(?:\bmanifest\b.*\bmalformed\b|\bmalformed\b.*\bmanifest\b|\/(?:data|home|Users|var|srv)\/|Traceback|FileNotFoundError|\{\s*"(?:stderr|stack)")/i;

export function OperatorErrorAlert({
  message,
  onRetry,
}: OperatorErrorAlertProps) {
  const t = useT();
  const { lang } = useLanguage();
  const hideTechnicalMessage =
    lang === "zh" || SENSITIVE_ERROR_PATTERN.test(message);
  const summary = hideTechnicalMessage
    ? t(
        "Exclusive batch request failed. Check the current stage and server log before retrying.",
      )
    : message;

  return (
    <div
      role="alert"
      className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm"
    >
      <div className="flex items-start gap-2 text-red-100">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
        <p className="min-w-0 flex-1 leading-5">{summary}</p>
        <button
          type="button"
          onClick={() => void onRetry()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-red-300/30 px-2.5 py-1.5 text-xs font-semibold text-red-100 hover:bg-red-500/15"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("Retry")}
        </button>
      </div>
      {hideTechnicalMessage && message.trim() ? (
        <details className="mt-2 border-t border-red-300/15 pt-2">
          <summary className="cursor-pointer text-xs font-semibold text-red-100/75">
            {t("Show details")}
          </summary>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/30 p-2 text-[11px] leading-5 text-red-100/80">
            {message}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
