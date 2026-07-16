import { Plus } from "lucide-react";
import Link from "next/link";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { TranslatedText } from "@/components/i18n/translated-text";

export default function RemixPage() {
  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="flex flex-col gap-4 pb-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#AAB4FF] [.light_&]:text-[#4E63C6]">
              <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" aria-hidden="true" />
              <TranslatedText value="Remix" />
            </p>
            <h1 className="mt-1.5 text-[28px] font-semibold leading-[34px] tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#202630]">
              <TranslatedText value="Remix worker jobs" />
            </h1>
            <p className="mt-1.5 text-sm leading-[21px] text-[#A4ADB8] [.light_&]:text-[#526071]">
              <TranslatedText value="Completed remixes show preview and download controls here." />
            </p>
          </div>
          <Link
            data-spatial-primary
            href="/create?mode=remix"
            className="inline-flex items-center justify-center gap-2 rounded-[12px] px-4 py-2.5 text-sm font-medium text-white"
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
