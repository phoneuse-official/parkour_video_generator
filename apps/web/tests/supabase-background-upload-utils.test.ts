import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BACKGROUND_UPLOAD_TARGETS,
  buildSupabasePublicUrl,
  buildSupabaseUploadUrl,
  resolveSupabaseUploadConfig,
} from "../scripts/supabase-background-utils";

describe("Supabase background upload utilities", () => {
  it("defines the four web background slices as upload targets", () => {
    assert.deepEqual(
      BACKGROUND_UPLOAD_TARGETS.map((target) => ({
        id: target.id,
        localPath: target.localPath,
        objectPath: target.objectPath,
      })),
      [
        {
          id: "background-201",
          localPath: "public/generated/backgrounds/background-201.mp4",
          objectPath: "backgrounds/background-201.mp4",
        },
        {
          id: "background-202",
          localPath: "public/generated/backgrounds/background-202.mp4",
          objectPath: "backgrounds/background-202.mp4",
        },
        {
          id: "background-203",
          localPath: "public/generated/backgrounds/background-203.mp4",
          objectPath: "backgrounds/background-203.mp4",
        },
        {
          id: "background-204",
          localPath: "public/generated/backgrounds/background-204.mp4",
          objectPath: "backgrounds/background-204.mp4",
        },
      ],
    );
  });

  it("resolves upload configuration without returning secret values in missing errors", () => {
    const result = resolveSupabaseUploadConfig({
      NEXT_PUBLIC_SUPABASE_URL: "https://example-project.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "secret-service-role",
      SUPABASE_BACKGROUND_BUCKET: "minecraft_parkour_backgrounds",
    });

    assert.equal(result.ok, true);
    if (!result.ok) {
      throw new Error("Expected config to resolve");
    }
    assert.equal(result.projectUrl, "https://example-project.supabase.co");
    assert.equal(result.bucket, "minecraft_parkour_backgrounds");
    assert.equal(result.serviceRoleKey, "secret-service-role");
  });

  it("reports only missing env names when upload config is incomplete", () => {
    const result = resolveSupabaseUploadConfig({
      NEXT_PUBLIC_SUPABASE_URL: "",
      SUPABASE_SERVICE_ROLE_KEY: "",
    });

    assert.equal(result.ok, false);
    if (result.ok) {
      throw new Error("Expected config to fail");
    }
    assert.deepEqual(result.missing, [
      "NEXT_PUBLIC_SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
    ]);
  });

  it("builds Supabase Storage upload and public object URLs", () => {
    const params = {
      projectUrl: "https://example-project.supabase.co",
      bucket: "minecraft_parkour_backgrounds",
      objectPath: "backgrounds/background-201.mp4",
    };

    assert.equal(
      buildSupabaseUploadUrl(params),
      "https://example-project.supabase.co/storage/v1/object/minecraft_parkour_backgrounds/backgrounds/background-201.mp4",
    );
    assert.equal(
      buildSupabasePublicUrl(params),
      "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/backgrounds/background-201.mp4",
    );
  });
});
