import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { summarizeRemixJobError } from "@/lib/remixJobErrors";

describe("remix job error summaries", () => {
  it("turns missing worker-file traces into a short operator message", () => {
    const summary = summarizeRemixJobError(
      `RuntimeError: {"stderr":"FileNotFoundError: [Errno 2] No such file or directory: '/Users/me/parkourforge/services/video-worker/final_qa_v4/output.mp4'"}`,
    );

    assert.equal(summary.title, "Missing worker artifact");
    assert.match(summary.message, /retry/i);
    assert.doesNotMatch(summary.message, /\/Users\/me/);
    assert.doesNotMatch(summary.message, /Traceback|FileNotFoundError/);
    assert.equal(summary.canShowDetails, true);
  });

  it("separates provider quota failures from code failures", () => {
    const summary = summarizeRemixJobError(
      "google.api_core.exceptions.ResourceExhausted: 429 quota exceeded for gemini provider",
    );

    assert.equal(summary.title, "Provider quota or billing issue");
    assert.match(summary.message, /key|billing|quota/i);
  });
});
