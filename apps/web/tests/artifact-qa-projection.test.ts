import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  artifactQaPublishBlockReason,
  selectArtifactQaProjection,
} from "@/lib/artifactQaProjection";
import type { RenderArtifact } from "@/lib/renderArtifactStore";

function artifact(overrides: Partial<RenderArtifact> = {}): RenderArtifact {
  return {
    id: "production:one",
    variantId: "idea-one",
    companyId: "dapital",
    pipeline: "production",
    role: "render",
    groupId: "production:dapital",
    title: "Idea one",
    filePath: "/tmp/idea-one.mp4",
    sizeBytes: 10,
    qaStatus: "pass",
    gateScore: 92,
    gateDecision: "pass",
    gateIssues: [],
    readyToPost: true,
    availability: "available",
    missingObservations: 0,
    repairRound: 0,
    metadata: {},
    createdAt: "2026-07-10T00:00:00.000Z",
    updatedAt: "2026-07-10T00:00:00.000Z",
    ...overrides,
  };
}

describe("Ideas authoritative artifact projection", () => {
  it("returns the one active artifact and ignores its superseded predecessor", () => {
    const projection = selectArtifactQaProjection([
      artifact({ id: "old", qaStatus: "superseded", readyToPost: false }),
      artifact({ id: "repair", qaStatus: "repair", gateScore: 72, gateDecision: "repair", readyToPost: false }),
    ], "dapital", "idea-one");
    assert.equal(projection.kind, "authoritative");
    assert.equal(projection.artifactId, "repair");
    assert.equal(projection.qaStatus, "repair");
    assert.equal(projection.readyToPost, false);
  });

  it("fails closed for duplicate authority, missing rows, and invalid ready flags", () => {
    const conflict = selectArtifactQaProjection([
      artifact({ id: "one" }),
      artifact({ id: "two", filePath: "/tmp/two.mp4" }),
    ], "dapital", "idea-one");
    const missing = selectArtifactQaProjection([], "dapital", "idea-one");
    const inconsistent = selectArtifactQaProjection([
      artifact({ gateScore: 80, readyToPost: true }),
    ], "dapital", "idea-one");

    assert.equal(conflict.kind, "conflict");
    assert.equal(conflict.readyToPost, false);
    assert.equal(missing.kind, "missing");
    assert.equal(missing.readyToPost, false);
    assert.equal(inconsistent.kind, "authoritative");
    assert.equal(inconsistent.readyToPost, false);
  });

  it("blocks publishing claims unless authority is still a strict pass", () => {
    const ready = selectArtifactQaProjection(
      [artifact({ qaStatus: "pass", gateScore: 92, readyToPost: true })],
      "dapital",
      "idea-one",
    );
    const downgraded = selectArtifactQaProjection(
      [artifact({ qaStatus: "repair", gateScore: 72, readyToPost: false })],
      "dapital",
      "idea-one",
    );
    const missing = selectArtifactQaProjection([], "dapital", "idea-one");

    assert.equal(artifactQaPublishBlockReason(ready), null);
    assert.match(artifactQaPublishBlockReason(downgraded) ?? "", /repair, score 72/);
    assert.match(artifactQaPublishBlockReason(missing) ?? "", /not indexed/i);
  });
});
