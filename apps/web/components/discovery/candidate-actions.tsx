"use client";

import Link from "next/link";
import { ArrowRight, ExternalLink } from "lucide-react";
import type { CompanyId } from "@/config/brand";
import type { QueueEntryDto } from "@/lib/discovery/types";
import { useT } from "@/lib/i18n";

type CandidateActionsProps = {
  entry: QueueEntryDto;
  companyId: CompanyId;
};

function truncateForCreate(value: string, maxLength = 1400): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength - 3).trimEnd()}...`;
}

function createIdeaText(entry: QueueEntryDto, companyId: CompanyId): string {
  const reason = entry.scores.reasons[companyId]?.trim();
  return [
    entry.candidate.title || "Untitled idea",
    truncateForCreate(entry.candidate.text),
    reason ? `Why it could work: ${reason}` : "",
    entry.candidate.url ? `Source: ${entry.candidate.url}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function CandidateActions({ entry, companyId }: CandidateActionsProps) {
  const t = useT();
  const params = new URLSearchParams({
    seed: "idea",
    text: createIdeaText(entry, companyId),
    candidateId: entry.candidate.id,
    company: companyId,
  });
  if (entry.candidate.url) {
    params.set("sourceUrl", entry.candidate.url);
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Link
        href={`/create?${params.toString()}`}
        data-spatial-primary
        className="inline-flex h-9 items-center justify-center gap-2 px-3 text-xs font-medium text-white"
      >
        <ArrowRight className="h-3.5 w-3.5" />
        {t("Use in Create")}
      </Link>
      {entry.candidate.url && (
        <a
          href={entry.candidate.url}
          target="_blank"
          rel="noreferrer"
          data-spatial-control
          data-spatial-button="glass"
          className="inline-flex h-9 items-center justify-center gap-2 px-3 text-xs font-medium"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("Open source")}
        </a>
      )}
    </div>
  );
}
