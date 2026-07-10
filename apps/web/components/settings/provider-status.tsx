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
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold"><TranslatedText value="Providers" /></h2>
      {source === "unavailable" && (
        <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          <TranslatedText value="Provider health could not be read from the VPS. Refresh after checking the render host." />
        </div>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {providers.map((provider) => {
          const healthy = provider.status === "healthy" || provider.status === "configured";
          const problem = provider.status === "degraded" || provider.status === "exhausted" || provider.status === "missing";
          return (
            <div key={provider.name} className="rounded-lg bg-background p-4">
              <div className="flex items-center gap-2">
                {healthy ? (
                  <CheckCircle2 className="h-4 w-4 text-green-400" />
                ) : problem ? (
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold">{provider.name}</h3>
                <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                  <TranslatedText value={provider.status} />
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">
                <TranslatedText value={detailByStatus[provider.status]} />
              </p>
              {(provider.account || provider.plan) && (
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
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
      <p className="mt-4 text-xs text-muted-foreground">
        <TranslatedText value="Provider health is read from the VPS and cached. Secret values are never rendered." />
      </p>
    </section>
  );
}
