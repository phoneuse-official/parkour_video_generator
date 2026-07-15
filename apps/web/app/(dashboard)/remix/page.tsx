import { Plus } from "lucide-react";
import Link from "next/link";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { TranslatedText } from "@/components/i18n/translated-text";

export default function RemixPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-blue-400">
              <TranslatedText value="Remix" />
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              <TranslatedText value="Remix worker jobs" />
            </h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              <TranslatedText value="Completed remixes show preview and download controls here." />
            </p>
          </div>
          <Link
            href="/create?mode=remix"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
          >
            <Plus className="h-4 w-4" />
            <TranslatedText value="Remix Existing Videos" />
          </Link>
        </header>
        <RemixVideoPanel view="jobs" />
      </div>
    </main>
  );
}
