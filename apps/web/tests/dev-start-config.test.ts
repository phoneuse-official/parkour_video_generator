import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

describe("dev start configuration", () => {
  it("lets each local service use a port environment override", () => {
    const packageJson = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    assert.match(packageJson.scripts["worker:dev"], /\$\{VIDEO_WORKER_PORT:-8789\}/);
    assert.match(packageJson.scripts["projectx:dev"], /\$\{PROJECTX_PORT:-8790\}/);

    const startScript = readFileSync(path.join(repoRoot, "start.sh"), "utf8");
    assert.match(startScript, /WEB_PORT="\$\{PORT:-3000\}"/);
    assert.match(startScript, /WORKER_PORT="\$\{VIDEO_WORKER_PORT:-8789\}"/);
    assert.match(startScript, /STUDIO_PORT="\$\{PROJECTX_PORT:-8790\}"/);
    assert.match(startScript, /--port "\$WORKER_PORT"/);
    assert.match(startScript, /--port "\$STUDIO_PORT"/);
    assert.match(startScript, /PORT="\$WEB_PORT" pnpm --filter @parkourforge\/web dev/);
  });
});
