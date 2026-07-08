"use client";

import { useEffect, useMemo, useState } from "react";

import { LibraryFilters } from "@/components/library/library-filters";
import { type LibraryRender, RenderCard } from "@/components/library/render-card";
import { useT } from "@/lib/i18n";

const BEST_RENDER_IDS_KEY = "parkourforge.library.bestRenderIds";

function readBestIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(BEST_RENDER_IDS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function writeBestIds(ids: Set<string>) {
  window.localStorage.setItem(BEST_RENDER_IDS_KEY, JSON.stringify([...ids]));
}

export function RenderList({ renders }: { renders: LibraryRender[] }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [engine, setEngine] = useState<"all" | LibraryRender["engine"]>("all");
  const [bestOnly, setBestOnly] = useState(false);
  const [bestIds, setBestIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setBestIds(readBestIds());
  }, []);

  const filteredRenders = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return renders.filter((render) => {
      if (engine !== "all" && render.engine !== engine) {
        return false;
      }
      if (bestOnly && !bestIds.has(render.id)) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      return [
        render.title,
        render.engine,
        render.parentJobId ?? "",
      ].some((value) => value.toLowerCase().includes(normalizedQuery));
    });
  }, [bestIds, bestOnly, engine, query, renders]);

  const toggleBest = (renderId: string) => {
    setBestIds((current) => {
      const next = new Set(current);
      if (next.has(renderId)) {
        next.delete(renderId);
      } else {
        next.add(renderId);
      }
      writeBestIds(next);
      return next;
    });
  };

  return (
    <div className="grid min-w-0 gap-3">
      <LibraryFilters
        bestCount={bestIds.size}
        engine={engine}
        query={query}
        renderedCount={filteredRenders.length}
        showBestOnly={bestOnly}
        totalCount={renders.length}
        onEngineChange={setEngine}
        onQueryChange={setQuery}
        onShowBestOnlyChange={setBestOnly}
      />

      <div>
        <h2 className="text-sm font-semibold">{t("Renders")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("Finished MP4 files found on disk from Remotion and the Remix video worker.")}
        </p>
      </div>
      {filteredRenders.map((render) => (
        <RenderCard
          key={render.id}
          render={render}
          best={bestIds.has(render.id)}
          onToggleBest={() => toggleBest(render.id)}
        />
      ))}
      {renders.length === 0 && (
        <div className="rounded-lg border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
          {t("No renders yet. Create a Studio MP4 or finish a Remix worker job.")}
        </div>
      )}
      {renders.length > 0 && filteredRenders.length === 0 && (
        <div className="rounded-lg border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
          {t("No disk renders match the current filters.")}
        </div>
      )}
    </div>
  );
}
