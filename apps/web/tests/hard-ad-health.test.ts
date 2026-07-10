import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyHardAdMediaHealth, probeHardAdMedia } from "@/lib/hardAdHealth";

describe("hard-ad media health", () => {
  it("probes only one byte and distinguishes missing media", async () => {
    const calls: RequestInit[] = [];
    const available = await probeHardAdMedia("/video", (async (_input, init) => {
      calls.push(init ?? {});
      return new Response("x", { status: 206 });
    }) as typeof fetch);
    const missing = await probeHardAdMedia("/missing", (async () =>
      new Response(null, { status: 404 })) as typeof fetch);

    assert.equal(available, "available");
    assert.equal(missing, "missing");
    assert.equal(new Headers(calls[0]?.headers).get("range"), "bytes=0-0");
  });

  it("fails enabled ads closed while preserving an explicit disabled state", async () => {
    const result = await applyHardAdMediaHealth([
      { id: "ok", enabled: true, videoUrl: "/ok" },
      { id: "gone", enabled: true, videoUrl: "/gone" },
      { id: "offline", enabled: true, videoUrl: "/offline" },
      { id: "disabled", enabled: false, videoUrl: "/disabled" },
    ], (value) => value, async (url) => {
      if (url === "/ok") return "available";
      if (url === "/gone") return "missing";
      return "unavailable";
    });

    assert.deepEqual(result.hardAds.map((ad) => [ad.id, ad.enabled]), [
      ["ok", true],
      ["gone", false],
      ["offline", false],
      ["disabled", false],
    ]);
    assert.deepEqual(result.healthById, {
      ok: "available",
      gone: "missing",
      offline: "unavailable",
      disabled: "disabled",
    });
  });

  it("preserves authoritative server media failures without probing the browser route", async () => {
    const probed: string[] = [];
    const result = await applyHardAdMediaHealth([
      { id: "server-missing", enabled: false, health: "missing" as const, videoUrl: "/missing" },
      { id: "server-invalid", enabled: false, health: "unavailable" as const, videoUrl: "/invalid" },
    ], (value) => value, async (url) => {
      probed.push(url);
      return "available";
    });

    assert.deepEqual(probed, []);
    assert.deepEqual(result.healthById, {
      "server-missing": "missing",
      "server-invalid": "unavailable",
    });
    assert.deepEqual(result.hardAds.map((ad) => ad.enabled), [false, false]);
  });
});
