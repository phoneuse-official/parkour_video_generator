import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const panel = readFileSync(path.join(webRoot, "components/create/remix-video-panel.tsx"), "utf8");
const api = readFileSync(path.join(webRoot, "lib/videoWorkerApi.ts"), "utf8");
const fixEditor = readFileSync(path.join(webRoot, "../../services/video-worker/static/fix.js"), "utf8");

describe("Create Remix secure downloads", () => {
  it("uses signed Library links for preview/single download and bundles for groups", () => {
    assert.match(panel, /remixDownloadLinks/);
    assert.match(panel, /fetch\("\/api\/library\/bundles"/);
    assert.doesNotMatch(panel, /videoWorkerApi\.downloadJob\(/);
    assert.doesNotMatch(panel, /videoWorkerApi\.downloadJobBundle\(/);
  });

  it("keeps Fix Editor and fallback worker links same-origin", () => {
    assert.match(api, /`\/api\/worker\/fix\?job=/);
    assert.doesNotMatch(api, /PUBLIC_WORKER_ORIGIN[^\n]*\/fix/);
    assert.doesNotMatch(api, /publicDownload:\s*true/);
    assert.match(fixEditor, /\/api\/library\/remix-links/);
    assert.doesNotMatch(fixEditor, /video\.src\s*=\s*`\/api\/jobs/);
  });
});
