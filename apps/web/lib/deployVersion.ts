import { readFile } from "node:fs/promises";
import path from "node:path";

export type DeployVersion = {
  sha: string;
  shortSha: string;
  builtAt: string | null;
  environment: string;
  source: "environment" | "manifest" | "unknown";
};

type ReleaseManifest = {
  sha?: unknown;
  builtAt?: unknown;
};

async function readReleaseManifest(): Promise<ReleaseManifest | null> {
  const roots = [
    process.cwd(),
    path.resolve(process.cwd(), "..", ".."),
    "/opt/parkourforge",
  ];
  for (const root of roots) {
    try {
      return JSON.parse(await readFile(path.join(root, ".release-manifest.json"), "utf8")) as ReleaseManifest;
    } catch {
      // Try the next known root.
    }
  }
  return null;
}

export async function getDeployVersion(): Promise<DeployVersion> {
  const envSha = (
    process.env.APP_DEPLOY_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    ""
  ).trim();
  const envBuiltAt = (process.env.APP_BUILD_TIME || "").trim();
  const manifest = envSha ? null : await readReleaseManifest();
  const manifestSha = typeof manifest?.sha === "string" ? manifest.sha.trim() : "";
  const sha = envSha || manifestSha || "unknown";
  const builtAt = envBuiltAt || (typeof manifest?.builtAt === "string" ? manifest.builtAt : "") || null;
  return {
    sha,
    shortSha: sha === "unknown" ? sha : sha.slice(0, 8),
    builtAt,
    environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "unknown",
    source: envSha ? "environment" : manifestSha ? "manifest" : "unknown",
  };
}
