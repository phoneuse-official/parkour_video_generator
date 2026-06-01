import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  BACKGROUND_UPLOAD_TARGETS,
  buildSupabasePublicUrl,
  buildSupabaseUploadUrl,
  resolveSupabaseUploadConfig,
} from "./supabase-background-utils";

function parseDotEnvText(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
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

function findRepoRoot(cwd: string): string {
  let current = path.resolve(cwd);
  while (true) {
    if (existsSync(path.join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(cwd);
    }
    current = parent;
  }
}

function loadRootEnv(repoRoot: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const fileName of [".env", ".env.local"]) {
    const filePath = path.join(repoRoot, fileName);
    if (existsSync(filePath)) {
      Object.assign(values, parseDotEnvText(readFileSync(filePath, "utf8")));
    }
  }
  return values;
}

async function uploadTarget(params: {
  projectUrl: string;
  serviceRoleKey: string;
  bucket: string;
  webRoot: string;
  target: (typeof BACKGROUND_UPLOAD_TARGETS)[number];
}): Promise<string> {
  const localPath = path.join(params.webRoot, params.target.localPath);
  const stats = await stat(localPath);
  const body = await readFile(localPath);
  const uploadUrl = buildSupabaseUploadUrl({
    projectUrl: params.projectUrl,
    bucket: params.bucket,
    objectPath: params.target.objectPath,
  });
  const publicUrl = buildSupabasePublicUrl({
    projectUrl: params.projectUrl,
    bucket: params.bucket,
    objectPath: params.target.objectPath,
  });

  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      apikey: params.serviceRoleKey,
      Authorization: `Bearer ${params.serviceRoleKey}`,
      "Cache-Control": "31536000",
      "Content-Type": params.target.contentType,
      "x-upsert": "true",
    },
    body,
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `${params.target.id} upload failed with HTTP ${response.status}: ${message.slice(0, 500)}`,
    );
  }

  return `${params.target.id} -> ${params.target.objectPath} (${Math.round(stats.size / 1024 / 1024)} MB) ${publicUrl}`;
}

async function main() {
  const repoRoot = findRepoRoot(process.cwd());
  const webRoot = path.join(repoRoot, "apps", "web");
  const env = {
    ...process.env,
    ...loadRootEnv(repoRoot),
  };
  const config = resolveSupabaseUploadConfig(env);
  if (!config.ok) {
    throw new Error(`Missing required env vars: ${config.missing.join(", ")}`);
  }

  console.log(
    `Uploading ${BACKGROUND_UPLOAD_TARGETS.length} background videos to Supabase bucket ${config.bucket}`,
  );
  for (const target of BACKGROUND_UPLOAD_TARGETS) {
    const result = await uploadTarget({
      projectUrl: config.projectUrl,
      serviceRoleKey: config.serviceRoleKey,
      bucket: config.bucket,
      webRoot,
      target,
    });
    console.log(result);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
