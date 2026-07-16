import { Settings } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { HardAdLibrary } from "@/components/settings/hard-ad-library";
import { ProviderStatus } from "@/components/settings/provider-status";
import { ServiceHealth } from "@/components/settings/service-health";

export const dynamic = "force-dynamic";

const localPaths = [
  ["Generated renders", "public/generated/renders"],
  ["Ideas queue", "~/.parkourforge/discovery"],
  ["Production state", "~/.parkourforge/production.sqlite"],
  ["Worker runtime", "services/video-worker/.runtime"],
];

const backgrounds = [
  ["Manifest", "config/backgroundVideos.ts"],
  ["Probe command", "pnpm probe:backgrounds"],
  ["Status", "Run probe after adding or rotating background assets."],
];

export default function SettingsPage() {
  return (
    <main data-spatial-page className="min-h-screen p-4 text-[#F3F5F7] [.light_&]:text-[#202630] sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5 sm:gap-6">
        <header data-spatial-page-header className="flex items-start gap-3.5 py-1">
          <div
            data-spatial-surface="clear"
            className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] border border-white/[0.1] text-[#9EAAFF] [.light_&]:text-[#4E63C6]"
          >
            <Settings className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#202630] sm:text-[1.7rem]"><TranslatedText value="Settings" /></h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
              <TranslatedText value="Diagnostics, provider readiness, local paths, and engine setup." />
            </p>
          </div>
        </header>

        <ServiceHealth />
        <ProviderStatus />
        <HardAdLibrary />

        <section className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div data-spatial-surface="content" className="min-w-0 rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]"><TranslatedText value="Local paths" /></h2>
            <div className="mt-4 grid gap-3">
              {localPaths.map(([label, value]) => (
                <div key={label} data-spatial-inset className="rounded-[15px] border border-white/[0.08] p-3.5 [.light_&]:border-black/[0.08]">
                  <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]"><TranslatedText value={label} /></div>
                  <div className="mt-1.5 break-all text-sm font-medium text-[#E1E5EA] [.light_&]:text-[#202630]">{value}</div>
                </div>
              ))}
            </div>
          </div>

          <div data-spatial-surface="content" className="min-w-0 rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]"><TranslatedText value="Backgrounds" /></h2>
            <div className="mt-4 grid gap-3">
              {backgrounds.map(([label, value]) => (
                <div key={label} data-spatial-inset className="rounded-[15px] border border-white/[0.08] p-3.5 [.light_&]:border-black/[0.08]">
                  <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]"><TranslatedText value={label} /></div>
                  <div className="mt-1.5 break-all text-sm font-medium text-[#E1E5EA] [.light_&]:text-[#202630]">
                    {label === "Status" ? <TranslatedText value={value} /> : value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
