import { AlertTriangle, CheckCircle2, CircleDashed } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { collectAuthoritativeProviderHealth } from "@/lib/providers/authoritativeHealth";

export async function ProviderStatus() {
  const { rows: providers, source } = await collectAuthoritativeProviderHealth();
  const detailByStatus = {
    healthy: "Live API probe passed.",
    configured: "Credential is present; live probe is not required.",
    missing: "Required credential is missing.",
    optional: "Optional integration is not configured.",
    degraded: "The provider is rate-limited or temporarily unavailable.",
    exhausted: "The provider quota or billing limit is exhausted.",
  } as const;
  return (
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]"><TranslatedText value="Providers" /></h2>
      {source === "unavailable" && (
        <div className="mt-4 rounded-[14px] border border-[#D7A63C]/28 bg-[#D7A63C]/8 p-4 text-sm text-[#F3DDAA] [.light_&]:border-[#956C12]/22 [.light_&]:bg-[#956C12]/7 [.light_&]:text-[#76540E]">
          <TranslatedText value="Provider health could not be read from the VPS. Refresh after checking the render host." />
        </div>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {providers.map((provider) => {
          const healthy = provider.status === "healthy" || provider.status === "configured";
          const problem = provider.status === "degraded" || provider.status === "exhausted" || provider.status === "missing";
          return (
            <div key={provider.name} data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
              <div className="flex items-center gap-2">
                {healthy ? (
                  <CheckCircle2 className="h-4 w-4 text-[#55C998] [.light_&]:text-[#167A53]" />
                ) : problem ? (
                  <AlertTriangle className="h-4 w-4 text-[#D7A63C] [.light_&]:text-[#956C12]" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{provider.name}</h3>
                <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 text-[11px] font-medium text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]">
                  <TranslatedText value={provider.status} />
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#526071]">
                <TranslatedText value={detailByStatus[provider.status]} />
              </p>
              {(provider.account || provider.plan) && (
                <p className="mt-1 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#687383]">
                  <TranslatedText
                    value="Account {account} · plan {plan}"
                    vars={{ account: provider.account ?? "--", plan: provider.plan ?? "--" }}
                  />
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#687383]">
        <TranslatedText value="Provider health is read from the VPS and cached. Secret values are never rendered." />
      </p>
    </section>
  );
}
