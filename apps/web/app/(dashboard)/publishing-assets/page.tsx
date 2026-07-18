import { Images } from "lucide-react";

import { TranslatedText } from "@/components/i18n/translated-text";
import { PublishingAssetsWorkspace } from "@/components/publishing/publishing-assets-workspace";

export const dynamic = "force-dynamic";

export default function PublishingAssetsPage() {
  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div className="mx-auto flex min-w-0 max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="flex items-center gap-3 pb-1">
          <div data-spatial-surface="glass" className="flex h-11 w-11 items-center justify-center rounded-[16px] border border-white/[0.08] text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
            <Images className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-[-0.025em]">
              <TranslatedText value="Publishing Assets" />
            </h1>
            <p className="mt-1 text-sm text-[#A4ADB8] [.light_&]:text-[#526071]">
              <TranslatedText value="Generate brand-locked avatars, captions, and hashtags without importing accounts." />
            </p>
          </div>
        </header>

        <PublishingAssetsWorkspace />
      </div>
    </main>
  );
}
