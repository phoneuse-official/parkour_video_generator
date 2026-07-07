#!/usr/bin/env node

import { spawn } from "node:child_process";
import path from "node:path";

import { buildRootEnv, findSqliteNode, loadRootEnvFiles } from "./dev-node-utils.mjs";

const repoRoot = process.cwd();
const webDir = path.join(repoRoot, "apps", "web");
const rootEnv = loadRootEnvFiles(repoRoot);
Object.assign(process.env, buildRootEnv({ baseEnv: process.env, rootEnv }));
const sqliteNode = findSqliteNode();

if (!sqliteNode) {
  console.error(
    "Production workers require Node 22.5+ with node:sqlite. Set PARKOURFORGE_NODE=/path/to/node or install a current Node.",
  );
  process.exit(1);
}

const child = spawn(
  sqliteNode,
  [
    "--conditions=react-server",
    path.join(webDir, "node_modules", "tsx", "dist", "cli.mjs"),
    "scripts/production-worker.ts",
    ...process.argv.slice(2),
  ],
  {
    cwd: webDir,
    env: buildRootEnv({ baseEnv: process.env, rootEnv }),
    stdio: "inherit",
  },
);

let shutdownTimer = null;
let shutdownSignal = null;

function forwardShutdown(signal) {
  if (shutdownSignal) {
    return;
  }
  shutdownSignal = signal;
  child.kill(signal);
  shutdownTimer = setTimeout(() => {
    child.kill("SIGKILL");
  }, 15_000);
  shutdownTimer.unref?.();
}

process.on("SIGINT", () => forwardShutdown("SIGINT"));
process.on("SIGTERM", () => forwardShutdown("SIGTERM"));

child.on("exit", (code, signal) => {
  if (shutdownTimer) {
    clearTimeout(shutdownTimer);
  }
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
