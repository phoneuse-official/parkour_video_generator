import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { loadEnvFiles } from "../lib/_node/loadEnv";

describe("root env loader", () => {
  it("loads repo-root env instead of package-local env", async () => {
    const repoRoot = await mkdtemp(path.join(tmpdir(), "parkourforge-root-env-"));
    const webDir = path.join(repoRoot, "apps", "web");
    await mkdir(webDir, { recursive: true });
    await writeFile(path.join(repoRoot, "pnpm-workspace.yaml"), 'packages:\n  - "apps/*"\n');
    await writeFile(path.join(repoRoot, ".env.local"), "PARKOURFORGE_TEST_ROOT_ENV=root-value\n");
    await writeFile(path.join(webDir, ".env.local"), "PARKOURFORGE_TEST_ROOT_ENV=package-value\n");

    delete process.env.PARKOURFORGE_TEST_ROOT_ENV;
    await loadEnvFiles(webDir);

    assert.equal(process.env.PARKOURFORGE_TEST_ROOT_ENV, "root-value");
    delete process.env.PARKOURFORGE_TEST_ROOT_ENV;
  });
});
