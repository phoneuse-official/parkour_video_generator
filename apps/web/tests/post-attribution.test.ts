import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyAttribution,
  buildAttributionPatchRequest,
  buildAutoAttributionPatch,
  buildCandidatePostsUrl,
  candidateDistance,
  candidatePostsFetchLimit,
  downloadThumbnail,
  emptyAttributionState,
  evaluateMatch,
  filterCandidatesForPost,
  hammingDistanceHex,
  isPostInCooldown,
  isPrivateAddress,
  mapFeatureRowToCandidate,
  mapSocialPostRow,
  parseAccountWorkspaceMap,
  pruneAttributionState,
  resolveAttributionConfig,
  runAttributionSweep,
  validateThumbnailUrl,
  type ArtifactHashCandidate,
  type AttributionAuditEntry,
  type AttributionConfig,
  type AttributionSweepState,
  type HostLookup,
} from "@/lib/postAttribution";
import type { SupabaseTarget } from "@/lib/forgeFeatureSync";

const TARGET: SupabaseTarget = { url: "https://supabase.example", serviceRoleKey: "service-key" };

const ZEROS = "0000000000000000";
const ONES = "ffffffffffffffff";

/** Hex hash whose hamming distance from ZEROS is exactly `bits`. */
function hashAtDistance(bits: number): string {
  const nibbles: string[] = [];
  let remaining = bits;
  for (let index = 0; index < 16; index += 1) {
    const take = Math.min(4, remaining);
    remaining -= take;
    nibbles.push(((1 << take) - 1).toString(16));
  }
  return nibbles.reverse().join("");
}

function candidate(overrides: Partial<ArtifactHashCandidate> & { filename: string }): ArtifactHashCandidate {
  return {
    artifactId: null,
    workspace: null,
    createdAt: null,
    createdAtIsSyncTime: false,
    phash: null,
    phashCoverHex: null,
    ...overrides,
  };
}

/** SSRF-guard stub: resolves every hostname to a public address so the
 * download path under test is reachable with a mock fetch. */
const PUBLIC_LOOKUP: HostLookup = async () => [{ address: "93.184.216.34" }];

function imageResponse(body: Buffer, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(new Uint8Array(body), {
    status,
    headers: { "content-type": "image/jpeg", ...headers },
  });
}

function config(overrides: Partial<AttributionConfig> = {}): AttributionConfig {
  return {
    ...resolveAttributionConfig({ PARKOURFORGE_AUTO_ATTRIBUTION: "1" }),
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("hammingDistanceHex", () => {
  it("computes exact bit distances", () => {
    assert.equal(hammingDistanceHex(ZEROS, ZEROS), 0);
    assert.equal(hammingDistanceHex(ZEROS, ONES), 64);
    assert.equal(hammingDistanceHex(ZEROS, hashAtDistance(5)), 5);
  });

  it("is tolerant of case and whitespace", () => {
    assert.equal(hammingDistanceHex(" FFFFFFFFFFFFFFFF ", ONES), 0);
  });

  it("returns Infinity for malformed hashes so they can never win", () => {
    assert.equal(hammingDistanceHex("not-a-hash", ZEROS), Number.POSITIVE_INFINITY);
    assert.equal(hammingDistanceHex(null, ZEROS), Number.POSITIVE_INFINITY);
    assert.equal(hammingDistanceHex(ZEROS, "0000"), Number.POSITIVE_INFINITY);
  });
});

describe("resolveAttributionConfig", () => {
  it("is disabled by default with the documented defaults", () => {
    const resolved = resolveAttributionConfig({});
    assert.equal(resolved.enabled, false);
    assert.equal(resolved.windowDays, 14);
    assert.equal(resolved.maxDistance, 10);
    assert.equal(resolved.minMargin, 6);
    assert.equal(resolved.maxPostsPerRun, 25);
    assert.equal(resolved.thumbnailMaxBytes, 5 * 1024 * 1024);
    assert.equal(resolved.thumbnailTimeoutMs, 10_000);
    assert.deepEqual(resolved.accountWorkspaceMap, {});
    assert.equal(resolved.retryCooldownMinutes, 360);
    assert.equal(resolved.statePath, "/data/parkourforge/runtime/logs/auto-attribution-state.json");
  });

  it("honors the cooldown/state overrides", () => {
    const resolved = resolveAttributionConfig({
      PARKOURFORGE_ATTRIBUTION_RETRY_COOLDOWN_MINUTES: "90",
      PARKOURFORGE_ATTRIBUTION_STATE_PATH: "/tmp/state.json",
    });
    assert.equal(resolved.retryCooldownMinutes, 90);
    assert.equal(resolved.statePath, "/tmp/state.json");
  });

  it("only the literal '1' enables the flag", () => {
    assert.equal(resolveAttributionConfig({ PARKOURFORGE_AUTO_ATTRIBUTION: "1" }).enabled, true);
    assert.equal(resolveAttributionConfig({ PARKOURFORGE_AUTO_ATTRIBUTION: "true" }).enabled, false);
    assert.equal(resolveAttributionConfig({ PARKOURFORGE_AUTO_ATTRIBUTION: "0" }).enabled, false);
  });

  it("honors env overrides and ignores garbage numbers", () => {
    const resolved = resolveAttributionConfig({
      PARKOURFORGE_ATTRIBUTION_WINDOW_DAYS: "7",
      PARKOURFORGE_ATTRIBUTION_MAX_DISTANCE: "4",
      PARKOURFORGE_ATTRIBUTION_MIN_MARGIN: "8",
      PARKOURFORGE_ATTRIBUTION_MAX_POSTS: "nope",
    });
    assert.equal(resolved.windowDays, 7);
    assert.equal(resolved.maxDistance, 4);
    assert.equal(resolved.minMargin, 8);
    assert.equal(resolved.maxPostsPerRun, 25);
  });

  it("parses the account map and degrades malformed JSON to empty", () => {
    assert.deepEqual(
      parseAccountWorkspaceMap('{"acct-1": "Dapital", "acct-2": "cluely", "": "x", "acct-3": 7}'),
      { "acct-1": "dapital", "acct-2": "cluely" },
    );
    assert.deepEqual(parseAccountWorkspaceMap("{broken"), {});
    assert.deepEqual(parseAccountWorkspaceMap('["not","a","map"]'), {});
  });
});

describe("row mapping", () => {
  it("maps social post rows and drops rows without id/thumbnail", () => {
    const mapped = mapSocialPostRow({
      id: "post-1",
      platform: "instagram",
      thumbnail_url: "https://cdn.example/t.jpg",
      posted_at: "2026-07-20T00:00:00Z",
      account_id: 42,
    });
    assert.deepEqual(mapped, {
      id: "post-1",
      platform: "instagram",
      thumbnailUrl: "https://cdn.example/t.jpg",
      postedAt: "2026-07-20T00:00:00Z",
      accountId: "42",
    });
    assert.equal(mapSocialPostRow({ id: "post-2", thumbnail_url: null }), null);
  });

  it("maps feature rows, requiring at least one hash", () => {
    const mapped = mapFeatureRowToCandidate({
      artifact_filename: "vid-a.mp4",
      company_id: "Dapital",
      created_at: "2026-07-01T00:00:00Z",
      features: { phash: ZEROS, phashCoverHex: ONES, artifact_id: "art-1" },
    });
    assert.deepEqual(mapped, {
      filename: "vid-a.mp4",
      artifactId: "art-1",
      workspace: "dapital",
      createdAt: "2026-07-01T00:00:00Z",
      createdAtIsSyncTime: true,
      phash: ZEROS,
      phashCoverHex: ONES,
    });
    assert.equal(mapFeatureRowToCandidate({ artifact_filename: "vid-b.mp4", features: {} }), null);
    assert.equal(mapFeatureRowToCandidate({ features: { phash: ZEROS } }), null);
  });

  it("prefers features.artifact_created_at (render time) over the sync row created_at", () => {
    const mapped = mapFeatureRowToCandidate({
      artifact_filename: "vid.mp4",
      created_at: "2026-07-29T00:00:00Z", // sync export time (later)
      features: { phash: ZEROS, artifact_created_at: "2026-07-28T04:00:00Z" },
    });
    assert.equal(mapped?.createdAt, "2026-07-28T04:00:00Z");
    assert.equal(mapped?.createdAtIsSyncTime, false);
  });

  it("prefers features.brand over the company_id column for workspace", () => {
    const mapped = mapFeatureRowToCandidate({
      artifact_filename: "vid.mp4",
      company_id: "dapital",
      features: { phash: ZEROS, brand: "Cluely" },
    });
    assert.equal(mapped?.workspace, "cluely");
  });
});

describe("filterCandidatesForPost", () => {
  const pool = [
    candidate({ filename: "d.mp4", workspace: "dapital", phash: ZEROS }),
    candidate({ filename: "c.mp4", workspace: "cluely", phash: ZEROS }),
    candidate({ filename: "u.mp4", workspace: null, phash: ZEROS }),
  ];

  it("restricts a mapped account to STRICT workspace matches only (regression: external review P1)", () => {
    // Workspace-null rows must NOT stay in scope for a brand-mapped post: an
    // unlabeled artifact of the other brand matching here would write a
    // permanent cross-brand attribution into the immutable column.
    const filtered = filterCandidatesForPost({ accountId: "acct-1" }, pool, { "acct-1": "dapital" });
    assert.deepEqual(filtered.map((c) => c.filename), ["d.mp4"]);
  });

  it("workspace-null rows are candidates ONLY for unmapped accounts", () => {
    const mapped = filterCandidatesForPost({ accountId: "acct-1" }, pool, { "acct-1": "dapital" });
    assert.equal(mapped.some((c) => c.workspace === null), false);
    const unmapped = filterCandidatesForPost({ accountId: "unknown" }, pool, { "acct-1": "dapital" });
    assert.equal(unmapped.some((c) => c.workspace === null), true);
  });

  it("matches against all rows when the account is not derivable", () => {
    assert.equal(filterCandidatesForPost({ accountId: "unknown" }, pool, { "acct-1": "dapital" }).length, 3);
    assert.equal(filterCandidatesForPost({ accountId: null }, pool, { "acct-1": "dapital" }).length, 3);
  });
});

describe("evaluateMatch (confidence gate)", () => {
  const gate = { maxDistance: 10, minMargin: 6 };

  it("accepts when distance, margin, and temporal gates all pass", () => {
    const result = evaluateMatch("2026-07-20", null, [], gate);
    assert.equal(result.decision, "rejected"); // guard: empty pool first
    const accepted = evaluateMatch(ZEROS, "2026-07-20T00:00:00Z", [
      candidate({ filename: "win.mp4", artifactId: "art-1", phash: hashAtDistance(3), createdAt: "2026-07-10T00:00:00Z" }),
      candidate({ filename: "far.mp4", phash: hashAtDistance(20) }),
    ], gate);
    assert.deepEqual(accepted, {
      decision: "accepted",
      filename: "win.mp4",
      artifactId: "art-1",
      bestDistance: 3,
      secondBestDistance: 20,
    });
  });

  it("rejects when the best distance exceeds the threshold", () => {
    const result = evaluateMatch(ZEROS, null, [
      candidate({ filename: "a.mp4", phash: hashAtDistance(11) }),
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "distance_above_threshold");
  });

  it("rejects when the margin over the second-best distinct basename is too small", () => {
    const result = evaluateMatch(ZEROS, null, [
      candidate({ filename: "a.mp4", phash: hashAtDistance(2) }),
      candidate({ filename: "b.mp4", phash: hashAtDistance(6) }), // margin 4 < 6
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "margin_too_small");
    assert.equal(result.decision === "rejected" && result.bestDistance, 2);
    assert.equal(result.decision === "rejected" && result.secondBestDistance, 6);
  });

  it("margin only counts DISTINCT basenames — duplicate rows for the winner are ignored", () => {
    const result = evaluateMatch(ZEROS, "2026-07-20T00:00:00Z", [
      candidate({ filename: "a.mp4", phash: hashAtDistance(2), createdAt: "2026-07-01T00:00:00Z" }),
      // Same basename, must not kill the margin.
      candidate({ filename: "a.mp4", phash: hashAtDistance(3), createdAt: "2026-07-01T00:00:00Z" }),
      candidate({ filename: "b.mp4", phash: hashAtDistance(20) }),
    ], gate);
    assert.equal(result.decision, "accepted");
    assert.equal(result.decision === "accepted" && result.secondBestDistance, 20);
  });

  it("REJECTS a lone candidate — zero disambiguation evidence under partial coverage", () => {
    // The margin gate would be silently skipped: during the sweep backfill the
    // hash set is a small subset of the library, so a lone near match is very
    // possibly the WRONG artifact and original_video_filename is immutable.
    const result = evaluateMatch(ZEROS, null, [
      candidate({ filename: "only.mp4", phash: hashAtDistance(1) }),
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "single_candidate");
    assert.equal(result.decision === "rejected" && result.secondBestDistance, null);
  });

  it("malformed-hash rows do not count as disambiguation evidence", () => {
    const result = evaluateMatch(ZEROS, null, [
      candidate({ filename: "only.mp4", phash: hashAtDistance(1) }),
      candidate({ filename: "broken.mp4", phash: "garbage" }),
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "single_candidate");
  });

  it("takes the better of phash and phashCoverHex", () => {
    const cand = candidate({
      filename: "cover.mp4",
      phash: hashAtDistance(30),
      phashCoverHex: hashAtDistance(1),
      createdAt: "2026-07-01T00:00:00Z",
    });
    assert.equal(candidateDistance(ZEROS, cand), 1);
    const result = evaluateMatch(ZEROS, "2026-07-20T00:00:00Z", [
      cand,
      candidate({ filename: "far.mp4", phash: hashAtDistance(40) }),
    ], gate);
    assert.equal(result.decision, "accepted");
    assert.equal(result.decision === "accepted" && result.bestDistance, 1);
  });

  it("rejects posts published before the artifact existed (render-time signal, no slack)", () => {
    const result = evaluateMatch(ZEROS, "2026-06-01T00:00:00Z", [
      candidate({ filename: "later.mp4", phash: hashAtDistance(1), createdAt: "2026-07-01T00:00:00Z" }),
      candidate({ filename: "far.mp4", phash: hashAtDistance(40) }),
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "posted_before_artifact");
  });

  it("applies 48h slack when the age signal is the sync export time", () => {
    // Render -> post-same-day is the normal cadence, but the feature row is
    // only created when the sync cursor reaches the artifact — a day later.
    const dayEarlier = evaluateMatch(ZEROS, "2026-07-28T06:00:00Z", [
      candidate({
        filename: "vid.mp4",
        phash: hashAtDistance(1),
        createdAt: "2026-07-29T00:00:00Z",
        createdAtIsSyncTime: true,
      }),
      candidate({ filename: "far.mp4", phash: hashAtDistance(40) }),
    ], gate);
    assert.equal(dayEarlier.decision, "accepted");

    const wayEarlier = evaluateMatch(ZEROS, "2026-07-20T00:00:00Z", [
      candidate({
        filename: "vid.mp4",
        phash: hashAtDistance(1),
        createdAt: "2026-07-29T00:00:00Z",
        createdAtIsSyncTime: true,
      }),
      candidate({ filename: "far.mp4", phash: hashAtDistance(40) }),
    ], gate);
    assert.equal(wayEarlier.decision, "rejected");
    assert.equal(wayEarlier.decision === "rejected" && wayEarlier.reason, "posted_before_artifact");
  });

  it("FAILS CLOSED when either timestamp is missing or unparseable (regression: external review P1)", () => {
    // The temporal gate is evidence, not decoration: an unverifiable
    // causality check must reject — the write target is immutable-once-set.
    const winner = { filename: "win.mp4", phash: hashAtDistance(1) };
    const far = candidate({ filename: "far.mp4", phash: hashAtDistance(40) });
    const cases: Array<{ postedAt: string | null; createdAt: string | null }> = [
      { postedAt: null, createdAt: "2026-07-01T00:00:00Z" }, // missing posted_at
      { postedAt: "not-a-date", createdAt: "2026-07-01T00:00:00Z" }, // unparseable posted_at
      { postedAt: "2026-07-20T00:00:00Z", createdAt: null }, // missing artifact_created_at
      { postedAt: "2026-07-20T00:00:00Z", createdAt: "yesterday-ish" }, // unparseable created_at
      { postedAt: null, createdAt: null }, // both missing
    ];
    for (const { postedAt, createdAt } of cases) {
      const result = evaluateMatch(ZEROS, postedAt, [
        candidate({ ...winner, createdAt }),
        far,
      ], gate);
      assert.equal(result.decision, "rejected", JSON.stringify({ postedAt, createdAt }));
      assert.equal(
        result.decision === "rejected" && result.reason,
        "temporal_signal_missing",
        JSON.stringify({ postedAt, createdAt }),
      );
    }
    // Control: the same pool with BOTH timestamps valid accepts.
    const control = evaluateMatch(ZEROS, "2026-07-20T00:00:00Z", [
      candidate({ ...winner, createdAt: "2026-07-01T00:00:00Z" }),
      far,
    ], gate);
    assert.equal(control.decision, "accepted");
  });

  it("reports no_candidates when every hash is malformed or the pool is empty", () => {
    const result = evaluateMatch(ZEROS, null, [
      candidate({ filename: "bad.mp4", phash: "garbage" }),
    ], gate);
    assert.equal(result.decision, "rejected");
    assert.equal(result.decision === "rejected" && result.reason, "no_candidates");
  });
});

describe("buildAttributionPatchRequest (PATCH payload shape)", () => {
  it("targets the post id AND the is.null predicate with the exact one-key payload", () => {
    const request = buildAttributionPatchRequest(TARGET, "post-9", "vid-a.mp4");
    assert.equal(
      request.url,
      "https://supabase.example/rest/v1/enterprise_social_posts?id=eq.post-9&original_video_filename=is.null",
    );
    assert.equal(request.init.method, "PATCH");
    const payload = JSON.parse(request.init.body) as Record<string, unknown>;
    assert.deepEqual(payload, { original_video_filename: "vid-a.mp4" });
    assert.deepEqual(Object.keys(payload), ["original_video_filename"]);
    assert.equal(request.init.headers.apikey, "service-key");
    assert.equal(request.init.headers.Authorization, "Bearer service-key");
    assert.equal(request.init.headers.Prefer, "return=representation");
  });
});

describe("buildAutoAttributionPatch", () => {
  it("wraps the audit fields under the autoAttribution features key (matcher RPC + sync contract)", () => {
    const patch = buildAutoAttributionPatch({
      postId: "post-7",
      platform: "instagram",
      artifactFilename: "vid-a.mp4",
      artifactId: "art-1",
      distance: 3,
      matchedAt: "2026-07-29T00:00:00Z",
    });
    assert.deepEqual(patch, {
      autoAttribution: {
        postId: "post-7",
        platform: "instagram",
        distance: 3,
        matchedAt: "2026-07-29T00:00:00Z",
      },
    });
  });
});

describe("applyAttribution", () => {
  it("reports written when the PATCH updates a row", async () => {
    const result = await applyAttribution(TARGET, "p1", "vid.mp4", async () => jsonResponse([{ id: "p1" }]));
    assert.deepEqual(result, { outcome: "written" });
  });

  it("reports already_attributed when the is.null predicate matches no rows", async () => {
    const result = await applyAttribution(TARGET, "p1", "vid.mp4", async () => jsonResponse([]));
    assert.deepEqual(result, { outcome: "already_attributed" });
  });

  it("reports failed on HTTP errors and thrown fetches without throwing", async () => {
    const httpFail = await applyAttribution(TARGET, "p1", "vid.mp4", async () => jsonResponse({ message: "boom" }, 500));
    assert.equal(httpFail.outcome, "failed");
    const netFail = await applyAttribution(TARGET, "p1", "vid.mp4", async () => {
      throw new Error("ECONNREFUSED");
    });
    assert.equal(netFail.outcome, "failed");
  });
});

describe("downloadThumbnail (failure tolerance + SSRF/memory hardening)", () => {
  const options = (fetchImpl: typeof fetch, lookupImpl: HostLookup = PUBLIC_LOOKUP) =>
    ({ maxBytes: 100, timeoutMs: 1000, fetchImpl, lookupImpl });

  it("returns bytes on success", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () => imageResponse(Buffer.from("jpegbytes"))));
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.bytes.toString("utf8"), "jpegbytes");
  });

  it("skips on non-2xx", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () => new Response("nope", { status: 404 })));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /HTTP 404/);
  });

  it("skips when content-length exceeds the cap without reading the body", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () =>
      imageResponse(Buffer.from("x"), { "content-length": "9999999" })));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /content-length/);
  });

  it("caps the STREAMED body even without a content-length header", async () => {
    // A hostile server can omit/falsify content-length (chunked encoding) and
    // push unbounded bytes; the incremental read must abort at the cap.
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64));
      },
    });
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () =>
      new Response(endless, { status: 200, headers: { "content-type": "image/jpeg" } })));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /exceeds/);
  });

  it("skips when the actual body exceeds the cap", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () => imageResponse(Buffer.alloc(101))));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /exceeds/);
  });

  it("skips on thrown network errors instead of propagating", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () => {
      throw new Error("timeout");
    }));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /timeout/);
  });

  it("skips empty bodies", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () => imageResponse(Buffer.alloc(0))));
    assert.equal(result.ok, false);
  });

  it("rejects non-image content types before touching the bytes", async () => {
    const result = await downloadThumbnail("https://cdn.example/t.jpg", options(async () =>
      new Response(Buffer.from("<html>"), { status: 200, headers: { "content-type": "text/html" } })));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /content-type/);
  });

  it("rejects non-http(s) schemes and credentialed URLs without fetching", async () => {
    let fetched = 0;
    const spy = (async () => {
      fetched += 1;
      return imageResponse(Buffer.from("x"));
    }) as typeof fetch;
    assert.equal((await downloadThumbnail("file:///etc/passwd", options(spy))).ok, false);
    assert.equal((await downloadThumbnail("ftp://cdn.example/t.jpg", options(spy))).ok, false);
    assert.equal((await downloadThumbnail("https://user:pass@cdn.example/t.jpg", options(spy))).ok, false);
    assert.equal(fetched, 0);
  });

  it("rejects private/link-local/loopback targets (literal and DNS-resolved)", async () => {
    let fetched = 0;
    const spy = (async () => {
      fetched += 1;
      return imageResponse(Buffer.from("x"));
    }) as typeof fetch;
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:3000/api/generate",
      "http://10.0.0.5/x.jpg",
      "http://192.168.1.1/x.jpg",
      "http://[::1]/x.jpg",
      "http://localhost/x.jpg",
    ]) {
      const result = await downloadThumbnail(url, options(spy));
      assert.equal(result.ok, false, url);
    }
    // Public-looking hostname that RESOLVES to a private address.
    const rebound = await downloadThumbnail(
      "https://evil.example/x.jpg",
      options(spy, async () => [{ address: "10.1.2.3" }]),
    );
    assert.equal(rebound.ok, false);
    assert.match(rebound.ok ? "" : rebound.reason, /non-public/);
    assert.equal(fetched, 0);
  });

  it("follows redirects manually, re-validating every hop", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("start")) {
        return new Response(null, { status: 302, headers: { location: "https://cdn2.example/real.jpg" } });
      }
      return imageResponse(Buffer.from("jpegbytes"));
    }) as typeof fetch;
    const okResult = await downloadThumbnail("https://cdn.example/start.jpg", options(fetchImpl));
    assert.equal(okResult.ok, true);
    assert.deepEqual(calls, ["https://cdn.example/start.jpg", "https://cdn2.example/real.jpg"]);

    // Redirecting to a private target must be refused at the hop.
    const evil = (async (input: RequestInfo | URL) => {
      if (String(input).includes("start")) {
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/creds" } });
      }
      throw new Error("must not fetch the private hop");
    }) as typeof fetch;
    const evilResult = await downloadThumbnail("https://cdn.example/start.jpg", options(evil));
    assert.equal(evilResult.ok, false);
    assert.match(evilResult.ok ? "" : evilResult.reason, /not public/);
  });

  it("gives up after too many redirects", async () => {
    const loop = (async () =>
      new Response(null, { status: 302, headers: { location: "https://cdn.example/again.jpg" } })
    ) as typeof fetch;
    const result = await downloadThumbnail("https://cdn.example/start.jpg", options(loop));
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.reason, /redirects/);
  });
});

describe("isPrivateAddress", () => {
  it("classifies the important ranges", () => {
    for (const addr of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.0.1", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1"]) {
      assert.equal(isPrivateAddress(addr), true, addr);
    }
    for (const addr of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::6810:84e5"]) {
      assert.equal(isPrivateAddress(addr), false, addr);
    }
    assert.equal(isPrivateAddress("not-an-ip"), true);
  });

  it("validateThumbnailUrl surfaces lookup failures as rejections", async () => {
    const reason = await validateThumbnailUrl("https://gone.example/x.jpg", async () => {
      throw new Error("ENOTFOUND");
    });
    assert.match(reason ?? "", /did not resolve/);
  });
});

describe("buildCandidatePostsUrl", () => {
  it("filters unattributed posts with thumbnails inside the window, overscanned past the run cap", () => {
    const url = buildCandidatePostsUrl(TARGET, config({ windowDays: 14, maxPostsPerRun: 25 }), new Date("2026-07-29T00:00:00Z"));
    assert.match(url, /original_video_filename=is\.null/);
    assert.match(url, /thumbnail_url=not\.is\.null/);
    assert.match(url, /posted_at=gte\.2026-07-15T00%3A00%3A00\.000Z/);
    // Overscan: cooled-down posts are skipped locally, so the fetch pulls
    // extra rows to let older posts claim the freed slots.
    assert.match(url, /limit=100/);
    assert.doesNotMatch(url, /raw_payload/);
    assert.equal(candidatePostsFetchLimit(25), 100);
    assert.equal(candidatePostsFetchLimit(60), 200); // capped
  });
});

describe("attribution state (negative cache)", () => {
  it("cooldown gates by recency and prune drops window-expired entries", () => {
    const now = new Date("2026-07-29T12:00:00Z");
    const state: AttributionSweepState = {
      version: 1,
      lastTriedAt: {
        "post-recent": "2026-07-29T10:00:00Z", // 2h ago
        "post-old": "2026-07-28T00:00:00Z", // 36h ago
        "post-ancient": "2026-07-01T00:00:00Z", // outside window+2d
      },
    };
    assert.equal(isPostInCooldown(state, "post-recent", now, 360), true);
    assert.equal(isPostInCooldown(state, "post-old", now, 360), false);
    assert.equal(isPostInCooldown(state, "post-unknown", now, 360), false);
    const pruned = pruneAttributionState(state, now, 14);
    assert.deepEqual(Object.keys(pruned.lastTriedAt).sort(), ["post-old", "post-recent"]);
  });
});

describe("runAttributionSweep", () => {
  const FEATURE_ROWS = [
    {
      artifact_filename: "vid-a.mp4",
      company_id: "dapital",
      created_at: "2026-07-01T00:00:00Z",
      features: { phash: ZEROS, artifact_id: "art-1" },
    },
    {
      artifact_filename: "vid-b.mp4",
      company_id: "dapital",
      created_at: "2026-07-01T00:00:00Z",
      features: { phash: ONES, artifact_id: "art-2" },
    },
  ];

  function makeSweepFetch(posts: Record<string, unknown>[], overrides: {
    onThumbnail?: (url: string) => Promise<Response>;
    onPatch?: (url: string, init?: RequestInit) => Promise<Response>;
    onPosts?: () => Promise<Response>;
  } = {}) {
    const patchCalls: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        patchCalls.push({ url, body: String(init.body) });
        if (overrides.onPatch) return overrides.onPatch(url, init);
        return jsonResponse([{ id: "updated" }]);
      }
      if (url.includes("/rest/v1/enterprise_social_posts")) {
        if (overrides.onPosts) return overrides.onPosts();
        return jsonResponse(posts);
      }
      if (url.includes("/rest/v1/forge_artifact_features")) return jsonResponse(FEATURE_ROWS);
      if (overrides.onThumbnail) return overrides.onThumbnail(url);
      return imageResponse(Buffer.from("thumb-bytes"));
    }) as typeof fetch;
    return { fetchImpl, patchCalls };
  }

  const POSTS = [
    { id: "post-1", platform: "instagram", thumbnail_url: "https://cdn.example/1.jpg", posted_at: "2026-07-20T00:00:00Z", account_id: "acct-1" },
    { id: "post-2", platform: "tiktok", thumbnail_url: "https://cdn.example/2.jpg", posted_at: "2026-07-21T00:00:00Z", account_id: "acct-1" },
  ];

  it("attributes matches, tolerates per-post thumbnail failures, stamps and audits", async () => {
    const { fetchImpl, patchCalls } = makeSweepFetch(POSTS, {
      onThumbnail: async (url) => {
        if (url.endsWith("2.jpg")) throw new Error("cdn down");
        return imageResponse(Buffer.from("thumb-bytes"));
      },
    });
    const auditEntries: AttributionAuditEntry[] = [];
    const stamped: string[] = [];
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS, // exact match for vid-a.mp4, distance 64 to vid-b
      stampArtifact: async (match) => {
        stamped.push(`${match.artifactId}:${match.artifactFilename}:${match.postId}`);
      },
      appendAudit: async (entry) => {
        auditEntries.push(entry);
      },
      warn: () => {},
    });

    assert.equal(summary.scannedPosts, 2);
    assert.equal(summary.attributed, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.writeFailed, 0);
    assert.deepEqual(summary.errors, []);

    assert.equal(patchCalls.length, 1);
    assert.match(patchCalls[0].url, /id=eq\.post-1&original_video_filename=is\.null/);
    assert.deepEqual(JSON.parse(patchCalls[0].body), { original_video_filename: "vid-a.mp4" });

    assert.deepEqual(stamped, ["art-1:vid-a.mp4:post-1"]);

    assert.equal(auditEntries.length, 2);
    const attributedEntry = auditEntries.find((entry) => entry.decision === "attributed");
    assert.equal(attributedEntry?.matchedFilename, "vid-a.mp4");
    assert.equal(attributedEntry?.bestDistance, 0);
    assert.equal(attributedEntry?.secondBestDistance, 64);
    const skippedEntry = auditEntries.find((entry) => entry.decision === "skipped");
    assert.equal(skippedEntry?.postId, "post-2");
    assert.match(skippedEntry?.reason ?? "", /cdn down/);
  });

  it("logs ambiguous matches without writing", async () => {
    const { fetchImpl, patchCalls } = makeSweepFetch([POSTS[0]]);
    const auditEntries: AttributionAuditEntry[] = [];
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => hashAtDistance(12), // beyond maxDistance 10 for both
      appendAudit: async (entry) => {
        auditEntries.push(entry);
      },
      warn: () => {},
    });
    assert.equal(summary.ambiguous, 1);
    assert.equal(summary.attributed, 0);
    assert.equal(patchCalls.length, 0);
    assert.equal(auditEntries[0]?.decision, "ambiguous");
    assert.equal(auditEntries[0]?.reason, "distance_above_threshold");
  });

  it("treats a raced-away is.null PATCH (0 rows) as fine, no stamp", async () => {
    const { fetchImpl } = makeSweepFetch([POSTS[0]], {
      onPatch: async () => jsonResponse([]),
    });
    let stampCalls = 0;
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS,
      stampArtifact: async () => {
        stampCalls += 1;
      },
      warn: () => {},
    });
    assert.equal(summary.alreadyAttributed, 1);
    assert.equal(summary.attributed, 0);
    assert.equal(stampCalls, 0);
  });

  it("records write failures per post and keeps going", async () => {
    const { fetchImpl } = makeSweepFetch(POSTS, {
      onPatch: async (url) => (url.includes("post-1") ? jsonResponse({ message: "boom" }, 500) : jsonResponse([{ id: "post-2" }])),
    });
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS,
      warn: () => {},
    });
    assert.equal(summary.writeFailed, 1);
    assert.equal(summary.attributed, 1);
    assert.equal(summary.errors.length, 1);
  });

  it("returns (never throws) when the posts read fails — the script exits 0", async () => {
    const { fetchImpl } = makeSweepFetch([], {
      onPosts: async () => {
        throw new Error("ENOTFOUND supabase.example");
      },
    });
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS,
      warn: () => {},
    });
    assert.equal(summary.scannedPosts, 0);
    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0], /candidate posts read failed/);
  });

  it("survives a failing audit sink and a failing artifact stamp", async () => {
    const { fetchImpl } = makeSweepFetch([POSTS[0]]);
    const warnings: string[] = [];
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS,
      stampArtifact: async () => {
        throw new Error("sqlite locked");
      },
      appendAudit: async () => {
        throw new Error("disk full");
      },
      warn: (message) => {
        warnings.push(message);
      },
    });
    assert.equal(summary.attributed, 1);
    assert.equal(summary.errors.length, 0);
    assert.ok(warnings.some((w) => w.includes("sqlite locked")));
    assert.ok(warnings.some((w) => w.includes("disk full")));
  });

  it("scopes candidates by the account workspace map", async () => {
    const cluelyFeatureFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") return jsonResponse([{ id: "x" }]);
      if (url.includes("enterprise_social_posts")) return jsonResponse([POSTS[0]]);
      if (url.includes("forge_artifact_features")) {
        return jsonResponse([
          // Identical hash under the WRONG workspace — must be filtered out.
          { artifact_filename: "cluely-vid.mp4", company_id: "cluely", features: { phash: ZEROS, artifact_id: "art-c" } },
        ]);
      }
      return imageResponse(Buffer.from("thumb-bytes"));
    }) as typeof fetch;
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config({ accountWorkspaceMap: { "acct-1": "dapital" } }),
      fetchImpl: cluelyFeatureFetch,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS,
      warn: () => {},
    });
    assert.equal(summary.attributed, 0);
    assert.equal(summary.ambiguous, 1);
  });

  it("never attributes a mapped-account post to a workspace-NULL artifact (regression: external review P1)", async () => {
    // Perfect-distance unlabeled row + a distant labeled row: under the old
    // fail-open filter the unlabeled row stayed in scope for the mapped
    // account and would have been written permanently.
    const patches: string[] = [];
    const nullWorkspaceFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        patches.push(url);
        return jsonResponse([{ id: "x" }]);
      }
      if (url.includes("enterprise_social_posts")) return jsonResponse([POSTS[0]]);
      if (url.includes("forge_artifact_features")) {
        return jsonResponse([
          { artifact_filename: "unlabeled.mp4", features: { phash: ZEROS, artifact_id: "art-u" } },
          {
            artifact_filename: "dapital-far.mp4",
            company_id: "dapital",
            created_at: "2026-07-01T00:00:00Z",
            features: { phash: ONES, artifact_id: "art-d" },
          },
        ]);
      }
      return imageResponse(Buffer.from("thumb-bytes"));
    }) as typeof fetch;
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config({ accountWorkspaceMap: { "acct-1": "dapital" } }),
      fetchImpl: nullWorkspaceFetch,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => ZEROS, // exact match ONLY for the unlabeled row
      warn: () => {},
    });
    assert.equal(summary.attributed, 0);
    assert.equal(summary.ambiguous, 1);
    assert.deepEqual(patches, []);
  });

  it("negative cache: cooled-down posts skip WITHOUT a fetch, rejects are recorded, older posts take the slots", async () => {
    const thumbnailFetches: string[] = [];
    // Query order is posted_at.desc — post-2 (newer) arrives first.
    const { fetchImpl } = makeSweepFetch([POSTS[1], POSTS[0]], {
      onThumbnail: async (url) => {
        thumbnailFetches.push(url);
        return imageResponse(Buffer.from("thumb-bytes"));
      },
    });
    const saved: AttributionSweepState[] = [];
    const summary = await runAttributionSweep({
      target: TARGET,
      // post-2 (newest-first would scan it) was rejected 10 minutes ago and
      // maxPostsPerRun 1: without the cooldown it would monopolize the slot.
      config: config({ maxPostsPerRun: 1 }),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => hashAtDistance(12), // everything ambiguous
      loadState: async () => ({
        version: 1,
        lastTriedAt: { "post-2": new Date(Date.now() - 10 * 60 * 1000).toISOString() },
      }),
      saveState: async (state) => {
        saved.push(state);
      },
      warn: () => {},
    });
    assert.equal(summary.cooldownSkipped, 1);
    assert.equal(summary.scannedPosts, 1);
    assert.equal(summary.ambiguous, 1);
    // Only post-1's thumbnail was fetched; post-2 cost zero network I/O.
    assert.deepEqual(thumbnailFetches, ["https://cdn.example/1.jpg"]);
    // The new reject entered the persisted state (post-2's entry retained).
    assert.equal(saved.length, 1);
    assert.deepEqual(Object.keys(saved[0].lastTriedAt).sort(), ["post-1", "post-2"]);
  });

  it("state failures never abort the sweep (empty on load error, warn on save error)", async () => {
    const { fetchImpl } = makeSweepFetch([POSTS[0]]);
    const warnings: string[] = [];
    const summary = await runAttributionSweep({
      target: TARGET,
      config: config(),
      fetchImpl,
      lookupImpl: PUBLIC_LOOKUP,
      hashImage: async () => hashAtDistance(12),
      loadState: async () => {
        throw new Error("corrupt state");
      },
      saveState: async () => {
        throw new Error("read-only fs");
      },
      warn: (message) => {
        warnings.push(message);
      },
    });
    assert.equal(summary.ambiguous, 1);
    assert.ok(warnings.some((w) => w.includes("corrupt state")));
    assert.ok(warnings.some((w) => w.includes("read-only fs")));
    assert.ok(emptyAttributionState().version === 1);
  });
});
