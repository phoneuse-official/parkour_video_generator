import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "parkourforge-identity-bundles-"));
const publishingDbPath = path.join(root, "publishing.sqlite");
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
process.env.PUBLISHING_DB_PATH = publishingDbPath;

type TestDatabase = {
  close: () => void;
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    all: (...params: unknown[]) => Record<string, unknown>[];
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
    run: (...params: unknown[]) => unknown;
  };
};

const sqliteModule = (process as unknown as {
  getBuiltinModule: (id: string) => unknown;
}).getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (filePath: string) => TestDatabase;
};

const legacy = new sqliteModule.DatabaseSync(publishingDbPath);
legacy.exec(`
  CREATE TABLE publishing_asset_profiles (
    profile_key TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    vertical TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);
legacy.close();

let publishing: typeof import("@/lib/publishingStore");

before(async () => {
  publishing = await import("@/lib/publishingStore");
});

function reservation(
  suffix: string,
  overrides: Partial<Parameters<typeof publishing.reservePublishingProfileIdentityBundle>[0]> = {},
): Parameters<typeof publishing.reservePublishingProfileIdentityBundle>[0] {
  return {
    profileKey: `asset-profile:dapital:tiktok:${suffix}`,
    profileLabel: `Dapital ${suffix}`,
    companyId: "dapital",
    platform: "tiktok",
    vertical: "global market education",
    language: "en",
    batchKey: `batch-${suffix}`,
    batchOrdinal: 0,
    requestKey: `request-${suffix}`,
    generationKey: `generation-${suffix}`,
    displayName: `Dapital ${suffix}`,
    bio: `Clear market education for ${suffix}.`,
    themeKey: "market-research",
    themeLabel: "Market research",
    visualSignature: `Peter at the ${suffix} research desk with a distinct market prop.`,
    characterReferenceId: "peter_dapital",
    characterReferenceHash: `reference-${suffix}`,
    metadata: { test: suffix },
    ...overrides,
  };
}

describe("publishing profile identity bundle persistence", () => {
  it("migrates an existing publishing database with authoritative bundle schema", () => {
    assert.deepEqual(publishing.listPublishingProfileIdentityBundles(), []);
    const database = new sqliteModule.DatabaseSync(publishingDbPath);
    const columns = new Set(database.prepare(
      "PRAGMA table_info(publishing_profile_identity_bundles)",
    ).all().map((row) => String(row.name)));
    for (const column of [
      "request_key",
      "generation_key",
      "avatar_asset_id",
      "display_name_hash",
      "bio_hash",
      "visual_signature_hash",
      "lease_token",
      "ready_at",
    ]) {
      assert.ok(columns.has(column), `missing migrated column ${column}`);
    }
    const objects = new Set(database.prepare(`
      SELECT type || ':' || name AS object FROM sqlite_schema
      WHERE name LIKE 'idx_publishing_profile_identity_%'
         OR name LIKE 'trg_publishing_profile_identity_%'
    `).all().map((row) => String(row.object)));
    assert.ok(objects.has("index:idx_publishing_profile_identity_name_unique"));
    assert.ok(objects.has("index:idx_publishing_profile_identity_bio_unique"));
    assert.ok(objects.has("index:idx_publishing_profile_identity_visual_unique"));
    assert.ok(objects.has("trigger:trg_publishing_profile_identity_ready_update"));
    database.close();
  });

  it("reserves idempotently by request and rejects changed request payloads", () => {
    const input = reservation("idempotent");
    const first = publishing.reservePublishingProfileIdentityBundle(input);
    const repeated = publishing.reservePublishingProfileIdentityBundle({
      ...input,
      profileLabel: `  ${input.profileLabel.toUpperCase()}  `,
      metadata: { ignoredOnIdempotentRetry: true },
    });

    assert.deepEqual(repeated, first);
    assert.equal(first.status, "reserved");
    assert.equal(first.displayNameCanonical, "dapital idempotent");
    assert.equal(first.attemptCount, 0);
    assert.deepEqual(first.metadata, { test: "idempotent" });
    assert.throws(
      () => publishing.reservePublishingProfileIdentityBundle({
        ...input,
        bio: "The same request cannot silently change its bio.",
      }),
      /requestKey is already bound to a different identity bundle payload/i,
    );
    assert.deepEqual(
      publishing.listPublishingProfileIdentityBundles({ requestKey: input.requestKey }),
      [first],
    );
  });

  it("persists idempotent generation batches and enforces expiring worker leases", () => {
    const batchInput = {
      batchKey: "generation-batch-store-semantics",
      kind: "copy" as const,
      payloadHash: "a".repeat(64),
      companyId: "dapital",
      platform: "tiktok" as const,
      requestedCount: 6,
      metadata: { source: "store-test" },
    };
    const reserved = publishing.reservePublishingAssetGenerationBatch(batchInput);
    const repeated = publishing.reservePublishingAssetGenerationBatch({
      ...batchInput,
      metadata: { ignoredOnIdempotentRetry: true },
    });

    assert.deepEqual(repeated, reserved);
    assert.equal(reserved.status, "reserved");
    assert.equal(reserved.attemptCount, 0);
    assert.deepEqual(reserved.metadata, { source: "store-test" });
    assert.throws(
      () => publishing.reservePublishingAssetGenerationBatch({
        ...batchInput,
        payloadHash: "b".repeat(64),
      }),
      /requestKey is already bound to a different publishing asset batch payload/i,
    );
    assert.throws(
      () => publishing.reservePublishingAssetGenerationBatch({
        ...batchInput,
        kind: "profile-bundle",
      }),
      /requestKey is already bound to a different publishing asset batch payload/i,
    );

    const firstClaim = publishing.claimPublishingAssetGenerationBatch({
      batchKey: batchInput.batchKey,
      workerId: "batch-worker-one",
      leaseMs: 10_000,
      now: "2026-07-18T19:00:00.000Z",
    });
    assert.equal(firstClaim?.status, "generating");
    assert.equal(firstClaim?.attemptCount, 1);
    assert.ok(firstClaim?.leaseToken);
    assert.equal(publishing.claimPublishingAssetGenerationBatch({
      batchKey: batchInput.batchKey,
      workerId: "batch-worker-two",
      leaseMs: 10_000,
      now: "2026-07-18T19:00:05.000Z",
    }), null);

    const reclaimed = publishing.claimPublishingAssetGenerationBatch({
      batchKey: batchInput.batchKey,
      workerId: "batch-worker-two",
      leaseMs: 10_000,
      now: "2026-07-18T19:00:11.000Z",
    });
    assert.equal(reclaimed?.status, "generating");
    assert.equal(reclaimed?.attemptCount, 2);
    assert.equal(reclaimed?.leaseOwner, "batch-worker-two");
    assert.ok(reclaimed?.leaseToken);
    assert.notEqual(reclaimed?.leaseToken, firstClaim?.leaseToken);

    const completed = publishing.finishPublishingAssetGenerationBatch({
      batchKey: batchInput.batchKey,
      workerId: "batch-worker-two",
      leaseToken: reclaimed?.leaseToken ?? "missing-lease-token",
      completed: true,
      metadata: { resultCount: 6 },
      now: "2026-07-18T19:00:12.000Z",
    });
    assert.equal(completed.status, "completed");
    assert.equal(completed.leaseOwner, undefined);
    assert.equal(completed.leaseToken, undefined);
    assert.equal(completed.leaseExpiresAt, undefined);
    assert.equal(completed.completedAt, "2026-07-18T19:00:12.000Z");
    assert.deepEqual(completed.metadata, { source: "store-test", resultCount: 6 });
    assert.deepEqual(publishing.getPublishingAssetGenerationBatch(batchInput.batchKey), completed);
    assert.equal(publishing.claimPublishingAssetGenerationBatch({
      batchKey: batchInput.batchKey,
      workerId: "batch-worker-three",
    }), null);

    const retryInput = {
      ...batchInput,
      batchKey: "generation-batch-release-semantics",
      payloadHash: "c".repeat(64),
    };
    publishing.reservePublishingAssetGenerationBatch(retryInput);
    const retryClaim = publishing.claimPublishingAssetGenerationBatch({
      batchKey: retryInput.batchKey,
      workerId: "batch-worker-retry",
      leaseMs: 10_000,
      now: "2026-07-18T20:00:00.000Z",
    });
    assert.ok(retryClaim?.leaseToken);
    const released = publishing.finishPublishingAssetGenerationBatch({
      batchKey: retryInput.batchKey,
      workerId: "batch-worker-retry",
      leaseToken: retryClaim?.leaseToken ?? "missing-lease-token",
      completed: false,
      error: "Partial generation should be retried.",
      metadata: { partialCount: 2 },
      now: "2026-07-18T20:00:01.000Z",
    });
    assert.equal(released.status, "reserved");
    assert.equal(released.leaseOwner, undefined);
    assert.equal(released.leaseToken, undefined);
    assert.equal(released.leaseExpiresAt, undefined);
    assert.equal(released.completedAt, undefined);
    assert.equal(released.lastError, "Partial generation should be retried.");
    assert.deepEqual(released.metadata, { source: "store-test", partialCount: 2 });
    const retried = publishing.claimPublishingAssetGenerationBatch({
      batchKey: retryInput.batchKey,
      workerId: "batch-worker-retry-two",
      leaseMs: 10_000,
      now: "2026-07-18T20:00:02.000Z",
    });
    assert.equal(retried?.status, "generating");
    assert.equal(retried?.attemptCount, 2);
  });

  it("canonicalizes NFKC, whitespace, and case before enforcing identity uniqueness", () => {
    publishing.reservePublishingProfileIdentityBundle(reservation("canonical-first", {
      displayName: "Alpha Desk",
      bio: "First distinct biography.",
      visualSignature: "Peter studies a green globe beside one notebook.",
    }));

    assert.throws(
      () => publishing.reservePublishingProfileIdentityBundle(reservation("canonical-name", {
        displayName: "  ＡＬＰＨＡ   ＤＥＳＫ  ",
        bio: "A different biography for the duplicate-name check.",
        visualSignature: "Peter points to an amber supply-chain map.",
      })),
      /displayName duplicates/i,
    );
    assert.throws(
      () => publishing.reservePublishingProfileIdentityBundle(reservation("canonical-bio", {
        displayName: "Beta Desk",
        bio: "  FIRST   DISTINCT BIOGRAPHY. ",
        visualSignature: "Peter reviews a blue portfolio balance board.",
      })),
      /bio duplicates/i,
    );
    assert.throws(
      () => publishing.reservePublishingProfileIdentityBundle(reservation("canonical-visual", {
        displayName: "Gamma Desk",
        bio: "A third biography for the visual-signature check.",
        visualSignature: "  PETER STUDIES A GREEN   GLOBE BESIDE ONE NOTEBOOK. ",
      })),
      /visualSignature duplicates/i,
    );
    assert.throws(
      () => publishing.reservePublishingProfileIdentityBundle(reservation("canonical-slot", {
        batchKey: "batch-canonical-first",
        batchOrdinal: 0,
        displayName: "Delta Desk",
        bio: "A fourth biography for the batch-slot check.",
        visualSignature: "Peter holds a gold risk shield in a library.",
      })),
      /batchKey and batchOrdinal are already reserved/i,
    );

    const crossPlatform = publishing.reservePublishingProfileIdentityBundle(
      reservation("canonical-instagram", {
        profileKey: "asset-profile:dapital:instagram:canonical-instagram",
        platform: "instagram",
        displayName: "alpha desk",
        bio: "first distinct biography.",
        visualSignature: "peter studies a green globe beside one notebook.",
      }),
    );
    assert.equal(crossPlatform.platform, "instagram");
  });

  it("uses expiring lease tokens and finalizes only against a matching ready avatar", () => {
    const input = reservation("lease-ready");
    const reserved = publishing.reservePublishingProfileIdentityBundle(input);
    const firstClaim = publishing.claimPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-one",
      leaseMs: 10_000,
      now: "2026-07-18T17:00:00.000Z",
    });
    assert.equal(firstClaim?.status, "generating");
    assert.equal(firstClaim?.attemptCount, 1);
    assert.ok(firstClaim?.leaseToken);
    assert.equal(publishing.claimPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-two",
      leaseMs: 10_000,
      now: "2026-07-18T17:00:05.000Z",
    }), null);

    const secondClaim = publishing.claimPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-two",
      leaseMs: 10_000,
      now: "2026-07-18T17:00:11.000Z",
    });
    assert.equal(secondClaim?.attemptCount, 2);
    assert.notEqual(secondClaim?.leaseToken, firstClaim?.leaseToken);

    const avatar = publishing.registerPublishingProfileAvatar({
      ...input,
      filePath: path.join(root, "lease-ready.png"),
      href: "/generated/account-avatars/lease-ready.png",
      prompt: "A reference-guided Dapital Peter market research avatar.",
      promptVersion: "identity-test-v1",
      content: Buffer.from("lease-ready-image"),
      provider: "test",
      model: "test-image-model",
      metadata: {
        characterReferenceId: input.characterReferenceId,
        characterReferenceHash: input.characterReferenceHash,
      },
    });
    assert.throws(
      () => publishing.finalizePublishingProfileIdentityBundle({
        bundleId: reserved.id,
        workerId: "worker-one",
        leaseToken: firstClaim?.leaseToken ?? "missing-token",
        avatarAssetId: avatar.id,
        now: "2026-07-18T17:00:12.000Z",
      }),
      /owned by another worker or token/i,
    );

    const ready = publishing.finalizePublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-two",
      leaseToken: secondClaim?.leaseToken ?? "missing-token",
      avatarAssetId: avatar.id,
      metadata: { qa: "passed" },
      now: "2026-07-18T17:00:12.000Z",
    });
    assert.equal(ready.status, "ready");
    assert.equal(ready.avatarAssetId, avatar.id);
    assert.equal(ready.leaseOwner, undefined);
    assert.deepEqual(ready.metadata, { test: "lease-ready", qa: "passed" });
    assert.deepEqual(publishing.getPublishingProfileIdentityBundle(ready.id), ready);
    const learningEvent = publishing.listLearningEvents({
      eventType: "profile.identity_bundle_generated",
      limit: 20,
    }).find((event) => event.id === `profile-bundle-generated:${ready.id}`);
    assert.ok(learningEvent);
    assert.equal(learningEvent?.decision.bundleId, ready.id);
    assert.equal(learningEvent?.decision.avatarAssetId, avatar.id);
    assert.equal(learningEvent?.decision.themeKey, ready.themeKey);
    assert.equal(learningEvent?.outcome.status, "ready");
    assert.equal(publishing.claimPublishingProfileIdentityBundle({
      bundleId: ready.id,
      workerId: "worker-three",
    }), null);
    assert.deepEqual(publishing.finalizePublishingProfileIdentityBundle({
      bundleId: ready.id,
      workerId: "worker-two",
      leaseToken: secondClaim?.leaseToken ?? "missing-token",
      avatarAssetId: avatar.id,
    }), ready);
  });

  it("rejects cross-profile finalization and releases identity uniqueness after failure", () => {
    const input = reservation("failure-release", {
      displayName: "Reusable Identity",
      bio: "This identity may be reused only after a terminal failure.",
      visualSignature: "Peter evaluates a silver shield beside a risk matrix.",
    });
    const reserved = publishing.reservePublishingProfileIdentityBundle(input);
    const claim = publishing.claimPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-failure",
      leaseMs: 10_000,
      now: "2026-07-18T18:00:00.000Z",
    });
    assert.ok(claim?.leaseToken);
    const unrelatedInput = reservation("unrelated-avatar");
    const unrelatedAvatar = publishing.registerPublishingProfileAvatar({
      ...unrelatedInput,
      filePath: path.join(root, "unrelated.png"),
      href: "/generated/account-avatars/unrelated.png",
      prompt: "An unrelated avatar.",
      promptVersion: "identity-test-v1",
      content: Buffer.from("unrelated-avatar-image"),
      provider: "test",
      model: "test-image-model",
    });
    const database = new sqliteModule.DatabaseSync(publishingDbPath);
    assert.throws(
      () => database.prepare(`
        UPDATE publishing_profile_identity_bundles
        SET status='ready', avatar_asset_id=?, lease_owner=NULL, lease_token=NULL,
            lease_expires_at=NULL, ready_at='2026-07-18T18:00:01.000Z'
        WHERE id=?
      `).run(unrelatedAvatar.id, reserved.id),
      /matching ready profile avatar/i,
    );
    database.close();
    assert.throws(
      () => publishing.finalizePublishingProfileIdentityBundle({
        bundleId: reserved.id,
        workerId: "worker-failure",
        leaseToken: claim?.leaseToken ?? "missing-token",
        avatarAssetId: unrelatedAvatar.id,
        now: "2026-07-18T18:00:01.000Z",
      }),
      /belong to the identity bundle profile and company/i,
    );
    assert.equal(publishing.getPublishingProfileIdentityBundle(reserved.id)?.status, "generating");

    const failed = publishing.failPublishingProfileIdentityBundle({
      bundleId: reserved.id,
      workerId: "worker-failure",
      leaseToken: claim?.leaseToken,
      error: "Reference QA did not pass.",
      now: "2026-07-18T18:00:02.000Z",
    });
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "Reference QA did not pass.");
    assert.equal(publishing.claimPublishingProfileIdentityBundle({
      bundleId: failed.id,
      workerId: "worker-retry",
    }), null);

    const reused = publishing.reservePublishingProfileIdentityBundle(
      reservation("failure-replacement", {
        displayName: input.displayName,
        bio: input.bio,
        visualSignature: input.visualSignature,
      }),
    );
    assert.equal(reused.status, "reserved");
    assert.equal(publishing.listPublishingProfileIdentityBundles({
      batchKey: reused.batchKey,
    })[0]?.id, reused.id);
  });
});

after(() => {
  publishing.closePublishingStoreForTests();
});
