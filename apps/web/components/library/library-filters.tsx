import { Calendar, CheckCircle2, Filter, UploadCloud } from "lucide-react";

const filters = [
  ["Status", Filter],
  ["Engine", Filter],
  ["Company", Filter],
  ["Date", Calendar],
  ["Ready to post", CheckCircle2],
  ["Exported", UploadCloud],
];

export function LibraryFilters() {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap gap-2">
        {filters.map(([label, Icon]) => (
          <button
            key={label as string}
            type="button"
            disabled
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground"
          >
            <Icon className="h-3.5 w-3.5" />
            {label as string}
          </button>
        ))}
      </div>
    </section>
  );
}
