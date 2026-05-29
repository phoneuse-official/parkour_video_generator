import Link from "next/link";
import { ArrowRight, Upload } from "lucide-react";

export default function RemixCreatePage() {
  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Upload className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold">Remix source video</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Use the local video worker to turn an uploaded or Instagram-style
              source into edited variants.
            </p>
          </div>
        </div>

        <section className="rounded-lg border border-border bg-card p-5">
          <h2 className="text-base font-semibold">Worker workflow</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            The existing Remix route is still available for source-video worker
            jobs. This wrapper keeps the Create flow organized while the worker
            UI stays compatible.
          </p>
          <Link
            href="/remix"
            className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500"
          >
            Open Remix
            <ArrowRight className="h-4 w-4" />
          </Link>
        </section>
      </div>
    </main>
  );
}
