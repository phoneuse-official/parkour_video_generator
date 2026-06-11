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

  it("explains oversized provider requests before generic 429 quota handling", () => {
    const summary = summarizeRemixJobError(
      'heytoken:gemini HTTP 429: {"error":{"message":"request body exceeds 128 MB: request body too large","code":"read_request_body_failed"}}',
    );

    assert.equal(summary.title, "Provider request too large");
    assert.match(summary.message, /compressed review clip/i);
  });

  it("does not confuse frame extraction failures with worker connection failures", () => {
    const summary = summarizeRemixJobError(
      `RuntimeError: {"name":"single_director_plan_v1","stderr":"run_step_with_timeout failed: Unable to extract frame at 36.00s from upload.mp4. Nothing was written into output file."}`,
    );

    assert.equal(summary.title, "Video frame extraction failed");
    assert.match(summary.message, /duration metadata/i);
    assert.equal(summary.tone, "danger");
  });
});
