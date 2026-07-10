import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  preferredEngineForSource,
  userFacingActionForEngine,
} from "../lib/projects/engineAdapters";
import { createDraftProjectFromInput } from "../lib/projects/createProject";
import { DEFAULT_PROJECTS_DIR } from "../lib/projects/store";
import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

const originalWorkerProxyToken = process.env.WORKER_PROXY_TOKEN;

beforeEach(() => { process.env.WORKER_PROXY_TOKEN = "test-internal-token"; });
afterEach(() => {
  if (originalWorkerProxyToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
  else process.env.WORKER_PROXY_TOKEN = originalWorkerProxyToken;
});

describe("project engine adapters", () => {
  it("routes uploaded source videos to the video worker", () => {
    assert.equal(preferredEngineForSource("instagram_or_upload"), "video_worker");
  });

  it("uses user-facing labels instead of engine labels", () => {
    assert.equal(userFacingActionForEngine("remotion"), "Make variants");
  });
});

describe("draft project factory", () => {
  it("falls back to Script Video when removed reference/product input is submitted", () => {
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
    assert.equal(project.sourceKind, "topic");
    assert.equal(project.engine, "remotion");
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
  it("does not create a project from invalid JSON", async () => {
    const route = await import(`../app/api/projects/route.ts?invalid=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/projects", {
        method: "POST",
        headers: internalWorkerProxyHeaders(),
        body: "{",
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 400);
    assert.equal(body.error, "Body must be JSON.");
  });

  it("keeps local draft data out of the watched public asset tree", () => {
    assert.equal(path.basename(DEFAULT_PROJECTS_DIR), "projects");
    assert.equal(path.basename(path.dirname(DEFAULT_PROJECTS_DIR)), ".parkourforge");
    assert.ok(!DEFAULT_PROJECTS_DIR.split(path.sep).includes("public"));
  });
});
