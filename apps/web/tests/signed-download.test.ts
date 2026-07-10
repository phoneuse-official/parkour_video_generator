import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { signedDownloadQuery, verifySignedDownload } from "../lib/signedDownload";

const original = process.env.ARTIFACT_DOWNLOAD_SECRET;
const originalWorkerToken = process.env.WORKER_PROXY_TOKEN;

afterEach(() => {
  if (original === undefined) delete process.env.ARTIFACT_DOWNLOAD_SECRET;
  else process.env.ARTIFACT_DOWNLOAD_SECRET = original;
  if (originalWorkerToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
  else process.env.WORKER_PROXY_TOKEN = originalWorkerToken;
});

describe("signed artifact downloads", () => {
  it("accepts the exact path before expiry and rejects tampering", async () => {
    process.env.ARTIFACT_DOWNLOAD_SECRET = "download-secret-that-is-long-enough-for-hmac";
    const pathname = "/api/library/file/artifact/production%3Aone";
    const query = await signedDownloadQuery(pathname, 120);
    assert.equal(await verifySignedDownload(pathname, String(query.expires), query.sig), true);
    assert.equal(await verifySignedDownload(`${pathname}x`, String(query.expires), query.sig), false);
    assert.equal(await verifySignedDownload(pathname, String(query.expires), `${query.sig}x`), false);
  });

  it("fails closed without a signing secret", async () => {
    delete process.env.ARTIFACT_DOWNLOAD_SECRET;
    delete process.env.WORKER_PROXY_TOKEN;
    await assert.rejects(() => signedDownloadQuery("/api/library/file/a"), /required/);
  });
});
