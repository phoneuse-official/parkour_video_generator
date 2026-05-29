import { CheckCircle2, CircleDashed } from "lucide-react";
import type { ProductionJobClient } from "@/components/production/production-controls";

function workersForJob(job: ProductionJobClient | null) {
  const productionStatus =
    job?.status === "running"
      ? "running"
      : job?.status
        ? job.status
        : "idle";
  return [
  {
    name: "Web app",
    status: "online",
    detail: "Next.js console is running.",
  },
  {
    name: "Production queue",
    status: productionStatus,
    detail:
      job?.status === "running"
        ? "Daily100 has queued work. Start `pnpm production:worker` if no worker is processing it."
        : "Use Start Daily100 to create source, script, prepare, render, and upload tasks.",
  },
  {
    name: "Video worker",
    status: "setup required",
    detail: "Start `pnpm worker:dev` to process uploaded source videos.",
  },
  {
    name: "Studio worker",
    status: "setup required",
    detail: "ProjectX execution is restored under `services/projectX`.",
  },
];
}

export function WorkerStatus({ job }: { job?: ProductionJobClient | null }) {
  const workers = workersForJob(job ?? null);
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">Workers</h2>
      <div className="mt-4 grid gap-3">
        {workers.map((worker) => {
          const online = worker.status === "online" || worker.status === "running";
          return (
            <div
              key={worker.name}
              className="flex items-start gap-3 rounded-lg bg-background p-3"
            >
              {online ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-400" />
              ) : (
                <CircleDashed className="mt-0.5 h-4 w-4 text-muted-foreground" />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">{worker.name}</h3>
                  <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                    {worker.status}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{worker.detail}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
