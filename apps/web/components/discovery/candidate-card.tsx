import type { CompanyId } from "@/config/brand";
import type { QueueEntryDto, SopGateAction } from "@/lib/discovery/types";
import { CandidateActions } from "./candidate-actions";
import { TwelveLabsGateChip } from "./twelvelabs-gate-chip";

type CandidateCardProps = {
  entry: QueueEntryDto;
  companyId: CompanyId;
};

type RenderedVideo = NonNullable<NonNullable<QueueEntryDto["renderedVideos"]>[CompanyId]>[number];

function formatScore(score: number | undefined): string {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return "--";
  }
  return Math.round(score).toString();
}

function sopToneClass(action: SopGateAction | undefined): string {
  if (action === "pass") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
  if (action === "warn") return "border-amber-500/30 bg-amber-500/10 text-amber-100";
  if (action === "would_block" || action === "block") return "border-red-500/30 bg-red-500/10 text-red-100";
  return "border-border bg-muted text-muted-foreground";
}

function formatSopMeta(video: RenderedVideo): string {
  const gate = video.sopGate;
  if (!gate) return "SOP report not available";
  const product =
    typeof gate.productPlacementPct === "number"
      ? `product ${gate.productPlacementPct}%`
      : "product n/a";
  const cta = gate.ctaKeyword ? `CTA ${gate.ctaKeyword}` : "CTA n/a";
  const mode = gate.blockingEnabled ? gate.mode : `${gate.mode}, non-blocking`;
  return `${product} · ${cta} · ${mode}`;
}

function mediaLabel(type: string): string {
  if (type === "image") return "Image";
  if (type === "video") return "Video";
  if (type === "gif") return "GIF";
  return "Media";
}

export function CandidateCard({ entry, companyId }: CandidateCardProps) {
  const reason = entry.scores.reasons[companyId]?.trim();
  const bridgePlan = entry.bridgePlans?.[companyId];
  const renderedVideos = entry.renderedVideos?.[companyId] ?? [];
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

      {entry.candidate.media?.length ? (
        <div className="mt-3 rounded-lg border border-border bg-card px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            Source media
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.candidate.media.slice(0, 4).map((item, index) => {
              const previewUrl = item.previewUrl || (item.type === "image" ? item.url : "");
              return (
                <a
                  key={`${item.url}-${index}`}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group block overflow-hidden rounded-md border border-border bg-background"
                >
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt=""
                      className="h-20 w-28 object-cover opacity-90 transition group-hover:opacity-100"
                    />
                  ) : (
                    <div className="flex h-20 w-28 items-center justify-center text-xs font-semibold text-muted-foreground">
                      {mediaLabel(item.type)}
                    </div>
                  )}
                </a>
              );
            })}
          </div>
        </div>
      ) : null}

      {renderedVideos.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="text-[11px] font-semibold uppercase text-muted-foreground">
            Rendered output
          </div>
          <div className="mt-2 grid gap-2">
            {renderedVideos.map((video) => (
              <div key={video.variantId} className="rounded-md border border-border/70 bg-card/60 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-muted-foreground">{video.variantId}</span>
                  <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                    {video.readyToPost ? "ready" : "rendered"}
                  </span>
                  {typeof video.publishScore === "number" && (
                    <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                      score {Math.round(video.publishScore)}
                    </span>
                  )}
                  <span className={`rounded border px-2 py-0.5 ${sopToneClass(video.sopGate?.action)}`}>
                    {video.sopGate?.label ?? "SOP missing"}
                  </span>
                  <TwelveLabsGateChip companyId={companyId} variantId={video.variantId} />
                </div>
                <div className="mt-2 text-xs leading-5 text-muted-foreground">
                  {formatSopMeta(video)}
                  {video.sopGate?.reason && video.sopGate.reason !== "No SOP issues." && (
                    <span> · {video.sopGate.reason}</span>
                  )}
                </div>
                {video.sopGate?.topIssues.length ? (
                  <ul className="mt-1 space-y-1 text-xs leading-5 text-muted-foreground">
                    {video.sopGate.topIssues.map((issue) => (
                      <li key={issue}>- {issue}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  <a className="font-semibold text-blue-300 hover:text-blue-200" href={video.renderUrl}>
                    View video
                  </a>
                  {video.postTextUrl && (
                    <a className="font-semibold text-blue-300 hover:text-blue-200" href={video.postTextUrl}>
                      View post text
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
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
