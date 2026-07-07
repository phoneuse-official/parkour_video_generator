import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("discovery API routes", () => {
  it("does not start a discovery scan when the POST body is malformed JSON", async () => {
    const route = await import(`../app/api/discovery/scan/route.ts?invalid=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/discovery/scan", {
        method: "POST",
        body: "{not-json",
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /valid JSON/i);
  });

  it("rejects an unknown companyId before starting a discovery scan", async () => {
    const route = await import(`../app/api/discovery/scan/route.ts?company=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/discovery/scan", {
        method: "POST",
        body: JSON.stringify({ companyId: "unknown-brand" }),
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /companyId must be one of/i);
  });

  it("rejects paused companies before starting a discovery scan", async () => {
    const route = await import(`../app/api/discovery/scan/route.ts?paused=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/discovery/scan", {
        method: "POST",
        body: JSON.stringify({ companyId: "luel" }),
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /active production companies/i);
    assert.match(payload.error, /luel/i);
  });

  it("does not start auto-produce work when the POST body is malformed JSON", async () => {
    const route = await import(`../app/api/discovery/auto-produce/route.ts?invalid=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/discovery/auto-produce", {
        method: "POST",
        body: "{not-json",
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /valid JSON/i);
  });

  it("rejects paused companies before starting auto-produce work", async () => {
    const route = await import(`../app/api/discovery/auto-produce/route.ts?paused=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/discovery/auto-produce", {
        method: "POST",
        body: JSON.stringify({ companyId: "kled" }),
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /active production companies/i);
    assert.match(payload.error, /kled/i);
  });
});
