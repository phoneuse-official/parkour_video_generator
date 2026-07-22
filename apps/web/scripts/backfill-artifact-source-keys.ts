/**
 * Stamp `source_key` onto remix artifacts that were indexed before the column
 * existed, so the Library shows one card per original reel.
 *
 * Two resolution steps, strongest first:
 *   1. The worker still holds the lineage's root job — take its source key.
 *   2. The root job is gone (the worker prunes old rows), but another lineage
 *      carries the identical reel caption and does have a key. A caption is
 *      the reel's own text; two lineages sharing one are the same reel re-cut.
 *
 * Step 2 only adopts when the caption's siblings agree on exactly one key, so
 * an ambiguous caption is left split rather than merged wrongly.
 *
 * Dry run by default; pass --apply to write.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFiles } from "@/lib/_node/loadEnv";

function captionIdentity(title: string): string {
  const body = title.split(/(?:^|\s)#/)[0];
  return body.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function main() {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await loadEnvFiles(webRoot);
  const apply = process.argv.includes("--apply");

  const { fetchRemixWorkerJobs, remixGroupSourceKeys } = await import("@/lib/remixArtifactSync");
  const { listRenderArtifacts, upsertRenderArtifact, withRenderArtifactTransaction } =
    await import("@/lib/renderArtifactStore");

  const workerKeys = remixGroupSourceKeys(await fetchRemixWorkerJobs());
  const artifacts = listRenderArtifacts({ pipeline: "remix", limit: 100_000 });

  const captions = new Map<string, string>();
  const groupCaption = new Map<string, string>();
  for (const artifact of artifacts) {
    const title = typeof artifact.metadata.remixGroupTitle === "string"
      ? artifact.metadata.remixGroupTitle
      : artifact.title;
    const caption = captionIdentity(title);
    if (caption) groupCaption.set(artifact.groupId, caption);
  }
  // Only adopt a caption's key when every keyed lineage under it agrees.
  const captionKeys = new Map<string, Set<string>>();
  for (const [groupId, caption] of groupCaption) {
    const key = workerKeys.get(groupId);
    if (!key) continue;
    const keys = captionKeys.get(caption) ?? new Set<string>();
    keys.add(key);
    captionKeys.set(caption, keys);
  }
  for (const [caption, keys] of captionKeys) {
    if (keys.size === 1) captions.set(caption, [...keys][0]);
  }

  const resolved = new Map<string, { key: string; via: "worker" | "caption" }>();
  for (const groupId of groupCaption.keys()) {
    const direct = workerKeys.get(groupId);
    if (direct) {
      resolved.set(groupId, { key: direct, via: "worker" });
      continue;
    }
    const adopted = captions.get(groupCaption.get(groupId)!);
    if (adopted) resolved.set(groupId, { key: adopted, via: "caption" });
  }

  const pending = artifacts.filter((artifact) => {
    const target = resolved.get(artifact.groupId);
    return target && artifact.sourceKey !== target.key;
  });

  const perGroup = new Map<string, number>();
  for (const artifact of pending) {
    perGroup.set(artifact.groupId, (perGroup.get(artifact.groupId) ?? 0) + 1);
  }
  for (const [groupId, count] of [...perGroup].sort((left, right) => right[1] - left[1])) {
    const target = resolved.get(groupId)!;
    console.log(`${groupId}  ${String(count).padStart(4)} rows  <- ${target.key} (${target.via})`);
  }

  const merged = new Map<string, Set<string>>();
  for (const [groupId, target] of resolved) {
    const group = merged.get(target.key) ?? new Set<string>();
    group.add(groupId);
    merged.set(target.key, group);
  }
  for (const [key, groupIds] of merged) {
    if (groupIds.size > 1) console.log(`MERGE ${key}: ${[...groupIds].join(" + ")}`);
  }

  const unresolved = [...groupCaption.keys()].filter((groupId) => !resolved.has(groupId));
  console.log(JSON.stringify({
    artifacts: artifacts.length,
    groups: groupCaption.size,
    resolvedGroups: resolved.size,
    unresolvedGroups: unresolved,
    rowsToWrite: pending.length,
    applied: apply,
  }, null, 2));

  if (!apply || pending.length === 0) return;
  withRenderArtifactTransaction(() => {
    for (const artifact of pending) {
      upsertRenderArtifact({ ...artifact, sourceKey: resolved.get(artifact.groupId)!.key });
    }
  });
  console.log(`Wrote source_key on ${pending.length} artifacts.`);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
