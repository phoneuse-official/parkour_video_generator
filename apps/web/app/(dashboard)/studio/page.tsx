"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  COMPANY_CONFIGS,
  DEFAULT_COMPANY_ID,
  type CompanyId,
} from "@/config/brand";
import {
  VariantCardGrid,
  type VariantCard,
  type VariantRenderState,
} from "@/app/_components/VariantCardGrid";
import { toFrameSegments } from "@/lib/toFrameSegments";
import type { GenerateResponse } from "@/lib/types";
import type { VideoVariant } from "@/lib/variant";

const SAMPLE_SCRIPT = `Peter: Minecraft parkour videos work because the background keeps your brain awake.
Stewie: So the viewer is learning and dissociating at the same time.
Peter: Exactly. Now we add proof, subtitles, and clean B-roll so it feels native.
Stewie: Horrifyingly effective.`;

const ALT_SCRIPT = `Peter: The trick is simple. Keep the Minecraft parkour moving while the idea lands.
Stewie: A dopamine treadmill with subtitles. Disturbingly elegant.
Peter: Then we add one visual proof beat so the viewer trusts the claim.
Stewie: Fine. I hate that it works.`;

function createVariantRunId() {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().split("-")[0]
      : Math.random().toString(36).slice(2, 10);

  return `run-${Date.now().toString(36)}-${random}`;
}

function updateVariantCardAtIndex(
  cards: VariantCard[],
  cardIndex: number,
  variantId: string,
  update: (card: VariantCard) => VariantCard,
) {
  const existing = cards[cardIndex];
  if (!existing || existing.variant.id !== variantId) {
    return cards;
  }

  const next = [...cards];
  next[cardIndex] = update(existing);
  return next;
}

async function readSse<T>(
  response: Response,
  onProgress: (payload: { progress: number; stage: string }) => void,
): Promise<T> {
  if (!response.body) {
    throw new Error("Response body is empty.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    let eolIndex: number;
    while ((eolIndex = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, eolIndex);
      buffer = buffer.slice(eolIndex + 2);
      let currentEvent = "message";
      let dataLine = "";

      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) {
          currentEvent = line.slice(7).trim();
        } else if (line.startsWith("data: ")) {
          dataLine += line.slice(6);
        }
      }

      if (!dataLine) {
        continue;
      }

      const payload = JSON.parse(dataLine) as unknown;
      if (currentEvent === "progress") {
        onProgress(payload as { progress: number; stage: string });
      } else if (currentEvent === "done") {
        return payload as T;
      } else if (currentEvent === "error") {
        const { message } = payload as { message?: string };
        throw new Error(message || "Generation failed.");
      }
    }
  }

  throw new Error("Stream ended before a done event.");
}

export default function StudioPage() {
  const [selectedCompanyId, setSelectedCompanyId] =
    useState<CompanyId>(DEFAULT_COMPANY_ID);
  const [script, setScript] = useState(SAMPLE_SCRIPT);
  const [alternateScript, setAlternateScript] = useState(ALT_SCRIPT);
  const [variantCards, setVariantCards] = useState<VariantCard[]>([]);
  const [copyValue, setCopyValue] = useState<string | null>(null);
  const [renderQueue, setRenderQueue] = useState<string[]>([]);
  const [activeRenderVariantId, setActiveRenderVariantId] = useState<string | null>(null);
  const activeCompany = COMPANY_CONFIGS[selectedCompanyId];

  useEffect(() => {
    if (!copyValue) {
      return;
    }
    const timeout = window.setTimeout(() => setCopyValue(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [copyValue]);

  const buildVariantCards = useCallback(() => {
    const variantRunId = createVariantRunId();
    const baseScript = script.trim() || SAMPLE_SCRIPT;
    const alt = alternateScript.trim() || baseScript;
    const nextCards: VariantCard[] = [
      {
        variant: {
          id: `${variantRunId}-variant-1`,
          title: "Best script - no B-roll",
          script: baseScript,
          enableBroll: false,
          recommended: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-2`,
          title: "Best script - with B-roll",
          script: baseScript,
          enableBroll: true,
          recommended: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-3`,
          title: "Alternate script A",
          script: alt,
          enableBroll: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-4`,
          title: "Alternate script B",
          script: `${alt}\nPeter: That is the whole system. Keep the edit moving, keep the claim clear.`,
          enableBroll: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
    ];

    setVariantCards(nextCards);
    setRenderQueue([]);
    setActiveRenderVariantId(null);
    for (let index = 0; index < nextCards.length; index++) {
      void generateVariantPreview(nextCards[index].variant, index);
    }
  }, [alternateScript, script, selectedCompanyId]);

  const generateVariantPreview = useCallback(
    async (variant: VideoVariant, cardIndex: number) => {
      setVariantCards((current) =>
        updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
          ...card,
          preview: { kind: "loading", progress: 0, stage: "starting" },
          render: { kind: "idle" },
        })),
      );

      try {
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            script: variant.script,
            variantId: variant.id,
            enableBroll: variant.enableBroll,
            sourceUrl: "manual://parkourforge-studio",
            postText: variant.script,
            creativeMode: "standard",
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        const finalResponse = await readSse<GenerateResponse>(res, (progress) => {
          setVariantCards((current) =>
            updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
              ...card,
              preview: {
                kind: "loading",
                progress: progress.progress,
                stage: progress.stage,
              },
            })),
          );
        });

        setVariantCards((current) =>
          updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
            ...card,
            preview: {
              kind: "ready",
              props: toFrameSegments(finalResponse),
              response: finalResponse,
            },
          })),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVariantCards((current) =>
          updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
            ...card,
            preview: { kind: "error", message },
          })),
        );
      }
    },
    [selectedCompanyId],
  );

  const handleRenderVariant = useCallback(
    async (variantId: string) => {
      if (activeRenderVariantId) {
        setRenderQueue((current) =>
          current.includes(variantId) ? current : [...current, variantId],
        );
        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId
              ? { ...card, render: { kind: "queued" } }
              : card,
          ),
        );
        return;
      }

      const variant = variantCards.find((card) => card.variant.id === variantId)?.variant;
      setActiveRenderVariantId(variantId);
      setVariantCards((current) =>
        current.map((card) =>
          card.variant.id === variantId
            ? { ...card, render: { kind: "rendering", progress: 0, stage: "starting" } }
            : card,
        ),
      );

      try {
        const res = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            variantId,
            title: variant?.title,
            keyword: variant?.keyword,
            script: variant?.script,
            caption: variant?.caption,
            dmTemplate: variant?.dmTemplate,
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        let terminal: VariantRenderState = { kind: "rendered", at: Date.now() };
        try {
          await readSse(res, (progress) => {
            setVariantCards((current) =>
              current.map((card) =>
                card.variant.id === variantId
                  ? {
                      ...card,
                      render: {
                        kind: "rendering",
                        progress: progress.progress,
                        stage: progress.stage,
                      },
                    }
                  : card,
              ),
            );
          });
        } catch (error) {
          terminal = {
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          };
        }

        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId ? { ...card, render: terminal } : card,
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId
              ? { ...card, render: { kind: "error", message } }
              : card,
          ),
        );
      } finally {
        setActiveRenderVariantId(null);
      }
    },
    [activeRenderVariantId, selectedCompanyId, variantCards],
  );

  useEffect(() => {
    if (activeRenderVariantId || renderQueue.length === 0) {
      return;
    }

    const [next, ...rest] = renderQueue;
    setRenderQueue(rest);
    void handleRenderVariant(next);
  }, [activeRenderVariantId, handleRenderVariant, renderQueue]);

  const readyCount = useMemo(
    () => variantCards.filter((card) => card.preview.kind === "ready").length,
    [variantCards],
  );

  const handleCopyScript = useCallback(async (value: string, key: string) => {
    await navigator.clipboard.writeText(value);
    setCopyValue(key);
  }, []);

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <section className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="rounded-lg border border-border bg-card p-5">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-xl font-semibold">Studio</h1>
                <p className="text-xs text-muted-foreground">
                  Manual script to four Minecraft parkour variants.
                </p>
              </div>
            </div>

            <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Company
            </label>
            <select
              className="mb-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
              value={selectedCompanyId}
              onChange={(event) => setSelectedCompanyId(event.target.value as CompanyId)}
            >
              {Object.values(COMPANY_CONFIGS).map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>

            <div className="rounded-lg border border-border bg-background p-3 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">{activeCompany.name}</div>
              <div>Assets: /assets/{activeCompany.assetFolder}</div>
              <div>CTA: {activeCompany.discountCode}</div>
              <div>Ready previews: {readyCount}/4</div>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-5">
            <label
              htmlFor="studio-script"
              className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
            >
              Base script
            </label>
            <textarea
              id="studio-script"
              className="h-44 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
              value={script}
              onChange={(event) => setScript(event.target.value)}
              spellCheck={false}
            />

            <label
              htmlFor="studio-alt-script"
              className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
            >
              Alternate script
            </label>
            <textarea
              id="studio-alt-script"
              className="h-32 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
              value={alternateScript}
              onChange={(event) => setAlternateScript(event.target.value)}
              spellCheck={false}
            />

            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={buildVariantCards}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500"
              >
                <Sparkles className="h-4 w-4" />
                Build 4 variants
              </button>
              <button
                type="button"
                onClick={() => {
                  setScript(SAMPLE_SCRIPT);
                  setAlternateScript(ALT_SCRIPT);
                }}
                className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted"
              >
                Reset sample
              </button>
            </div>
          </div>
        </section>

        <VariantCardGrid
          cards={variantCards}
          companyId={selectedCompanyId}
          copyValue={copyValue}
          onEditScript={(variantId, nextScript) => {
            setVariantCards((current) =>
              current.map((card) =>
                card.variant.id === variantId
                  ? {
                      ...card,
                      variant: { ...card.variant, script: nextScript },
                      preview: { kind: "idle" },
                      render: { kind: "idle" },
                    }
                  : card,
              ),
            );
          }}
          onGeneratePreview={generateVariantPreview}
          onUseScript={setScript}
          onCopyScript={handleCopyScript}
          onRender={handleRenderVariant}
        />
      </div>
    </main>
  );
}
