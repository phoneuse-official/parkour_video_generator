import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("Studio B-roll workflow APIs", () => {
  it("plans editable visual slots from the current script", async () => {
    const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const route = await import(`../app/api/studio/broll/plan/route.ts?studioBrollPlan=${Date.now()}`);
    try {
      const response = await route.POST(
        new Request("http://localhost/api/studio/broll/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            script: [
              "Stewie: This GitHub repo is the actual proof.",
              "Peter: Wait, that screenshot makes it look real.",
            ].join("\n"),
          }),
        }),
      );

      assert.equal(response.status, 200);
      const payload = (await response.json()) as {
        planSource?: string;
        slots?: Array<{
          lineNumber: number;
          query: string;
          preferredTypes: string[];
          candidates: unknown[];
        }>;
      };
      assert.equal(payload.slots?.length, 2);
      assert.equal(payload.planSource, "rules");
      assert.equal(payload.slots?.[0]?.lineNumber, 1);
      assert.match(payload.slots?.[0]?.query ?? "", /GitHub repo/i);
      assert.ok(payload.slots?.[0]?.preferredTypes.includes("proof"));
      assert.deepEqual(payload.slots?.[0]?.candidates, []);
    } finally {
      if (originalAnthropicKey) {
        process.env.ANTHROPIC_API_KEY = originalAnthropicKey;
      }
    }
  });

  it("returns a proof receipt candidate for the original source URL", async () => {
    const route = await import(`../app/api/studio/broll/search/route.ts?studioBrollSearch=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "proof",
          query: "official pricing screenshot",
          sourceUrl: "https://github.com/example/repo",
        }),
      }),
    );

    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      candidates?: Array<{
        type: string;
        title: string;
        url: string;
        sourceUrl?: string;
        aiGenerated: boolean;
      }>;
    };
    const receipt = payload.candidates?.find((candidate) => candidate.title === "Original source link");
    assert.equal(receipt?.type, "proof");
    assert.equal(receipt?.sourceUrl, "https://github.com/example/repo");
    assert.equal(receipt?.aiGenerated, false);
    assert.match(receipt?.url ?? "", /^card:\/\//);
  });

  it("can prefill planned slots with first-pass B-roll candidates", async () => {
    const route = await import(`../app/api/studio/broll/plan/route.ts?studioBrollPrefill=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script: "Stewie: This official GitHub page is the receipt.",
          includeCandidates: true,
          sourceUrl: "https://github.com/example/repo",
        }),
      }),
    );

    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      slots?: Array<{
        selectedCandidateId?: string;
        candidates: Array<{
          title: string;
          type: string;
          sourceUrl?: string;
        }>;
      }>;
    };
    assert.equal(payload.slots?.length, 1);
    assert.ok(payload.slots?.[0]?.selectedCandidateId);
    assert.ok(
      payload.slots?.[0]?.candidates.some(
        (candidate) =>
          candidate.type === "proof" &&
          candidate.title === "Original source link" &&
          candidate.sourceUrl === "https://github.com/example/repo",
      ),
    );
  });

  it("rejects unsupported candidate search modes", async () => {
    const route = await import(`../app/api/studio/broll/search/route.ts?studioBrollInvalid=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "stock",
          query: "pricing proof",
        }),
      }),
    );

    assert.equal(response.status, 400);
  });
});
