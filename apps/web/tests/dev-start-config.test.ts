import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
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

  it("shares local upload settings between the web and video worker in full mode", () => {
    const fixture = mkdtempSync(path.join(os.tmpdir(), "parkourforge-start-"));
    try {
      for (const directory of [".venv/bin", "services/video-worker", "services/projectX"]) {
        mkdirSync(path.join(fixture, directory), { recursive: true });
      }
      copyFileSync(path.join(repoRoot, "start.sh"), path.join(fixture, "start.sh"));
      const recordSettings = 'printf "%s\\n" "$HARD_AD_UPLOAD_TICKET_SECRET" "$HARD_AD_UPLOAD_ALLOWED_ORIGINS"';
      writeFileSync(path.join(fixture, ".venv/bin/python"), `#!/bin/bash
if [[ "$PWD" == */video-worker ]]; then
  ${recordSettings} > ../../worker-settings
fi
`, { mode: 0o755 });
      writeFileSync(path.join(fixture, "pnpm"), `#!/bin/bash
${recordSettings} > web-settings
`, { mode: 0o755 });
      writeFileSync(path.join(fixture, ".env.local"), [
        "PORT=3010",
        "HARD_AD_UPLOAD_TICKET_SECRET=",
        "HARD_AD_UPLOAD_ALLOWED_ORIGINS=",
      ].join("\n"));
      execFileSync("bash", ["start.sh", "full"], {
        cwd: fixture,
        env: { ...process.env, PATH: `${fixture}${path.delimiter}${process.env.PATH}` },
      });
      const webSettings = readFileSync(path.join(fixture, "web-settings"), "utf8");
      assert.equal(readFileSync(path.join(fixture, "worker-settings"), "utf8"), webSettings);
      const [secret, origins] = webSettings.split("\n");
      assert.match(secret, /^[a-f0-9]{64}$/);
      assert.equal(origins, "http://127.0.0.1:3010,http://localhost:3010");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("passes the root .env.local to the standalone Studio worker when present", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const fixture = mkdtempSync(path.join(os.tmpdir(), "parkourforge-studio-"));
    try {
      for (const directory of [".venv/bin", "services/projectX"]) {
        mkdirSync(path.join(fixture, directory), { recursive: true });
      }
      writeFileSync(path.join(fixture, ".venv/bin/python"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', {
        mode: 0o755,
      });
      const launchArgs = () => execFileSync("sh", ["-c", scripts["projectx:dev"]], {
        cwd: fixture,
        env: { ...process.env, PROJECTX_PORT: "8798" },
        encoding: "utf8",
      }).trim().split("\n");
      const defaultArgs = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8798"];
      assert.deepEqual(launchArgs(), defaultArgs);
      writeFileSync(path.join(fixture, ".env.local"), "GIPHY_API_KEY=fixture\n");
      assert.deepEqual(launchArgs(), [...defaultArgs, "--env-file", "../../.env.local"]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
