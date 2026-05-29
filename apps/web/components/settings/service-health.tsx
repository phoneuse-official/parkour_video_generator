import { CheckCircle2, CircleDashed } from "lucide-react";

const services = [
  {
    name: "Web",
    status: "online",
    detail: "Next.js dashboard and API routes.",
  },
  {
    name: "Video worker",
    status: "manual check",
    detail: "Expected at http://127.0.0.1:8789 when `pnpm worker:dev` is running.",
  },
  {
    name: "Studio worker",
    status: "manual start",
    detail: "Expected at http://127.0.0.1:8790 when `pnpm projectx:dev` or `./start.sh studio` is running.",
  },
  {
    name: "Windows worker",
    status: "optional",
    detail: "Only required for Windows-specific rendering/publishing integrations.",
  },
];

export function ServiceHealth() {
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">Services</h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {services.map((service) => {
          const online = service.status === "online";
          return (
            <div key={service.name} className="rounded-lg bg-background p-4">
              <div className="flex items-center gap-2">
                {online ? (
                  <CheckCircle2 className="h-4 w-4 text-green-400" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold">{service.name}</h3>
                <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                  {service.status}
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{service.detail}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
