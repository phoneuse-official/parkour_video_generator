import "server-only";

import os from "node:os";
import path from "node:path";

export const DISCOVERY_DATA_DIR =
  process.env.DISCOVERY_DATA_DIR?.trim() ||
  path.join(/*turbopackIgnore: true*/ os.tmpdir(), "minicraft-parkour-discovery");

export const DISCOVERY_PERFORMANCE_DIR =
  process.env.DISCOVERY_PERFORMANCE_DIR?.trim() ||
  path.join(/*turbopackIgnore: true*/ os.homedir(), ".minicraft-parkour");

export const DISCOVERY_QUEUE_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "queue.json",
);
export const DISCOVERY_BASELINES_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "baselines.json",
);
export const DISCOVERY_USAGE_LOG_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "usage.log",
);
export const DISCOVERY_LOCK_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "scan.lock",
);
export const DISCOVERY_LAST_SUMMARY_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "last-summary.json",
);
export const DISCOVERY_PERFORMANCE_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_PERFORMANCE_DIR,
  "performance.json",
);
export const DISCOVERY_PERFORMANCE_FEEDBACK_PATH = path.join(
  /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
  "performance-feedback.json",
);

export function getSeenPath(platform: string): string {
  return path.join(
    /*turbopackIgnore: true*/ DISCOVERY_DATA_DIR,
    "seen",
    `${platform}.json`,
  );
}
