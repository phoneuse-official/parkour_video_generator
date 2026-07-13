import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { after, before, describe, it } from "node:test";

import { resolveOpenAIUsageBudgetConfig } from "../lib/_node/openaiUsageBudgetConfig";
import { releaseOpenAIUsageBudgetLock } from "../lib/_node/openaiClient";

const execFileAsync = promisify(execFile);
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFINITELY_UNUSED_PID = 2_147_483_647;

function parseProcStartTicks(raw: string, expectedPid: number): string {
  const firstSpace = raw.indexOf(" ");
  const commandEnd = raw.lastIndexOf(")");
  const pid = Number(raw.slice(0, firstSpace));
  const suffix = commandEnd >= 0 ? raw.slice(commandEnd + 1).trim().split(/\s+/) : [];
  const startTicks = suffix[19];
  if (pid !== expectedPid || !startTicks || !/^\d+$/.test(startTicks)) {
    throw new Error(`Could not read process start ticks for test pid ${expectedPid}.`);
  }
  return startTicks;
}

async function usageLockOwnerReceipt(options: {
  token: string;
  pid: number;
  live: boolean;
}): Promise<string> {
  const receipt: Record<string, unknown> = {
    version: 1,
    token: options.token,
    pid: options.pid,
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
  };
  if (process.platform === "linux") {
    receipt.bootId = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
    receipt.processStartTicks = options.live
      ? parseProcStartTicks(await readFile(`/proc/${options.pid}/stat`, "utf8"), options.pid)
      : "1";
  }
  return JSON.stringify(receipt);
}

async function writeStaleUsageLock(options: {
  lockDir: string;
  token: string;
  pid: number;
  live: boolean;
}): Promise<void> {
  await mkdir(options.lockDir, { recursive: true });
  await writeFile(
    path.join(options.lockDir, `.owner-${options.token}`),
    await usageLockOwnerReceipt(options),
    "utf8",
  );
  const staleTime = new Date(Date.now() - 120_000);
  await utimes(options.lockDir, staleTime, staleTime);
}

async function writeStaleLegacyUsageLock(options: {
  lockDir: string;
  token: string;
  pid: number;
}): Promise<void> {
  await mkdir(options.lockDir, { recursive: true });
  await writeFile(
    path.join(options.lockDir, `.owner-${options.token}`),
    JSON.stringify({ pid: options.pid, createdAt: new Date().toISOString() }),
    "utf8",
  );
  const staleTime = new Date(Date.now() - 120_000);
  await utimes(options.lockDir, staleTime, staleTime);
}

describe("OpenAI cross-process usage guard", () => {
  let generatedDir = "";

  before(async () => {
    generatedDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-openai-usage-"));
  });

  after(async () => {
    await rm(generatedDir, { recursive: true, force: true });
  });

  async function claim(
    kind: "responses" | "images",
    options: { dir?: string; limit?: number } = {},
  ): Promise<void> {
    const source = [
      "import { claimOpenAIUsageBudget } from './lib/_node/openaiClient.ts';",
      `await claimOpenAIUsageBudget(${JSON.stringify(kind)}, 'test-model');`,
    ].join("\n");
    await execFileAsync(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      source,
    ], {
      cwd: webRoot,
      env: {
        ...process.env,
        GENERATED_DIR: options.dir ?? generatedDir,
        OPENAI_DAILY_RESPONSES_LIMIT: String(options.limit ?? 8),
        OPENAI_DAILY_IMAGE_LIMIT: String(options.limit ?? 8),
      },
      maxBuffer: 1024 * 1024,
    });
  }

  it("serializes atomic response/image claims from separate processes without lost updates", async () => {
    await Promise.all(Array.from({ length: 8 }, () => [
      claim("responses"),
      claim("images"),
    ]).flat());

    const guardPath = path.join(generatedDir, "history", "openai-usage-guard.json");
    const state = JSON.parse(await readFile(guardPath, "utf8")) as {
      date?: string;
      responses?: number;
      images?: number;
    };
    assert.equal(state.date, new Date().toISOString().slice(0, 10));
    assert.equal(state.responses, 8);
    assert.equal(state.images, 8);
    assert.equal((await stat(guardPath)).mode & 0o777, 0o600);
    assert.equal(
      (await readdir(path.dirname(guardPath))).some((name) =>
        name.startsWith(`${path.basename(guardPath)}.`) && name.endsWith(".tmp")
      ),
      false,
    );

    await assert.rejects(claim("responses"), /daily responses limit reached \(8\/8\)/i);
    await assert.rejects(claim("images"), /daily images limit reached \(8\/8\)/i);

    const unchanged = JSON.parse(await readFile(guardPath, "utf8")) as {
      responses?: number;
      images?: number;
    };
    assert.equal(unchanged.responses, 8);
    assert.equal(unchanged.images, 8);
  });

  it("syncs each private budget claim before and after its atomic rename", async () => {
    const source = await readFile(path.join(webRoot, "lib/_node/openaiClient.ts"), "utf8");
    const claimStart = source.indexOf("export async function claimOpenAIUsageBudget");
    const privateOpen = source.indexOf('tempHandle = await open(tempPath, "wx", 0o600)', claimStart);
    const fileSync = source.indexOf("await tempHandle.sync()", privateOpen);
    const stateRename = source.indexOf("await rename(tempPath, OPENAI_USAGE_GUARD_PATH)", fileSync);
    const parentOpen = source.indexOf('await open(OPENAI_USAGE_DIR, "r")', stateRename);
    const parentSync = source.indexOf("await parentHandle.sync()", parentOpen);
    assert.ok(claimStart > 0 && claimStart < privateOpen);
    assert.ok(privateOpen < fileSync && fileSync < stateRename);
    assert.ok(stateRename < parentOpen && parentOpen < parentSync);
  });

  it("does not let a stale owner release a fresh waiter's lock directory", async () => {
    const lockDir = path.join(generatedDir, "owner-release-race.lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(path.join(lockDir, ".owner-new-waiter"), "new", "utf8");

    await releaseOpenAIUsageBudgetLock(lockDir, "stale-owner");

    assert.deepEqual(await readdir(lockDir), [".owner-new-waiter"]);
  });

  it("recovers a crashed stale lock and leaves no lock directory after the claim", async () => {
    const crashDir = path.join(generatedDir, "crash-recovery");
    const lockDir = path.join(crashDir, "history", "openai-usage-guard.json.lock");
    await writeStaleUsageLock({
      lockDir,
      token: "crashed-process",
      pid: DEFINITELY_UNUSED_PID,
      live: false,
    });

    await claim("responses", { dir: crashDir, limit: 2 });

    const guardPath = path.join(crashDir, "history", "openai-usage-guard.json");
    const state = JSON.parse(await readFile(guardPath, "utf8")) as { responses?: number };
    assert.equal(state.responses, 1);
    await assert.rejects(access(lockDir), /ENOENT/);
  });

  it("recovers the exact legacy owner schema only when its PID is definitively dead", async () => {
    const legacyDir = path.join(generatedDir, "legacy-crash-recovery");
    const lockDir = path.join(legacyDir, "history", "openai-usage-guard.json.lock");
    await writeStaleLegacyUsageLock({
      lockDir,
      token: "legacy-crashed-process",
      pid: DEFINITELY_UNUSED_PID,
    });

    await claim("responses", { dir: legacyDir, limit: 2 });

    const guardPath = path.join(legacyDir, "history", "openai-usage-guard.json");
    const state = JSON.parse(await readFile(guardPath, "utf8")) as { responses?: number };
    assert.equal(state.responses, 1);
    await assert.rejects(access(lockDir), /ENOENT/);
  });

  it("serializes two stale-lock contenders without losing either counter update", async () => {
    const contentionDir = path.join(generatedDir, "stale-contention");
    const lockDir = path.join(contentionDir, "history", "openai-usage-guard.json.lock");
    await writeStaleUsageLock({
      lockDir,
      token: "crashed-process",
      pid: DEFINITELY_UNUSED_PID,
      live: false,
    });

    await Promise.all([
      claim("responses", { dir: contentionDir, limit: 2 }),
      claim("responses", { dir: contentionDir, limit: 2 }),
    ]);

    const guardPath = path.join(contentionDir, "history", "openai-usage-guard.json");
    const state = JSON.parse(await readFile(guardPath, "utf8")) as { responses?: number };
    assert.equal(state.responses, 2);
    await assert.rejects(access(lockDir), /ENOENT/);
    await assert.rejects(access(`${lockDir}.takeover`), /ENOENT/);
  });

  it("never steals stale-timestamp modern or legacy locks from a still-live owner", async () => {
    const liveDir = path.join(generatedDir, "live-stale-owner");
    const lockDir = path.join(liveDir, "history", "openai-usage-guard.json.lock");
    const ownerToken = `live-${process.pid}`;
    await writeStaleUsageLock({
      lockDir,
      token: ownerToken,
      pid: process.pid,
      live: true,
    });
    const legacyLiveDir = path.join(generatedDir, "legacy-live-stale-owner");
    const legacyLockDir = path.join(
      legacyLiveDir,
      "history",
      "openai-usage-guard.json.lock",
    );
    const legacyOwnerToken = `legacy-live-${process.pid}`;
    await writeStaleLegacyUsageLock({
      lockDir: legacyLockDir,
      token: legacyOwnerToken,
      pid: process.pid,
    });

    await Promise.all([
      assert.rejects(
        claim("responses", { dir: liveDir, limit: 2 }),
        /timed out acquiring the OpenAI usage-budget lock/i,
      ),
      assert.rejects(
        claim("responses", { dir: legacyLiveDir, limit: 2 }),
        /timed out acquiring the OpenAI usage-budget lock/i,
      ),
    ]);

    const retainedOwner = JSON.parse(
      await readFile(path.join(lockDir, `.owner-${ownerToken}`), "utf8"),
    ) as { token?: string; pid?: number };
    assert.equal(retainedOwner.token, ownerToken);
    assert.equal(retainedOwner.pid, process.pid);
    await assert.rejects(
      access(path.join(liveDir, "history", "openai-usage-guard.json")),
      /ENOENT/,
    );
    await assert.rejects(access(`${lockDir}.takeover`), /ENOENT/);
    const retainedLegacyOwner = JSON.parse(
      await readFile(path.join(legacyLockDir, `.owner-${legacyOwnerToken}`), "utf8"),
    ) as { pid?: number };
    assert.equal(retainedLegacyOwner.pid, process.pid);
    await assert.rejects(
      access(path.join(legacyLiveDir, "history", "openai-usage-guard.json")),
      /ENOENT/,
    );
    await assert.rejects(access(`${legacyLockDir}.takeover`), /ENOENT/);
  });

  it("fails closed instead of stealing a stale lock with an unverifiable owner", async () => {
    const malformedDir = path.join(generatedDir, "malformed-stale-owner");
    const lockDir = path.join(malformedDir, "history", "openai-usage-guard.json.lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(path.join(lockDir, ".owner-unknown"), "not-json", "utf8");
    const staleTime = new Date(Date.now() - 120_000);
    await utimes(lockDir, staleTime, staleTime);

    await assert.rejects(
      claim("responses", { dir: malformedDir, limit: 2 }),
      /owner receipt is not valid JSON/i,
    );
    assert.equal(await readFile(path.join(lockDir, ".owner-unknown"), "utf8"), "not-json");
  });

  it("counts each actual HTTP retry attempt and blocks before exceeding the daily ceiling", async () => {
    const attemptDir = path.join(generatedDir, "http-attempt-budget");
    const source = [
      "let outboundAttempts = 0;",
      "globalThis.fetch = async () => { outboundAttempts += 1; return new Response('retry', { status: 500 }); };",
      "const { openaiStructuredOutput } = await import('./lib/_node/openaiClient.ts');",
      "try {",
      "  await openaiStructuredOutput({ prompt: 'mock only', schemaName: 'mock_budget', schema: { type: 'object', properties: {}, additionalProperties: false }, requestAttempts: 4 });",
      "  throw new Error('expected the request-attempt budget to stop retries');",
      "} catch (error) {",
      "  if (!/daily responses limit reached/i.test(error instanceof Error ? error.message : String(error))) throw error;",
      "}",
      "if (outboundAttempts !== 1) throw new Error(`expected one outbound attempt, saw ${outboundAttempts}`);",
    ].join("\n");
    await execFileAsync(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      source,
    ], {
      cwd: webRoot,
      env: {
        ...process.env,
        GENERATED_DIR: attemptDir,
        OPENAI_API_KEY: "mock-key-never-sent",
        OPENAI_DAILY_RESPONSES_LIMIT: "1",
        OPENAI_DAILY_IMAGE_LIMIT: "1",
      },
      maxBuffer: 1024 * 1024,
    });
    const state = JSON.parse(await readFile(
      path.join(attemptDir, "history", "openai-usage-guard.json"),
      "utf8",
    )) as { responses?: number };
    assert.equal(state.responses, 1);
  });

  it("counts Anthropic-compatible requests against the shared responses ceiling", async () => {
    const attemptDir = path.join(generatedDir, "anthropic-response-budget");
    const source = [
      "let outboundAttempts = 0;",
      "globalThis.fetch = async () => { outboundAttempts += 1; return Response.json({ content: [{ type: 'text', text: '{\\\"ok\\\":true}' }], stop_reason: 'end_turn' }); };",
      "const { claudeStructuredOutput } = await import('./lib/_node/anthropicClient.ts');",
      "const options = { prompt: 'mock only', schemaName: 'mock_anthropic_budget', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }, model: 'claude-sonnet-5', requestAttempts: 1 };",
      "await claudeStructuredOutput(options);",
      "try {",
      "  await claudeStructuredOutput(options);",
      "  throw new Error('expected the shared response budget to block the second request');",
      "} catch (error) {",
      "  if (!/daily responses limit reached/i.test(error instanceof Error ? error.message : String(error))) throw error;",
      "}",
      "if (outboundAttempts !== 1) throw new Error(`expected one outbound attempt, saw ${outboundAttempts}`);",
    ].join("\n");
    await execFileAsync(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      source,
    ], {
      cwd: webRoot,
      env: {
        ...process.env,
        GENERATED_DIR: attemptDir,
        ANTHROPIC_API_KEY: "mock-key-never-sent",
        OPENAI_DAILY_RESPONSES_LIMIT: "1",
        OPENAI_DAILY_IMAGE_LIMIT: "1",
      },
      maxBuffer: 1024 * 1024,
    });
    const state = JSON.parse(await readFile(
      path.join(attemptDir, "history", "openai-usage-guard.json"),
      "utf8",
    )) as { responses?: number };
    assert.equal(state.responses, 1);
  });

  it("keeps the OpenAI response deadline armed through body consumption", async () => {
    const attemptDir = path.join(generatedDir, "openai-body-timeout");
    const source = [
      "globalThis.fetch = async (_input, init) => new Response(new ReadableStream({ start(controller) { init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true }); } }), { status: 200, headers: { 'content-type': 'application/json' } });",
      "const { openaiStructuredOutput } = await import('./lib/_node/openaiClient.ts');",
      "const startedAt = Date.now();",
      "try {",
      "  await openaiStructuredOutput({ prompt: 'mock only', schemaName: 'mock_body_timeout', schema: { type: 'object', properties: {}, additionalProperties: false }, requestAttempts: 1, timeoutMs: 25 });",
      "  throw new Error('expected the response body deadline to abort');",
      "} catch (error) {",
      "  if (!/Responses API timed out/i.test(error instanceof Error ? error.message : String(error))) throw error;",
      "}",
      "if (Date.now() - startedAt >= 1000) throw new Error('response body deadline did not fire promptly');",
    ].join("\n");
    await execFileAsync(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      source,
    ], {
      cwd: webRoot,
      env: {
        ...process.env,
        GENERATED_DIR: attemptDir,
        OPENAI_API_KEY: "mock-key-never-sent",
        OPENAI_DAILY_RESPONSES_LIMIT: "2",
        OPENAI_DAILY_IMAGE_LIMIT: "2",
      },
      maxBuffer: 1024 * 1024,
    });
    const state = JSON.parse(await readFile(
      path.join(attemptDir, "history", "openai-usage-guard.json"),
      "utf8",
    )) as { responses?: number };
    assert.equal(state.responses, 1);
  });

  it("fails closed on malformed current-day state before any outbound HTTP attempt", async () => {
    const malformedDir = path.join(generatedDir, "malformed-state");
    const historyDir = path.join(malformedDir, "history");
    await mkdir(historyDir, { recursive: true });
    const guardPath = path.join(historyDir, "openai-usage-guard.json");
    await writeFile(guardPath, "{not-json", "utf8");
    const source = [
      "let outboundAttempts = 0;",
      "globalThis.fetch = async () => { outboundAttempts += 1; return new Response('{}', { status: 200 }); };",
      "const { openaiStructuredOutput } = await import('./lib/_node/openaiClient.ts');",
      "try {",
      "  await openaiStructuredOutput({ prompt: 'mock only', schemaName: 'malformed_guard', schema: { type: 'object', properties: {}, additionalProperties: false }, requestAttempts: 1 });",
      "  throw new Error('expected malformed usage state to fail closed');",
      "} catch (error) {",
      "  if (!/usage-budget state is malformed/i.test(error instanceof Error ? error.message : String(error))) throw error;",
      "}",
      "if (outboundAttempts !== 0) throw new Error(`expected zero outbound attempts, saw ${outboundAttempts}`);",
    ].join("\n");
    await execFileAsync(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      source,
    ], {
      cwd: webRoot,
      env: {
        ...process.env,
        GENERATED_DIR: malformedDir,
        OPENAI_API_KEY: "mock-key-never-sent",
        OPENAI_DAILY_RESPONSES_LIMIT: "2",
        OPENAI_DAILY_IMAGE_LIMIT: "2",
      },
      maxBuffer: 1024 * 1024,
    });
    assert.equal(await readFile(guardPath, "utf8"), "{not-json");
  });

  it("rejects invalid counters but resets a valid prior-day state", async () => {
    const invalidDir = path.join(generatedDir, "invalid-counter-state");
    const invalidHistoryDir = path.join(invalidDir, "history");
    await mkdir(invalidHistoryDir, { recursive: true });
    await writeFile(
      path.join(invalidHistoryDir, "openai-usage-guard.json"),
      JSON.stringify({
        date: new Date().toISOString().slice(0, 10),
        responses: -1,
        images: 0,
      }),
      "utf8",
    );
    await assert.rejects(
      claim("responses", { dir: invalidDir, limit: 2 }),
      /usage-budget state has invalid counters/i,
    );

    const priorDir = path.join(generatedDir, "prior-day-state");
    const priorHistoryDir = path.join(priorDir, "history");
    await mkdir(priorHistoryDir, { recursive: true });
    const priorDate = new Date(Date.now() - 48 * 60 * 60_000).toISOString().slice(0, 10);
    await writeFile(
      path.join(priorHistoryDir, "openai-usage-guard.json"),
      JSON.stringify({ date: priorDate, responses: 999, images: 999 }),
      "utf8",
    );
    await claim("responses", { dir: priorDir, limit: 2 });
    const reset = JSON.parse(await readFile(
      path.join(priorHistoryDir, "openai-usage-guard.json"),
      "utf8",
    )) as { date?: string; responses?: number; images?: number };
    assert.equal(reset.date, new Date().toISOString().slice(0, 10));
    assert.equal(reset.responses, 1);
    assert.equal(reset.images, 0);
  });
});

describe("OpenAI usage budget configuration", () => {
  it("documents zero as unlimited and reports it unsafe for production", () => {
    const config = resolveOpenAIUsageBudgetConfig({
      OPENAI_DAILY_IMAGE_LIMIT: "0",
      OPENAI_DAILY_RESPONSES_LIMIT: "0",
    });
    assert.equal(config.images.unlimited, true);
    assert.equal(config.responses.unlimited, true);
    assert.equal(config.productionGuarded, false);
  });

  it("reports finite production budgets without exposing credentials", () => {
    const config = resolveOpenAIUsageBudgetConfig({
      OPENAI_API_KEY: "must-not-leak",
      OPENAI_DAILY_IMAGE_LIMIT: "1200",
      OPENAI_DAILY_RESPONSES_LIMIT: "800",
    });
    assert.deepEqual(config, {
      images: {
        envName: "OPENAI_DAILY_IMAGE_LIMIT",
        limit: 1200,
        configured: true,
        unlimited: false,
      },
      responses: {
        envName: "OPENAI_DAILY_RESPONSES_LIMIT",
        limit: 800,
        configured: true,
        unlimited: false,
      },
      productionGuarded: true,
    });
    assert.doesNotMatch(JSON.stringify(config), /must-not-leak/);
  });

  it("uses finite defaults for blank, negative, or malformed values instead of failing open", () => {
    for (const value of ["", "-1", "1.5", "not-a-number"]) {
      const config = resolveOpenAIUsageBudgetConfig({
        OPENAI_DAILY_IMAGE_LIMIT: value,
        OPENAI_DAILY_RESPONSES_LIMIT: value,
      });
      assert.equal(config.images.limit, 40);
      assert.equal(config.responses.limit, 300);
      assert.equal(config.images.unlimited, false);
      assert.equal(config.responses.unlimited, false);
      assert.equal(config.productionGuarded, false);
    }
  });
});
