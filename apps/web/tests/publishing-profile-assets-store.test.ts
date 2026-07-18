import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "parkourforge-publishing-profile-assets-"));
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
process.env.PUBLISHING_DB_PATH = path.join(root, "publishing.sqlite");

const legacyProfileKey = "asset-profile:dapital:tiktok:legacy-profile";
const sqliteModule = (process as unknown as {
  getBuiltinModule?: (id: string) => {
    DatabaseSync?: new (filename: string) => { exec: (sql: string) => void; close: () => void };
  };
}).getBuiltinModule?.("node:sqlite");
assert.ok(sqliteModule?.DatabaseSync);
const legacyDatabase = new sqliteModule.DatabaseSync(process.env.PUBLISHING_DB_PATH);
legacyDatabase.exec(`
  CREATE TABLE publishing_asset_profiles (
    profile_key TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    vertical TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  INSERT INTO publishing_asset_profiles (
    profile_key, company_id, platform, vertical, language, created_at, updated_at
  ) VALUES (
    '${legacyProfileKey}', 'dapital', 'tiktok', 'legacy market education', 'en',
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
  );
`);
legacyDatabase.close();

let publishing: typeof import("@/lib/publishingStore");

before(async () => {
  publishing = await import("@/lib/publishingStore");
});

function profile(
  profileKey: string,
  vertical = "global market education",
  profileLabel = `Dapital ${profileKey.split(":").at(-1)}`,
) {
  return {
    profileKey,
    profileLabel,
    companyId: "dapital",
    platform: "tiktok" as const,
    vertical,
    language: "en",
  };
}

const hashtags = [
  "#dapital",
  "#globalmarkets",
  "#marketinsights",
  "#trading",
  "#fintech",
  "#informationedge",
  "#marketstructure",
  "#explained",
  "#learnontiktok",
  "#savethis",
];

describe("standalone publishing profile asset persistence", () => {
  it("creates and binds a profile without importing accounts or publication tasks", () => {
    assert.equal(publishing.listPublishingAccounts().length, 0);
    assert.equal(publishing.listPublicationTasks().length, 0);

    const input = profile("asset-profile:dapital:tiktok:binding-one");
    const created = publishing.ensurePublishingAssetProfile(input);
    const repeated = publishing.ensurePublishingAssetProfile(input);

    assert.deepEqual(repeated, created);
    assert.equal(created.profileLabel, input.profileLabel);
    assert.deepEqual(publishing.getPublishingAssetProfile(input.profileKey), created);
    const listed = publishing.listPublishingAssetProfiles({ companyId: "dapital", platform: "tiktok" });
    assert.deepEqual(listed.find((item) => item.profileKey === created.profileKey), created);
    assert.equal(
      publishing.getPublishingAssetProfile(legacyProfileKey)?.profileLabel,
      legacyProfileKey,
    );
    const otherPlatform = publishing.ensurePublishingAssetProfile({
      profileKey: "asset-profile:cluely:instagram:other-platform",
      profileLabel: "Cluely Primary",
      companyId: "cluely",
      platform: "instagram",
      vertical: "AI productivity education",
      language: "en",
    });
    assert.deepEqual(
      publishing.listPublishingAssetProfiles({ companyId: "cluely", platform: "instagram" }),
      [otherPlatform],
    );
    assert.equal(
      publishing.listPublishingAssetProfiles({ companyId: "dapital", platform: "instagram" }).length,
      0,
    );
    assert.equal(publishing.listPublishingAssetProfiles({ limit: 1 }).length, 1);
    const harmlessLabelFormatting = publishing.ensurePublishingAssetProfile({
      ...input,
      profileLabel: `  @${input.profileLabel.toUpperCase()}  `,
    });
    assert.deepEqual(harmlessLabelFormatting, created);
    const harmlessVerticalFormatting = publishing.assertPublishingAssetProfileBinding({
      ...input,
      vertical: "  GLOBAL   MARKET EDUCATION  ",
    });
    assert.deepEqual(harmlessVerticalFormatting, created);
    assert.throws(
      () => publishing.ensurePublishingAssetProfile({
        ...input,
        profileLabel: "A different canonical label",
      }),
      /already bound to a different profileLabel/i,
    );
    assert.throws(
      () => publishing.ensurePublishingAssetProfile({
        ...input,
        vertical: "crypto product tutorials",
      }),
      /already bound to a different vertical/i,
    );
    assert.equal(publishing.listPublishingAccounts().length, 0);
    assert.equal(publishing.listPublicationTasks().length, 0);
  });

  it("stores and supersedes ready avatars without a publishing account", () => {
    const input = profile("asset-profile:dapital:tiktok:avatar-one");
    const first = publishing.registerPublishingProfileAvatar({
      ...input,
      filePath: path.join(root, "avatar-one.png"),
      href: "/generated/account-avatars/avatar-one.png",
      prompt: "A brand-locked Dapital Peter foreground on market-network artwork.",
      promptVersion: "test-v1",
      content: Buffer.from("first-fake-png"),
      provider: "test",
      model: "test-image-model",
      metadata: { characterReferenceId: "peter_dapital" },
    });
    const second = publishing.registerPublishingProfileAvatar({
      ...input,
      filePath: path.join(root, "avatar-two.png"),
      href: "/generated/account-avatars/avatar-two.png",
      prompt: "A second brand-locked Dapital Peter foreground on financial artwork.",
      promptVersion: "test-v1",
      content: Buffer.from("second-fake-png"),
      provider: "test",
      model: "test-image-model",
      metadata: { characterReferenceId: "peter_dapital" },
    });

    assert.equal(first.profileKey, input.profileKey);
    assert.equal(second.status, "ready");
    assert.equal(publishing.getPublishingProfileAvatar(first.id)?.status, "superseded");
    assert.equal(publishing.getPublishingProfileAvatar(second.id)?.status, "ready");
    const stored = publishing.listPublishingProfileAvatars({ profileKey: input.profileKey });
    assert.equal(stored.length, 2);
    assert.equal(stored.filter((asset) => asset.status === "ready").length, 1);
    assert.equal(publishing.listPublishingAccounts().length, 0);
    assert.equal(publishing.listPublicationTasks().length, 0);
  });

  it("enforces caption and hashtag uniqueness within independent profile history", () => {
    const firstProfile = profile("asset-profile:dapital:tiktok:copy-one");
    const secondProfile = profile("asset-profile:dapital:tiktok:copy-two");
    const firstCaption = "Markets move before commentary catches up, so map the information chain first.";
    const secondCaption = "Track the source sequence before treating the loudest market claim as confirmed.";

    const first = publishing.reservePublishingProfileCopyAsset({
      ...firstProfile,
      generationKey: "copy-one-generation-one",
      sourceKey: "brief-one",
      sourceText: "Explain why market information reaches different audiences at different speeds.",
      captionBody: firstCaption,
      hashtags,
      generator: "test",
      promptVersion: "test-v1",
    });

    assert.equal(first.status, "ready");
    assert.equal(first.profileKey, firstProfile.profileKey);
    assert.equal(publishing.listPublishingProfileCopyAssets({
      profileKey: firstProfile.profileKey,
    }).length, 1);
    const conflicts = publishing.publishingProfileCopyConflicts({
      profileKey: firstProfile.profileKey,
      captionBody: firstCaption,
      hashtags,
    });
    assert.equal(conflicts.duplicateCaption, true);
    assert.equal(conflicts.duplicateHashtagSet, true);
    assert.equal(conflicts.maxRecentProfileOverlap, 1);

    assert.throws(
      () => publishing.reservePublishingProfileCopyAsset({
        ...firstProfile,
        generationKey: "copy-one-generation-two",
        sourceText: "A different brief cannot reuse an identical caption.",
        captionBody: firstCaption,
        hashtags: [...hashtags.slice(0, 9), "#differenttag"],
        generator: "test",
        promptVersion: "test-v1",
      }),
      /caption duplicates/i,
    );
    assert.throws(
      () => publishing.reservePublishingProfileCopyAsset({
        ...firstProfile,
        generationKey: "copy-one-generation-three",
        sourceText: "A different caption cannot reuse the profile's complete hashtag set.",
        captionBody: secondCaption,
        hashtags,
        generator: "test",
        promptVersion: "test-v1",
      }),
      /hashtag set duplicates/i,
    );

    const independent = publishing.reservePublishingProfileCopyAsset({
      ...secondProfile,
      generationKey: "copy-two-generation-one",
      sourceText: "The same vertical can have a separate profile-specific hashtag history.",
      captionBody: secondCaption,
      hashtags,
      generator: "test",
      promptVersion: "test-v1",
    });
    assert.equal(independent.profileKey, secondProfile.profileKey);
    assert.equal(publishing.listPublishingProfileCopyAssets({
      profileKey: secondProfile.profileKey,
    }).length, 1);
    assert.equal(publishing.listPublishingAccounts().length, 0);
    assert.equal(publishing.listPublicationTasks().length, 0);
  });
});

after(() => {
  publishing.closePublishingStoreForTests();
});
