import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  preferredEngineForSource,
  userFacingActionForEngine,
} from "../lib/projects/engineAdapters";
import { createDraftProjectFromInput } from "../lib/projects/createProject";
import { DEFAULT_PROJECTS_DIR } from "../lib/projects/store";

describe("project engine adapters", () => {
  it("routes uploaded source videos to the video worker", () => {
    assert.equal(preferredEngineForSource("instagram_or_upload"), "video_worker");
  });

  it("routes reference product workflows to ProjectX", () => {
    assert.equal(preferredEngineForSource("reference_product"), "projectx");
  });

  it("uses user-facing labels instead of engine labels", () => {
    assert.equal(userFacingActionForEngine("projectx"), "Build studio video");
  });
});

describe("draft project factory", () => {
  it("creates a sanitized draft project from create input", () => {
    const project = createDraftProjectFromInput(
      {
        title: "  Product reference  ",
        sourceKind: "reference_product",
        text: "Use this landing page.",
        url: "https://example.com",
      },
      {
        id: "project-test",
        now: "2026-05-28T12:00:00.000Z",
      },
    );

    assert.equal(project.id, "project-test");
    assert.equal(project.title, "Product reference");
    assert.equal(project.companyId, "interviewcoder");
    assert.equal(project.sourceKind, "reference_product");
    assert.equal(project.engine, "projectx");
    assert.equal(project.status, "draft");
    assert.equal(project.source.text, "Use this landing page.");
    assert.equal(project.source.url, "https://example.com");
    assert.deepEqual(project.variants, []);
    assert.deepEqual(project.renders, []);
    assert.equal(project.createdAt, "2026-05-28T12:00:00.000Z");
    assert.equal(project.updatedAt, "2026-05-28T12:00:00.000Z");
  });

  it("falls back to a topic draft when source kind and title are invalid", () => {
    const project = createDraftProjectFromInput(
      {
        title: "   ",
        sourceKind: "not-a-source",
        companyId: 42,
      },
      {
        id: "project-fallback",
        now: "2026-05-28T12:30:00.000Z",
      },
    );

    assert.equal(project.title, "Untitled project");
    assert.equal(project.companyId, "interviewcoder");
    assert.equal(project.sourceKind, "topic");
    assert.equal(project.engine, "remotion");
  });
});

describe("project storage", () => {
  it("keeps local draft data out of the watched public asset tree", () => {
    assert.equal(path.basename(DEFAULT_PROJECTS_DIR), "projects");
    assert.equal(path.basename(path.dirname(DEFAULT_PROJECTS_DIR)), ".parkourforge");
    assert.ok(!DEFAULT_PROJECTS_DIR.split(path.sep).includes("public"));
  });
});
