import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  renderOneExclusiveVideo,
  type ExclusiveArtifactStorePort,
  type ExclusiveGeneratedPathsPort,
  type ExclusiveRenderJobInput,
  type ExclusiveRenderPhase,
} from "../lib/renderOneExclusiveVideo";
import {
  ExclusiveJobAbortedError,
  isExclusiveJobAbortedError,
} from "../lib/exclusiveJobTypes";
import {
  createExclusiveVisualContractAuthority,
  type ExclusiveVisualContract,
} from "../lib/exclusiveVisualContract";

const SCRIPT = "Peter: hello\nStewie: world";

function contractFor(script = SCRIPT): ExclusiveVisualContract {
  return {
    version: "golden-v1",
    companyId: "dapital",
    referenceId: "gold-queue",
    scriptSha256: createHash("sha256").update(script).digest("hex"),
    approved: true,
    errors: [],
    lines: [
      {
        lineNumber: 1,
        spokenText: "hello",
        expectation: "semantic",
        slot: "hook_graphic",
        visualIntent: "approved hook",
        assetIds: ["gallery-hook"],
        allowAiConcept: false,
      },
      {
        lineNumber: 2,
        spokenText: "world",
        expectation: "semantic",
        slot: "concept_visual",
        visualIntent: "single AI concept",
        assetIds: [],
        allowAiConcept: true,
      },
    ],
  };
}

type FakeWorld = {
  root: string;
  generatedPaths: ExclusiveGeneratedPathsPort;
  artifactStore: ExclusiveArtifactStorePort;
  invalidatedPaths: string[];
  upserts: Array<Record<string, unknown>>;
};

async function makeWorld(): Promise<FakeWorld> {
  const root = await mkdtemp(path.join(os.tmpdir(), "cli-render-batch-test-"));
  const invalidatedPaths: string[] = [];
  const upserts: Array<Record<string, unknown>> = [];
  const generatedPaths: ExclusiveGeneratedPathsPort = {
    GENERATED_DIR: root,
    getGeneratedRenderPath: (companyId: string, variantId: string) =>
      path.join(root, "renders", `${companyId}-${variantId}.mp4`),
    getGeneratedPropsPath: (companyId: string, variantId: string) =>
      path.join(root, "props", `${companyId}-${variantId}.json`),
    getGeneratedQualityContractPath: (companyId: string, variantId: string) =>
      path.join(root, "props", `${companyId}-${variantId}.json.quality-contract.json`),
  };
  const artifactStore = {
    evaluatePublishGate: () => ({
      status: "unscored" as const,
      readyToPost: false,
      score: null,
      reasons: ["Twelve Labs gate is not completed (missing)."],
    }),
    upsertRenderArtifact: (input: Record<string, unknown>) => {
      upserts.push(input);
      return input;
    },
    invalidateRenderArtifactAuthorityByFilePath: (filePath: string) => {
      invalidatedPaths.push(filePath);
      return 0;
    },
    markArtifactSuperseded: () => null,
  } as unknown as ExclusiveArtifactStorePort;
  return { root, generatedPaths, artifactStore, invalidatedPaths, upserts };
}

type FakeGenerateServer = {
  server: Server;
  baseUrl: string;
  preflightPosts: number;
  paidPosts: number;
  events: string[];
  close: () => Promise<void>;
};

/** /api/generate double: preflight requests answer with the contract
 * authority as JSON; paid requests are counted and answered with an SSE
 * error event so no real generation work happens. */
async function startGenerateServer(authorityContract: ExclusiveVisualContract): Promise<FakeGenerateServer> {
  const authority = createExclusiveVisualContractAuthority(authorityContract);
  const state: FakeGenerateServer = {
    server: undefined as unknown as Server,
    baseUrl: "",
    preflightPosts: 0,
    paidPosts: 0,
    events: [],
    close: async () => {},
  };
  const server = createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { raw += chunk; });
    request.on("end", () => {
      const body = JSON.parse(raw) as { preflightOnly?: boolean };
      if (body.preflightOnly) {
        state.preflightPosts += 1;
        state.events.push("preflightPost");
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: true, authoritativeQualityContract: authority }));
        return;
      }
      state.paidPosts += 1;
      state.events.push("paidPost");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end('event: error\ndata: {"message":"stop-here-before-any-paid-work"}\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  state.server = server;
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  state.close = () =>
    new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return state;
}

function baseInput(
  world: FakeWorld,
  server: FakeGenerateServer,
  overrides: Partial<ExclusiveRenderJobInput> = {},
): ExclusiveRenderJobInput {
  return {
    companyId: "dapital",
    item: {
      number: 1,
      angle: "queue seam",
      script: SCRIPT,
      qualityContract: contractFor(),
    },
    variantId: "queue-001-seam",
    batchKey: "dapital:queue:test-day",
    workDir: world.root,
    baseUrl: server.baseUrl,
    scriptMode: "soft_ad_short",
    concurrency: 1,
    gate: true,
    speedMode: false,
    gateNeutralBackground: false,
    autoRepairGate: false,
    repairRounds: 1,
    generatedPaths: world.generatedPaths,
    artifactStore: world.artifactStore,
    ...overrides,
  };
}

describe("renderOneExclusiveVideo spend safety", () => {
  let world: FakeWorld;
  let server: FakeGenerateServer;

  beforeEach(async () => {
    world = await makeWorld();
    server = await startGenerateServer(contractFor());
  });

  afterEach(async () => {
    await server.close();
    await rm(world.root, { recursive: true, force: true });
  });

  it("awaits preGeneratePost immediately before the single generate POST", async () => {
    const phases: Array<[ExclusiveRenderPhase, number]> = [];
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      preGeneratePost: async () => {
        server.events.push("preGeneratePost");
      },
      onPhase: (phase, progress) => {
        phases.push([phase, progress]);
      },
    }));

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /stop-here-before-any-paid-work/);
    // Exactly one paid POST, with the spend marker persisted first.
    assert.deepEqual(server.events, ["preflightPost", "preGeneratePost", "paidPost"]);
    assert.equal(server.preflightPosts, 1);
    assert.equal(server.paidPosts, 1);
    assert.deepEqual(phases[0], ["Contract preflight", 2]);
    // Failure has no phase in the shared vocabulary: the last narrated phase
    // is the paid-generation phase and the error travels in the result.
    assert.equal(phases[phases.length - 1]?.[0], "Generating media");
  });

  it("fails the item before any paid spend when preGeneratePost rejects", async () => {
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      preGeneratePost: async () => {
        throw new Error("spend marker write failed");
      },
    }));

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /spend marker write failed/);
    assert.equal(server.preflightPosts, 1);
    assert.equal(server.paidPosts, 0);
  });

  it("resume with a spend marker and no trusted artifacts fails closed instead of re-POSTing", async () => {
    let preGeneratePostCalls = 0;
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      resumeHints: { generatePostSent: true },
      preGeneratePost: async () => {
        preGeneratePostCalls += 1;
      },
    }));

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /resume refused a second paid generation/i);
    assert.match(result.error ?? "", /human retry required/i);
    // The free preflight ran; the paid POST did not, and the marker hook was
    // never re-invoked for the dead attempt.
    assert.equal(server.preflightPosts, 1);
    assert.equal(server.paidPosts, 0);
    assert.equal(preGeneratePostCalls, 0);
    // Authority for the canonical final path is revoked before failing.
    const finalPath = world.generatedPaths.getGeneratedRenderPath("dapital", "queue-001-seam");
    assert.deepEqual(world.invalidatedPaths, [finalPath]);
  });

  it("lets a queue abort propagate from a phase edge without converting it to a failed result", async () => {
    await assert.rejects(
      renderOneExclusiveVideo(baseInput(world, server, {
        onPhase: async (phase) => {
          if (phase === "Generating media") {
            throw new ExclusiveJobAbortedError("job-1", "paused by operator");
          }
        },
      })),
      (error: unknown) => isExclusiveJobAbortedError(error),
    );
    // The abort fired at the phase edge before the paid POST left the process.
    assert.equal(server.paidPosts, 0);
  });

  it("swallows ordinary narration errors without altering the render outcome", async () => {
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      onPhase: async () => {
        throw new Error("progress endpoint hiccup");
      },
    }));
    // The item still ran to its normal outcome (the SSE error double).
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /stop-here-before-any-paid-work/);
    assert.equal(server.paidPosts, 1);
  });

  it("resume with generatePostSent=false keeps the fresh single-POST path", async () => {
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      resumeHints: { generatePostSent: false },
    }));

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /stop-here-before-any-paid-work/);
    assert.equal(server.paidPosts, 1);
  });

  /** Persists a paid-artifact set that passes the A2.3 resume precondition
   * (>5MB final render + digest-bound sidecar + props) but whose narration
   * audio files were never written under GENERATED_DIR. */
  async function persistPaidArtifactsWithoutNarration(): Promise<{ finalPath: string }> {
    const contract = contractFor();
    const authority = createExclusiveVisualContractAuthority(contract);
    const finalPath = world.generatedPaths.getGeneratedRenderPath("dapital", "queue-001-seam");
    const propsPath = world.generatedPaths.getGeneratedPropsPath("dapital", "queue-001-seam");
    const sidecarPath = world.generatedPaths.getGeneratedQualityContractPath("dapital", "queue-001-seam");
    await mkdir(path.dirname(finalPath), { recursive: true });
    await mkdir(path.dirname(propsPath), { recursive: true });
    await writeFile(finalPath, Buffer.alloc(5_000_001));
    await writeFile(sidecarPath, JSON.stringify(authority), "utf8");
    await writeFile(propsPath, JSON.stringify({
      authoritativeQualityContract: authority,
      fps: 30,
      segments: [
        {
          lineNumber: 1,
          speaker: "peter",
          text: "hello",
          durationInFrames: 60,
          audioUrl: "/generated/audio/dapital-queue-001-seam-seg0.mp3",
        },
        {
          lineNumber: 2,
          speaker: "stewie",
          text: "world",
          durationInFrames: 60,
          audioUrl: "/generated/audio/dapital-queue-001-seam-seg1.mp3",
        },
      ],
    }), "utf8");
    return { finalPath };
  }

  it("resume fails closed when the neutral-bg gate WAV would be rebuilt from missing narration", async () => {
    const { finalPath } = await persistPaidArtifactsWithoutNarration();
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      gate: true,
      speedMode: false,
      gateNeutralBackground: true,
      resumeHints: { generatePostSent: true },
    }));

    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /resume refused a second paid generation/i);
    assert.match(result.error ?? "", /narration audio needed to rebuild the QA gate WAV is missing/i);
    // No second paid POST, authority revoked, and the paid bytes quarantined
    // (never silently gated as a silent-narration variant).
    assert.equal(server.paidPosts, 0);
    assert.deepEqual(world.invalidatedPaths, [finalPath]);
    assert.equal(existsSync(finalPath), false);
  });

  it("scopes the narration precondition to attempts that would rebuild the gate WAV", async () => {
    await persistPaidArtifactsWithoutNarration();
    const result = await renderOneExclusiveVideo(baseInput(world, server, {
      gate: true,
      speedMode: false,
      gateNeutralBackground: false,
      resumeHints: { generatePostSent: true },
    }));

    // gateNeutralBackground=0 gates the delivered file, whose audio is
    // already muxed in — the resume proceeds into the free gates (and fails
    // later on the synthetic props), never on the narration precondition and
    // never with a second paid POST.
    assert.equal(result.status, "failed");
    assert.doesNotMatch(result.error ?? "", /narration audio needed to rebuild/i);
    assert.doesNotMatch(result.error ?? "", /resume refused a second paid generation/i);
    assert.equal(server.paidPosts, 0);
  });
});
