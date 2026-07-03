export type RemixJobErrorSummary = {
  title: string;
  message: string;
  tone: "warning" | "danger";
  canShowDetails: boolean;
};

function squashWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function hasAny(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

export function summarizeRemixJobError(errorMessage: string | null | undefined): RemixJobErrorSummary {
  const raw = String(errorMessage || "").trim();
  const normalized = raw.toLowerCase();

  if (!raw) {
    return {
      title: "Render failed",
      message: "The worker stopped before it returned a specific reason. Retry the job or delete it and queue a fresh variant.",
      tone: "danger",
      canShowDetails: false,
    };
  }

  if (hasAny(raw, [/request body exceeds/i, /request body too large/i, /read_request_body_failed/i])) {
    return {
      title: "Provider request too large",
      message:
        "The model request included too much video data. The worker should use a compressed review clip before retrying this job.",
      tone: "warning",
      canShowDetails: true,
    };
  }

  if (
    /instagram/i.test(raw) &&
    hasAny(raw, [/login[_\s-]?required/i, /login wall/i, /sessionid/i, /ig_sessionid/i])
  ) {
    return {
      title: "Instagram login required",
      message:
        "Instagram put this source behind a login wall. Configure the worker's Instagram session cookie (IG_SESSIONID), then retry this job.",
      tone: "warning",
      canShowDetails: true,
    };
  }

  if (/instagram/i.test(raw) && hasAny(raw, [/rate limit/i, /too many requests/i, /\b429\b/])) {
    return {
      title: "Instagram rate limited",
      message: "Instagram is rate-limiting the worker. Wait a few minutes, then retry this job.",
      tone: "warning",
      canShowDetails: true,
    };
  }

  if (
    hasAny(raw, [
      /insufficient[_\s-]?quota/i,
      /quota exceeded/i,
      /resource_exhausted/i,
      /billing/i,
      /\b429\b/,
      /\b403\b.*(?:quota|billing|provider|gemini|openai)/i,
    ])
  ) {
    return {
      title: "Provider quota or billing issue",
      message: "A model provider rejected the request. Check the configured key, billing, and quota, then retry this job.",
      tone: "warning",
      canShowDetails: true,
    };
  }

  if (
    normalized.includes("filenotfounderror") ||
    hasAny(raw, [
      /no such file or directory/i,
      /final video not found/i,
      /output missing/i,
      /artifact.*missing/i,
      /missing .*video/i,
    ])
  ) {
    return {
      title: "Missing worker artifact",
      message: "The worker expected an intermediate video or report that was not created. Retry this job; if it repeats, open artifacts or delete it and queue a fresh variant.",
      tone: "danger",
      canShowDetails: true,
    };
  }

  if (hasAny(raw, [/failed to download/i, /instagram/i, /source .*missing/i, /source reel url/i])) {
    return {
      title: "Source video failed",
      message: "The worker could not fetch or read the source video. Upload the MP4 directly or retry with a fresh source URL.",
      tone: "danger",
      canShowDetails: true,
    };
  }

  if (
    hasAny(raw, [
      /unable to extract frame/i,
      /no filtered frames for output stream/i,
      /nothing was written into output file/i,
      /could not open encoder before eof/i,
      /frame extraction/i,
    ])
  ) {
    return {
      title: "Video frame extraction failed",
      message:
        "The worker could not read one of the sampled source frames. This usually means the source video duration metadata does not match its decodable frames.",
      tone: "danger",
      canShowDetails: true,
    };
  }

  if (hasAny(raw, [/timeout/i, /terminated/i, /aborted/i, /econnreset/i, /socket/i, /fetch failed/i])) {
    return {
      title: "Worker connection failed",
      message: "The render was interrupted by a timeout or local worker connection issue. Make sure the worker is still online, then retry.",
      tone: "warning",
      canShowDetails: true,
    };
  }

  return {
    title: "Render failed",
    message: squashWhitespace(raw).slice(0, 600) || "The worker failed. Retry the job or inspect artifacts for details.",
    tone: "danger",
    canShowDetails: raw.length > 600 || /traceback|runtimeerror|stderr/i.test(raw),
  };
}
