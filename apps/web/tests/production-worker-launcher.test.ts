import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";

describe("production worker launcher", () => {
  it("allows same-origin local worker starts and builds the web base URL", async () => {
    const {
      productionWorkerBaseUrlForRequest,
      productionWorkerStartAccessError,
    } = await import("../lib/productionWorkerLauncher");
    const req = new Request("http://127.0.0.1:3000/api/production/workers", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
      },
    });

    assert.equal(productionWorkerStartAccessError(req), null);
    assert.equal(productionWorkerBaseUrlForRequest(req), "http://127.0.0.1:3000");
  });

  it("blocks remote and cross-origin worker starts", async () => {
    const { productionWorkerStartAccessError } = await import("../lib/productionWorkerLauncher");

    assert.match(
      productionWorkerStartAccessError(
        new Request("https://example.com/api/production/workers", {
          method: "POST",
          headers: { host: "example.com" },
        }),
      ) ?? "",
      /local host/i,
    );
    assert.match(
      productionWorkerStartAccessError(
        new Request("http://127.0.0.1:3000/api/production/workers", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "https://example.com",
          },
        }),
      ) ?? "",
      /cross-origin/i,
    );
  });

  it("builds the documented production worker command", async () => {
    const { productionWorkerStartCommand } = await import("../lib/productionWorkerLauncher");
    const command = productionWorkerStartCommand("/repo/root");

    assert.equal(command.command, "pnpm");
    assert.deepEqual(command.args, ["production:worker"]);
    assert.equal(command.cwd, "/repo/root");
    assert.equal(command.label, "pnpm production:worker");
  });

  it("fails fast when the production worker process cannot be spawned", async () => {
    const { startProductionWorkerProcess } = await import("../lib/productionWorkerLauncher");
    const child = new EventEmitter() as EventEmitter & {
      pid?: number;
      unref: () => void;
    };
    child.unref = () => undefined;

    assert.throws(
      () => startProductionWorkerProcess({
        repoRoot: "/repo/root",
        baseUrl: "http://127.0.0.1:3000",
        spawnProcess: (() => child) as never,
      }),
      /Failed to start pnpm production:worker/i,
    );
  });
});
