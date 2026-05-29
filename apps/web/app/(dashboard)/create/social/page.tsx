"use client";

import { useState } from "react";
import Link from "next/link";
import { Link2 } from "lucide-react";
import { CreateDraftButton } from "@/components/create/create-draft-button";

export default function SocialCreatePage() {
  const [url, setUrl] = useState("");

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold">Social URL</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Paste a LinkedIn, Reddit, X, or GitHub URL and save it as a project
            draft. Extraction stays disabled until the social extractors are restored.
          </p>
        </div>

        <section className="rounded-lg border border-border bg-card p-5">
          <label className="text-sm font-semibold" htmlFor="social-url">
            Source URL
          </label>
          <input
            id="social-url"
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://www.linkedin.com/posts/..."
            className="mt-2 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
          />
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-4 text-sm font-semibold text-muted-foreground"
              title="Social extraction is restored in the feature-parity plan."
            >
              <Link2 className="h-4 w-4" />
              Extract script
            </button>
            <CreateDraftButton
              title={url.trim() ? `Social URL: ${url.trim()}` : "Social URL draft"}
              sourceKind="social_url"
              text="Social URL waiting for extractor setup."
              url={url}
              platform="social"
              buttonLabel="Create URL draft"
            />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            Setup state: `/api/linkedin/extract` and sibling social extractors
            are not wired in this UX slice. This page saves intake without
            pretending extraction ran.
          </p>
        </section>

        <Link className="text-sm font-semibold text-blue-400 hover:underline" href="/create">
          Back to Create
        </Link>
      </div>
    </main>
  );
}
