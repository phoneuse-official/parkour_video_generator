#!/usr/bin/env node

import { execSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";

import {
  buildRootEnv,
  buildProductionWorkerConfigs,
  findSqliteNode,
  fillBlankEnvValues,
  loadRootEnvFiles,
  parseWorkerCount,
} from "./dev-node-utils.mjs";

const repoRoot = process.cwd();
const rootEnv = loadRootEnvFiles(repoRoot);
Object.assign(process.env, buildRootEnv({ baseEnv: process.env, rootEnv }));

const webPort = Number(process.env.PORT || 3000);
const workerPort = Number(process.env.VIDEO_WORKER_PORT || 8789);
const webDir = path.join(repoRoot, "apps", "web");
const sqliteNode = findSqliteNode();
const productionWorkerCount = parseWorkerCount(process.env.PARKOURFORGE_PRODUCTION_WORKERS ?? "3");
process.env.HARD_AD_UPLOAD_TICKET_SECRET ||= randomBytes(32).toString("hex");
process.env.HARD_AD_UPLOAD_ALLOWED_ORIGINS ||= [
  `http://127.0.0.1:${webPort}`,
  `http://localhost:${webPort}`,
].join(",");
process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE ||= `http://127.0.0.1:${workerPort}`;
// buildRootEnv intentionally lets root env files win. Mirror generated
// fallbacks into that layer as well so copied templates with blank values do
// not erase the per-session dev credentials during spawn.
fillBlankEnvValues(rootEnv, {
  HARD_AD_UPLOAD_TICKET_SECRET: process.env.HARD_AD_UPLOAD_TICKET_SECRET,
  HARD_AD_UPLOAD_ALLOWED_ORIGINS: process.env.HARD_AD_UPLOAD_ALLOWED_ORIGINS,
  NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE: process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE,
});

function freePort(port) {
  try {
    const output = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

    if (!output) {
      return;
    }

    for (const pid of output.split("\n").filter(Boolean)) {
      process.stderr.write(`[dev] freeing port ${port} (pid ${pid})\n`);
      try {
        process.kill(Number(pid), "SIGTERM");
      } catch {
        // Process already exited.
      }
    }

    execSync("sleep 0.5");
  } catch {
    // Port is already free.
  }
}

for (const port of [webPort, workerPort]) {
  freePort(port);
}

const processes = [
  {
    name: "web",
    command: sqliteNode ?? "pnpm",
    args: sqliteNode
      ? [path.join(webDir, "node_modules", "next", "dist", "bin", "next"), "dev", "--webpack", "-H", "127.0.0.1", "-p", String(webPort)]
      : ["run", "dev:web"],
    cwd: sqliteNode ? webDir : repoRoot,
  },
  {
    name: "worker",
    command: "pnpm",
    args: ["run", "worker:dev"],
    cwd: repoRoot,
  },
  ...(
    sqliteNode && productionWorkerCount > 0
      ? buildProductionWorkerConfigs({
          count: productionWorkerCount,
          nodePath: sqliteNode,
          webBaseUrl: `http://127.0.0.1:${webPort}`,
          webDir,
        })
      : []
  ),
];

if (!sqliteNode && productionWorkerCount > 0) {
  process.stderr.write(
    "[dev] production workers disabled: no Node 22.5+ binary with node:sqlite was found. Set PARKOURFORGE_NODE=/path/to/node if needed.\n",
  );
}

const children = new Set();
const scheduledStarts = new Set();
let shuttingDown = false;
const isWindows = process.platform === "win32";

function writePrefixed(name, stream, chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    stream.write(`[${name}] ${line}\n`);
  }
}

function stopChild(child, signal) {
  try {
    if (isWindows) {
      child.kill(signal);
      return;
    }
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Process already exited.
    }
  }
}

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  process.exitCode = exitCode;

  for (const timer of scheduledStarts) {
    clearTimeout(timer);
  }
  scheduledStarts.clear();

  for (const child of children) {
    stopChild(child, signal);
  }

  setTimeout(() => {
    for (const child of children) {
      stopChild(child, "SIGTERM");
    }
  }, 1500).unref();
}

function startProcess(processConfig) {
  if (shuttingDown) {
    return;
  }
  const child = spawn(processConfig.command, processConfig.args, {
    cwd: processConfig.cwd ?? repoRoot,
    env: buildRootEnv({
      baseEnv: process.env,
      rootEnv,
      processEnv: processConfig.env ?? {},
    }),
    detached: !isWindows,
    stdio: ["inherit", "pipe", "pipe"],
  });

  children.add(child);
  child.stdout.on("data", (chunk) => writePrefixed(processConfig.name, process.stdout, chunk));
  child.stderr.on("data", (chunk) => writePrefixed(processConfig.name, process.stderr, chunk));

  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!shuttingDown) {
      const label = signal ? `signal ${signal}` : `exit code ${code ?? 0}`;
      process.stderr.write(`[dev] ${processConfig.name} stopped with ${label}\n`);
      shutdown("SIGINT", code ?? 1);
    }
    if (shuttingDown && children.size === 0) {
      process.exit(process.exitCode ?? 0);
    }
  });
}

for (const processConfig of processes) {
  const delay = Number(processConfig.startDelayMs ?? 0);
  if (delay > 0) {
    const timer = setTimeout(() => {
      scheduledStarts.delete(timer);
      startProcess(processConfig);
    }, delay);
    timer.unref?.();
    scheduledStarts.add(timer);
  } else {
    startProcess(processConfig);
  }
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));
