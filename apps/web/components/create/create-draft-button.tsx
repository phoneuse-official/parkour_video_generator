"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, Plus } from "lucide-react";
import type { ProjectSourceKind } from "@/lib/projects/types";

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; title: string }
  | { kind: "error"; message: string };

type CreateDraftButtonProps = {
  title?: string;
  sourceKind?: ProjectSourceKind;
  text?: string;
  url?: string;
  platform?: string;
  buttonLabel?: string;
};

export function CreateDraftButton({
  title = "Untitled project",
  sourceKind = "topic",
  text = "Draft from Create",
  url,
  platform,
  buttonLabel = "Create draft",
}: CreateDraftButtonProps) {
  const [state, setState] = useState<SaveState>({ kind: "idle" });

  const createDraft = async () => {
    setState({ kind: "saving" });
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, sourceKind, text, url, platform }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        project?: { title?: string };
      };
      setState({
        kind: "saved",
        title: payload.project?.title || title,
      });
    } catch (error) {
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Draft failed.",
      });
    }
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <button
        type="button"
        onClick={createDraft}
        disabled={state.kind === "saving"}
        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-70"
      >
        {state.kind === "saving" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Plus className="h-4 w-4" />
        )}
        {buttonLabel}
      </button>
      {state.kind === "saved" && (
        <div className="inline-flex items-center gap-2 text-sm text-green-400">
          <CheckCircle2 className="h-4 w-4" />
          <span>Draft saved: {state.title}</span>
          <Link className="font-semibold underline-offset-4 hover:underline" href="/projects">
            View Library
          </Link>
        </div>
      )}
      {state.kind === "error" && (
        <p className="text-sm text-red-400">Draft could not be saved: {state.message}</p>
      )}
    </div>
  );
}
