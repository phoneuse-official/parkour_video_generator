import { Plus } from "lucide-react";
import Link from "next/link";

import { RemixVideoPanel } from "@/components/create/remix-video-panel";
import { TranslatedText } from "@/components/i18n/translated-text";
import { GlobalJobsOverview } from "@/components/jobs/global-jobs-overview";

export default function JobsPage() {
  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-7">
        <header data-spatial-page-header className="flex flex-col gap-4 pb-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium text-[#AAB4FF] [.light_&]:text-[#4E63C6]"><TranslatedText value="Jobs" /></p>
            <h1 className="mt-1.5 text-[28px] font-semibold leading-[34px] tracking-[-0.025em]"><TranslatedText value="Global job queue" /></h1>
            <p className="mt-1.5 text-sm text-[#A4ADB8] [.light_&]:text-[#526071]"><TranslatedText value="Track running work, resume paused jobs, and review failures." /></p>
          </div>
          <Link data-spatial-primary href="/create" className="inline-flex items-center justify-center gap-2 rounded-[12px] px-4 py-2.5 text-sm font-medium text-white">
            <Plus className="h-4 w-4" />
            <TranslatedText value="New Project" />
          </Link>
        </header>
        <GlobalJobsOverview />
        <section id="remix-jobs" className="scroll-mt-5 border-t border-white/[0.08] pt-7 [.light_&]:border-black/[0.08]">
          <RemixVideoPanel view="jobs" />
        </section>
      </div>
    </main>
  );
}
