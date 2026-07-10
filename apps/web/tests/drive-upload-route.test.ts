import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

const originalWorkerProxyToken = process.env.WORKER_PROXY_TOKEN;

beforeEach(() => { process.env.WORKER_PROXY_TOKEN = "test-internal-token"; });
afterEach(() => {
  if (originalWorkerProxyToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
  else process.env.WORKER_PROXY_TOKEN = originalWorkerProxyToken;
});

describe("Drive upload route", () => {
  it("returns disabled without requiring discovery queue metadata", async () => {
    const generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-drive-"));
    const originalGeneratedDir = process.env.GENERATED_DIR;
    const originalDriveEnabled = process.env.GOOGLE_DRIVE_UPLOAD_ENABLED;
    process.env.GENERATED_DIR = generatedDir;
    delete process.env.GOOGLE_DRIVE_UPLOAD_ENABLED;

    try {
      const { getGeneratedRenderPath } = await import("../lib/generatedPaths");
      const filePath = getGeneratedRenderPath("interviewcoder", "drive-disabled");
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, Buffer.from("fake mp4"));

      const route = await import(`../app/api/drive/upload/route.ts?drive=${Date.now()}`);
      const response = await route.POST(
        new Request("http://localhost/api/drive/upload", {
          method: "POST",
          headers: internalWorkerProxyHeaders(),
          body: JSON.stringify({
            companyId: "interviewcoder",
            variantId: "drive-disabled",
          }),
        }),
      );
      const body = (await response.json()) as {
        upload?: { status?: string; reason?: string };
      };

      assert.equal(response.status, 200);
      assert.equal(body.upload?.status, "disabled");
      assert.match(body.upload?.reason ?? "", /Google Drive upload disabled/);
    } finally {
      if (originalGeneratedDir === undefined) {
        delete process.env.GENERATED_DIR;
      } else {
        process.env.GENERATED_DIR = originalGeneratedDir;
      }
      if (originalDriveEnabled === undefined) {
        delete process.env.GOOGLE_DRIVE_UPLOAD_ENABLED;
      } else {
        process.env.GOOGLE_DRIVE_UPLOAD_ENABLED = originalDriveEnabled;
      }
    }
  });

  it("preserves the Drive failure reason when discovery metadata is absent", async () => {
    const generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-drive-failed-"));
    const originalGeneratedDir = process.env.GENERATED_DIR;
    const originalDriveEnabled = process.env.GOOGLE_DRIVE_UPLOAD_ENABLED;
    const originalRootFolderId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
    const originalServiceAccount = process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON;
    process.env.GENERATED_DIR = generatedDir;
    process.env.GOOGLE_DRIVE_UPLOAD_ENABLED = "true";
    delete process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
    delete process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON;

    try {
      const { getGeneratedRenderPath } = await import("../lib/generatedPaths");
      const filePath = getGeneratedRenderPath("interviewcoder", "drive-failed");
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, Buffer.from("fake mp4"));

      const route = await import(`../app/api/drive/upload/route.ts?driveFailed=${Date.now()}`);
      const response = await route.POST(
        new Request("http://localhost/api/drive/upload", {
          method: "POST",
          headers: internalWorkerProxyHeaders(),
          body: JSON.stringify({
            companyId: "interviewcoder",
            variantId: "drive-failed",
          }),
        }),
      );
      const body = (await response.json()) as {
        upload?: { status?: string; reason?: string };
        metadataUpdateError?: string;
      };

      assert.equal(response.status, 502);
      assert.equal(body.upload?.status, "failed");
      assert.match(body.upload?.reason ?? "", /GOOGLE_DRIVE_ROOT_FOLDER_ID/);
      assert.match(body.metadataUpdateError ?? "", /Rendered variant drive-failed was not found/);
    } finally {
      if (originalGeneratedDir === undefined) {
        delete process.env.GENERATED_DIR;
      } else {
        process.env.GENERATED_DIR = originalGeneratedDir;
      }
      if (originalDriveEnabled === undefined) {
        delete process.env.GOOGLE_DRIVE_UPLOAD_ENABLED;
      } else {
        process.env.GOOGLE_DRIVE_UPLOAD_ENABLED = originalDriveEnabled;
      }
      if (originalRootFolderId === undefined) {
        delete process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
      } else {
        process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = originalRootFolderId;
      }
      if (originalServiceAccount === undefined) {
        delete process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON;
      } else {
        process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON = originalServiceAccount;
      }
    }
  });
});
