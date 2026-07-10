import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { TranslatedText } from "@/components/i18n/translated-text";

export default function RemixPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header className="border-b border-border pb-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-blue-400">
            <TranslatedText value="Minecraft parkour video generator" />
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
            <TranslatedText value="Remix a source video" />
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            <TranslatedText value="Load a source video, configure the remix, track progress, preview the result, and download the final MP4." />
          </p>
        </header>
        <RemixVideoPanel />
      </div>
    </main>
  );
}
