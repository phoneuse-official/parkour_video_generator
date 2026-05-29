import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Gauge,
  Library,
  PenTool,
  Search,
} from "lucide-react";

const healthItems = [
  { label: "Web app", status: "Online", tone: "success" },
  { label: "Video worker", status: "Check in Settings", tone: "muted" },
  { label: "Studio worker", status: "Run ProjectX", tone: "warning" },
  { label: "Provider keys", status: "Review", tone: "muted" },
];

const nextActions = [
  {
    title: "Start a project",
    description: "Choose a topic, social URL, upload, or reference workflow.",
    href: "/create",
    icon: PenTool,
  },
  {
    title: "Scan for ideas",
    description: "Review candidate posts and turn strong sources into scripts.",
    href: "/discovery",
    icon: Search,
  },
  {
    title: "Open production",
    description: "Prepare Daily100 once the production queue is restored.",
    href: "/production",
    icon: Gauge,
  },
  {
    title: "Review library",
    description: "Inspect drafts, renders, exports, and ready-to-post videos.",
    href: "/projects",
    icon: Library,
  },
];

function toneClass(tone: string) {
  if (tone === "success") return "border-green-500/30 text-green-400";
  if (tone === "warning") return "border-amber-500/30 text-amber-400";
  return "border-border text-muted-foreground";
}

export default function CommandCenterPage() {
  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold">Command Center</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            One place to see system readiness, queued work, and the next useful action.
          </p>
        </div>

        <section className="grid gap-3 md:grid-cols-4">
          {healthItems.map((item) => (
            <article key={item.label} className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-muted-foreground">{item.label}</div>
                  <div className="mt-1 text-sm font-semibold">{item.status}</div>
                </div>
                <div className={`rounded-full border p-1.5 ${toneClass(item.tone)}`}>
                  {item.tone === "success" ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : item.tone === "warning" ? (
                    <AlertTriangle className="h-4 w-4" />
                  ) : (
                    <CircleDashed className="h-4 w-4" />
                  )}
                </div>
              </div>
            </article>
          ))}
        </section>

        <section className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="rounded-lg border border-border bg-card p-5">
            <h2 className="text-base font-semibold">Next Actions</h2>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              {nextActions.map((action) => (
                <Link
                  key={action.href}
                  href={action.href}
                  className="rounded-lg border border-border bg-background p-4 transition hover:border-blue-500/50 hover:bg-muted"
                >
                  <action.icon className="h-5 w-5 text-blue-400" />
                  <div className="mt-3 text-sm font-semibold">{action.title}</div>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{action.description}</p>
                </Link>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-5">
            <h2 className="text-base font-semibold">Today</h2>
            <div className="mt-4 grid gap-3">
              {[
                ["Draft projects", "0"],
                ["Ready to review", "0"],
                ["Failed jobs", "0"],
                ["Ready to post", "0"],
              ].map(([label, value]) => (
                <div key={label} className="flex items-center justify-between rounded-lg bg-background p-3">
                  <span className="text-sm text-muted-foreground">{label}</span>
                  <span className="text-sm font-semibold">{value}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
