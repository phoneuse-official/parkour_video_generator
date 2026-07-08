import { CheckCircle2, CircleDashed } from "lucide-react";
import { TranslatedText } from "@/components/i18n/translated-text";
import { hasProviderKey, providerConfigs } from "@/lib/providers/config";

export function ProviderStatus() {
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold"><TranslatedText value="Providers" /></h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {providerConfigs.map((provider) => {
          const present = hasProviderKey(provider.keys);
          return (
            <div key={provider.name} className="rounded-lg bg-background p-4">
              <div className="flex items-center gap-2">
                {present ? (
                  <CheckCircle2 className="h-4 w-4 text-green-400" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-muted-foreground" />
                )}
                <h3 className="text-sm font-semibold">{provider.name}</h3>
                <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                  <TranslatedText value={present ? "present" : "missing"} />
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-muted-foreground">
        <TranslatedText value="Only presence is shown. Secret values are never rendered." />
      </p>
    </section>
  );
}
