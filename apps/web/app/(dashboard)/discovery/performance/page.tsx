"use client";

import { useEffect, useState } from "react";

import { DEFAULT_COMPANY_ID, type CompanyId } from "@/config/brand";
import type { VideoPerformance } from "@/lib/discovery/types";

const EMPTY_ENTRY: VideoPerformance = {
  sourcePostId: "",
  bridgePlanId: "",
  variantId: "",
  companyId: DEFAULT_COMPANY_ID,
  publishedTo: "tiktok",
  publishedUrl: "",
  publishedAt: new Date().toISOString().slice(0, 10),
  measuredAt: new Date().toISOString(),
  metrics: {
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
  },
};

export default function PerformancePage() {
  const [entries, setEntries] = useState<VideoPerformance[]>([]);
  const [draft, setDraft] = useState<VideoPerformance>(EMPTY_ENTRY);
  const [message, setMessage] = useState("");

  const load = async () => {
    const res = await fetch("/api/discovery/performance");
    const data = (await res.json()) as { entries: VideoPerformance[] };
    setEntries(data.entries ?? []);
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/discovery/performance")
      .then((res) => res.json() as Promise<{ entries: VideoPerformance[] }>)
      .then((data) => {
        if (!cancelled) {
          setEntries(data.entries ?? []);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    setMessage("Saving");
    const res = await fetch("/api/discovery/performance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...draft,
        measuredAt: new Date().toISOString(),
        metrics: {
          ...draft.metrics,
          views: Number(draft.metrics.views) || 0,
          likes: Number(draft.metrics.likes) || 0,
          comments: Number(draft.metrics.comments) || 0,
          shares: Number(draft.metrics.shares) || 0,
        },
      }),
    });
    if (!res.ok) {
      const data = (await res.json()) as { error?: string };
      setMessage(data.error ?? `HTTP ${res.status}`);
      return;
    }
    setMessage("Saved");
    setDraft(EMPTY_ENTRY);
    await load();
  };

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-col gap-3 border-b border-border pb-5 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Ideas Performance</h1>
            <p className="mt-1 text-sm text-muted-foreground">Published video stats</p>
          </div>
          <a className="rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted" href="/discovery">
            Ideas queue
          </a>
        </header>

        <section className="rounded-lg border border-border bg-card p-5">
          <div className="grid gap-3 md:grid-cols-3">
            <input className="rounded-lg border border-border bg-background px-3 py-2" placeholder="sourcePostId" value={draft.sourcePostId} onChange={(event) => setDraft({ ...draft, sourcePostId: event.target.value })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" placeholder="bridgePlanId" value={draft.bridgePlanId} onChange={(event) => setDraft({ ...draft, bridgePlanId: event.target.value })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" placeholder="variantId" value={draft.variantId} onChange={(event) => setDraft({ ...draft, variantId: event.target.value })} />
            <select className="rounded-lg border border-border bg-background px-3 py-2" value={draft.companyId} onChange={(event) => setDraft({ ...draft, companyId: event.target.value as CompanyId })}>
              <option value="interviewcoder">InterviewCoder</option>
              <option value="cluely">Cluely</option>
              <option value="luel">Luel</option>
            </select>
            <select className="rounded-lg border border-border bg-background px-3 py-2" value={draft.publishedTo} onChange={(event) => setDraft({ ...draft, publishedTo: event.target.value as VideoPerformance["publishedTo"] })}>
              <option value="tiktok">TikTok</option>
              <option value="instagram">Instagram</option>
              <option value="youtube">YouTube</option>
            </select>
            <input className="rounded-lg border border-border bg-background px-3 py-2" placeholder="publishedUrl" value={draft.publishedUrl} onChange={(event) => setDraft({ ...draft, publishedUrl: event.target.value })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" type="date" value={draft.publishedAt.slice(0, 10)} onChange={(event) => setDraft({ ...draft, publishedAt: event.target.value })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" type="number" placeholder="views" value={draft.metrics.views} onChange={(event) => setDraft({ ...draft, metrics: { ...draft.metrics, views: Number(event.target.value) } })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" type="number" placeholder="likes" value={draft.metrics.likes} onChange={(event) => setDraft({ ...draft, metrics: { ...draft.metrics, likes: Number(event.target.value) } })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" type="number" placeholder="comments" value={draft.metrics.comments} onChange={(event) => setDraft({ ...draft, metrics: { ...draft.metrics, comments: Number(event.target.value) } })} />
            <input className="rounded-lg border border-border bg-background px-3 py-2" type="number" placeholder="shares" value={draft.metrics.shares} onChange={(event) => setDraft({ ...draft, metrics: { ...draft.metrics, shares: Number(event.target.value) } })} />
          </div>
          <div className="mt-4 flex items-center gap-3">
            <button className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500" onClick={() => void save()}>
              Save stats
            </button>
            <span className="text-sm text-muted-foreground">{message}</span>
          </div>
        </section>

        <section className="overflow-hidden rounded-lg border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="bg-background text-xs uppercase text-muted-foreground">
              <tr>
                <th className="p-3">Source</th>
                <th className="p-3">Variant</th>
                <th className="p-3">Platform</th>
                <th className="p-3">Views</th>
                <th className="p-3">Engagement</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={`${entry.sourcePostId}-${entry.variantId}-${entry.publishedTo}`} className="border-t border-border">
                  <td className="p-3">{entry.sourcePostId}</td>
                  <td className="p-3">{entry.variantId}</td>
                  <td className="p-3">{entry.publishedTo}</td>
                  <td className="p-3">{entry.metrics.views}</td>
                  <td className="p-3">
                    {entry.metrics.likes + entry.metrics.comments + entry.metrics.shares}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  );
}
