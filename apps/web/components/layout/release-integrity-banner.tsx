"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, GitCompareArrows } from "lucide-react";

import { useT } from "@/lib/i18n";

type Version = { shortSha?: string; sha?: string };
type VersionPayload = {
  current?: Version;
  worker?: Version | null;
  aligned?: boolean | null;
};

export function ReleaseIntegrityBanner() {
  const t = useT();
  const [payload, setPayload] = useState<VersionPayload | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/health/version", { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const next = await response.json() as VersionPayload;
        if (active) setPayload(next);
      } catch {
        if (active) setPayload({ aligned: null });
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!payload || payload.aligned === true) return null;
  const mismatch = payload.aligned === false;
  const message = mismatch
    ? t("Release mismatch: Vercel and VPS are running different code.")
    : t("Release identity could not be verified.");
  const currentVersion = payload.current?.shortSha !== "unknown" ? payload.current?.shortSha : undefined;
  const workerVersion = payload.worker?.shortSha !== "unknown" ? payload.worker?.shortSha : undefined;
  const hasKnownVersion = Boolean(currentVersion || workerVersion);
  return (
    <div
      role={mismatch ? "alert" : "status"}
      data-spatial-surface="glass"
      data-spatial-release={mismatch ? "danger" : "warning"}
      className={`sticky top-3 z-30 mx-auto mt-3 flex min-h-9 w-[calc(100%-1.5rem)] max-w-2xl items-center gap-2 rounded-full border px-3.5 py-2 text-xs backdrop-blur-2xl ${mismatch ? "border-[#F06F73]/35 text-[#F6A0A4] [.light_&]:text-[#C83E48]" : "border-[#D7A63C]/25 text-[#D7B866] [.light_&]:border-[#D7A63C]/30 [.light_&]:text-[#8A6718]"}`}
    >
      {mismatch ? <GitCompareArrows className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1 truncate font-medium" title={message}>
        {message}
      </span>
      {hasKnownVersion ? (
        <span className="hidden shrink-0 font-mono text-[11px] text-current/65 sm:inline">
          {currentVersion ?? "—"} / {workerVersion ?? "—"}
        </span>
      ) : null}
    </div>
  );
}
