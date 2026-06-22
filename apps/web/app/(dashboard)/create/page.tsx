"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clapperboard, FileText, Upload } from "lucide-react";
import {
  isScriptSeedType,
  ScriptIntakePanel,
  type ScriptSeedType,
} from "@/components/create/script-intake-panel";

type CreateTab = "script" | "remix";

export default function CreatePage() {
  const [activeTab, setActiveTab] = useState<CreateTab>("script");
  const [initialSeedType, setInitialSeedType] = useState<ScriptSeedType>("url");
  const [initialSeedValue, setInitialSeedValue] = useState("");

  useEffect(() => {
    const params = new URL(window.location.href).searchParams;
    const mode = params.get("mode");
    if (mode === "script" || mode === "remix") {
      setActiveTab(mode);
    }
    let hasScriptSeed = false;
    const seed = params.get("seed");
    if (isScriptSeedType(seed)) {
      setInitialSeedType(seed);
      hasScriptSeed = true;
    }
    const text = params.get("text");
    if (text) {
      setInitialSeedValue(text);
      hasScriptSeed = true;
    }
    if (hasScriptSeed && mode !== "remix") {
      setActiveTab("script");
    }
  }, []);

  return (
    <main className="min-h-screen bg-background px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header className="border-b border-border pb-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="max-w-3xl">
                <h1 className="text-xl font-semibold">Create</h1>
                <p className="mt-1 text-xs text-muted-foreground">
                  Collect the source first. Studio handles script variants, previews, and MP4 export.
                </p>
              </div>
            </div>
            <div
              role="tablist"
              aria-label="Video generation mode"
              className="grid w-full grid-cols-2 rounded-lg border border-border bg-muted/20 p-1 sm:w-[420px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "remix"}
                onClick={() => setActiveTab("remix")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-md text-sm font-semibold transition ${
                  activeTab === "remix"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Upload className="h-4 w-4" />
                Source video
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "script"}
                onClick={() => setActiveTab("script")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-md text-sm font-semibold transition ${
                  activeTab === "script"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <FileText className="h-4 w-4" />
                Script or URL
              </button>
            </div>
          </div>
        </header>

        {activeTab === "script" ? (
          <ScriptIntakePanel
            initialSeedType={initialSeedType}
            initialSeedValue={initialSeedValue}
          />
        ) : (
          <section
            role="tabpanel"
            aria-label="Source-video remix"
            className="rounded-lg border border-border bg-card p-5"
          >
            <div className="max-w-2xl">
              <h2 className="text-lg font-semibold">Source video remix</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Open the remix workspace to upload source videos, review running jobs, and export variants.
              </p>
              <Link
                href="/remix"
                className="mt-5 inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500"
              >
                <Upload className="h-4 w-4" />
                Open remix workspace
              </Link>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
