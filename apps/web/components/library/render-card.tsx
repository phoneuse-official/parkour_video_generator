import { Download, RotateCcw, Send, Star } from "lucide-react";

export type LibraryRender = {
  id: string;
  title: string;
  engine: "remotion" | "worker-ffmpeg";
  href: string;
  sizeBytes: number;
  updatedAt: string;
  parentJobId?: string;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function RenderCard({ render }: { render: LibraryRender }) {
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="truncate text-sm font-semibold">{render.title}</h2>
          <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
            {render.engine}
          </span>
          <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
            quality pending
          </span>
          {render.parentJobId && (
            <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
              parent {render.parentJobId}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {formatBytes(render.sizeBytes)} - {new Date(render.updatedAt).toLocaleString()}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
        >
          <Star className="h-3.5 w-3.5" />
          Review
        </button>
        <button
          type="button"
          disabled
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Rerender
        </button>
        <button
          type="button"
          disabled
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
        >
          <Send className="h-3.5 w-3.5" />
          Export
        </button>
        <a
          href={render.href}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted"
        >
          <Download className="h-3.5 w-3.5" />
          Download
        </a>
      </div>
    </article>
  );
}
