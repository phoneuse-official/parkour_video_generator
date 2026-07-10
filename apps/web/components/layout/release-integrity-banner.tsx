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
  const versionLabel = (value: string | undefined) =>
    value && value !== "unknown" ? value : t("unknown");
  return (
    <div className={`sticky top-0 z-30 flex min-h-10 items-center gap-2 border-b px-4 py-2 text-xs ${mismatch ? "border-red-500/40 bg-red-950/95 text-red-100" : "border-amber-500/30 bg-amber-950/95 text-amber-100"}`}>
      {mismatch ? <GitCompareArrows className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
      <span className="font-semibold">
        {mismatch ? t("Release mismatch: Vercel and VPS are running different code.") : t("Release identity could not be verified.")}
      </span>
      <span className="text-current/70">
        {versionLabel(payload.current?.shortSha)} / {versionLabel(payload.worker?.shortSha)}
      </span>
    </div>
  );
}
