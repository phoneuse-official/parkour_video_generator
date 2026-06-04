import { Filter } from "lucide-react";

export function LibraryFilters() {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="inline-flex h-8 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-foreground">
          <Filter className="h-3.5 w-3.5" />
          Filters
        </span>
        <span>Coming soon. Finished renders are shown first.</span>
      </div>
    </section>
  );
}
