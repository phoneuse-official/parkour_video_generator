import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const appRoot = process.cwd();
const repoRoot = path.resolve(appRoot, "../..");
const sourceNextDir = path.join(appRoot, ".next");
const targetNextDir = path.join(repoRoot, ".next");

await rm(targetNextDir, { recursive: true, force: true });
await cp(sourceNextDir, targetNextDir, { recursive: true });

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walk(filePath));
    } else if (entry.name.endsWith(".nft.json")) {
      files.push(filePath);
    }
  }
  return files;
}

function trimTwoParentSegments(filePath, tracedPath) {
  if (!tracedPath.includes("node_modules/")) {
    return tracedPath;
  }
  const resolved = path.resolve(path.dirname(filePath), tracedPath);
  if (resolved.startsWith(`${repoRoot}${path.sep}`)) {
    return tracedPath;
  }
  const trimmed = tracedPath.replace(/^(\.\.\/){2}/, "");
  return trimmed === tracedPath ? tracedPath : trimmed;
}

for (const filePath of await walk(targetNextDir)) {
  const before = await readFile(filePath, "utf8");
  const manifest = JSON.parse(before);
  if (Array.isArray(manifest.files)) {
    manifest.files = manifest.files.map((tracedPath) =>
      typeof tracedPath === "string"
        ? trimTwoParentSegments(filePath, tracedPath)
        : tracedPath,
    );
  }
  const after = `${JSON.stringify(manifest)}\n`;
  if (after !== before) {
    await writeFile(filePath, after);
  }
}
