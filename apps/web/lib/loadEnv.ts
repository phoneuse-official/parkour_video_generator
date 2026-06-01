import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

let loaded = false;

export async function loadEnvFiles(): Promise<void> {
  if (loaded) {
    return;
  }

  const repoRoot = await findRepoRoot(process.cwd());
  const values: Record<string, string> = {};
  const candidates = [path.join(repoRoot, ".env"), path.join(repoRoot, ".env.local")];

  for (const filePath of candidates) {
    try {
      const raw = await readFile(/*turbopackIgnore: true*/ filePath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
          continue;
        }

        const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!match) {
          continue;
        }

        const key = match[1];
        let value = match[2].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }

        values[key] = value;
      }
    } catch {
    }
  }

  for (const [key, value] of Object.entries(values)) {
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }

  loaded = true;
}

async function findRepoRoot(cwd: string): Promise<string> {
  let current = path.resolve(cwd);
  while (true) {
    try {
      await readFile(path.join(current, "pnpm-workspace.yaml"), "utf8");
      return current;
    } catch {
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(cwd);
    }
    current = parent;
  }
}
