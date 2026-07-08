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
    <main className="min-h-screen p-4 sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Settings className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold"><TranslatedText value="Settings" /></h1>
            <p className="text-sm text-muted-foreground">
              <TranslatedText value="Diagnostics, provider readiness, local paths, and engine setup." />
            </p>
          </div>
        </div>

        <ServiceHealth />
        <ProviderStatus />
        <HardAdLibrary />

        <section className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="min-w-0 rounded-lg border border-border bg-card p-5">
            <h2 className="text-base font-semibold"><TranslatedText value="Local paths" /></h2>
            <div className="mt-4 grid gap-3">
              {localPaths.map(([label, value]) => (
                <div key={label} className="rounded-lg bg-background p-3">
                  <div className="text-xs text-muted-foreground"><TranslatedText value={label} /></div>
                  <div className="mt-1 break-all text-sm font-semibold">{value}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-border bg-card p-5">
            <h2 className="text-base font-semibold"><TranslatedText value="Backgrounds" /></h2>
            <div className="mt-4 grid gap-3">
              {backgrounds.map(([label, value]) => (
                <div key={label} className="rounded-lg bg-background p-3">
                  <div className="text-xs text-muted-foreground"><TranslatedText value={label} /></div>
                  <div className="mt-1 break-all text-sm font-semibold">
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
