"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleDollarSign,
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
    summary: "Production-ready Dapital batch flow with automatic script continuation.",
    pipeline: [
      "Automatic non-duplicate script continuation",
      "Peter-left Dapital character layout",
      "Dapital gallery + fresh AI B-roll",
      "Official reveal and CTA brand close",
    ],
  },
  {
    id: "cluely",
    name: "Cluely",
    status: "production",
    summary: "Production-ready Cluely batch flow with automatic script continuation.",
    pipeline: [
      "Automatic non-duplicate script continuation",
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
      data-spatial-control
      type="button"
      onClick={onSelect}
      className={`rounded-[16px] border p-4 text-left transition ${
        selected
          ? "border-[#667CF3]/40 bg-[#667CF3]/[0.075] [.light_&]:border-[#4E63C6]/30 [.light_&]:bg-[#4E63C6]/[0.055]"
          : "border-white/[0.1] bg-black/10 hover:bg-white/[0.045] [.light_&]:border-black/[0.1] [.light_&]:bg-white/24 [.light_&]:hover:bg-white/55"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className={`flex h-9 w-9 items-center justify-center rounded-[10px] border ${
            client.id === "dapital"
              ? "border-emerald-400/20 bg-emerald-500/10 text-emerald-300 [.light_&]:text-[#167A53]"
              : "border-[#667CF3]/25 bg-[#667CF3]/10 text-[#B7C0FF] [.light_&]:text-[#4E63C6]"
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
          <span key={item} data-spatial-inset className="rounded-[8px] border px-2 py-1 text-xs text-muted-foreground">
            {t(item)}
          </span>
        ))}
      </div>
    </button>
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
      <div data-spatial-surface="content" className="mb-5 rounded-[20px] border p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <MonitorPlay className="h-5 w-5 text-[#AAB5FF] [.light_&]:text-[#4E63C6]" />
          <h2 className="text-lg font-semibold tracking-[-0.015em]">{t("Exclusive client studio")}</h2>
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
