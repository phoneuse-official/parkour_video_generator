import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

describe("generate route scoped variant lock", () => {
  it("returns 409 for PATCH/PATCH and PATCH/POST conflicts before generated writes", async () => {
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-generate-route-lock-"));
    const generatedDir = path.join(testDir, "generated");
    const previous = {
      generatedDir: process.env.GENERATED_DIR,
      productionWorkerBaseUrl: process.env.PRODUCTION_WORKER_BASE_URL,
      workerProxyToken: process.env.WORKER_PROXY_TOKEN,
      operatorAuditLocal: process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL,
    };
    process.env.GENERATED_DIR = generatedDir;
    process.env.PRODUCTION_WORKER_BASE_URL = "";
    process.env.WORKER_PROXY_TOKEN = "route-lock-test-token";
    process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = "";

    try {
      const nonce = Date.now();
      const { acquireExclusiveGenerationLock } = await import(
        `../lib/exclusiveGenerationLock.ts?routeLock=${nonce}`
      );
      const segmentRoute = await import(
        `../app/api/generate/segment/route.ts?routeLock=${nonce}`
      );
      const generateRoute = await import(
        `../app/api/generate/route.ts?routeLock=${nonce}`
      );
      const scopedVariantId = "interviewcoder-lock-route";
      const owner = await acquireExclusiveGenerationLock({ scopedVariantId });
      assert.equal(owner.acquired, true);

      const headers = {
        "Content-Type": "application/json",
        "X-ParkourForge-Worker-Proxy-Token": "route-lock-test-token",
      };
      const script = "Stewie: My laptop has three tabs open while I look for one saved note.";
      const patchBody = {
        companyId: "interviewcoder",
        variantId: "lock-route",
        script,
        lineNumber: 1,
        replacementText: script,
        scriptMode: "technical_explainer",
      };
      const responses = await Promise.all([
        segmentRoute.PATCH(new Request("http://localhost/api/generate/segment", {
          method: "PATCH",
          headers,
          body: JSON.stringify(patchBody),
        })),
        segmentRoute.PATCH(new Request("http://localhost/api/generate/segment", {
          method: "PATCH",
          headers,
          body: JSON.stringify(patchBody),
        })),
        generateRoute.POST(new Request("http://localhost/api/generate", {
          method: "POST",
          headers,
          body: JSON.stringify({
            companyId: "interviewcoder",
            variantId: "lock-route",
            script,
            scriptMode: "technical_explainer",
          }),
        })),
      ]);

      for (const response of responses) {
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, "GENERATION_IN_PROGRESS");
      }
      await assert.rejects(access(path.join(generatedDir, "audio")));
      await assert.rejects(access(path.join(generatedDir, "props")));

      await owner.release();
      const missingProductionAuthority = await generateRoute.POST(new Request(
        "http://localhost/api/generate",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            companyId: "dapital",
            variantId: "missing-authority",
            script: "Stewie: My laptop froze while a crowded post filled the screen.",
            scriptMode: "soft_ad_short",
            enableBroll: true,
          }),
        },
      ));
      assert.equal(missingProductionAuthority.status, 422);
      assert.equal(
        (await missingProductionAuthority.json()).code,
        "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED",
      );

      const explicitLegacyAuthority = await generateRoute.POST(new Request(
        "http://localhost/api/generate",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            companyId: "dapital",
            variantId: "explicit-legacy-v1-authority",
            script,
            scriptMode: "soft_ad_short",
            enableBroll: true,
            qualityContract: {
              version: "golden-v1",
              companyId: "dapital",
              referenceId: "G01",
              scriptSha256: "legacy-script-hash",
              approved: true,
              errors: [],
              authoringPlanVersion: "dynamic-multi-ai-v1",
              lines: [{
                lineNumber: 1,
                spokenText: "My laptop has three tabs open while I look for one saved note.",
                expectation: "semantic",
                slot: "hook_graphic",
                visualIntent: "legacy hook",
                assetIds: ["legacy-hook"],
                allowAiConcept: false,
              }],
              authoringAnchors: [
                { slot: "hook_graphic", clipId: "legacy-hook", scene: "person reads phone", matchTerms: ["person", "reads", "phone"] },
                { slot: "concept_visual", clipId: "legacy-concept-a", scene: "analyst checks chart", matchTerms: ["analyst", "checks", "chart"] },
                { slot: "concept_visual", clipId: "legacy-concept-b", scene: "writer compares notes", matchTerms: ["writer", "compares", "notes"] },
              ],
            },
          }),
        },
      ));
      assert.equal(explicitLegacyAuthority.status, 422);
      assert.equal(
        (await explicitLegacyAuthority.json()).code,
        "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED",
        "the paid POST must reject explicit dynamic-multi-ai-v1 authority from current production",
      );

      const missingSegmentAuthority = await segmentRoute.PATCH(new Request(
        "http://localhost/api/generate/segment",
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            companyId: "dapital",
            variantId: "missing-segment-authority",
            script: "Stewie: My laptop froze while a crowded post filled the screen.",
            lineNumber: 1,
            replacementText: "Stewie: My laptop froze while a crowded post filled the screen.",
            scriptMode: "soft_ad_short",
          }),
        },
      ));
      assert.equal(missingSegmentAuthority.status, 422);
      assert.equal(
        (await missingSegmentAuthority.json()).code,
        "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED",
      );

      const segmentSource = await readFile(
        path.resolve(import.meta.dirname, "../app/api/generate/segment/route.ts"),
        "utf8",
      );
      const lockAcquire = segmentSource.indexOf("const generationLock = await acquireExclusiveGenerationLock");
      const lockAccepted = segmentSource.indexOf("if (!generationLock.acquired)", lockAcquire);
      const lockScope = segmentSource.indexOf("try {", lockAccepted);
      const propsSnapshot = segmentSource.indexOf("await readExistingRenderContext(propsPath)", lockScope);
      const propsWrite = segmentSource.indexOf("await writeGeneratedJsonAtomically(propsPath, patchedProps)", propsSnapshot);
      assert.ok(
        lockAcquire > 0 && lockAcquire < lockAccepted && lockAccepted < lockScope &&
        lockScope < propsSnapshot && propsSnapshot < propsWrite,
        "PATCH must snapshot background/style after owning the variant lock and before replacing props",
      );
    } finally {
      if (previous.generatedDir === undefined) delete process.env.GENERATED_DIR;
      else process.env.GENERATED_DIR = previous.generatedDir;
      if (previous.productionWorkerBaseUrl === undefined) delete process.env.PRODUCTION_WORKER_BASE_URL;
      else process.env.PRODUCTION_WORKER_BASE_URL = previous.productionWorkerBaseUrl;
      if (previous.workerProxyToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
      else process.env.WORKER_PROXY_TOKEN = previous.workerProxyToken;
      if (previous.operatorAuditLocal === undefined) delete process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL;
      else process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL = previous.operatorAuditLocal;
      await rm(testDir, { recursive: true, force: true });
    }
  });
});
