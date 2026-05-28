import "server-only";

import { readFile } from "node:fs/promises";

let loaded = false;

export async function loadEnvFiles(): Promise<void> {
  if (loaded) {
    return;
  }

  const candidates = [".env.local", ".env"];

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

        if (!(key in process.env)) {
          process.env[key] = value;
        }
      }
    } catch {
    }
  }

  loaded = true;
}
