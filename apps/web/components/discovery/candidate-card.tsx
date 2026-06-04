import type { CompanyId } from "@/config/brand";
import type { QueueEntryDto } from "@/lib/discovery/types";
import { CandidateActions } from "./candidate-actions";

type CandidateCardProps = {
  entry: QueueEntryDto;
  companyId: CompanyId;
};

function formatScore(score: number | undefined): string {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return "--";
  }
  return Math.round(score).toString();
}

export function CandidateCard({ entry, companyId }: CandidateCardProps) {
  const reason = entry.scores.reasons[companyId]?.trim();
  const bridgePlan = entry.bridgePlans?.[companyId];
  const title = entry.candidate.title || entry.candidate.url;
  const hook =
    bridgePlan?.recommendedHook?.trim() ||
    title ||
    entry.candidate.text.split(/[.!?]\s/)[0]?.trim() ||
    "Untitled idea";
  const sourcePain = bridgePlan?.sourcePain?.trim();

  return (
    <article className="rounded-lg border border-border bg-background p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded bg-muted px-2 py-1 uppercase">{entry.candidate.platform}</span>
        <span className="rounded bg-muted px-2 py-1">
          Fit score {formatScore(entry.scores.compositeScore[companyId])}
        </span>
        {entry.scores.materialGrade && (
          <span className="rounded bg-muted px-2 py-1">
            Material grade {entry.scores.materialGrade}
          </span>
        )}
      </div>

      <h2 className="mt-3 text-base font-semibold leading-6">{hook}</h2>
      {sourcePain && (
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {sourcePain}
        </p>
      )}

      {reason && (
        <div className="mt-3 rounded-lg border border-border bg-card px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            Why this could work
          </div>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">{reason}</p>
        </div>
      )}

      <details className="mt-3 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-foreground">
          Source details
        </summary>
        {title && title !== hook && (
          <p className="mt-3 font-semibold text-foreground">{title}</p>
        )}
        <p className="mt-2 leading-6">{entry.candidate.text}</p>
      </details>

      <div className="mt-4">
        <CandidateActions entry={entry} companyId={companyId} />
      </div>
    </article>
  );
}
