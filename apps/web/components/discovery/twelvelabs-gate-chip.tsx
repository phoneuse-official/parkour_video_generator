"use client";

import { useEffect, useState } from "react";

import { useLanguage, useT } from "@/lib/i18n";
import type { TwelveLabsGateReport } from "@/lib/types";

function toneClass(decision: string | undefined): string {
  if (decision === "pass") {
    return "border-emerald-500/50 bg-emerald-500/10 text-emerald-300";
  }
  if (decision === "repair") {
    return "border-amber-500/50 bg-amber-500/10 text-amber-300";
  }
  if (decision === "fail") {
    return "border-red-500/50 bg-red-500/10 text-red-300";
  }
  return "border-border bg-muted text-muted-foreground";
}

/**
 * Compact Twelve Labs semantic-gate verdict for a rendered variant. Reads the
 * sidecar report via /api/quality/twelvelabs; renders nothing while loading
 * or when Twelve Labs is not configured, so it is invisible on setups
 * without an API key.
 */
export function TwelveLabsGateChip({
  companyId,
  variantId,
}: {
  companyId: string;
  variantId: string;
}) {
  const t = useT();
  const { lang } = useLanguage();
  const [report, setReport] = useState<TwelveLabsGateReport | null>(null);
  const [configured, setConfigured] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(
      `/api/quality/twelvelabs?companyId=${encodeURIComponent(companyId)}&variantId=${encodeURIComponent(variantId)}`,
    )
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { configured?: boolean; report?: TwelveLabsGateReport } | null) => {
        if (cancelled || !payload) {
          return;
        }
        setConfigured(payload.configured === true);
        setReport(payload.report ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [companyId, variantId]);

  if (!configured || !report) {
    return null;
  }
  if (report.status !== "completed") {
    return (
      <span className="rounded border border-border bg-muted px-2 py-0.5 text-muted-foreground">
        {t("TL QA pending")}
      </span>
    );
  }

  const highCount = report.issues.filter((issue) => issue.severity === "high").length;
  const decision = report.decision ? t(report.decision) : t("pending");
  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className={`rounded border px-2 py-0.5 ${toneClass(report.decision)}`}
        title={lang === "zh" ? t("Open QA details") : report.summary ?? ""}
      >
        {t("TL {decision} {score}", { decision, score: report.publishScore ?? "--" })}
        {highCount > 0 ? t(" · {count} high", { count: highCount }) : ""}
      </button>
      {expanded && report.issues.length > 0 && (
        <ul className="mt-1 w-full space-y-1 text-xs leading-5 text-muted-foreground">
          {report.issues.slice(0, 5).map((issue, index) => (
            <li key={`${issue.startSec}-${index}`}>
              - [{t(issue.severity)}] {issue.startSec.toFixed(1)}-{issue.endSec.toFixed(1)}s
              {issue.lineNumber !== undefined ? t(" (line {line})", { line: issue.lineNumber }) : ""}
              {lang === "zh"
                ? `: ${t(issue.type)} · ${t(issue.suggestedAction)}`
                : `: ${issue.evidence}`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
