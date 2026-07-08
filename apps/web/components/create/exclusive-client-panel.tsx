"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleDollarSign,
  FileSpreadsheet,
  MonitorPlay,
  Sparkles,
} from "lucide-react";
import { DapitalClientPanel } from "@/components/create/dapital-client-panel";
import { useT, type Translator } from "@/lib/i18n";

type ExclusiveClientId = string;

type ExclusiveClient = {
  id: ExclusiveClientId;
  name: string;
  status: "production" | "setup";
  summary: string;
  pipeline: string[];
};

function genericClient(id: string, name: string): ExclusiveClient {
  return {
    id,
    name,
    status: "production",
    summary: `Production batch flow driven by the ${name} playbook.`,
    pipeline: [
      "Script workbook in order",
      `${name} playbook slots + gallery`,
      "AI B-roll fallback + keyword captions",
      "Official reveal and CTA brand close",
    ],
  };
}

const BUILTIN_CLIENTS: ExclusiveClient[] = [
  {
    id: "dapital",
    name: "Dapital",
    status: "production",
    summary: "Production-ready batch flow for the 60-script Dapital workbook.",
    pipeline: [
      "60-script workbook in order",
      "Peter-left Dapital character layout",
      "Dapital gallery + fresh AI B-roll",
      "Official reveal and CTA brand close",
    ],
  },
  {
    id: "cluely",
    name: "Cluely",
    status: "production",
    summary: "Production-ready batch flow for the 60-script Cluely workbook.",
    pipeline: [
      "60-script workbook in order",
      "Cluely Peter asset",
      "Meeting/interview B-roll context",
      "Cluely brand playbook and CTA",
    ],
  },
];

function ClientCard({
  client,
  selected,
  onSelect,
  t,
}: {
  client: ExclusiveClient;
  selected: boolean;
  onSelect: () => void;
  t: Translator;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`rounded-lg border p-4 text-left transition ${
        selected
          ? "border-emerald-500 bg-emerald-500/10"
          : "border-border bg-card hover:bg-muted"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className={`flex h-9 w-9 items-center justify-center rounded-lg ${
            client.id === "dapital" ? "bg-emerald-600 text-white" : "bg-sky-600 text-white"
          }`}>
            {client.id === "dapital" ? <CircleDollarSign className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          </div>
          <div>
            <h3 className="text-sm font-semibold">{client.name}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {client.status === "production" ? t("Production") : t("Setup")}
            </p>
          </div>
        </div>
        {client.status === "production" && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
      </div>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">{t(client.summary)}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {client.pipeline.slice(0, 2).map((item) => (
          <span key={item} className="rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground">
            {t(item)}
          </span>
        ))}
      </div>
    </button>
  );
}

function CluelySetupPanel() {
  const t = useT();
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex items-center gap-2">
        <Sparkles className="h-5 w-5 text-sky-400" />
        <h2 className="text-lg font-semibold">{t("Cluely exclusive profile")}</h2>
      </div>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
        {t("Cluely is registered as an exclusive client, but it should not silently reuse the Dapital batch assumptions. The next step is to attach a Cluely script workbook and lock its own B-roll/CTA rules.")}
      </p>

      <div className="mt-5 grid gap-4 md:grid-cols-3">
        <div className="rounded-lg border border-border bg-background p-4">
          <MonitorPlay className="h-4 w-4 text-sky-400" />
          <h3 className="mt-3 text-sm font-semibold">{t("Available now")}</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {t("Brand playbook, Cluely Peter asset, homepage reference, and existing Cluely script guidance.")}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-background p-4">
          <FileSpreadsheet className="h-4 w-4 text-amber-400" />
          <h3 className="mt-3 text-sm font-semibold">{t("Missing input")}</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {t("A Cluely script workbook or approved ordered script library, equivalent to Dapital's 60-script file.")}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-background p-4">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <h3 className="mt-3 text-sm font-semibold">{t("How it will run")}</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {t("Same exclusive batch shell, but with Cluely-specific hooks, meeting/interview B-roll, CTA, cover, and QA.")}
          </p>
        </div>
      </div>
    </section>
  );
}

export function ExclusiveClientPanel() {
  const t = useT();
  const [selectedClient, setSelectedClient] = useState<ExclusiveClientId>("dapital");
  const [clients, setClients] = useState<ExclusiveClient[]>(BUILTIN_CLIENTS);

  // Newly onboarded playbook companies get a lane automatically; the two
  // built-in cards render immediately and are enriched once the list loads.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/clients", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { ok?: boolean; clients?: Array<{ id: string; name: string }> }) => {
        if (cancelled || !payload.ok || !payload.clients?.length) return;
        setClients(
          payload.clients.map(({ id, name }) =>
            BUILTIN_CLIENTS.find((client) => client.id === id) ?? genericClient(id, name),
          ),
        );
      })
      .catch(() => {
        // Keep the built-in cards on failure.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section role="tabpanel" aria-label={t("Exclusive client videos")} className="min-w-0">
      <div className="mb-5 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2">
          <MonitorPlay className="h-5 w-5 text-emerald-400" />
          <h2 className="text-lg font-semibold">{t("Exclusive client studio")}</h2>
        </div>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
          {t("Dedicated production lanes for clients that need custom script libraries, asset rules, B-roll planning, voice pacing, music/SFX, CTA handling, and output conventions.")}
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {clients.map((client) => (
            <ClientCard
              key={client.id}
              client={client}
              selected={selectedClient === client.id}
              onSelect={() => setSelectedClient(client.id)}
              t={t}
            />
          ))}
        </div>
      </div>

      <DapitalClientPanel key={selectedClient} clientId={selectedClient} />
    </section>
  );
}
