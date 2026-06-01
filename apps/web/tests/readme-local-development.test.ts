import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

describe("README local development guide", () => {
  it("documents install, start, port override, and verification commands for all local services", () => {
    const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");

    assert.match(readme, /\.venv\/bin\/pip install -r services\/video-worker\/requirements\.txt/);
    assert.match(readme, /\.venv\/bin\/pip install -r services\/projectX\/requirements\.txt/);
    assert.match(readme, /pnpm run projectx:dev/);
    assert.match(readme, /\.\/start\.sh studio/);
    assert.match(readme, /PROJECTX_PORT=8798/);
    assert.match(readme, /pnpm verify/);
  });
});
