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
      className="rounded-[14px] border border-[#E66A73]/30 bg-[#E66A73]/[0.075] p-3 text-sm [.light_&]:border-[#B53A45]/25 [.light_&]:bg-[#B53A45]/[0.055]"
    >
      <div className="flex items-start gap-2 text-[#F5C3C7] [.light_&]:text-[#8F2F38]">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F08A91] [.light_&]:text-[#B53A45]" />
        <p className="min-w-0 flex-1 leading-5">{summary}</p>
        <button
          data-spatial-control
          type="button"
          onClick={() => void onRetry()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[9px] border border-[#F08A91]/30 px-2.5 py-1.5 text-xs font-medium text-[#F5C3C7] hover:bg-[#E66A73]/10 [.light_&]:border-[#B53A45]/25 [.light_&]:text-[#8F2F38] [.light_&]:hover:bg-[#B53A45]/[0.07]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("Retry")}
        </button>
      </div>
      {hideTechnicalMessage && message.trim() ? (
        <details className="mt-2 border-t border-red-300/15 pt-2">
          <summary className="cursor-pointer text-xs font-medium text-[#F5C3C7]/75 [.light_&]:text-[#8F2F38]/80">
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
