"use client";

import { useEffect, useState } from "react";

import { useLanguage, useT } from "@/lib/i18n";
import type { ArtifactQaProjection } from "@/lib/artifactQaProjection";

function toneClass(projection: ArtifactQaProjection): string {
  if (projection.kind !== "authoritative") {
    return "border-red-500/30 bg-red-500/[0.08] text-red-300 [.light_&]:text-[#B53A45]";
  }
  if (projection.qaStatus === "pass" && projection.readyToPost) {
    return "border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-300 [.light_&]:text-[#167A53]";
  }
  if (projection.qaStatus === "repair" || projection.qaStatus === "manual_review") {
    return "border-amber-500/30 bg-amber-500/[0.08] text-amber-300 [.light_&]:text-[#956C12]";
  }
  if (projection.qaStatus === "fail" || projection.qaStatus === "superseded") {
    return "border-red-500/30 bg-red-500/[0.08] text-red-300 [.light_&]:text-[#B53A45]";
  }
  return "border-border bg-muted text-muted-foreground";
}

/**
 * Compact QA verdict for a rendered variant. It intentionally reads only the
 * authoritative artifact registry; stale Ideas metadata and sidecars cannot
 * claim that a video is publish-ready.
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
  const [projection, setProjection] = useState<ArtifactQaProjection | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setProjection(null);
    setLoadFailed(false);
    setExpanded(false);
    fetch(
      `/api/quality/artifact-projection?companyId=${encodeURIComponent(companyId)}&variantId=${encodeURIComponent(variantId)}`,
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error(`Artifact QA failed (HTTP ${response.status}).`);
        return response.json() as Promise<{ projection?: ArtifactQaProjection }>;
      })
      .then((payload) => {
        if (!payload.projection) throw new Error("Artifact QA response is incomplete.");
        setProjection(payload.projection);
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === "AbortError")) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [companyId, variantId]);

  if (loadFailed) {
    return (
      <span className="rounded-full border border-red-500/30 bg-red-500/[0.08] px-2.5 py-0.5 text-red-300 [.light_&]:text-[#B53A45]">
        {t("QA unavailable")}
      </span>
    );
  }
  if (!projection) {
    return <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-muted-foreground">{t("QA checking")}</span>;
  }

  const highCount = projection.gateIssues.filter((issue) => issue.severity === "high").length;
  const label = projection.kind === "conflict"
    ? t("QA conflict")
    : projection.kind === "missing"
      ? t("QA not indexed")
      : [
          t("QA"),
          t(projection.qaStatus ?? "unscored"),
          typeof projection.gateScore === "number" ? Math.round(projection.gateScore) : null,
          projection.readyToPost ? t("ready") : null,
        ].filter((value) => value !== null).join(" ");
  const hasDetails = Boolean(projection.message || projection.gateIssues.length > 0);
  const chipClass = `rounded-full border px-2.5 py-0.5 ${toneClass(projection)}`;
  return (
    <>
      {hasDetails ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={chipClass}
          title={t("Open authoritative QA details")}
        >
          {label}{highCount > 0 ? t(" · {count} high", { count: highCount }) : ""}
        </button>
      ) : (
        <span className={chipClass}>{label}</span>
      )}
      {expanded && hasDetails && (
        <ul className="mt-1 w-full space-y-1 text-xs leading-5 text-muted-foreground">
          {projection.message && <li className="text-red-200 [.light_&]:text-[#B53A45]">{t(projection.message)}</li>}
          {projection.gateIssues.slice(0, 5).map((issue, index) => (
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
