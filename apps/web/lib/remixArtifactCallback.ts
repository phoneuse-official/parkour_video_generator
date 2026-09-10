import { after } from "next/server";

import {
  syncRemixArtifactsFromJobs,
  type RemixWorkerJob,
} from "@/lib/remixArtifactSync";

/**
 * Keep the Worker completion callback fast while retaining the QA evidence
 * attached to that callback. The periodic bootstrap sweep cannot reconstruct
 * publishQa because it is intentionally derived from files at completion
 * time rather than persisted in the jobs table.
 */
export function scheduleRemixArtifactCallback(job: RemixWorkerJob): void {
  after(async () => {
    const summary = await syncRemixArtifactsFromJobs([job]);
    if (summary.errors.length > 0) {
      console.error("Remix artifact callback sync failed", {
        jobId: job.id,
        errors: summary.errors,
      });
    }
  });
}
