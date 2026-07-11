import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function parseNodeMajorMinor(version) {
  const match = String(version).trim().match(/^v?(\d+)\.(\d+)/);
  if (!match) {
    return { major: 0, minor: 0 };
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function isSqliteCapableVersion(version) {
  const { major, minor } = parseNodeMajorMinor(version);
  return major > 22 || (major === 22 && minor >= 5);
}

export function nodeSupportsSqlite(nodePath) {
  try {
    const output = execFileSync(
      nodePath,
      ["-e", "console.log(process.version + ' ' + Boolean(process.getBuiltinModule?.('node:sqlite')))"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const [version, supportsSqlite] = output.split(/\s+/);
    return isSqliteCapableVersion(version) && supportsSqlite === "true";
  } catch {
    return false;
  }
}

export function findSqliteNode(env = process.env) {
  const candidates = [
    env.PARKOURFORGE_NODE,
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    process.execPath,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate) && nodeSupportsSqlite(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function parseWorkerCount(value, fallback = 3) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(0, Math.min(8, Math.floor(parsed)));
}

export function buildProductionWorkerConfigs({ count, nodePath, webBaseUrl, webDir }) {
  return Array.from({ length: count }, (_, index) => ({
    name: `prod-${index + 1}`,
    command: nodePath,
    args: ["--conditions=react-server", "--import", "tsx", "scripts/production-worker.ts"],
    cwd: webDir,
    startDelayMs: index * 1500,
    env: {
      PRODUCTION_WORKER_BASE_URL: webBaseUrl,
    },
  }));
}

export function parseDotEnvText(text) {
  const values = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

export function loadRootEnvFiles(repoRoot) {
  const values = {};
  for (const fileName of [".env", ".env.local"]) {
    const filePath = path.join(repoRoot, fileName);
    if (!existsSync(filePath)) {
      continue;
    }
    Object.assign(values, parseDotEnvText(readFileSync(filePath, "utf8")));
  }
  return values;
}

export function buildRootEnv({ baseEnv = process.env, rootEnv = {}, processEnv = {} } = {}) {
  return {
    ...baseEnv,
    ...processEnv,
    ...rootEnv,
  };
}

export function fillBlankEnvValues(target = {}, fallback = {}) {
  for (const [key, value] of Object.entries(fallback)) {
    if (!String(target[key] ?? "").trim() && String(value ?? "").trim()) {
      target[key] = value;
    }
  }
  return target;
}
