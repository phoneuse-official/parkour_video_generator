import Link from "next/link";
import { ArrowRight, Workflow } from "lucide-react";

export default function ReferenceCreatePage() {
  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Workflow className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold">Build from reference/product</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Use a reference page, product, or source asset to guide studio
              video generation.
            </p>
          </div>
        </div>

        <section className="rounded-lg border border-border bg-card p-5">
          <h2 className="text-base font-semibold">ProjectX setup state</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            The reference workflow belongs to `services/projectX`. The UX keeps
            the entry point visible, but full generation should stay disabled
            until the feature-parity restoration wires the worker and render API.
          </p>
          <Link
            href="/studio"
            className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-4 text-sm font-semibold hover:bg-muted"
          >
            Continue in Studio
            <ArrowRight className="h-4 w-4" />
          </Link>
        </section>
      </div>
    </main>
  );
}
