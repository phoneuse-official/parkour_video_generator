import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  HARD_AD_UPLOAD_TICKET_TTL_SECONDS,
  directUploadTargetOrigin,
  issueHardAdUploadTicket,
  issueSourceUploadTicket,
} from "../lib/directUploadTicket";


const SECRET = "hard-ad-ticket-test-secret-that-is-long-enough";

function withEnv(values: Record<string, string | undefined>, callback: () => void) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    callback();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("hard-ad direct upload tickets", () => {
  it("binds the signature to origin, audience, metadata, exact bytes, and expiry", () => {
    withEnv({ HARD_AD_UPLOAD_TICKET_SECRET: SECRET }, () => {
      const ticket = issueHardAdUploadTicket({
        sourceOrigin: "https://parkour.example",
        targetOrigin: "https://video.example",
        fileName: "cta.mp4",
        contentType: "video/mp4",
        fileBytes: 7_500_000,
        label: "CTA",
        brand: "ParkourForge",
        variant: "v2",
        nowSeconds: 1_000,
      });
      const [payload, signature] = ticket.token.split(".");
      assert.ok(payload && signature);
      assert.equal(
        signature,
        createHmac("sha256", SECRET).update(payload).digest("base64url"),
      );
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      assert.equal(claims.origin, "https://parkour.example");
      assert.equal(claims.aud, "https://video.example");
      assert.equal(claims.fileBytes, 7_500_000);
      assert.equal(claims.exp, 1_000 + HARD_AD_UPLOAD_TICKET_TTL_SECONDS);
      assert.equal(ticket.uploadUrl, "https://video.example/api/direct-upload/hard-ad");
    });
  });

  it("rejects unsupported files before signing", () => {
    withEnv({ HARD_AD_UPLOAD_TICKET_SECRET: SECRET }, () => {
      assert.throws(
        () => issueHardAdUploadTicket({
          sourceOrigin: "https://parkour.example",
          targetOrigin: "https://video.example",
          fileName: "payload.txt",
          contentType: "text/plain",
          fileBytes: 10,
          label: "Bad",
        }),
        /MP4, MOV, M4V, or WEBM/,
      );
    });
  });

  it("uses the configured public video origin and never a relative target", () => {
    withEnv({
      NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE: "https://video.example/path",
      PUBLIC_GENERATED_ORIGIN: undefined,
      PRODUCTION_WORKER_BASE_URL: undefined,
    }, () => {
      assert.equal(directUploadTargetOrigin(), "https://video.example");
    });
  });

  it("issues a source-video ticket for the dedicated raw upload path", () => {
    withEnv({ HARD_AD_UPLOAD_TICKET_SECRET: SECRET }, () => {
      const ticket = issueSourceUploadTicket({
        sourceOrigin: "https://parkour.example",
        targetOrigin: "https://video.example",
        fileName: "large-source.mov",
        contentType: "video/quicktime",
        fileBytes: 22_000_000,
        nowSeconds: 2_000,
      });
      const [payload] = ticket.token.split(".");
      const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
      assert.equal(claims.scope, "source-upload");
      assert.equal(claims.fileBytes, 22_000_000);
      assert.equal(ticket.uploadUrl, "https://video.example/api/direct-upload/source");
    });
  });
});
