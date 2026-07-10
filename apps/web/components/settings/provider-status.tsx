import { AlertTriangle, CheckCircle2, CircleDashed } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { collectProviderHealth } from "@/lib/providers/health";

export async function ProviderStatus() {
  const providers = await collectProviderHealth();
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
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-muted-foreground">
        <TranslatedText value="Provider health is cached. Secret values are never rendered." />
      </p>
    </section>
  );
}
