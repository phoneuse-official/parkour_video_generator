import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";

import { pruneScriptWorkbookBackups } from "../scripts/generate-scripts";

it("bounds full-workbook backups while retaining daily recovery points", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "script-backup-retention-"));
  const workbook = "dapital.json";
  try {
    const snapshots = [
      ["a", "2026-07-12T12:00:00Z"],
      ["b", "2026-07-12T11:00:00Z"],
      ["c", "2026-07-11T12:00:00Z"],
      ["d", "2026-07-11T11:00:00Z"],
      ["e", "2026-07-10T12:00:00Z"],
      ["f", "2026-07-09T12:00:00Z"],
    ] as const;
    for (const [suffix, timestamp] of snapshots) {
      const filePath = path.join(root, `${workbook}.${suffix}.bak`);
      await writeFile(filePath, suffix);
      const date = new Date(timestamp);
      await utimes(filePath, date, date);
    }

    await pruneScriptWorkbookBackups(root, workbook, { recent: 2, daily: 2 });
    const files = (await readdir(root)).sort();
    assert.deepEqual(files, [
      `${workbook}.a.bak`,
      `${workbook}.b.bak`,
      `${workbook}.c.bak`,
      `${workbook}.e.bak`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
