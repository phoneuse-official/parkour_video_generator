import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Returns true only when this module is the process entrypoint.
 *
 * Node resolves an ESM entrypoint through symbolic links before assigning
 * `import.meta.url`, while `process.argv[1]` keeps the operator-visible path.
 * Comparing canonical filesystem paths preserves the import guard across the
 * stable `/opt/parkourforge-current` release symlink without letting an
 * ordinary import execute CLI side effects.
 */
export function isDirectExecution(
  importMetaUrl: string,
  argvEntry: string | undefined = process.argv[1],
): boolean {
  if (!argvEntry) return false;
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(argvEntry);
  } catch {
    // A non-file module URL or missing/unreadable argv path is never trusted
    // as a direct invocation.
    return false;
  }
}
