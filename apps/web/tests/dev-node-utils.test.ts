import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildProductionWorkerConfigs,
  buildRootEnv,
  fillBlankEnvValues,
  isSqliteCapableVersion,
  parseDotEnvText,
  parseNodeMajorMinor,
  parseWorkerCount,
} from "../../../scripts/dev-node-utils.mjs";

describe("dev node utilities", () => {
  it("detects Node versions that can run the sqlite production queue", () => {
    assert.deepEqual(parseNodeMajorMinor("v25.2.1"), { major: 25, minor: 2 });
    assert.deepEqual(parseNodeMajorMinor("22.5.0"), { major: 22, minor: 5 });
    assert.equal(isSqliteCapableVersion("v22.4.0"), false);
    assert.equal(isSqliteCapableVersion("v22.5.0"), true);
    assert.equal(isSqliteCapableVersion("v25.2.1"), true);
  });

  it("builds one process config per requested production worker", () => {
    const configs = buildProductionWorkerConfigs({
      count: 2,
      nodePath: "/usr/local/bin/node",
      webBaseUrl: "http://127.0.0.1:3000",
      webDir: "/repo/apps/web",
    });

    assert.equal(configs.length, 2);
    assert.equal(configs[0].name, "prod-1");
    assert.equal(configs[0].command, "/usr/local/bin/node");
    assert.equal(configs[0].cwd, "/repo/apps/web");
    assert.deepEqual(configs[0].args, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/production-worker.ts",
    ]);
    assert.equal(configs[0].env.PRODUCTION_WORKER_BASE_URL, "http://127.0.0.1:3000");
    assert.equal(configs[0].startDelayMs, 0);
    assert.equal(configs[1].name, "prod-2");
    assert.equal(configs[1].startDelayMs, 1500);
  });

  it("defaults production workers to three when no override is provided", () => {
    assert.equal(parseWorkerCount(undefined), 3);
  });

  it("uses root env values as authoritative child process env", () => {
    assert.deepEqual(parseDotEnvText("OPENAI_API_KEY=root-key\nQUOTED='root quoted'\n# ignored\nBAD LINE"), {
      OPENAI_API_KEY: "root-key",
      QUOTED: "root quoted",
    });

    const childEnv = buildRootEnv({
      baseEnv: {
        NODE_ENV: "test",
        OPENAI_API_KEY: "stale-package-key",
        VIDEO_WORKER_BASE: "http://old-worker",
        KEEP_ME: "base",
      },
      rootEnv: {
        OPENAI_API_KEY: "root-key",
        VIDEO_WORKER_BASE: "http://root-worker",
      },
      processEnv: {
        OPENAI_API_KEY: "process-stale-key",
        PRODUCTION_WORKER_BASE_URL: "http://127.0.0.1:3000",
      },
    }) as Record<string, string | undefined>;

    assert.equal(childEnv.OPENAI_API_KEY, "root-key");
    assert.equal(childEnv.VIDEO_WORKER_BASE, "http://root-worker");
    assert.equal(childEnv.PRODUCTION_WORKER_BASE_URL, "http://127.0.0.1:3000");
    assert.equal(childEnv.KEEP_ME, "base");
  });

  it("fills copied-template blanks without overriding real root values", () => {
    const rootEnv = {
      HARD_AD_UPLOAD_TICKET_SECRET: "",
      HARD_AD_UPLOAD_ALLOWED_ORIGINS: "https://configured.example",
    };
    fillBlankEnvValues(rootEnv, {
      HARD_AD_UPLOAD_TICKET_SECRET: "generated-secret",
      HARD_AD_UPLOAD_ALLOWED_ORIGINS: "http://localhost:3000",
    });
    assert.equal(rootEnv.HARD_AD_UPLOAD_TICKET_SECRET, "generated-secret");
    assert.equal(rootEnv.HARD_AD_UPLOAD_ALLOWED_ORIGINS, "https://configured.example");
  });
});
