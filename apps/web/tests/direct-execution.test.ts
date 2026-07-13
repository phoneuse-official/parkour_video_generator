import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { isDirectExecution } from "../lib/_node/directExecution";

type ProcessResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

async function runNode(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<ProcessResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

describe("direct ESM execution guard", () => {
  it("distinguishes direct execution, ordinary imports, and a symlinked argv entry", async () => {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), "parkourforge-direct-execution-"));
    try {
      const modulePath = path.join(fixtureRoot, "module.mjs");
      const importerPath = path.join(fixtureRoot, "importer.mjs");
      const currentPath = path.join(fixtureRoot, "parkourforge-current.mjs");
      await writeFile(modulePath, "export {};\n");
      await writeFile(importerPath, "export {};\n");
      await symlink(modulePath, currentPath);
      const moduleUrl = pathToFileURL(modulePath).href;

      assert.equal(isDirectExecution(moduleUrl, modulePath), true);
      assert.equal(isDirectExecution(moduleUrl, importerPath), false);
      assert.equal(isDirectExecution(moduleUrl, currentPath), true);
      assert.equal(isDirectExecution(moduleUrl, undefined), false);
      assert.equal(isDirectExecution(moduleUrl, path.join(fixtureRoot, "missing.mjs")), false);
      assert.equal(isDirectExecution("https://example.invalid/module.mjs", modulePath), false);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("runs the Exclusive batch CLI through the stable release symlink but not when imported", async () => {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), "parkourforge-symlink-entrypoint-"));
    try {
      const webRoot = path.resolve(import.meta.dirname, "..");
      const repoRoot = path.resolve(webRoot, "../..");
      const currentRoot = path.join(fixtureRoot, "parkourforge-current");
      const generatedDir = path.join(fixtureRoot, "generated");
      const importerPath = path.join(fixtureRoot, "importer.mts");
      await symlink(repoRoot, currentRoot);
      const symlinkedEntrypoint = path.join(
        currentRoot,
        "apps",
        "web",
        "lib",
        "dapitalClientBatch.ts",
      );
      const env = {
        ...process.env,
        GENERATED_DIR: generatedDir,
        VPS_RENDER_SCHEDULER_STATE_PATH: path.join(fixtureRoot, "scheduler.json"),
      };
      const nodeArgs = ["--conditions=react-server", "--import", "tsx"];
      const conflictingModes = ["--run-supply=/does-not-run", "--run-batch=/does-not-run"];

      const direct = await runNode(
        [...nodeArgs, symlinkedEntrypoint, ...conflictingModes],
        webRoot,
        env,
      );
      assert.equal(direct.signal, null);
      assert.equal(direct.code, 1);
      assert.match(direct.stderr, /requires exactly one run mode/i);

      await writeFile(
        importerPath,
        `await import(${JSON.stringify(pathToFileURL(symlinkedEntrypoint).href)});\n` +
          `console.log("import-complete");\n`,
      );
      const imported = await runNode(
        [...nodeArgs, importerPath, ...conflictingModes],
        webRoot,
        env,
      );
      assert.equal(imported.signal, null);
      assert.equal(imported.code, 0);
      assert.match(imported.stdout, /import-complete/);
      assert.doesNotMatch(imported.stderr, /requires exactly one run mode/i);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });
});
