#!/usr/bin/env node

import { spawn } from "node:child_process";
import path from "node:path";

import { buildRootEnv, loadRootEnvFiles } from "./dev-node-utils.mjs";

const repoRoot = process.cwd();
const webDir = path.join(repoRoot, "apps", "web");
const rootEnv = loadRootEnvFiles(repoRoot);
const port = process.env.PORT || "3000";

const child = spawn(
  "pnpm",
  ["--dir", webDir, "start"],
  {
    cwd: repoRoot,
    env: buildRootEnv({
      baseEnv: process.env,
      rootEnv,
      processEnv: {
        PORT: port,
      },
    }),
    stdio: "inherit",
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
