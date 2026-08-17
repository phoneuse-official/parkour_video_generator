import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const panel = readFileSync(path.join(webRoot, "components/create/remix-video-panel.tsx"), "utf8");
const preview = readFileSync(path.join(webRoot, "components/create/remix-output-preview-dialog.tsx"), "utf8");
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

  it("allows every available Peter and makes hard ads optional", () => {
    assert.match(panel, /characters\.filter\(\(character\) => character\.slot === "right"\)/);
    assert.match(panel, /const \[hardAdId, setHardAdId\] = useState\(""\)/);
    assert.match(panel, /peterCharacters\.find\(\(character\) => character\.id === "peter_interviewcoder"\)/);
    assert.match(panel, /hardAdId: job\.hardAdId \|\| ""/);
    assert.doesNotMatch(panel, /hardAdId: job\.hardAdId \|\| hardAdId/);
    assert.match(panel, /hardAds\.filter\(\(ad\) => ad\.enabled\)/);
    assert.match(panel, /onClick=\{\(\) => setHardAdId\(""\)\}/);
    assert.match(panel, /t\("No Ad"\)/);
    assert.doesNotMatch(panel, /REQUIRED_REMIX_PETER_ID|isInterviewCoderHardAd/);
  });

  it("keeps the native video controls inside the preview dialog", () => {
    assert.match(preview, /absolute inset-x-0 top-0/);
    assert.match(preview, /relative grid h-full min-h-0/);
    assert.match(preview, /playsInline/);
    assert.doesNotMatch(preview, /max-h-\[calc\(92vh-73px\)\]/);
  });
});
